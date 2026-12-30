// Processo principal do Electron: janela, ícone na bandeja, IPC e ligação entre os serviços.
import { StickerBox } from "./stickers";
import { ErpBridge } from "./erp-bridge";
import { finishDraftRequest, getDraftRequest, startDraftRequest } from "./engine/draft-request";
import { ActionAlertSync } from "./action-alerts";
import { Simulator } from "./simulator";
import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, safeStorage, shell, Tray } from "electron";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { EVENTS, type NiveAtendeApi, type RpcMethod } from "../shared/ipc";
import type { AiProviderId, NavigateTarget, QrState, StatusSnapshot, TestResult, UsageSummary } from "../shared/types";
import { Store, localDay } from "./store/db";
import { SettingsService } from "./settings";
import { NiveClient } from "./nive/client";
import { EvolutionClient, type WhatsAppGateway } from "./evolution/client";
import type { EvolutionEvent } from "./evolution/parse";
import { AiError } from "./ai/openai";
import { AiRouter } from "./ai/router";
import { activeProvider, PROVIDERS, isProviderId } from "../shared/ai-catalog";
import { createFfmpegTranscoder, createOggOpusTranscoder } from "./audio/transcode";
import { BaileysService } from "./whatsapp/baileys";
import { EvolutionService } from "./whatsapp/evolution-service";
import type { WhatsAppService } from "./whatsapp/service";
import { Engine } from "./engine/engine";
import { StatusMonitor } from "./status/monitor";
import { registeredToJid, digitsOnly } from "./engine/phone";
import { initLog, log, logDir } from "./log";
import { createSecretBox } from "./secret-box";
import { autoUpdater } from "electron-updater";
import { mapTiles, resolveLocation } from "./maps";
import { DOWNLOADS_URL, Updater, type AutoBackend } from "./updater";

const isDev = Boolean(process.env.NIVE_ATENDE_DEV_URL);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}
// o app continua atendendo em segundo plano: não deixa o Chromium reduzir os timers
app.commandLine.appendSwitch("disable-background-timer-throttling");

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function resourcePath(...p: string[]): string {
  return app.isPackaged ? join(process.resourcesPath, ...p) : join(app.getAppPath(), "resources", ...p);
}

// ------------------------------------------------------------------ serviços
mkdirSync(app.getPath("userData"), { recursive: true });
initLog(app.getPath("userData"));
log("app", "info", `Nive Atende ${app.getVersion()} iniciado (${process.platform} ${process.arch}, Electron ${process.versions.electron})`);
const store = new Store(join(app.getPath("userData"), "nive-atende.sqlite"));
const settings = new SettingsService(
  store,
  createSecretBox(safeStorage, join(app.getPath("userData"), "chave-local.key"), (msg, err) => log("app", "warn", msg, err)),
);

let webhookToken = store.getKv<string>("webhookToken");
if (!webhookToken) {
  webhookToken = randomBytes(18).toString("hex");
  store.setKv("webhookToken", webhookToken);
}

const nive = new NiveClient(() => {
  const s = settings.get();
  return { baseUrl: s.nive.baseUrl, storeSlug: s.nive.storeSlug, apiKey: settings.getSecret("niveApiKey") };
});
const evolution = new EvolutionClient(() => {
  const s = settings.get();
  return { baseUrl: s.evolution.baseUrl, instanceName: s.evolution.instanceName, apiKey: settings.getSecret("evolutionApiKey") };
});
const ai = new AiRouter(() => settings.get(), {
  openai: () => settings.getSecret("openaiApiKey"),
  anthropic: () => settings.getSecret("anthropicApiKey"),
  gemini: () => settings.getSecret("geminiApiKey"),
});

const SECRET_OF = { openai: "openaiApiKey", anthropic: "anthropicApiKey", gemini: "geminiApiKey" } as const;

/** Testa a chave de uma plataforma de IA: lista os modelos da conta e faz uma chamada mínima. */
async function testAi(provider: AiProviderId, model?: string): Promise<TestResult> {
  const info = PROVIDERS[provider];
  if (!settings.getSecret(SECRET_OF[provider]))
    return { ok: false, provider, message: `Cole a chave da ${info.company} no campo acima (ela é salva sozinha) e teste de novo.` };
  try {
    const models = await ai.test(provider, true, model);
    const active = activeProvider(settings.get()) === provider;
    if (active) void monitor.runAll(true);
    return { ok: true, provider, message: `Chave da ${info.company} funcionando e com crédito.`, models };
  } catch (e) {
    return { ok: false, provider, message: (e as Error).message };
  }
}

/** URL que a Evolution (em Docker) usa para chegar ao app. */
function webhookUrl(): string {
  const s = settings.get();
  const host = process.env.NIVE_ATENDE_WEBHOOK_HOST ?? (/localhost|127\.0\.0\.1/.test(s.evolution.baseUrl) ? "host.docker.internal" : "127.0.0.1");
  return `http://${host}:${s.evolution.webhookPort}/webhook/${webhookToken}`;
}

