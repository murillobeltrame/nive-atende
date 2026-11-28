// Converte os eventos de webhook da Evolution em eventos simples para o motor.
import type { MessageKind, QuotedMessage } from "../../shared/types";
import { isGroupJid, isLidJid, jidToPhone } from "../engine/phone";

type Json = Record<string, unknown>;

export interface InboundMessage {
  type: "message";
  waMessageId: string;
  /** JID usado para responder (o mesmo que chegou). */
  remoteJid: string;
  /** Telefone em dígitos (resolvido mesmo quando o WhatsApp manda @lid). */
  phone: string;
  fromMe: boolean;
  pushName: string;
  kind: MessageKind;
  text: string | null;
  mimetype: string | null;
  fileName: string | null;
  durationSec: number | null;
  /** Coordenadas, quando é uma localização. */
  geo?: { lat: number; lng: number } | null;
  /** Mensagem citada. `fromMe` é descoberto no motor, pela mensagem guardada. */
  quoted?: Omit<QuotedMessage, "fromMe"> | null;
  /** Reação: em qual mensagem (texto vazio = tirou a reação). */
  reactionTo?: string | null;
  /** Mídia já embutida no webhook (quando "base64" está ligado na Evolution). */
  base64: string | null;
  timestamp: number;
  /** Mensagem de status, protocolo, reação vazia etc. — deve ser ignorada. */
  ignorable: boolean;
}

export interface ConnectionEvent {
  type: "connection";
  state: "open" | "connecting" | "close" | "unknown";
}

export interface QrEvent {
  type: "qr";
  qrBase64: string | null;
  pairingCode: string | null;
}

export interface AckEvent {
  type: "ack";
  waMessageId: string;
  status: string;
}

/** O cliente apagou uma mensagem "para todos". */
export interface RevokeEvent {
  type: "revoke";
  remoteJid: string;
  waMessageId: string;
}

/** Nome do perfil de um contato (o que ele definiu no WhatsApp). */
export interface ContactEvent {
  type: "contact";
  jid: string;
  name: string;
}

/** O contato está digitando/gravando (ou parou). */
export interface TypingEvent {
  type: "typing";
  jid: string;
  state: "composing" | "recording" | "available";
}

export type EvolutionEvent = InboundMessage | ConnectionEvent | QrEvent | AckEvent | RevokeEvent | ContactEvent | TypingEvent;

function asObj(v: unknown): Json {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
}

function normalizeEvent(name: unknown): string {
  return String(name ?? "").toLowerCase().replace(/_/g, ".");
}

/** Desembrulha mensagens efêmeras, de visualização única e editadas. */
function unwrap(message: Json): Json {
  let m = message;
  for (let i = 0; i < 4; i++) {
    const inner =
      asObj(m.ephemeralMessage).message ??
      asObj(m.viewOnceMessage).message ??
      asObj(m.viewOnceMessageV2).message ??
      asObj(m.viewOnceMessageV2Extension).message ??
      asObj(m.lottieStickerMessage).message ??
      asObj(m.documentWithCaptionMessage).message;
    if (!inner) break;
    m = asObj(inner);
  }
  return m;
}

/** Mensagem citada (vem no contextInfo de qualquer tipo de mensagem). */
function parseQuoted(message: Json): Omit<QuotedMessage, "fromMe"> | null {
  for (const v of Object.values(message)) {
    const ctx = asObj(asObj(v).contextInfo);
    if (!ctx.stanzaId || !ctx.quotedMessage) continue;
    const id = String(ctx.stanzaId);
    const inner = parseMessage({ key: { remoteJid: "x@s.whatsapp.net", id }, message: ctx.quotedMessage }, true);
    return { waMessageId: id, kind: inner?.kind ?? "unknown", text: inner?.text ? inner.text.slice(0, 300) : null };
  }
  return null;
}

/** Nome e telefone de um contato compartilhado. */
function contactText(c: Json): string {
  const waid = /waid=(\d{8,15})/.exec(String(c.vcard ?? ""))?.[1];
  const name = c.displayName ? String(c.displayName) : "Contato";
  return waid ? `${name} · +${waid}` : name;
}

