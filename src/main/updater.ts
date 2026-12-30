// Atualização do app pelos instaladores da Nive (S3, entregues pelo ERP em /downloads).
// Windows: baixa sozinho em segundo plano e oferece "Atualizar agora" (reinicia já na versão nova).
//          Sem ninguém clicar, instala sozinho quando o computador está parado e sem conversa no momento.
// Mac: o instalador não é assinado pela Apple, então o sistema não deixa trocar o app sozinho;
//      o app só avisa que há versão nova e abre o download.
import { EventEmitter } from "node:events";
import type { UpdateState } from "../shared/types";

const DOWNLOADS_ORIGIN = "https://erp.nivesistemas.com.br";
/** Pasta com latest.yml, instaladores e blockmap (Windows se atualiza por aqui). */
export const DOWNLOADS_URL = `${DOWNLOADS_ORIGIN}/downloads/nive-atende`;
/** Versão publicada e links dos instaladores (Mac). */
export const INFO_URL = `${DOWNLOADS_URL}.json`;

/** Parte que instala sozinha (electron-updater), isolada para poder testar sem o Electron. */
export interface AutoBackend {
  check(): Promise<void>;
  /** Fecha o app, instala e abre de novo. */
  install(): void;
  on(handlers: {
    available: (version: string) => void;
    none: () => void;
    progress: (percent: number) => void;
    ready: (version: string) => void;
    error: (e: unknown) => void;
  }): void;
}

export interface UpdaterDeps {
  currentVersion: string;
  /** auto = instala sozinho (Windows); manual = avisa e abre o download (Mac); off = desenvolvimento. */
  mode: "auto" | "manual" | "off";
  platform: NodeJS.Platform;
  auto?: AutoBackend;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string, extra?: unknown) => void;
}

function parts(v: string): number[] {
  return v
    .trim()
    .replace(/^v/i, "")
    .split("-")[0]!
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
}

/** "0.3.10" é mais nova que "0.3.9"? */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

interface PublishedVersion {
  version?: string | null;
  windows?: string | null;
  mac?: string | null;
}

/** Instalador da plataforma (só links da pasta de downloads da Nive). */
export function pickInstaller(info: PublishedVersion, platform: NodeJS.Platform): string | null {
  const path = platform === "darwin" ? info.mac : platform === "win32" ? info.windows : null;
  if (!path) return null;
  try {
    const url = new URL(path, DOWNLOADS_ORIGIN).href;
    return url.startsWith(`${DOWNLOADS_URL}/`) ? url : null;
  } catch {
    return null;
  }
}

/** Hora tranquila para reiniciar e instalar sem ninguém pedir. */
export interface QuietContext {
  /** Segundos sem mexer no mouse/teclado do computador. */
  idleSeconds: number;
  /** Última mensagem recebida ou enviada no WhatsApp (ms). */
  lastChatAt: number | null;
  /** Hora local (0–23). */
  hour: number;
}

export const AUTO_INSTALL = {
  /** espera depois de baixar, para não reiniciar no susto */
  afterReadyMs: 5 * 60_000,
  /** computador parado */
  idleSeconds: 10 * 60,
  /** sem conversa acontecendo */
  chatQuietMs: 3 * 60_000,
  /** de madrugada vale mesmo com alguém no computador (ex.: PC que nunca fica parado) */
  nightHours: [3, 4] as number[],
};

/** Pode reiniciar agora? Precisa estar baixada há um tempo, sem conversa recente e com o PC parado (ou de madrugada). */
export function isQuietTime(ctx: QuietContext, readyAt: number, now: number): boolean {
  if (now - readyAt < AUTO_INSTALL.afterReadyMs) return false;
  if (ctx.lastChatAt != null && now - ctx.lastChatAt < AUTO_INSTALL.chatQuietMs) return false;
  return ctx.idleSeconds >= AUTO_INSTALL.idleSeconds || AUTO_INSTALL.nightHours.includes(ctx.hour);
}

export class Updater extends EventEmitter<{ state: [UpdateState] }> {
  private current: UpdateState;
  private checking: Promise<UpdateState> | null = null;
  private readonly now: () => number;
  private readyAt: number | null = null;