// WhatsApp: embutido (Baileys, padrão) ou servidor Evolution externo
const embeddedWa = new BaileysService({
  authDir: join(app.getPath("userData"), "whatsapp"),
  toOggOpus: createOggOpusTranscoder(),
  appVersion: app.getVersion(),
});
const evolutionWa = new EvolutionService({
  client: evolution,
  token: webhookToken,
  port: () => settings.get().evolution.webhookPort,
  webhookUrl,
  hasApiKey: () => settings.get().evolution.hasApiKey,
});
let activeMode = settings.get().evolution.mode;
function wa(): WhatsAppService {
  return activeMode === "evolution" ? evolutionWa : embeddedWa;
}
/** O motor envia sempre pelo serviço ativo. */
const gateway: WhatsAppGateway = {
  sendText: (...a) => wa().sendText(...a),
  sendReaction: (...a) => {
    const svc = wa();
    if (!svc.sendReaction) throw new Error("Este WhatsApp não envia reações.");
    return svc.sendReaction(...a);
  },
  sendMedia: (...a) => wa().sendMedia(...a),
  sendAudio: (...a) => wa().sendAudio(...a),
  sendSticker: (...a) => wa().sendSticker(...a),
  sendLocation: (jid, loc) => {
    const svc = wa();
    if (!svc.sendLocation) throw new Error("Este WhatsApp não envia localização.");
    return svc.sendLocation(jid, loc);
  },
  sendPresence: (...a) => wa().sendPresence(...a),
  getMediaBase64: (...a) => wa().getMediaBase64(...a),
  deleteForEveryone: (...a) => wa().deleteForEveryone(...a),
  markRead: (...a) => wa().markRead?.(...a) ?? Promise.resolve(),
};

const monitor = new StatusMonitor({
  store,
  settings: () => settings.get(),
  whatsapp: () => wa(),
  nive,
  testOpenAi: async (deep) => {
    await ai.test(activeProvider(settings.get()), deep);
  },
});

const engine = new Engine({
  store,
  settings: () => settings.get(),
  nive,
  ai,
  wa: gateway,
  transcode: createFfmpegTranscoder(),
  blockedReason: () => monitor.blockedReason(),
  log: (level, msg, extra) => log("atendimento", level, msg, extra),
});
const simulator = new Simulator({ settings: () => settings.get(), nive, ai });
simulator.on("message", (m) => send(EVENTS.sim, { message: m }));
simulator.on("activity", (a) => send(EVENTS.sim, { activity: a.label }));

/** Foto de perfil: baixada e guardada por 24 h (sem foto pública: tenta de novo em 12 h). */
const avatarInFlight = new Map<string, Promise<string | null>>();
async function getAvatar(conversationId: string): Promise<string | null> {
  const cached = store.getKv<{ at: number; data: string | null }>(`avatar:${conversationId}`);
  const ttl = cached?.data ? 24 * 3_600_000 : 12 * 3_600_000;
  if (cached && Date.now() - cached.at < ttl) return cached.data;
  const running = avatarInFlight.get(conversationId);
  if (running) return running;
  const job = (async () => {
    let data: string | null = null;
    try {
      const url = await wa().getProfilePictureUrl?.(conversationId);
      if (url) {
        const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
        const mime = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0]!;
        const buf = Buffer.from(await res.arrayBuffer());
        if (res.ok && mime.startsWith("image/") && buf.length < 2 * 1024 * 1024) data = `data:${mime};base64,${buf.toString("base64")}`;
      }
    } catch {
      data = cached?.data ?? null;
    }
    // WhatsApp desconectado: não grava "sem foto" para tentar de novo depois
    if (data || monitor.snapshot().checks.whatsapp.state === "ok") store.setKv(`avatar:${conversationId}`, { at: Date.now(), data });
    return data;
  })().finally(() => avatarInFlight.delete(conversationId));
  avatarInFlight.set(conversationId, job);
  return job;
}

/** Miniatura da foto para a lista do Nive ERP (a foto inteira pesaria na ponte). */
const avatarThumbs = new Map<string, { full: string; thumb: string }>();
async function getAvatarThumb(conversationId: string): Promise<string | null> {
  const full = await getAvatar(conversationId);
  if (!full) return null;
  const known = avatarThumbs.get(conversationId);
  if (known?.full === full) return known.thumb;
  const img = nativeImage.createFromDataURL(full);
  if (img.isEmpty()) return null;
  const thumb = `data:image/jpeg;base64,${img.resize({ width: 112, quality: "good" }).toJPEG(80).toString("base64")}`;
  if (avatarThumbs.size > 500) avatarThumbs.clear();
  avatarThumbs.set(conversationId, { full, thumb });
  return thumb;
}

/** Quem está digitando agora, para a tela do Nive ERP (sem aviso de "parou", vale por 20 s). */
const typingNow = new Map<string, { state: "composing" | "recording"; until: number }>();

/** Texto do resumo do dia (notificação e WhatsApp do dono). */
function summaryText(d: ReturnType<typeof engine.dailySummary>): string {
  const lines = [
    `*Resumo de hoje — Nive Atende*`,
    `• ${d.conversations} conversa(s) com clientes (${d.newContacts} novo(s))`,
    `• ${d.aiReplies} resposta(s) da IA e ${d.humanReplies} da equipe`,
    `• ${d.reservationsCreated} reserva(s) pedida(s) hoje${d.reservationsPending ? ` · ${d.reservationsPending} aguardando sua aprovação` : ""}`,
  ];
  if (d.unanswered) lines.push(`• ${d.unanswered} conversa(s) esperando resposta`);
  if (d.waitlist) lines.push(`• ${d.waitlist} cliente(s) esperando produto chegar`);
  lines.push(`• Custo estimado de IA: US$ ${d.costUsd.toFixed(2)}`);
  return lines.join("\n");
}

