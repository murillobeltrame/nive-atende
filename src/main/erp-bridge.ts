/**
 * Conversas no Nive ERP: a tela "Conversas do WhatsApp" do ERP pede, e o Nive Atende atende com o
 * banco local (as conversas nunca saem do computador da loja para ficar guardadas no ERP).
 *
 * Laço: busca pedidos em /integrations/nive-atende/next, responde cada um e volta no ritmo que o ERP
 * mandar. Com alguém olhando a tela, o ERP segura a consulta até aparecer um pedido (ERP antigo: 1 s
 * entre consultas); sem ninguém, 8 s. ERP sem a ponte: tenta de novo em 10 min.
 *
 * Mídia vai em partes nos dois sentidos, porque o ERP aceita até 2 MB por requisição.
 */
import { isImageSticker, stickerId, type StickerData, type StickerList } from "./stickers";
import type { ChatMessage, Conversation, ConversationFilter, DraftRequest } from "../shared/types";

export const MAX_MESSAGES = 150;
/** Mídia acima disso não cabe no limite de 2 MB do ERP (base64 cresce ~33%). */
export const MAX_MEDIA_CHARS = 1_400_000;
/** Tamanho de cada parte (vira ~1,2 MB em base64). */
export const PART_BYTES = 900_000;
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const MAX_UPLOADS = 8;
const UPLOAD_TTL_MS = 10 * 60_000;
/** Responde antes de o ERP desistir (15 s): o que faltar a tela pede de novo. */
const AVATARS_BUDGET_MS = 7_000;
const MAX_AVATARS = 24;
const RETRY_OLD_ERP_MS = 10 * 60_000;
const RETRY_ERROR_MS = 15_000;

export interface BridgeRequest {
  id: string;
  method: string;
  args: unknown[];
}

export interface ErpBridgeDeps {
  next(version: string): Promise<{ requests: BridgeRequest[]; pollMs: number; held?: boolean } | null>;
  respond(id: string, body: { ok: true; data: unknown } | { ok: false; error: string }): Promise<void>;
  version: string;
  /** Ponte ligada? (chave da API do ERP configurada) */
  enabled(): boolean;
  listConversations(filter: ConversationFilter, q?: string): Conversation[];
  getConversation(id: string): Conversation | null;
  getMessages(id: string): ChatMessage[];
  getMedia(messageId: string): Promise<string | null>;
  /** Mídia sem base64, para mandar em partes. */
  getMediaBytes(messageId: string): Promise<StickerData | null>;
  /** Foto de perfil; "small" é a miniatura da lista. */
  getAvatar(id: string, size: "small" | "full"): Promise<string | null>;
  /** O cliente está digitando/gravando agora? */
  typing(id: string): "composing" | "recording" | null;
  markRead(id: string): unknown;
  sendText(id: string, text: string, author: string, quotedMessageId?: string): Promise<ChatMessage>;
  sendMedia(id: string, media: { fileName: string; mime: string; base64: string; caption?: string }, author: string): Promise<ChatMessage>;
  sendAudio(id: string, base64: string, mime: string, author: string): Promise<ChatMessage>;
  sendStoreLocation(id: string, author: string): Promise<ChatMessage>;
  sendSticker(id: string, sticker: StickerData, author: string): Promise<ChatMessage>;
  react(messageId: string, emoji: string): Promise<ChatMessage>;
  deleteMessage(messageId: string): Promise<ChatMessage>;
  suggestReply(id: string): Promise<string>;
  stickers: {
    list(): StickerList;
    get(id: string): StickerData | null;
    favoriteFromMessage(messageId: string): StickerList;
    setFavorite(id: string, on: boolean): StickerList;
  };
  takeOver(id: string, author: string): Conversation;
  returnToAi(id: string): Conversation;
  /** O que o cliente pediu e ficou com a equipe (botão "Criar rascunho"). */
  draftRequest(id: string): DraftRequest | null;
  startDraft(id: string, requestId: string, token: string): DraftRequest;
  finishDraft(id: string, requestId: string, token: string, saleId: string | null): void;
  log(level: "info" | "warn", msg: string, err?: unknown): void;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const FILTERS: ConversationFilter[] = ["todas", "precisa", "ia", "humano"];

const dataUrl = (m: StickerData) => `data:${m.mime.split(";")[0]};base64,${Buffer.from(m.data).toString("base64")}`;
const person = (v: unknown) => `${str(v).trim() || "Loja"} (ERP)`;

/** Arquivos chegando do ERP em partes. Ficam só na memória até o envio (ou 10 min). */
export class UploadBox {
  private items = new Map<string, { parts: (Buffer | undefined)[]; at: number }>();