  constructor(private readonly deps: UpdaterDeps) {
    super();
    this.now = deps.now ?? Date.now;
    this.current = {
      status: "idle",
      currentVersion: deps.currentVersion,
      version: null,
      percent: null,
      downloadUrl: null,
      message: null,
      checkedAt: null,
      canInstall: deps.mode === "auto",
    };
    deps.auto?.on({
      available: (version) => {
        // já baixou esta versão: continua oferecendo
        if (this.current.status === "ready" && this.current.version === version) return;
        this.set({ status: "downloading", version, percent: 0, message: null });
      },
      none: () => {
        if (this.current.status !== "ready") this.set({ status: "none", version: null, percent: null, message: null });
      },
      progress: (percent) => {
        if (this.current.status !== "downloading") return;
        const p = Math.max(0, Math.min(100, Math.round(percent)));
        if (p !== this.current.percent) this.set({ percent: p });
      },
      ready: (version) => {
        if (this.current.status !== "ready" || this.current.version !== version) this.readyAt = this.now();
        this.set({ status: "ready", version, percent: 100, message: null });
      },
      error: (e) => this.fail(e),
    });
  }

  state(): UpdateState {
    return { ...this.current };
  }

  private set(patch: Partial<UpdateState>): UpdateState {
    this.current = { ...this.current, ...patch };
    this.emit("state", this.state());
    return this.state();
  }

  private fail(e: unknown): void {
    this.deps.log?.("warn", "falha ao buscar atualização", e);
    // versão já baixada continua valendo; o resto volta a tentar na próxima verificação
    if (this.current.status === "ready") return;
    this.set({ status: "error", percent: null, message: "Não foi possível verificar agora. O programa tenta de novo sozinho." });
  }

  /** Procura versão nova (uma verificação por vez). */
  check(): Promise<UpdateState> {
    if (this.deps.mode === "off") return Promise.resolve(this.state());
    if (this.checking) return this.checking;
    const run = (async () => {
      // download em andamento ou pronto: não recomeça
      if (this.current.status !== "downloading" && this.current.status !== "ready") this.set({ status: "checking", message: null });
      try {
        if (this.deps.mode === "auto" && this.deps.auto) await this.deps.auto.check();
        else await this.checkManual();
      } catch (e) {
        this.fail(e);
      }
      if (this.current.status === "checking") this.set({ status: "none" });
      return this.set({ checkedAt: this.now() });
    })().finally(() => {
      this.checking = null;
    });
    this.checking = run;
    return run;
  }

  private async checkManual(): Promise<void> {
    const res = await (this.deps.fetchImpl ?? fetch)(INFO_URL, {
      headers: { Accept: "application/json", "User-Agent": "nive-atende" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`A Nive respondeu ${res.status}`);
    const info = (await res.json()) as PublishedVersion;
    const version = String(info.version ?? "");
    const downloadUrl = pickInstaller(info, this.deps.platform);
    // sem o instalador desta plataforma não há o que oferecer
    if (!version || !downloadUrl || !isNewerVersion(version, this.deps.currentVersion)) {
      this.set({ status: "none", version: null, downloadUrl: null, message: null });
      return;
    }
    this.set({ status: "manual", version, downloadUrl, percent: null, message: null });
  }

  /** "Atualizar agora": só quando a versão nova já está baixada. */
  install(): boolean {
    if (this.deps.mode !== "auto" || !this.deps.auto || this.current.status !== "ready") return false;
    this.deps.log?.("info", `instalando a versão ${this.current.version}`);
    this.deps.auto.install();
    return true;
  }

  /** Instala sozinho se a versão nova já está baixada e é hora tranquila. Devolve true se começou a instalar. */
  installIfQuiet(ctx: QuietContext): boolean {
    if (this.deps.mode !== "auto" || this.current.status !== "ready" || this.readyAt == null) return false;
    if (!isQuietTime(ctx, this.readyAt, this.now())) return false;
    this.deps.log?.("info", `instalando sozinho em hora tranquila (parado há ${Math.round(ctx.idleSeconds / 60)} min, ${ctx.hour}h)`);
    return this.install();
  }
}