/** Lê uma mensagem no formato do WhatsApp (o mesmo do Baileys e dos webhooks da Evolution). */
export function parseMessage(data: Json, nested = false): InboundMessage | null {
  const key = asObj(data.key);
  const remoteJid = String(key.remoteJid ?? "");
  const waMessageId = String(key.id ?? "");
  if (!remoteJid || !waMessageId) return null;

  // Em contas com "LID", o telefone real vem em remoteJidAlt / senderPn.
  let phoneJid: string | null = remoteJid;
  if (isLidJid(remoteJid)) {
    const alt = key.remoteJidAlt ?? key.senderPn ?? data.senderPn;
    phoneJid = alt && !isLidJid(String(alt)) ? String(alt) : null;
  }

  const message = unwrap(asObj(data.message));
  const messageType = String(data.messageType ?? "");
  let kind: MessageKind = "unknown";
  let text: string | null = null;
  let mimetype: string | null = null;
  let fileName: string | null = null;
  let geo: { lat: number; lng: number } | null = null;
  let durationSec: number | null = null;
  let ignorable = false;
  let reactionTo: string | null = null;

  if (typeof message.conversation === "string") {
    kind = "text";
    text = message.conversation;
  } else if (message.extendedTextMessage) {
    kind = "text";
    text = String(asObj(message.extendedTextMessage).text ?? "");
  } else if (message.audioMessage) {
    const a = asObj(message.audioMessage);
    kind = "audio";
    mimetype = String(a.mimetype ?? "audio/ogg; codecs=opus");
    durationSec = a.seconds == null ? null : Number(a.seconds);
  } else if (message.imageMessage) {
    const im = asObj(message.imageMessage);
    kind = "image";
    mimetype = String(im.mimetype ?? "image/jpeg");
    text = im.caption ? String(im.caption) : null;
  } else if (message.videoMessage || message.ptvMessage) {
    const v = asObj(message.videoMessage ?? message.ptvMessage);
    kind = "video";
    mimetype = String(v.mimetype ?? "video/mp4");
    text = v.caption ? String(v.caption) : null;
  } else if (message.documentMessage) {
    const d = asObj(message.documentMessage);
    kind = "document";
    mimetype = String(d.mimetype ?? "application/octet-stream");
    fileName = d.fileName ? String(d.fileName) : d.title ? String(d.title) : null;
    text = d.caption ? String(d.caption) : null;
  } else if (message.stickerMessage) {
    kind = "sticker";
    mimetype = String(asObj(message.stickerMessage).mimetype ?? "image/webp");
  } else if (message.locationMessage || message.liveLocationMessage) {
    const l = asObj(message.locationMessage ?? message.liveLocationMessage);
    kind = "location";
    text = [l.name, l.address].filter(Boolean).join(" · ") || `${l.degreesLatitude}, ${l.degreesLongitude}`;
    const lat = Number(l.degreesLatitude);
    const lng = Number(l.degreesLongitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) geo = { lat, lng };
  } else if (message.contactMessage || message.contactsArrayMessage) {
    kind = "contact";
    const many = asObj(message.contactsArrayMessage).contacts;
    text = Array.isArray(many) && many.length ? many.slice(0, 10).map((c) => contactText(asObj(c))).join("\n") : contactText(asObj(message.contactMessage));
  } else if (message.reactionMessage) {
    kind = "reaction";
    text = String(asObj(message.reactionMessage).text ?? "");
    ignorable = !text;
    const target = asObj(asObj(message.reactionMessage).key).id;
    reactionTo = target ? String(target) : null;
  } else if (message.protocolMessage || message.senderKeyDistributionMessage || messageType === "protocolMessage") {
    ignorable = true;
  } else if (messageType === "conversation" && typeof data.body === "string") {
    kind = "text";
    text = data.body;
  }

  const base64 = typeof message.base64 === "string" ? message.base64 : typeof data.base64 === "string" ? data.base64 : null;
  const tsRaw = data.messageTimestamp as unknown;
  // o Baileys pode mandar o horário como "Long" (protobuf)
  const rawTs =
    tsRaw && typeof tsRaw === "object"
      ? Number((tsRaw as { toNumber?: () => number; low?: number }).toNumber?.() ?? (tsRaw as { low?: number }).low ?? 0)
      : Number(tsRaw ?? 0);
  const timestamp = rawTs > 1e12 ? rawTs : rawTs > 0 ? rawTs * 1000 : Date.now();

  return {
    type: "message",
    waMessageId,
    remoteJid,
    phone: phoneJid ? jidToPhone(phoneJid) : "",
    fromMe: key.fromMe === true,
    pushName: String(data.pushName ?? ""),
    kind,
    text,
    mimetype,
    fileName,
    durationSec,
    geo,
    quoted: nested ? null : parseQuoted(message),
    reactionTo,
    base64,
    timestamp,
    ignorable: ignorable || isGroupJid(remoteJid) || remoteJid === "status@broadcast",
  };
}