function sendDailySummaryIfDue(): void {
  const s = settings.get();
  if (!s.app.dailySummary) return;
  const now = new Date();
  if (now.getHours() < (s.app.dailySummaryHour ?? 19)) return;
  const key = `summarySent:${now.toDateString()}`;
  if (store.getKv(key)) return;
  store.setKv(key, Date.now());
  const d = engine.dailySummary();
  if (!d.conversations && !d.reservationsPending) return; // dia sem movimento: não incomoda
  const text = summaryText(d);
  if (Notification.isSupported() && s.app.notify !== "nenhuma") {
    const n = new Notification({ title: "Resumo de hoje", body: text.replace(/\*/g, "").split("\n").slice(1).join("\n"), silent: !s.app.sound });
    n.on("click", () => navigate({ page: "pendencias" }));
    n.show();
  }
  const ownerJid = registeredToJid(digitsOnly(s.app.ownerAlertNumber));
  if (ownerJid && monitor.snapshot().checks.whatsapp.state === "ok") void wa().sendText(ownerJid, text).catch(() => undefined);
}

let lastReservationSync = 0;
function syncReservations(): void {
  if (Date.now() - lastReservationSync < 20_000) return;
  lastReservationSync = Date.now();
  void engine.syncReservationsWithErp().catch((e) => log("app", "warn", "falha ao conferir reservas no sistema", e));
}


function handleWaEvents(source: WhatsAppService, events: EvolutionEvent[]): void {
  if (source !== wa()) return; // eventos do modo inativo são ignorados
  for (const ev of events) {
    if (ev.type === "message" || ev.type === "typing") lastChatAt = Date.now();
    if (ev.type === "message") void engine.handleInbound(ev).catch((e) => console.error("[whatsapp]", e));
    else if (ev.type === "revoke") engine.handleRevoke(ev.remoteJid, ev.waMessageId);
    else if (ev.type === "typing") engine.handleTyping(ev.jid, ev.state);
    else if (ev.type === "contact") {
      const before = store.getConversation(ev.jid);
      const after = before ? store.setPushName(ev.jid, ev.name) : null;
      if (after && after.pushName !== before?.pushName) send(EVENTS.conversation, after);
    }
    else if (ev.type === "connection") {
      monitor.setWhatsappState(ev.state);
      if (ev.state === "open") emitQr({ state: "open", qrBase64: null, pairingCode: null, message: "WhatsApp conectado" });
      else if (ev.state === "close")
        emitQr({ state: "close", qrBase64: null, pairingCode: null, message: "A conexão caiu antes de concluir. Clique em Gerar novo código." });
    } else if (ev.type === "qr") {
      emitQr(
        ev.qrBase64
          ? { state: "connecting", qrBase64: ev.qrBase64, pairingCode: ev.pairingCode, message: null }
          : { state: "close", qrBase64: null, pairingCode: null, message: "O código expirou. Clique em Gerar novo código." },
      );
    }
    else if (ev.type === "ack") engine.handleAck(ev.waMessageId, ev.status);
  }
}
embeddedWa.onEvents((e) => handleWaEvents(embeddedWa, e));
evolutionWa.onEvents((e) => handleWaEvents(evolutionWa, e));

/** Troca entre WhatsApp embutido e Evolution quando o lojista muda nos Ajustes. */
async function applyWhatsappMode(): Promise<void> {
  const mode = settings.get().evolution.mode;
  if (mode === activeMode) return;
  await wa().stop();
  activeMode = mode;
  await wa().start();
  void monitor.runAll(true);
}

// ------------------------------------------------------------------ atualização do programa
/** Última conversa no WhatsApp: não reinicia para instalar no meio de um atendimento. */
let lastChatAt: number | null = null;
/** Reiniciou sozinho para instalar: volta como estava (na bandeja, se a janela estava escondida). */
const reopenHiddenFlag = (): string => join(app.getPath("userData"), "reabrir-oculto");
let startHidden = process.argv.includes("--hidden");
try {
  if (existsSync(reopenHiddenFlag())) {
    startHidden = true;
    rmSync(reopenHiddenFlag(), { force: true });
  }
} catch {
  /* sem a marca, abre normal */
}

/** Windows instala sozinho; no Mac (instalador sem assinatura da Apple) só avisa e abre o download. */
const updateMode: "auto" | "manual" | "off" = !app.isPackaged ? "off" : process.platform === "win32" ? "auto" : "manual";

function createAutoBackend(): AutoBackend {
  // endereço fixo (não depende do app-update.yml gerado no empacotamento); o S3 não aceita vários trechos por pedido
  autoUpdater.setFeedURL({ provider: "generic", url: DOWNLOADS_URL, useMultipleRangeRequest: false });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true; // se o lojista fechar o programa, já abre atualizado
  autoUpdater.logger = {
    info: (m: unknown) => log("atualizacao", "info", String(m)),
    warn: (m: unknown) => log("atualizacao", "warn", String(m)),
    error: (m: unknown) => log("atualizacao", "error", String(m)),
    debug: () => undefined,
  };
  return {
    check: async () => {
      await autoUpdater.checkForUpdates();
    },
    install: () => {
      try {
        if (!win || win.isDestroyed() || !win.isVisible()) writeFileSync(reopenHiddenFlag(), "1");
      } catch {
        /* reabre com a janela visível */
      }
      quitting = true; // senão a janela só se esconde na bandeja
      autoUpdater.quitAndInstall(true, true);
    },
    on: (h) => {
      autoUpdater.on("update-available", (i) => h.available(i.version));
      autoUpdater.on("update-not-available", () => h.none());
      autoUpdater.on("download-progress", (p) => h.progress(p.percent));
      autoUpdater.on("update-downloaded", (i) => h.ready(i.version));
      autoUpdater.on("error", (e) => h.error(e));
    },
  };
}

