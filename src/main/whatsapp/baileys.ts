// WhatsApp embutido: o motor Baileys (o mesmo usado pela Evolution) rodando dentro do app.
// Sem Docker, sem PostgreSQL. A sessão fica numa pasta local do app.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { release } from "node:os";
import type { WAMessage, WASocket } from "baileys";
import type { ConnectionState, QuotedRef, SendResult } from "../evolution/client";
import { parseMessage, parseRevoke, type EvolutionEvent } from "../evolution/parse";
import type { Transcoder } from "../audio/transcode";
import type { TestResult } from "../../shared/types";
import type { EngineHealth, WhatsAppService } from "./service";
import { baileysLogger, log } from "../log";

type BaileysModule = typeof import("baileys");

const MEDIA_KINDS = new Set(["audio", "image", "video", "document", "sticker"]);
const MAX_AUTO_DOWNLOAD = 16 * 1024 * 1024;
const RAW_CACHE = 500;

function isRecent(msg: WAMessage, maxAgeMs = 2 * 60_000): boolean {
  const ts = msg.messageTimestamp as unknown;
  const sec = ts && typeof ts === "object" ? Number((ts as { toNumber?: () => number }).toNumber?.() ?? 0) : Number(ts ?? 0);
  return sec > 0 && Date.now() - sec * 1000 < maxAgeMs;
}

let modPromise: Promise<BaileysModule> | null = null;
/** Carrega o Baileys (pacote ESM) a partir do processo principal. */
export function loadBaileys(): Promise<BaileysModule> {
  if (!modPromise) {
    const req = createRequire(__filename);
    const url = pathToFileURL(req.resolve("baileys")).href;
    modPromise = import(url) as Promise<BaileysModule>;
  }
  return modPromise;
}