/** Mensagem de protocolo "apagar para todos" (REVOKE): devolve qual mensagem foi apagada. */
export function parseRevoke(data: Json): RevokeEvent | null {
  const key = asObj(data.key);
  const remoteJid = String(key.remoteJid ?? "");
  const pm = asObj(unwrap(asObj(data.message)).protocolMessage);
  if (!remoteJid || !Object.keys(pm).length) return null;
  const t = pm.type;
  if (!(t === 0 || t === "REVOKE" || t === "0")) return null;
  const id = String(asObj(pm.key).id ?? "");
  return id ? { type: "revoke", remoteJid, waMessageId: id } : null;
}

export function parseWebhook(body: unknown): EvolutionEvent[] {
  const root = asObj(body);
  const event = normalizeEvent(root.event);
  const data = root.data;
  const out: EvolutionEvent[] = [];

  if (event === "messages.upsert" || event === "send.message") {
    const list = Array.isArray(data) ? data : Array.isArray(asObj(data).messages) ? (asObj(data).messages as unknown[]) : [data];
    for (const item of list) {
      const r = parseRevoke(asObj(item));
      if (r) {
        out.push(r);
        continue;
      }
      const m = parseMessage(asObj(item));
      if (m) out.push(m);
    }
  } else if (event === "connection.update") {
    const st = String(asObj(data).state ?? "unknown");
    out.push({ type: "connection", state: st === "open" || st === "connecting" || st === "close" ? st : "unknown" });
  } else if (event === "qrcode.updated") {
    const qr = asObj(asObj(data).qrcode);
    out.push({
      type: "qr",
      qrBase64: (qr.base64 ?? asObj(data).base64 ?? null) as string | null,
      pairingCode: (qr.pairingCode ?? null) as string | null,
    });
  } else if (event === "messages.delete") {
    const o = asObj(data);
    const key = asObj(o.key ?? o);
    const id = String(key.id ?? o.id ?? "");
    const remoteJid = String(key.remoteJid ?? o.remoteJid ?? "");
    if (id && remoteJid) out.push({ type: "revoke", remoteJid, waMessageId: id });
  } else if (event === "presence.update") {
    const o = asObj(data);
    const jid = String(o.id ?? "");
    if (jid && !isGroupJid(jid)) {
      const states = Object.values(asObj(o.presences)).map((x) => String(asObj(x).lastKnownPresence ?? ""));
      const state = states.includes("composing") ? "composing" : states.includes("recording") ? "recording" : "available";
      out.push({ type: "typing", jid, state });
    }
  } else if (event === "messages.update") {
    const list = Array.isArray(data) ? data : [data];
    for (const item of list) {
      const o = asObj(item);
      const id = String(o.keyId ?? asObj(o.key).id ?? "");
      if (id) out.push({ type: "ack", waMessageId: id, status: String(o.status ?? "") });
    }
  }
  return out;
}