const updater = new Updater({
  currentVersion: app.getVersion(),
  mode: updateMode,
  platform: process.platform,
  ...(updateMode === "auto" ? { auto: createAutoBackend() } : {}),
  log: (level, msg, extra) => log("atualizacao", level, msg, extra),
});
let updateNotifiedFor: string | null = null;
updater.on("state", (u) => {
  send(EVENTS.update, u);
  // avisa uma vez por versão, quando já dá para atualizar
  if ((u.status === "ready" || u.status === "manual") && u.version && updateNotifiedFor !== u.version) {
    updateNotifiedFor = u.version;
    if (Notification.isSupported() && settings.get().app.notify !== "nenhuma") {
      const n = new Notification({
        title: `Nive Atende ${u.version} disponível`,
        body: u.status === "ready" ? "Ela entra sozinha quando o computador estiver parado, ou clique em Atualizar agora." : "Abra o programa para baixar a versão nova.",
        silent: true,
      });
      n.on("click", () => showWindow());
      n.show();
    }
  }
});

// ------------------------------------------------------------------ envio para a interface
function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function emitQr(q: QrState): void {
  send(EVENTS.qr, q);
}

function navigate(t: NavigateTarget): void {
  showWindow();
  send(EVENTS.navigate, t);
}

engine.on("message", (m) => send(EVENTS.message, m));
engine.on("activity", (a) => send(EVENTS.activity, a));
engine.on("typing", (t) => {
  if (t.state) typingNow.set(t.conversationId, { state: t.state, until: Date.now() + 20_000 });
  else typingNow.delete(t.conversationId);
  send(EVENTS.typing, t);
});
engine.on("conversationDeleted", (id) => {
  send(EVENTS.conversationDeleted, id);
  refreshTray();
  // encerra no ERP o aviso da conversa apagada
  void actionAlerts.sync();
});
engine.on("conversation", (c) => {
  send(EVENTS.conversation, c);
  refreshTray();
  void actionAlerts.sync();
});
engine.on("reservation", (r) => {
  send(EVENTS.reservation, r);
  refreshTray();
  void actionAlerts.sync();
});

// ------------------------------------------------------------------ avisos "aguardando ação"
// Vão para o Nive ERP (janela que toca, sino, Nive Mobile). Se nenhuma tela do ERP mostrou em 1 min,
// tocam aqui: a janela vem para a frente e fica por cima até alguém clicar.
let alarmRefs = "";
const actionAlerts = new ActionAlertSync({
  store,
  nive,
  now: () => Date.now(),
  log: (level, msg, err) => log("app", level, msg, err),
  onAlarm: (alarms) => {
    send(EVENTS.alarm, alarms);
    const refs = alarms.map((a) => a.ref).join(",");
    if (refs === alarmRefs) return;
    const fresh = alarms.some((a) => !alarmRefs.split(",").includes(a.ref));
    alarmRefs = refs;
    if (!win || win.isDestroyed()) return;
    if (alarms.length && fresh) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.setAlwaysOnTop(true, "floating");
      win.flashFrame(true);
      win.focus();
    } else if (!alarms.length) {
      win.setAlwaysOnTop(false);
      win.flashFrame(false);
    }
  },
});
engine.on("aiError", (e: AiError) => monitor.reportAiError(e));
engine.on("aiOk", () => monitor.reportAiOk());
engine.on("notify", (n) => {
  const s = settings.get();
  if (s.app.notify === "nenhuma" || !Notification.isSupported()) return;
  if (s.app.notify === "humano" && n.kind === "message" && win?.isFocused()) return;
  const notif = new Notification({ title: n.title, body: n.body, silent: !s.app.sound });
  notif.on("click", () => navigate(n.conversationId ? { page: "conversas", conversationId: n.conversationId } : { page: "pendencias" }));
  notif.show();
});

let ownerAlertSentFor: number | null = null;
monitor.on("status", (snap) => {
  send(EVENTS.status, snap);
  refreshTray(snap);
});
monitor.on("down", (snap) => {
  const s = settings.get();
  if (Notification.isSupported() && s.app.notify !== "nenhuma") {
    const n = new Notification({ title: snap.headline, body: "As mensagens ficam aguardando; nada é enviado ao cliente até voltar.", silent: !s.app.sound });
    n.on("click", () => navigate({ page: "status" }));
    n.show();
  }
  // Avisa no celular do lojista quando o problema não é o próprio WhatsApp.
  const owner = digitsOnly(s.app.ownerAlertNumber);
  const whatsappOk = snap.checks.whatsapp.state === "ok" && snap.checks.evolution.state === "ok";
  const ownerJid = registeredToJid(owner);
  if (ownerJid && whatsappOk && ownerAlertSentFor !== snap.downSince) {
    ownerAlertSentFor = snap.downSince;
    const jid = ownerJid;
    void wa().sendText(jid, `Nive Atende: ${snap.headline}. Abra o programa no computador da loja para resolver.`).catch(() => undefined);
  }
});
monitor.on("recovered", () => {
  void engine.resumeWaiting();
});

// ------------------------------------------------------------------ bandeja
function trayIcon(level: StatusSnapshot["level"], badge: boolean): Electron.NativeImage {
  const name = `${level}${badge ? "-badge" : ""}`;
  const img = nativeImage.createFromPath(resourcePath("tray", `${name}.png`));
  if (process.platform === "darwin") img.setTemplateImage(false);
  return img.isEmpty() ? nativeImage.createEmpty() : img;
}