const silentLogger = {
  level: "silent",
  child() {
    return silentLogger;
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
};

export interface BaileysDeps {
  authDir: string;
  /** Converte áudio gravado (webm) para OGG/Opus, formato de mensagem de voz do WhatsApp. */
  toOggOpus: Transcoder;
  load?: () => Promise<BaileysModule>;
  appVersion?: string;
}

export class BaileysService implements WhatsAppService {
  readonly mode = "embedded" as const;
  private sock: WASocket | null = null;
  private state: ConnectionState = "close";
  private wanted = false;
  private listeners: Array<(e: EvolutionEvent[]) => void> = [];
  private lastQr: string | null = null;
  private qrWaiters: Array<() => void> = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private backoffMs = 2000;
  private qrCount = 0;
  private raw = new Map<string, WAMessage>();
  private loadError: string | null = null;
  private cachedVersion: { v: [number, number, number]; at: number } | null = null;

  constructor(private readonly deps: BaileysDeps) {}

  onEvents(cb: (events: EvolutionEvent[]) => void): void {
    this.listeners.push(cb);
  }

  private emit(events: EvolutionEvent[]): void {
    for (const l of this.listeners) l(events);
  }

  private hasSession(): boolean {
    return existsSync(`${this.deps.authDir}/creds.json`);
  }

  async start(): Promise<void> {
    // Já pareado antes: reconecta sozinho ao abrir o app.
    if (this.hasSession()) {
      this.wanted = true;
      await this.open();
    }
  }

  async stop(): Promise<void> {
    this.wanted = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.sock?.end(undefined);
    this.sock = null;
    this.setState("close");
  }

  async health(): Promise<EngineHealth> {
    try {
      await (this.deps.load ?? loadBaileys)();
      this.loadError = null;
      return { ok: true, message: "WhatsApp embutido pronto" };
    } catch (e) {
      this.loadError = (e as Error).message;
      return { ok: false, message: `O motor do WhatsApp não carregou: ${this.loadError}` };
    }
  }

  async connectionState(): Promise<ConnectionState> {
    return this.state;
  }

  async test(): Promise<TestResult> {
    const h = await this.health();
    if (!h.ok) return { ok: false, message: h.message };
    return {
      ok: true,
      message:
        this.state === "open"
          ? "WhatsApp embutido conectado."
          : "WhatsApp embutido pronto. Clique em Conectar WhatsApp e leia o QR Code com o celular da loja.",
    };
  }

  private setState(s: ConnectionState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit([{ type: "connection", state: s }]);
  }

  private async qrToDataUrl(qr: string): Promise<string> {
    const QR = (await import("qrcode")).default;
    return QR.toDataURL(qr, { margin: 1, width: 320, errorCorrectionLevel: "M" });
  }

  async connect(): Promise<{ state: ConnectionState; qrBase64: string | null; pairingCode: string | null }> {
    if (this.state === "open") return { state: "open", qrBase64: null, pairingCode: null };
    this.wanted = true;
    this.qrCount = 0;
    if (!this.sock) await this.open();
    // espera o primeiro QR (ou a conexão abrir, se já havia sessão)
    if (!this.lastQr && !this.isOpen()) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 20_000);
        this.qrWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    if (this.isOpen()) return { state: "open", qrBase64: null, pairingCode: null };
    return { state: "connecting", qrBase64: this.lastQr ? await this.qrToDataUrl(this.lastQr) : null, pairingCode: null };
  }

  private isOpen(): boolean {
    return this.state === "open";
  }

  /**
   * Conectar com número de telefone: gera o código de 8 caracteres para digitar no celular
   * (WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone).
   */
  async pairingCode(phone: string): Promise<string> {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 12 || digits.length > 13 || !digits.startsWith("55")) {
      throw new Error("Informe o número do WhatsApp da loja com DDI e DDD, ex.: 5548999990000");
    }
    if (this.isOpen()) throw new Error("O WhatsApp já está conectado.");
    this.wanted = true;
    this.qrCount = 0;
    // começa uma sessão nova e espera o socket ficar pronto (o primeiro QR indica isso)
    if (this.sock) this.sock.end(undefined);
    this.sock = null;
    this.lastQr = null;
    this.clearSession();
    await this.open();
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 15_000);
      this.qrWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
    if (!this.sock) throw new Error("Não foi possível iniciar a conexão com o WhatsApp. Confira a internet.");
    const code = await (this.sock as WASocket).requestPairingCode(digits);
    log("whatsapp", "info", "código de pareamento gerado");
    return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
  }

  async logout(): Promise<void> {
    this.wanted = false;
    try {
      await this.sock?.logout();
    } catch {
      /* já desconectado */
    }
    this.sock?.end(undefined);
    this.sock = null;
    this.clearSession();
    this.setState("close");
  }

  async restart(): Promise<void> {
    this.sock?.end(undefined);
    this.sock = null;
    this.wanted = true;
    await this.open();
  }

  private clearSession(): void {
    rmSync(this.deps.authDir, { recursive: true, force: true });
    this.raw.clear();
  }

  private scheduleReconnect(): void {
    if (!this.wanted || this.reconnectTimer) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 60_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, wait);
  }

  /**
   * Versão atual do WhatsApp Web. O WhatsApp recusa o pareamento ("Verifique sua conexão") quando a
   * versão informada é antiga, e a que vem embutida no Baileys envelhece com o tempo.
   */
  private async waVersion(b: BaileysModule): Promise<[number, number, number] | undefined> {
    if (this.cachedVersion && Date.now() - this.cachedVersion.at < 6 * 3600_000) return this.cachedVersion.v;
    try {
      const r = await b.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) } as never);
      if (r.isLatest && Array.isArray(r.version)) {
        this.cachedVersion = { v: r.version as [number, number, number], at: Date.now() };
        log("whatsapp", "info", `versão do WhatsApp Web: ${r.version.join(".")}`);
        return this.cachedVersion.v;
      }
      log("whatsapp", "warn", "não foi possível obter a versão atual do WhatsApp Web; usando a padrão", r.error);
    } catch (e) {
      log("whatsapp", "warn", "falha ao obter a versão do WhatsApp Web", e);
    }
    try {
      const r = await b.fetchLatestBaileysVersion({ signal: AbortSignal.timeout(8000) } as never);
      if (Array.isArray(r.version)) return r.version as [number, number, number];
    } catch {
      /* usa a padrão do Baileys */
    }
    return undefined;
  }

  private async open(): Promise<void> {
    const b = await (this.deps.load ?? loadBaileys)();
    mkdirSync(this.deps.authDir, { recursive: true });
    const { state, saveCreds } = await b.useMultiFileAuthState(this.deps.authDir);
    this.sock?.end(undefined);
    this.setState("connecting");
    const version = this.deps.load ? undefined : await this.waVersion(b);
    const logger = this.deps.load ? silentLogger : baileysLogger();
    log("whatsapp", "info", `abrindo conexão (sessão ${state.creds.registered ? "pareada" : "nova"})`);
    const sock = b.makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: b.makeCacheableSignalKeyStore(state.keys, logger as never) },
      logger: logger as never,
      // Mesma configuração da Evolution API (que pareia sem problemas): cliente web "Chrome" com o nome
      // do app — aparece no celular como "Chrome (Nive Atende)". "Desktop" não combina com a versão Web.
      browser: ["Nive Atende", "Chrome", release()],
      connectTimeoutMs: 60_000,
      keepAliveIntervalMs: 30_000,
      qrTimeout: 45_000,
      retryRequestDelayMs: 350,
      maxMsgRetryCount: 4,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      getMessage: async (key) => (key.id ? this.raw.get(key.id)?.message ?? undefined : undefined),
    });
    this.sock = sock;

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (u) => {
      if (sock !== this.sock) return; // socket antigo
      if (u.qr) {
        this.qrCount++;
        this.lastQr = u.qr;
        for (const w of this.qrWaiters.splice(0)) w();
        void this.qrToDataUrl(u.qr).then((qrBase64) => this.emit([{ type: "qr", qrBase64, pairingCode: null }]));
        // ninguém leu depois de vários QRs: para de gerar até pedirem de novo
        if (this.qrCount > 6 && !state.creds.registered) {
          this.wanted = false;
          this.lastQr = null;
          sock.end(undefined);
          this.emit([{ type: "qr", qrBase64: null, pairingCode: null }]);
        }
      }
      if (u.connection) log("whatsapp", "info", `conexão: ${u.connection}`);
      if (u.connection === "open") {
        this.lastQr = null;
        this.backoffMs = 2000;
        for (const w of this.qrWaiters.splice(0)) w();
        this.setState("open");
      } else if (u.connection === "connecting") {
        this.setState("connecting");
      } else if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        log("whatsapp", code === 515 ? "info" : "warn", `conexão fechada (código ${code ?? "?"})`, u.lastDisconnect?.error);
        this.sock = null;
        this.lastQr = null;
        if (code === b.DisconnectReason.loggedOut) {
          // desconectado pelo celular: precisa ler o QR de novo
          this.clearSession();
          this.wanted = false;
          this.setState("close");
          return;
        }
        if (code === b.DisconnectReason.restartRequired) {
          // normal logo depois de ler o QR: reabre a conexão já pareada
          void this.open();
          return;
        }
        this.setState("close");
        if (state.creds.registered || this.hasSession()) this.scheduleReconnect();
      }
    });

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      // "notify" = mensagens novas. "append" traz, entre outras, as respostas que a loja manda pelo
      // celular: dessas só aceitamos as recentes enviadas pela própria loja (históricos são ignorados).
      for (const msg of messages) {
        if (type === "notify") void this.handleIncoming(b, sock, msg);
        else if (type === "append" && msg.key.fromMe && isRecent(msg)) void this.handleIncoming(b, sock, msg);
      }
    });

    // nome do perfil dos contatos (o que cada um definiu no próprio WhatsApp)
    const onContacts = (list: Array<{ id?: string; notify?: string; verifiedName?: string; phoneNumber?: string }>) => {
      const out: EvolutionEvent[] = [];
      for (const c of list) {
        const name = c.notify || c.verifiedName;
        if (!name) continue;
        if (c.id) out.push({ type: "contact", jid: c.id, name });
        if (c.phoneNumber && c.phoneNumber !== c.id) out.push({ type: "contact", jid: c.phoneNumber, name });
      }
      if (out.length) this.emit(out);
    };
    sock.ev.on("contacts.upsert", (l) => onContacts(l as never));
    // "digitando…" do contato: a IA espera ele terminar antes de responder
    sock.ev.on("presence.update", (u: { id: string; presences?: Record<string, { lastKnownPresence?: string }> }) => {
      if (!u.id || u.id.endsWith("@g.us")) return;
      const states = Object.values(u.presences ?? {}).map((p) => p.lastKnownPresence);
      const state = states.includes("composing") ? "composing" : states.includes("recording") ? "recording" : "available";
      this.emit([{ type: "typing", jid: u.id, state }]);
    });
    sock.ev.on("contacts.update", (l) => onContacts(l as never));

    sock.ev.on("messages.update", (updates) => {
      for (const u of updates) {
        const status = (u.update as { status?: number } | undefined)?.status;
        const name = ({ 0: "ERROR", 3: "DELIVERY_ACK", 4: "READ", 5: "PLAYED" } as Record<number, string>)[status ?? -1];
        if (u.key.id && name) this.emit([{ type: "ack", waMessageId: u.key.id, status: name }]);
      }
    });
  }

  private remember(msg: WAMessage): void {
    if (!msg.key.id) return;
    this.raw.set(msg.key.id, msg);
    if (this.raw.size > RAW_CACHE) {
      const first = this.raw.keys().next().value;
      if (first) this.raw.delete(first);
    }
  }

  private async handleIncoming(b: BaileysModule, sock: WASocket, msg: WAMessage): Promise<void> {
    if (!msg.message) return;
    this.remember(msg);
    const revoke = parseRevoke(msg as unknown as Record<string, unknown>);
    if (revoke) {
      this.emit([revoke]);
      return;
    }
    const parsed = parseMessage(msg as unknown as Record<string, unknown>);
    if (!parsed) return;
    if (parsed.ignorable) {
      // tirou a reação: não é mensagem, só atualiza a que tinha a reação
      if (parsed.reactionTo) this.emit([parsed]);
      return;
    }
    if (!parsed.fromMe) this.watchPresence(sock, parsed.remoteJid);
    if (MEDIA_KINDS.has(parsed.kind) && !parsed.base64) {
      const size = Number(
        (Object.values(msg.message).find((v) => v && typeof v === "object" && "fileLength" in (v as object)) as { fileLength?: unknown } | undefined)?.fileLength ?? 0,
      );
      if (!size || size <= MAX_AUTO_DOWNLOAD) {
        try {
          const buf = await b.downloadMediaMessage(msg, "buffer", {}, { logger: silentLogger as never, reuploadRequest: sock.updateMediaMessage });
          parsed.base64 = Buffer.from(buf).toString("base64");
        } catch {
          /* baixa depois, sob demanda */
        }
      }
    }
    this.emit([parsed]);
  }

  // ------------------------------------------------------------------ envio
  private requireSock(): WASocket {
    if (!this.sock || this.state !== "open") throw new Error("WhatsApp não está conectado");
    return this.sock;
  }

  private static result(m: WAMessage | undefined): SendResult {
    return { waMessageId: m?.key.id ?? null };
  }

  async sendText(jid: string, text: string, _delayMs?: number, quoted?: QuotedRef): Promise<SendResult> {
    if (!quoted) return BaileysService.result(await this.requireSock().sendMessage(jid, { text }));
    // a original pode não estar mais na memória: o WhatsApp acha pelo id e usa o texto no quadrinho
    const original =
      this.raw.get(quoted.waMessageId) ??
      ({ key: { remoteJid: jid, id: quoted.waMessageId, fromMe: quoted.fromMe }, message: { conversation: quoted.text } } as WAMessage);
    return BaileysService.result(await this.requireSock().sendMessage(jid, { text }, { quoted: original }));
  }

  async sendReaction(jid: string, waMessageId: string, fromMe: boolean, emoji: string): Promise<SendResult> {
    return BaileysService.result(await this.requireSock().sendMessage(jid, { react: { text: emoji, key: { remoteJid: jid, id: waMessageId, fromMe } } }));
  }

  async sendMedia(
    jid: string,
    media: { mediatype: "image" | "video" | "document"; mimetype: string; media: string; fileName?: string; caption?: string },
  ): Promise<SendResult> {
    const src = /^https?:\/\//.test(media.media) ? { url: media.media } : Buffer.from(media.media, "base64");
    const sock = this.requireSock();
    const caption = media.caption || undefined;
    const content =
      media.mediatype === "image"
        ? { image: src, caption }
        : media.mediatype === "video"
          ? { video: src, caption }
          : { document: src, mimetype: media.mimetype, fileName: media.fileName ?? "arquivo", caption };
    return BaileysService.result(await sock.sendMessage(jid, content as never));
  }

  async sendAudio(jid: string, base64: string): Promise<SendResult> {
    const ogg = await this.deps.toOggOpus(Buffer.from(base64, "base64"));
    return BaileysService.result(
      await this.requireSock().sendMessage(jid, { audio: Buffer.from(ogg), mimetype: "audio/ogg; codecs=opus", ptt: true }),
    );
  }

  async sendLocation(jid: string, loc: { latitude: number; longitude: number; name: string; address: string }): Promise<SendResult> {
    return BaileysService.result(
      await this.requireSock().sendMessage(jid, {
        location: { degreesLatitude: loc.latitude, degreesLongitude: loc.longitude, name: loc.name || undefined, address: loc.address || undefined },
      }),
    );
  }

  async sendSticker(jid: string, base64: string): Promise<SendResult> {
    return BaileysService.result(await this.requireSock().sendMessage(jid, { sticker: Buffer.from(base64, "base64") }));
  }

  private presenceSubscribed = new Set<string>();
  private presenceWatchedAt = new Map<string, number>();

  /** Passa a receber o "digitando…" do contato (renova a cada 20 min). */
  private watchPresence(sock: WASocket, jid: string): void {
    const last = this.presenceWatchedAt.get(jid) ?? 0;
    if (Date.now() - last < 20 * 60_000) return;
    this.presenceWatchedAt.set(jid, Date.now());
    if (this.presenceWatchedAt.size > 1000) this.presenceWatchedAt.clear();
    try {
      void sock.presenceSubscribe(jid).catch(() => undefined);
    } catch {
      /* opcional */
    }
  }

  async sendPresence(jid: string, presence: "composing" | "recording" | "paused"): Promise<void> {
    try {
      if (!this.sock || this.state !== "open") return;
      if (presence === "paused") {
        await this.sock.sendPresenceUpdate("paused", jid);
        // volta a ficar "indisponível" (só este aparelho): não deixa a loja "online" o tempo todo
        await this.sock.sendPresenceUpdate("unavailable");
        return;
      }
      // o WhatsApp só mostra "digitando…" de quem está "disponível" e inscrito na conversa.
      // Reafirma o "disponível" a cada vez: o celular da loja derruba esse estado quando fecha o app.
      await this.sock.sendPresenceUpdate("available");
      if (!this.presenceSubscribed.has(jid)) {
        await this.sock.presenceSubscribe(jid).catch(() => undefined);
        this.presenceSubscribed.add(jid);
        if (this.presenceSubscribed.size > 500) this.presenceSubscribed.clear();
      }
      await this.sock.sendPresenceUpdate(presence, jid);
    } catch {
      /* opcional */
    }
  }

  async markRead(jid: string, waMessageIds: string[]): Promise<void> {
    if (!this.sock || this.state !== "open") return;
    await this.sock.readMessages(waMessageIds.map((id) => ({ remoteJid: jid, id, fromMe: false }))).catch(() => undefined);
  }

  async saveContact(jid: string, name: string): Promise<void> {
    const sock = this.requireSock();
    const parts = name.trim().split(/\s+/);
    await sock.addOrEditContact(jid, { fullName: name.trim(), firstName: parts[0], saveOnPrimaryAddressbook: true });
  }

  async getProfilePictureUrl(jid: string): Promise<string | null> {
    if (!this.sock || this.state !== "open") return null;
    try {
      const url = await this.sock.profilePictureUrl(jid, "image", 10000);
      return url ?? null;
    } catch {
      return null; // foto privada ou sem foto
    }
  }

  async deleteForEveryone(jid: string, waMessageId: string): Promise<void> {
    await this.requireSock().sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id: waMessageId } } as never);
  }

  async getMediaBase64(waMessageId: string): Promise<{ base64: string; mimetype: string } | null> {
    const msg = this.raw.get(waMessageId);
    if (!msg?.message || !this.sock) return null;
    const b = await (this.deps.load ?? loadBaileys)();
    const parsed = parseMessage(msg as unknown as Record<string, unknown>);
    const buf = await b.downloadMediaMessage(msg, "buffer", {}, { logger: silentLogger as never, reuploadRequest: this.sock.updateMediaMessage });
    return { base64: Buffer.from(buf).toString("base64"), mimetype: parsed?.mimetype ?? "application/octet-stream" };
  }
}