  put(id: string, index: number, total: number, base64: string, now = Date.now()): { received: number } {
    for (const [k, v] of this.items) if (now - v.at > UPLOAD_TTL_MS) this.items.delete(k);
    const maxParts = Math.ceil(MAX_UPLOAD_BYTES / PART_BYTES);
    if (!id || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 0 || index >= total) throw new Error("Parte do arquivo inválida");
    if (total > maxParts) throw new Error("Arquivo muito grande (máximo 16 MB).");
    const data = Buffer.from(base64, "base64");
    if (!data.length || data.length > PART_BYTES) throw new Error("Parte do arquivo inválida");
    let item = this.items.get(id);
    if (!item || item.parts.length !== total) {
      if (!item && this.items.size >= MAX_UPLOADS) throw new Error("Muitos envios ao mesmo tempo. Tente de novo em instantes.");
      item = { parts: Array.from({ length: total }, () => undefined), at: now };
      this.items.set(id, item);
    }
    item.at = now;
    item.parts[index] = data;
    return { received: item.parts.filter(Boolean).length };
  }

  /** Arquivo completo; sai da memória ao ser usado. */
  take(id: string): Buffer {
    const item = this.items.get(id);
    if (!item || item.parts.some((p) => !p)) throw new Error("O arquivo não chegou inteiro. Envie de novo.");
    this.items.delete(id);
    return Buffer.concat(item.parts as Buffer[]);
  }
}

const uploads = new UploadBox();

/** Uma parte da mídia. Figurinha leva também o id, para a tela saber se é favorita. */
async function mediaPart(deps: ErpBridgeDeps, messageId: string, index: number) {
  const media = await deps.getMediaBytes(messageId);
  if (!media) return null;
  if (media.data.length > MAX_DOWNLOAD_BYTES) throw new Error("Arquivo muito grande para abrir por aqui. Veja no celular.");
  const parts = Math.max(1, Math.ceil(media.data.length / PART_BYTES));
  if (!Number.isInteger(index) || index < 0 || index >= parts) throw new Error("Parte do arquivo inválida");
  const start = index * PART_BYTES;
  return {
    mime: media.mime.split(";")[0] ?? "application/octet-stream",
    parts,
    data: Buffer.from(media.data.subarray(start, start + PART_BYTES)).toString("base64"),
    ...(parts === 1 && isImageSticker(media.mime) ? { stickerId: stickerId(media.data) } : {}),
  };
}

/** Miniaturas dos contatos. Quem ficou de fora (demorou) não aparece no resultado. */
async function avatars(deps: ErpBridgeDeps, ids: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((r) => {
    timer = setTimeout(r, AVATARS_BUDGET_MS);
  });
  // quatro por vez: a primeira carga da lista não dispara dezenas de consultas juntas no WhatsApp
  const queue = ids.slice(0, MAX_AVATARS);
  let expired = false;
  const worker = async () => {
    while (!expired) {
      const id = queue.shift();
      if (id === undefined) return;
      const data = await deps.getAvatar(id, "small").catch(() => null);
      if (!expired) out[id] = data;
    }
  };
  await Promise.race([Promise.all(Array.from({ length: 4 }, worker)), limit]);
  expired = true;
  clearTimeout(timer);
  return out;
}

/** Atende um pedido do ERP. Só os métodos desta lista; qualquer outro é recusado. */
export async function handleBridgeRequest(deps: ErpBridgeDeps, req: BridgeRequest): Promise<unknown> {
  const [a, b, c, d] = req.args;
  const withTyping = (conv: Conversation) => ({
    ...conv,
    typing: deps.typing(conv.id),
    // com a IA atendendo, ela ainda pode resolver sozinha
    draftRequest: conv.state === "precisa_humano" || conv.state === "humano" ? deps.draftRequest(conv.id) : null,
  });
  switch (req.method) {
    case "listConversations": {
      const filter = FILTERS.includes(a as ConversationFilter) ? (a as ConversationFilter) : "todas";
      return deps.listConversations(filter, str(b) || undefined).slice(0, 200).map(withTyping);
    }
    case "getConversation":
      {
        const conv = deps.getConversation(str(a));
        return conv ? withTyping(conv) : null;
      }
    case "getMessages":
      return deps.getMessages(str(a)).slice(-MAX_MESSAGES);
    case "getMedia": {
      const data = await deps.getMedia(str(a));
      return data && data.length <= MAX_MEDIA_CHARS ? data : null;
    }
    case "getMediaPart":
      return mediaPart(deps, str(a), Number(b));
    case "getAvatar":
      return deps.getAvatar(str(a), "full");
    case "getAvatars":
      return avatars(deps, Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []);
    case "markRead":
      await deps.markRead(str(a));
      return null;
    case "sendText": {
      const text = str(b).trim();
      if (!text) throw new Error("Mensagem vazia");
      return deps.sendText(str(a), text.slice(0, 4000), person(c), str(d) || undefined);
    }
    case "takeOver":
      return deps.takeOver(str(a), person(b));
    case "returnToAi":
      return deps.returnToAi(str(a));
    case "startDraft":
      return deps.startDraft(str(a), str(b), str(c));
    case "finishDraft":
      deps.finishDraft(str(a), str(b), str(c), str(d) || null);
      return null;
    case "uploadPart":
      return uploads.put(str(a), Number(b), Number(c), str(d));
    case "sendMedia": {
      const m = (b ?? {}) as Record<string, unknown>;
      const mime = str(m.mime) || "application/octet-stream";
      const base64 = uploads.take(str(m.uploadId)).toString("base64");
      if (m.voice === true) return deps.sendAudio(str(a), base64, mime, person(c));
      return deps.sendMedia(str(a), { fileName: str(m.fileName) || "arquivo", mime, base64, caption: str(m.caption).trim() || undefined }, person(c));
    }
    case "sendStoreLocation":
      return deps.sendStoreLocation(str(a), person(b));
    case "listStickers":
      return deps.stickers.list();
    case "getSticker": {
      const s = deps.stickers.get(str(a));
      return s && s.data.length <= PART_BYTES ? dataUrl(s) : null;
    }
    case "favoriteSticker":
      return deps.stickers.favoriteFromMessage(str(a));
    case "setStickerFavorite":
      return deps.stickers.setFavorite(str(a), b === true);
    case "sendSticker": {
      const s = deps.stickers.get(str(b));
      if (!s) throw new Error("Figurinha não encontrada.");
      return deps.sendSticker(str(a), s, person(c));
    }
    case "react":
      return deps.react(str(a), str(b).slice(0, 16));
    case "deleteMessage":
      return deps.deleteMessage(str(a));
    case "suggestReply":
      return deps.suggestReply(str(a));
    default:
      throw new Error(`Pedido não suportado: ${req.method}`);
  }
}

export class ErpBridge {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly deps: ErpBridgeDeps) {}