let lastSnap: StatusSnapshot | null = null;
function refreshTray(snap?: StatusSnapshot): void {
  if (snap) lastSnap = snap;
  if (!tray) return;
  const s = lastSnap ?? monitor.snapshot();
  const needs = store.countByState("precisa_humano") + store.countPendingReservations();
  tray.setImage(trayIcon(s.level, needs > 0));
  tray.setToolTip(`Nive Atende — ${s.headline}${needs ? ` · ${needs} precisa${needs > 1 ? "m" : ""} de você` : ""}`);
  if (process.platform === "darwin") tray.setTitle(needs ? String(needs) : "");
  const auto = settings.get().attendance.autoEnabled;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: s.headline, enabled: false },
      { type: "separator" },
      { label: "Abrir Nive Atende", click: () => showWindow() },
      { label: needs ? `Precisam de você (${needs})` : "Precisam de você", click: () => navigate({ page: "pendencias" }) },
      {
        label: auto ? "Pausar atendimento automático" : "Retomar atendimento automático",
        click: () => {
          settings.save({ attendance: { autoEnabled: !auto } });
          monitor.publish();
        },
      },
      { label: "Ver status detalhado", click: () => navigate({ page: "status" }) },
      { type: "separator" },
      {
        label: "Sair (para o atendimento)",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  if (win && process.platform === "win32") {
    win.setOverlayIcon(needs ? trayIcon("warn", true) : null, needs ? `${needs} precisam de você` : "");
  }
}

// ------------------------------------------------------------------ janela
function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: "Nive Atende",
    icon: resourcePath("icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // microfone para gravar áudio no campo de resposta (só esta janela)
  win.webContents.session.setPermissionRequestHandler((wc, permission, cb) => {
    cb(wc === win?.webContents && (permission === "media" || permission === "notifications"));
  });
  win.once("ready-to-show", () => {
    if (!startHidden) win?.show();
  });
  win.on("close", (e) => {
    // Fechar no X manda para a bandeja; o atendimento continua.
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!isDev || !url.startsWith(process.env.NIVE_ATENDE_DEV_URL!)) e.preventDefault();
  });
  if (isDev) void win.loadURL(process.env.NIVE_ATENDE_DEV_URL!);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow();
  if (win!.isMinimized()) win!.restore();
  win!.show();
  win!.focus();
}

// ------------------------------------------------------------------ consumo
function usageSummary(): UsageSummary {
  const now = new Date();
  const first = localDay(new Date(now.getFullYear(), now.getMonth(), 1).getTime());
  const today = localDay(now.getTime());
  const rows = store.usageBetween(first, today);
  const empty = { aiReplies: 0, humanReplies: 0, inputTokens: 0, outputTokens: 0, transcriptionSeconds: 0, costUsd: 0 };
  const month = rows.reduce(
    (a, r) => ({
      aiReplies: a.aiReplies + r.aiReplies,
      humanReplies: a.humanReplies + r.humanReplies,
      inputTokens: a.inputTokens + r.inputTokens,
      outputTokens: a.outputTokens + r.outputTokens,
      transcriptionSeconds: a.transcriptionSeconds + r.transcriptionSeconds,
      costUsd: a.costUsd + r.costUsd,
    }),
    { ...empty },
  );
  const t = rows.find((r) => r.day === today);
  return {
    today: t ? { aiReplies: t.aiReplies, humanReplies: t.humanReplies, inputTokens: t.inputTokens, outputTokens: t.outputTokens, transcriptionSeconds: t.transcriptionSeconds, costUsd: t.costUsd } : { ...empty },
    month,
    byDay: rows.map((r) => ({ day: r.day, aiReplies: r.aiReplies, humanReplies: r.humanReplies, costUsd: r.costUsd })),
    monthlyAlertUsd: settings.get().ai.monthlyAlertUsd,
  };
}

/** Mídia da mensagem: do banco ou, se ainda não baixou, do WhatsApp. */
async function getMediaBytes(messageId: string): Promise<{ mime: string; data: Uint8Array } | null> {
  const media = store.getMedia(messageId) ?? simulator.getMedia(messageId);
  if (media) return media;
  const m = store.getMessage(messageId);
  if (!m?.waMessageId || !m.hasMedia) return null;
  const fetched = await wa().getMediaBase64(m.waMessageId, m.conversationId, m.origin !== "consumidor").catch(() => null);
  if (!fetched) return null;
  store.saveMedia(m.id, fetched.mimetype, Buffer.from(fetched.base64, "base64"));
  return store.getMedia(messageId);
}

// ------------------------------------------------------------------ IPC
async function connectWhatsapp(): Promise<QrState> {
  const service = wa();
  try {
    const r = await service.connect();
    if (r.state === "open") {
      monitor.setWhatsappState("open");
      return { state: "open", qrBase64: null, pairingCode: null, message: "WhatsApp já está conectado" };
    }
    if (service.mode === "evolution") {
      // a Evolution também avisa pelo webhook; o polling cobre quando o webhook não chega
      let tries = 0;
      const poll = setInterval(async () => {
        tries++;
        try {
          const st = await service.connectionState();
          if (st === "open") {
            clearInterval(poll);
            monitor.setWhatsappState("open");
            emitQr({ state: "open", qrBase64: null, pairingCode: null, message: "WhatsApp conectado" });
          } else if (tries % 15 === 0) {
            const again = await service.connect();
            emitQr({ state: "connecting", qrBase64: again.qrBase64, pairingCode: again.pairingCode, message: null });
          }
        } catch {
          /* tenta de novo */
        }
        if (tries > 150) clearInterval(poll);
      }, 2000);
    }
    return {
      state: "connecting",
      qrBase64: r.qrBase64,
      pairingCode: r.pairingCode,
      message: r.qrBase64
        ? "Abra o WhatsApp no celular da loja > Aparelhos conectados > Conectar aparelho e leia o código"
        : "Gerando o QR Code… se não aparecer em alguns segundos, confira a internet e tente de novo.",
    };
  } catch (e) {
    const msg = (e as Error).message;
    return {
      state: "close",
      qrBase64: null,
      pairingCode: null,
      message:
        service.mode === "evolution" && /fetch failed|ECONNREFUSED/i.test(msg)
          ? "Nenhum servidor Evolution respondendo. Ligue o servidor ou volte para o WhatsApp embutido nos Ajustes."
          : `Não foi possível conectar o WhatsApp: ${msg}`,
    };
  }
}

const handlers: { [K in RpcMethod]: (...args: Parameters<NiveAtendeApi[K]>) => ReturnType<NiveAtendeApi[K]> | Awaited<ReturnType<NiveAtendeApi[K]>> } = {
  getSettings: () => settings.get(),
  saveSettings: (patch) => {
    const prevPort = settings.get().evolution.webhookPort;
    const s = settings.save(patch);
    if (s.evolution.mode !== activeMode) void applyWhatsappMode();
    else if (activeMode === "evolution" && s.evolution.webhookPort !== prevPort) void evolutionWa.stop().then(() => evolutionWa.start());
    if (patch.app?.launchAtLogin !== undefined) applyLoginItem();
    // trocou de plataforma de IA: confere a chave nova já
    if (patch.ai?.provider !== undefined) void monitor.runAll(true);
    monitor.publish();
    return s;
  },
  setSecret: (key, value) => {
    let s;
    try {
      s = settings.setSecret(key, value);
      log("app", "info", `chave salva: ${key}`);
    } catch (e) {
      log("app", "error", `falha ao salvar a chave ${key}`, e);
      throw new Error(`Não foi possível salvar a chave: ${(e as Error).message}`);
    }
    if (key === "evolutionApiKey") void evolutionWa.registerWebhook();
    void monitor.runAll(true);
    return s;
  },
  clearSecret: (key) => {
    const s = settings.clearSecret(key);
    void monitor.runAll(true);
    return s;
  },
  acceptTerms: () => {
    const s = settings.acceptTerms();
    monitor.publish();
    return s;
  },
  testNive: async () => {
    const s = settings.get();
    if (!s.nive.storeSlug) return { ok: false, message: "Informe o identificador da loja (slug) e clique em Salvar." };
    if (!settings.getSecret("niveApiKey")) return { ok: false, message: "Cole a chave de API da Nive no campo acima (ela é salva sozinha) e teste de novo." };
    try {
      await nive.testConnection();
      return { ok: true, message: "Conexão com a API Nive funcionando." };
    } catch (e) {
      const st = (e as { status?: number }).status;
      return {
        ok: false,
        message:
          st === 401 ? `A Nive recusou a chave (${(e as Error).message}). Confira se copiou a chave inteira e se ela não foi revogada no ERP.` : st === 403 ? "A chave não tem permissão (confira o escopo e o plano com acesso à API)." : st === 400 ? "Slug da loja inválido." : (e as Error).message,
      };
    }
  },
  testOpenAI: () => testAi("openai"),
  testAi: (provider, model) => testAi(isProviderId(provider) ? provider : activeProvider(settings.get()), typeof model === "string" ? model : undefined),
  testEvolution: () => wa().test(),
  getStatus: () => monitor.snapshot(),
  refreshStatus: () => monitor.runAll(true),
  setAutoEnabled: (enabled) => {
    settings.save({ attendance: { autoEnabled: enabled } });
    return monitor.publish();
  },
  restartEvolution: async () => {
    try {
      await wa().restart();
      void monitor.runAll(true);
      return { ok: true, message: "Serviço reiniciado." };
    } catch (e) {
      return { ok: false, message: `Não foi possível reiniciar: ${(e as Error).message}.` };
    }
  },
  whatsappConnect: () => connectWhatsapp(),
  whatsappPairingCode: async (phone) => {
    try {
      const code = await wa().pairingCode(phone);
      return { ok: true, code, message: "Digite este código no celular da loja." };
    } catch (e) {
      log("whatsapp", "warn", "falha ao gerar código de pareamento", e);
      return { ok: false, code: null, message: (e as Error).message };
    }
  },
  whatsappLogout: async () => {
    try {
      await wa().logout();
    } catch {
      /* já desconectado */
    }
    monitor.setWhatsappState("close");
    return { state: "close", qrBase64: null, pairingCode: null, message: "WhatsApp desconectado" };
  },
  listConversations: (filter, q) => store.listConversations(filter, q),
  getConversation: (id) => store.getConversation(id),
  getMessages: (id) => store.listMessages(id),
  getMedia: async (messageId) => {
    const media = await getMediaBytes(messageId);
    if (!media) return null;
    const mime = media.mime.split(";")[0] ?? "application/octet-stream";
    return `data:${mime};base64,${Buffer.from(media.data).toString("base64")}`;
  },
  markRead: (id) => {
    const c = store.updateConversation(id, { unread: 0 });
    send(EVENTS.conversation, c);
  },
  sendText: (id, text) => engine.sendHumanText(id, text, settings.get().app.operatorName),
  sendMedia: (id, media) => engine.sendHumanMedia(id, media, settings.get().app.operatorName),
  sendAudio: (id, base64, mime) => engine.sendHumanAudio(id, base64, mime, settings.get().app.operatorName),
  resendSticker: (id, messageId) => engine.resendSticker(id, messageId, settings.get().app.operatorName),
  sendStoreLocation: (id) => engine.sendStoreLocation(id, "humano", settings.get().app.operatorName),
  resolveLocation: (text) => resolveLocation(text),
  mapTiles: (lat, lng) => mapTiles({ lat, lng }, app.getVersion()),
  deleteMessage: (messageId) => engine.deleteMessage(messageId),
  deleteConversation: async (conversationId) => {
    engine.deleteConversation(conversationId);
    log("conversas", "info", "conversa apagada pelo lojista", conversationId);
  },
  deleteAllConversations: () => {
    const r = engine.deleteAllConversations();
    monitor.publish();
    log("conversas", "info", `conversas apagadas pelo lojista: ${r.deleted}; mantidas por reserva em aberto: ${r.kept}`);
    return r;
  },
  getAvatar: (conversationId) => getAvatar(conversationId),
  saveContact: async (conversationId, name, saveToPhone) => {
    if (!store.getConversation(conversationId)) throw new Error("Conversa não encontrada");
    const conv = store.setSavedName(conversationId, name);
    send(EVENTS.conversation, conv);
    let savedOnPhone = false;
    let message = name.trim() ? "Nome salvo no app." : "Voltou a usar o nome do perfil do contato.";
    if (saveToPhone && name.trim()) {
      const save = wa().saveContact;
      if (!save) message = "Nome salvo no app. Salvar na agenda do celular só funciona com o WhatsApp embutido.";
      else {
        try {
          await save.call(wa(), conversationId, name.trim());
          savedOnPhone = true;
          message = "Nome salvo no app e nos contatos do WhatsApp.";
        } catch (e) {
          log("whatsapp", "warn", "falha ao salvar contato", e);
          message = "Nome salvo no app, mas não deu para salvar nos contatos do WhatsApp agora.";
        }
      }
    }
    return { conversation: conv, savedOnPhone, message };
  },
  takeOver: (id) => engine.takeOver(id, settings.get().app.operatorName),
  returnToAi: (id) => engine.returnToAi(id),
  suggestReply: (id) => engine.suggestReply(id),
  replyNow: (id) => engine.replyNow(id),
  getCustomerNotes: async (id) => engine.getCustomerNotes(id),
  removeCustomerNote: async (id, note) => engine.removeCustomerNote(id, note),
  setAutoMessages: async (id, on) => engine.setAutoMessages(id, on, "loja"),
  getStoreMind: async () => engine.storeMind(),
  refreshStoreProfile: async () => {
    await engine.refreshProfile(true);
    return engine.storeMind();
  },
  removeLesson: async (id) => engine.removeLesson(id),
  listNicknames: async () => engine.listNicknames(),
  addNickname: async (apelido, termo) => engine.addNickname(apelido, termo),
  removeNickname: async (apelido) => engine.removeNickname(apelido),
  simMessages: async () => simulator.messages(),
  simSend: (text) => simulator.send(text),
  simReset: async () => simulator.reset(),
  listReservations: async () => {
    syncReservations(); // atualiza em segundo plano; mudanças chegam pelo evento de reserva
    return store.listReservations();
  },
  approveReservation: (id, choice) => engine.approveReservation(id, choice),
  rejectReservation: (id) => engine.rejectReservation(id),
  cancelReservation: (id) => engine.cancelReservation(id),
  getUsage: () => usageSummary(),
  getDailySummary: async () => engine.dailySummary(),
  listAudit: (limit) => store.listAudit(limit ?? 200),
  openExternal: async (url) => {
    if (/^https:\/\//.test(url)) await shell.openExternal(url);
  },
  getAppInfo: () => ({ version: app.getVersion(), platform: process.platform }),
  openLogs: async () => {
    const d = logDir();
    if (d) await shell.openPath(d);
  },
  getUpdateState: async () => updater.state(),
  checkForUpdate: () => updater.check(),
  installUpdate: async () => updater.install(),
  dismissAlarm: async (refs: string[]) => actionAlerts.dismiss(Array.isArray(refs) ? refs.map(String).slice(0, 50) : []),
};

// ------------------------------------------------------------------ conversas no Nive ERP
const erpBridge = new ErpBridge({
  stickers: new StickerBox(store),
  next: (version) =>
    nive.bridgeNext(version, {
      platform: process.platform,
      whatsapp: monitor.snapshot().checks.whatsapp.state,
      autoEnabled: settings.get().attendance.autoEnabled,
    }),
  respond: (id, body) => nive.bridgeRespond(id, body),
  version: app.getVersion(),
  enabled: () => Boolean(settings.getSecret("niveApiKey") && settings.get().nive.storeSlug),
  listConversations: (filter, q) => store.listConversations(filter, q),
  getConversation: (id) => store.getConversation(id),
  getMessages: (id) => store.listMessages(id),
  getMedia: async (messageId) => (await handlers.getMedia(messageId)) ?? null,
  markRead: (id) => handlers.markRead(id),
  getMediaBytes: (messageId) => getMediaBytes(messageId),
  getAvatar: (id, size) => (store.getConversation(id) ? (size === "small" ? getAvatarThumb(id) : getAvatar(id)) : Promise.resolve(null)),
  typing: (id) => {
    const t = typingNow.get(id);
    return t && t.until > Date.now() ? t.state : null;
  },
  sendText: (id, text, author, quotedMessageId) => engine.sendHumanText(id, text, author, quotedMessageId),
  sendMedia: (id, media, author) => engine.sendHumanMedia(id, media, author),
  sendAudio: (id, base64, mime, author) => engine.sendHumanAudio(id, base64, mime, author),
  sendStoreLocation: (id, author) => engine.sendStoreLocation(id, "humano", author),
  sendSticker: (id, sticker, author) => engine.sendHumanSticker(id, sticker, author),
  react: (messageId, emoji) => engine.reactToMessage(messageId, emoji),
  deleteMessage: (messageId) => engine.deleteMessage(messageId),
  suggestReply: (id) => engine.suggestReply(id),
  takeOver: (id, author) => engine.takeOver(id, author),
  returnToAi: (id) => engine.returnToAi(id),
  draftRequest: (id) => getDraftRequest(store, id, Date.now()),
  startDraft: (id, requestId, token) => startDraftRequest(store, id, requestId, token, Date.now()),
  finishDraft: (id, requestId, token, saleId) => {
    finishDraftRequest(store, id, requestId, token, saleId, Date.now());
    void actionAlerts.sync(); // o aviso do ERP deixa de oferecer o botão
  },
  log: (level, msg, err) => log("app", level, msg, err),
});

for (const [method, fn] of Object.entries(handlers)) {
  ipcMain.handle(`rpc:${method}`, async (event, ...args: unknown[]) => {
    // só a janela do app pode chamar
    if (!win || event.sender !== win.webContents) throw new Error("origem não autorizada");
    return (fn as (...a: unknown[]) => unknown)(...args);
  });
}

/**
 * Menu do programa. No Mac a barra do sistema sempre mostra um menu; sem este, aparece o padrão em
 * inglês (File, Edit, View, Window). No Windows o app não tem barra de menu.
 */
function appMenu(): Menu | null {
  if (process.platform !== "darwin") return null;
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: "about", label: `Sobre o ${app.name}` },
        { type: "separator" },
        { label: "Ajustes…", accelerator: "Cmd+,", click: () => navigate({ page: "ajustes" }) },
        { type: "separator" },
        { role: "hide", label: `Ocultar ${app.name}` },
        { role: "hideOthers", label: "Ocultar outros" },
        { role: "unhide", label: "Mostrar todos" },
        { type: "separator" },
        { role: "quit", label: `Encerrar ${app.name}` },
      ],
    },
    {
      label: "Editar",
      submenu: [
        { role: "undo", label: "Desfazer" },
        { role: "redo", label: "Refazer" },
        { type: "separator" },
        { role: "cut", label: "Recortar" },
        { role: "copy", label: "Copiar" },
        { role: "paste", label: "Colar" },
        { role: "selectAll", label: "Selecionar tudo" },
      ],
    },
    {
      label: "Janela",
      submenu: [
        { role: "minimize", label: "Minimizar" },
        { role: "zoom", label: "Zoom" },
        { role: "close", label: "Fechar janela" },
        { type: "separator" },
        { role: "front", label: "Trazer todas para a frente" },
      ],
    },
  ]);
}