  start(delayMs = 5_000): void {
    this.stopped = false;
    this.schedule(delayMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  /** Uma consulta: atende o que chegou e devolve quanto esperar até a próxima. */
  async tick(): Promise<number> {
    let wait = RETRY_ERROR_MS;
    try {
      if (!this.deps.enabled()) {
        wait = RETRY_ERROR_MS;
      } else {
        const out = await this.deps.next(this.deps.version);
        if (!out) {
          wait = RETRY_OLD_ERP_MS;
        } else {
          // sem esperar as respostas: um arquivo grande não segura as outras telas
          const jobs = out.requests.map((r) => this.answer(r));
          if (!out.held) await Promise.all(jobs);
          wait = Math.min(Math.max(out.pollMs || 8_000, out.held ? 100 : 500), 60_000);
        }
      }
    } catch (e) {
      this.deps.log("warn", "falha ao buscar pedidos do Nive ERP", e);
    }
    this.schedule(wait);
    return wait;
  }

  private async answer(r: BridgeRequest): Promise<void> {
    let body: { ok: true; data: unknown } | { ok: false; error: string };
    try {
      body = { ok: true, data: await handleBridgeRequest(this.deps, r) };
    } catch (e) {
      body = { ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    }
    await this.deps.respond(r.id, body).catch((e) => this.deps.log("warn", "falha ao responder pedido do Nive ERP", e));
  }
}