function applyLoginItem(): void {
  if (process.platform === "linux" || isDev) return;
  app.setLoginItemSettings({ openAtLogin: settings.get().app.launchAtLogin, args: ["--hidden"] });
}

// ------------------------------------------------------------------ ciclo de vida
app.on("second-instance", () => showWindow());
app.on("before-quit", () => {
  quitting = true;
});
app.on("window-all-closed", () => {
  /* continua na bandeja */
});
app.on("activate", () => showWindow());

void app.whenReady().then(async () => {
  app.setAppUserModelId("br.com.nivesistemas.atende");
  Menu.setApplicationMenu(appMenu());
  createWindow();
  tray = new Tray(trayIcon("warn", false));
  tray.on("click", () => showWindow());
  refreshTray();
  applyLoginItem();
  await wa().start().catch((e) => console.error("[whatsapp] falha ao iniciar", e));
  monitor.start();
  // pausas expiradas e retomada periódica
  // reservas vencidas: cancela o rascunho no ERP se a venda não foi finalizada
  const sweepReservations = () => void engine.sweepExpiredReservations().catch((e) => log("app", "warn", "falha ao verificar reservas vencidas", e));
  setTimeout(sweepReservations, 30_000);
  setInterval(sweepReservations, 5 * 60_000);
  // lembretes de reserva, avisos de chegada, conversas paradas e resumo do dia
  setInterval(() => {
    void engine.runProactive().catch((e) => log("app", "warn", "falha nas mensagens automáticas", e));
    void engine.learnFromTeam().catch((e) => log("app", "warn", "falha ao aprender com a equipe", e));
    sendDailySummaryIfDue();
  }, 10 * 60_000);
  setTimeout(sendDailySummaryIfDue, 60_000);
  // rascunhos finalizados/excluídos no ERP
  setTimeout(syncReservations, 20_000);
  // conversas vistas e respondidas pela tela do Nive ERP (o banco continua aqui)
  erpBridge.start();
  // avisos "aguardando ação" no Nive ERP (e o toque aqui quando ninguém viu lá)
  setTimeout(() => void actionAlerts.sync(), 15_000);
  setInterval(() => void actionAlerts.sync(), 20_000);
  setInterval(syncReservations, 2 * 60_000);
  // versão nova publicada pela Nive: confere ao abrir e a cada 4 horas
  setTimeout(() => void updater.check(), 20_000);
  setInterval(() => void updater.check(), 4 * 3_600_000);
  // versão nova já baixada: instala sozinho com o computador parado e sem conversa no momento
  setInterval(() => {
    try {
      updater.installIfQuiet({ idleSeconds: powerMonitor.getSystemIdleTime(), lastChatAt, hour: new Date().getHours() });
    } catch (e) {
      log("atualizacao", "warn", "falha ao instalar sozinho", e);
    }
  }, 60_000);
  // impede que o sistema suspenda o app (não o PC) enquanto ele está aberto
  powerSaveBlocker.start("prevent-app-suspension");
});

app.on("will-quit", () => {
  monitor.stop();
  void wa().stop();
  store.close();
});
