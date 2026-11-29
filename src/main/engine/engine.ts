// Motor de atendimento: recebe eventos do WhatsApp, decide quando a IA responde e grava quem respondeu.
import { EventEmitter } from "node:events";
import { prettyName, toWhatsApp } from "../ai/format";
import { classifyTopic } from "../ai/topic";
import { checkBeforeSending } from "../ai/triage";
import { matchRules, rulesInstruction } from "../ai/rules";
import { redoInstruction, reviewReply, type ReviewVerdict } from "../ai/review";
import { safeRewrite } from "../ai/rewrite";
import { EMOJI_GAP, hasEmoji, limitEmojis } from "../ai/emojis";
import { friendlySeller } from "../ai/friendly-seller";
import { buildStoreProfile, describeStore } from "../ai/store-profile";
import { addLessons, cleanExample, findLessons, listLessons, removeLesson, type TeamExample } from "../ai/lessons";
import { activeRules, RULE_REASON } from "../../shared/rules";
import { openRules, saveOpenRules } from "./open-rules";
import { addDraftRequestItem, clearDraftRequest, removeDraftRequestItem } from "./draft-request";
import { messageText } from "../ai/openai";
import {
  asksQuantity,
  bestMentioned,
  describeSales,
  greetingInstruction,
  NEW_VISIT_GAP_MS,
  newVisitInstruction,
  onlyOneAvailable,
  salesOfTalkedProducts,
  splitVisit,
  type Visit,
} from "./visit";
import { catalogIndex, coreWords, matchNicknames, trustedNicknames, wordsMatch } from "../ai/nicknames";
import { looksLikeNickname, namesProduct, searchNicknameOnWeb, type WebProduct } from "../ai/nickname-search";
import { activeModel, modelFor, transcribeModelFor, WEB_SEARCH_USD, webSearchProvider } from "../../shared/ai-catalog";
import { normalizeName } from "../nive/client";

/** Palavras comuns em nomes de produto que não identificam um item. */
const GENERIC_WORDS = new Set(["perfume", "fem", "feminino", "masculino", "masc", "unissex", "com", "para", "edp", "edt", "parfum", "arabe", "kit", "tam", "cor", "unico"]);
import type { AppSettings, ChatMessage, Conversation, DailySummary, QuotedMessage, Reservation, ReservationCustomerStatus, StoreRule, StoreMind, StoreProfile, SystemEventType } from "../../shared/types";
import type { Store } from "../store/db";
import type { NiveApi, NiveProduct, NiveSale } from "../nive/client";
import type { WhatsAppGateway } from "../evolution/client";
import type { InboundMessage } from "../evolution/parse";
import { AiError, estimateChatCost, estimateTranscriptionCost, type AiMessage, type AiProvider } from "../ai/openai";
import { buildSystemPrompt } from "../ai/prompt";
import { CatalogSummary } from "../ai/catalog";
import { addNickname, listNicknames, removeNickname } from "../ai/nicknames";
import type { ProductNickname } from "../../shared/types";
import { newRunState, runTool, toolsFor, type ToolRunState } from "../ai/tools";
import type { Transcoder } from "../audio/transcode";
import { CPF_SESSION_TTL_MS, IdentityService } from "./identity";
import { extractCustomerMoneyValues, extractMoneyValues, formatBRL, guardText } from "./guard";
import {
  accepts,
  acceptsCancel,
  asksAboutOtherPerson,
  asksForMore,
  asksToCancel,
  chasesTeam,
  claimsReservation,
  customerDroppedIt,
  isQuestion,
  isTeamOnly,
  mustReply,
  promisesAction,
  promisesTeam,
  splitSentences,
  wantsStockNotice,
} from "./team";
import { localDay } from "../store/db";
import { callerNational, digitsOnly, registeredToJid, samePhone } from "./phone";

export interface EngineDeps {
  store: Store;
  settings: () => AppSettings;
  nive: NiveApi;
  ai: AiProvider;
  wa: WhatsAppGateway;
  transcode: Transcoder;
  /** Motivo pelo qual o atendimento automático está parado (ou null quando pode responder). */
  blockedReason: () => string | null;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  /** Tempo de espera para confirmar que uma mensagem "fromMe" desconhecida veio do celular. */
  echoGraceMs?: number;
  /** Teto da espera para juntar mensagens seguidas do cliente. */
  maxBatchWaitMs?: number;
  /** Registro de erros do atendimento em arquivo (nunca com o texto das mensagens). */
  log?: (level: "info" | "warn" | "error", msg: string, extra?: unknown) => void;
  /** Baixa a foto do produto para enviar e mostrar na conversa do app. */
  fetchImage?: (url: string) => Promise<{ data: Buffer; mime: string } | null>;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Download padrão de imagem (com tempo e tamanho máximos). */
export async function defaultFetchImage(url: string): Promise<{ data: Buffer; mime: string } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!mime.startsWith("image/")) return null;
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_IMAGE_BYTES) return null;
    const data = Buffer.from(await res.arrayBuffer());
    return data.length && data.length <= MAX_IMAGE_BYTES ? { data, mime } : null;
  } catch {
    return null;
  }
}

/** "Avise-me quando chegar". */
export interface WaitEntry {
  conversationId: string;
  productId: string;
  description: string;
  at: number;
  status: "waiting" | "notified" | "expired";
}


export interface NotifyEvent {
  kind: "needs_human" | "message" | "reservation_pending" | "reservation_created" | "blocked";
  title: string;
  body: string;
  conversationId: string | null;
}

export interface EngineEvents {
  message: [ChatMessage];
  conversation: [Conversation];
  reservation: [Reservation];
  notify: [NotifyEvent];
  aiError: [AiError];
  /** Uma resposta da IA deu certo (limpa o aviso de respostas falhando). */
  aiOk: [];
  activity: [{ conversationId: string; label: string | null }];
  /** O cliente está digitando/gravando áudio (null = parou). */
  typing: [{ conversationId: string; state: "composing" | "recording" | null }];
  conversationDeleted: [string];
  usage: [];
}

const MAX_TOOL_ROUNDS = 7;
/** Rodapé das mensagens automáticas: o cliente sabe como parar de recebê-las. */
const OPT_OUT_HINT = "\n\n_Não quer mais receber esses avisos? É só responder *PARAR*._";
/** Resposta curta que desliga as mensagens automáticas na hora (sem passar pela IA). */
const OPT_OUT_RE = /^(parar|pare|para|sair|stop|cancelar avisos|parar avisos|parar lembretes|nao quero mais (receber )?(mensagens|mensagem|avisos|lembretes))$/;
/** Resposta curta que religa as mensagens automáticas. */
const OPT_IN_RE = /^(voltar|voltar avisos|reativar|reativar avisos|quero receber (os )?(avisos|lembretes|mensagens))$/;
/** Cliente desistiu do que pediu para separar (texto já normalizado). */
const GAVE_UP_RE = /\b(cancela|cancelar|cancele|cancelou|cancelei|desisti|desisto|nao quero mais|nao vou (mais )?(buscar|pegar|querer|passar)|pode tirar|tira (a|as|o|os|minha|minhas) reserva|pode liberar|libera (a|as) reserva)/;
/** Cliente pedindo crediário / fiado / marcar na conta: a equipe sempre decide. */
const STORE_CREDIT_RE = /credi[aá]rio|\bfiado\b|\bcarn[eê]\b|caderneta|marca(r)?\s+(na|no)\s+(minha\s+|meu\s+)?(conta|ficha|nome|caderno)|\bpendura(r)?\b/i;
/** Vai no lugar de uma resposta que insiste em confirmar uma reserva que não existe. */
export const SAFE_RESERVATION_REPLY = "Ainda não consegui confirmar a reserva por aqui. Vou pedir para a equipe ver isso e te responder, tá?";
/** A IA disse ao cliente que a equipe ia ver, mas não chamou ninguém. */
export const PROMISED_TEAM_REASON = "a IA disse ao cliente que a equipe vai ver";
/** A conferência reprovou a resposta duas vezes por um erro grave: nada é enviado. */
export const REVIEW_BLOCKED_REASON = "a resposta da IA não fazia sentido";
/** O perfil da loja é refeito depois disso, ou quando a Personalidade, as regras ou os tipos de produto mudam. */
const PROFILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Mudança só nos tipos de produto (o estoque muda todo dia) e nova tentativa depois de uma falha. */
const PROFILE_KINDS_MS = 24 * 60 * 60 * 1000;
const PROFILE_RETRY_MS = 60 * 60 * 1000;
/** Aprender com a equipe: uma vez por dia, com pelo menos dois atendimentos novos. */
const LESSONS_EVERY_MS = 24 * 60 * 60 * 1000;
const LESSONS_MIN = 2;
/** A conferência das regras falhou e há regra que chama a equipe. */
const RULES_UNCHECKED_REASON = "não foi possível conferir as regras da loja";
/** Pendência de triagem sem ninguém da equipe mexer por mais que isso: o cliente voltou com outro assunto. */
const TRIAGE_STALE_MS = 12 * 60 * 60 * 1000;

/** Orientação da IA numa conversa já encaminhada para a equipe. */
export function triageInstruction(reason: string): string {
  return [
    `Esta conversa já foi encaminhada para a equipe da loja (motivo: ${reason}) e ninguém da equipe respondeu ainda. Você continua no atendimento enquanto isso. Analise a nova mensagem do cliente:`,
    "- Se for algo que você resolve (produto, preço, estoque, total, reserva, horário, informação da loja), responda normalmente.",
    "- Se com a nova mensagem você conseguir resolver o próprio assunto encaminhado (o cliente explicou melhor, mudou de ideia, era uma dúvida que você responde), resolva e use resolvido_sem_equipe.",
    "- Se for o mesmo assunto que precisa da equipe (cliente insistindo, perguntando se já viram), responda numa frase curta e variada que a equipe já está vendo e responde em breve. Não chame transferir_para_humano de novo para o mesmo assunto.",
    "- Se for um assunto novo que também precisa da equipe, use transferir_para_humano com o novo motivo.",
  ].join("\n");
}
/** Teto de espera enquanto o contato continua digitando. */
const MAX_TYPING_WAIT_MS = 90_000;
/** Limite de texto do histórico enviado à IA (mantém o custo previsível). */
const HISTORY_CHAR_BUDGET = 16000;
/** Até quando uma conversa antiga ainda interessa para conferir as vendas no ERP. */
const SALES_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
/** A consulta de vendas vale por pouco tempo: a venda pode ser finalizada no meio da conversa. */
const SALES_TTL_MS = 2 * 60 * 1000;
const OUT_OF_HOURS_NOTICE_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** Mensagem do cliente que chegou até 10 min depois de enviada conta como "na hora" (entra na ordem de chegada). */
const LIVE_WINDOW_MS = 10 * 60_000;
/** Esperas entre as novas tentativas depois de uma falha passageira da IA (a última se repete). */
const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
/** Tempo máximo de um atendimento; passou disso, considera travado, libera a conversa e tenta de novo. */
const PROCESS_TIMEOUT_MS = 5 * 60_000;

/** Ao devolver para a IA, ela só analisa o que o cliente mandou sem resposta até este tempo atrás. */
const RETURN_REVIEW_MS = 24 * 60 * 60 * 1000;

/**
 * Um atendimento em andamento. "abandoned" = estourou o tempo máximo; "taken" = alguém da loja assumiu
 * (mesmo que já tenha devolvido: o rascunho foi escrito antes disso). Nos dois casos, o resultado é descartado.
 */
interface Run {
  abandoned: boolean;
  taken: boolean;
  /** Mensagens que chegaram no meio e não terão outra resposta: ainda precisam passar pelas regras da loja. */
  late?: ChatMessage[];
}

function stopped(run: Run): boolean {
  return run.abandoned || run.taken;
}

/** Registro de quando a IA conclui que não precisa responder. */
export const NO_REPLY_LABEL = "Não precisava responder";

/** O que aconteceu com uma mensagem automática depois da triagem. */
type AutoSend = "sent" | "held" | "skipped" | "unavailable";

function isTransient(e: unknown): e is AiError {
  return e instanceof AiError && (e.kind === "unavailable" || e.kind === "rate_limit");
}

function customerNote(r: Reservation): string {
  switch (r.customerStatus) {
    case "new":
      return " (cliente novo: será cadastrado ao aprovar)";
    case "confirm":
      return " (há cadastros com nome parecido: confirme quem é ao aprovar)";
    case "found_by_name":
      return " (cliente encontrado no cadastro)";
    case "identified":
      return " (cliente identificado)";
    case "ambiguous":
      return " (há mais de um cliente com esse nome: o rascunho sai sem cliente vinculado)";
    default:
      return "";
  }
}

function preview(m: { kind: string; text: string | null; transcript?: string | null }): string {
  if (m.kind === "audio") return m.transcript ? `Áudio: ${m.transcript}` : "Áudio";
  if (m.kind === "image") return m.text ? `Foto: ${m.text}` : "Foto";
  if (m.kind === "video") return "Vídeo";
  if (m.kind === "document") return "Documento";
  if (m.kind === "sticker") return "Figurinha";
  if (m.kind === "location") return "Localização";
  if (m.kind === "contact") return "Contato";
  return (m.text ?? "").slice(0, 140);
}

function hhmmToMinutes(v: string): number {
  const [h, m] = v.split(":").map((x) => Number(x));
  return (h ?? 0) * 60 + (m ?? 0);
}

const TOOL_NAMES_RE = /\s*\(?\b(buscar_produto|pesquisar_apelido|ver_promocoes|ver_catalogo|calcular_total|aprender_apelido|mostrar_foto_produto|reservar_produto|identificar_cliente|confirmar_data_nascimento|consultar_contas|avisar_quando_chegar|anotar_preferencia|transferir_para_humano|resolvido_sem_equipe|ver_formas_pagamento|cancelar_reserva|enviar_localizacao|mensagens_automaticas)\b(\([^)]*\))?\)?\.?/g;

/** Texto final da IA para o WhatsApp, sem nome de ferramenta que ela às vezes escreve na resposta. */
export function cleanReply(text: string): string {
  return toWhatsApp(text.replace(TOOL_NAMES_RE, "").replace(/[ \t]+\n/g, "\n"));
}

export function isWithinBusinessHours(s: AppSettings, ts: number): boolean {
  const bh = s.attendance.businessHours;
  if (!bh.enabled) return true;
  const d = new Date(ts);
  if (!bh.days.includes(d.getDay())) return false;
  const minutes = d.getHours() * 60 + d.getMinutes();
  return minutes >= hhmmToMinutes(bh.start) && minutes < hhmmToMinutes(bh.end);
}

export class Engine extends EventEmitter<EngineEvents> {
  readonly identity: IdentityService;
  /** Resumo do que a loja vende (com estoque), para a IA não oferecer o que a loja não tem. */
  readonly catalog: CatalogSummary;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly timers = new Map<string, { timer: unknown; firstAt: number }>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly rerun = new Set<string>();
  /** Conversas em que o lojista pediu "Responder com a IA" agora. */
  private readonly forcedReply = new Set<string>();
  /** Nova tentativa agendada depois de falha passageira da IA (timer null = tentativa em andamento). */
  private readonly retries = new Map<string, { timer: unknown; count: number }>();
  /** Até quando o contato aparece "digitando…"/"gravando áudio…" (WhatsApp embutido). */
  private readonly typingUntil = new Map<string, number>();
  /** Quantas vezes a resposta foi refeita porque chegou mensagem nova enquanto a IA pensava. */
  private readonly regenerations = new Map<string, number>();
  /** IDs de mensagens que o app está enviando agora (para não confundir com resposta do celular). */
  private readonly inFlight = new Set<string>();
  private inFlightCount = 0;
  /** Atendimento em andamento em cada conversa (para cancelar quando alguém assume). */
  private readonly runs = new Map<string, Run>();
  /** Muda toda vez que a conversa é assumida ou devolvida: o que foi decidido antes não vale mais. */
  private readonly epochs = new Map<string, number>();
  /** Quando a conversa foi devolvida com mensagem sem resposta (conta a partir daí, não da chegada). */
  private readonly returnedAt = new Map<string, number>();
  /** Mensagens que saíram deste número e ainda não se sabe se são do app ou do celular. */
  private readonly unknownFromMe = new Map<string, Set<string>>();

  constructor(private readonly deps: EngineDeps) {
    super();
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    this.catalog = new CatalogSummary(deps.store, deps.nive, this.now);
    this.identity = new IdentityService({
      store: deps.store,
      nive: deps.nive,
      now: this.now,
      sendSummaryToRegisteredPhone: (c) => this.sendSummaryToRegisteredPhone(c),
      onBlocked: (conversationId) => {
        this.addSystemEvent(conversationId, "identification_blocked", "Consulta de contas bloqueada por tentativas erradas de identificação");
      },
    });
  }

  private get s(): AppSettings {
    return this.deps.settings();
  }

  // ======================================================================== relógio
  private savedClockOffset: number | null = null;

  /**
   * Quanto o relógio deste computador está adiantado (+) ou atrasado (−). O WhatsApp manda o horário
   * certo; as mensagens da IA usam o relógio do computador. Sem converter, um PC alguns minutos fora
   * do horário grava a resposta da IA antes da pergunta do cliente: a conversa aparece fora de ordem
   * e a IA perde a própria resposta do histórico (e cumprimenta de novo).
   */
  private clockOffset(): number {
    const store = this.deps.store;
    const measured = this.deps.nive.clockOffsetMs?.();
    if (this.savedClockOffset === null) this.savedClockOffset = store.getKv<number>("clock:offset") ?? 0;
    if (typeof measured === "number" && Number.isFinite(measured)) {
      if (Math.abs(measured - this.savedClockOffset) > 1000) store.setKv("clock:offset", measured);
      this.savedClockOffset = measured;
    }
    return this.savedClockOffset;
  }

  /** Horário do WhatsApp → relógio deste computador (nunca no futuro). */
  private waToLocal(waTs: number): number {
    return Math.min(this.now(), waTs + this.clockOffset());
  }

  /** Horário para gravar uma mensagem sem passar na frente das que já estão na conversa. */
  private stamp(conversationId: string, at = this.now()): number {
    const last = this.deps.store.lastMessageTime(conversationId);
    return last !== null && at <= last ? last + 1 : at;
  }

  // ======================================================================== entrada
  async handleInbound(m: InboundMessage): Promise<void> {
    if (m.reactionTo) this.applyReaction(m);
    if (m.ignorable) return;
    if (m.fromMe) return this.handleFromMe(m);

    const store = this.deps.store;
    if (store.getMessageByWaId(m.waMessageId)) return; // duplicado
    const conv = store.ensureConversation(m.remoteJid, m.phone, m.pushName);
    const ignored = this.s.attendance.ignoredNumbers.some((n) => samePhone(n, m.phone) || (digitsOnly(n).length >= 8 && digitsOnly(n) === m.phone));

    // horário no relógio deste computador; mensagem que chega na hora nunca fica antes das que já estão na conversa
    const at = this.waToLocal(m.timestamp);
    const createdAt = this.now() - at < LIVE_WINDOW_MS ? this.stamp(conv.id, at) : at;
    const msg = store.insertMessage({
      conversationId: conv.id,
      waMessageId: m.waMessageId,
      origin: "consumidor",
      kind: m.kind,
      text: m.text,
      mediaMime: m.mimetype,
      hasMedia: ["audio", "image", "video", "document", "sticker"].includes(m.kind),
      fileName: m.fileName,
      durationSec: m.durationSec,
      geo: m.geo ?? null,
      quoted: this.resolveQuoted(m),
      createdAt,
      status: "received",
      processed: ignored,
    });
    if (m.base64 && msg.hasMedia) {
      store.saveMedia(msg.id, m.mimetype ?? "application/octet-stream", Buffer.from(m.base64, "base64"));
    }
    const updated = store.updateConversation(conv.id, {
      lastMessageAt: Math.max(conv.lastMessageAt ?? 0, createdAt),
      lastPreview: preview(msg),
      lastOrigin: "consumidor",
      unread: conv.unread + 1,
      ...(ignored ? { state: "ignorado" as const } : {}),
      ...(m.pushName && !conv.customerName ? { displayName: m.pushName } : {}),
    });
    this.emit("message", msg);
    this.emit("conversation", updated);

    const s = this.s;
    if (s.app.notify === "todas" && !ignored) {
      this.emit("notify", { kind: "message", title: updated.customerName ?? updated.displayName, body: preview(msg), conversationId: conv.id });
    }
    if (ignored) return;

    // "PARAR" / "VOLTAR": liga e desliga as mensagens automáticas na hora
    const short = msg.kind === "text" ? normalizeName(m.text ?? "") : "";
    const optOut = OPT_OUT_RE.test(short);
    if (optOut || (OPT_IN_RE.test(short) && this.autoMessagesOff(conv.id))) {
      store.markProcessed([msg.id]);
      this.setAutoMessages(conv.id, !optOut, "cliente");
      if (s.attendance.autoEnabled && !this.isHeld(conv.id) && !this.deps.blockedReason()) {
        await this.sendAiText(
          conv.id,
          optOut
            ? "Pronto, não te mando mais lembretes nem avisos automáticos. Se precisar de algo, é só chamar por aqui.\n\n_Mudou de ideia? Responda *VOLTAR*._"
            : "Pronto, voltei a te mandar os lembretes e avisos.",
          { countsAsAiReply: false },
        ).catch(() => undefined);
      }
      store.addAiAction(conv.id, { at: this.now(), label: optOut ? "Cliente pediu para não receber mensagens automáticas" : "Cliente reativou as mensagens automáticas", kind: "info" });
      return;
    }

    // humano em atendimento: só avisa (a pausa do antigo limite diário de respostas não vale mais)
    const oldLimitPause = updated.handoffReason?.startsWith("limite diário de respostas") ?? false;
    if (!oldLimitPause && this.isHeld(conv.id)) {
      store.markProcessed([msg.id]);
      if (s.app.notify === "humano" && updated.state !== "ia") {
        this.emit("notify", { kind: "message", title: updated.customerName ?? updated.displayName, body: preview(msg), conversationId: conv.id });
      }
      return;
    }
    this.schedule(conv.id);
  }

  /** Mostra a reação na mensagem que a recebeu (texto vazio = tirou). */
  private applyReaction(m: InboundMessage): void {
    const target = this.deps.store.getMessageByWaId(m.reactionTo!);
    if (!target || target.conversationId !== m.remoteJid) return;
    this.emit("message", this.deps.store.setReaction(target.id, m.fromMe ? "store" : "customer", m.text ?? ""));
  }

  /** Descobre de quem é a mensagem citada. */
  private resolveQuoted(m: InboundMessage): QuotedMessage | null {
    if (!m.quoted) return null;
    const original = this.deps.store.getMessageByWaId(m.quoted.waMessageId);
    return { ...m.quoted, fromMe: original ? original.origin !== "consumidor" : false };
  }

  private handleFromMe(m: InboundMessage): void {
    const store = this.deps.store;
    if (store.getMessageByWaId(m.waMessageId)) return; // enviada pelo app
    if (this.inFlight.has(m.waMessageId)) return;
    // Pode ser o eco de um envio do app que ainda não recebeu a resposta HTTP: espera um pouco.
    const grace = this.inFlightCount > 0 ? (this.deps.echoGraceMs ?? 4000) : Math.min(this.deps.echoGraceMs ?? 4000, 1500);
    // enquanto não se sabe de quem é, a IA não envia nada nesta conversa
    const unknown = this.unknownFromMe.get(m.remoteJid) ?? new Set<string>();
    this.unknownFromMe.set(m.remoteJid, unknown.add(m.waMessageId));
    this.setTimer(() => {
      unknown.delete(m.waMessageId);
      if (!unknown.size && this.unknownFromMe.get(m.remoteJid) === unknown) this.unknownFromMe.delete(m.remoteJid);
      if (store.getMessageByWaId(m.waMessageId) || this.inFlight.has(m.waMessageId)) return;
      this.recordPhoneReply(m);
    }, grace);
  }

  /** Espera descobrir se a mensagem que acabou de sair é do celular da loja (poucos segundos). */
  private async settleFromMe(conversationId: string): Promise<void> {
    const pending = () =>
      [...(this.unknownFromMe.get(conversationId) ?? [])].some((id) => !this.inFlight.has(id) && !this.deps.store.getMessageByWaId(id));
    while (pending()) await new Promise<void>((resolve) => this.setTimer(resolve, 200));
  }

  /** Resposta enviada pela loja fora do app (celular / WhatsApp Web): marca como humana e pausa a IA. */
  private recordPhoneReply(m: InboundMessage): void {
    const store = this.deps.store;
    const conv = store.ensureConversation(m.remoteJid, m.phone, "");
    const msg = store.insertMessage({
      conversationId: conv.id,
      waMessageId: m.waMessageId,
      origin: "humano_celular",
      kind: m.kind,
      text: m.text,
      mediaMime: m.mimetype,
      hasMedia: ["audio", "image", "video", "document", "sticker"].includes(m.kind),
      fileName: m.fileName,
      durationSec: m.durationSec,
      geo: m.geo ?? null,
      quoted: this.resolveQuoted(m),
      createdAt: this.waToLocal(m.timestamp),
      status: "sent",
    });
    if (m.base64 && msg.hasMedia) store.saveMedia(msg.id, m.mimetype ?? "application/octet-stream", Buffer.from(m.base64, "base64"));
    this.emit("message", msg);
    const changed = this.hold(conv.id);
    const updated = store.updateConversation(conv.id, {
      lastMessageAt: Math.max(conv.lastMessageAt ?? 0, msg.createdAt),
      lastPreview: preview(msg),
      lastOrigin: "humano_celular",
      humanRepliesCount: conv.humanRepliesCount + 1,
    });
    store.addUsage(this.now(), { humanReplies: 1 });
    if (changed) this.addSystemEvent(conv.id, "paused_by_phone", "Respondido pelo celular · IA pausada até você devolver a conversa");
    this.emit("conversation", store.getConversation(updated.id)!);
    this.emit("usage");
  }

  handleAck(waMessageId: string, status: string): void {
    const m = this.deps.store.getMessageByWaId(waMessageId);
    if (!m) return;
    if (/ERROR|FAILED/i.test(status) && m.status !== "failed") {
      this.emit("message", this.deps.store.updateMessage(m.id, { status: "failed" }));
      return;
    }
    if (m.origin === "consumidor") return;
    const ack = /READ|PLAYED/i.test(status) ? "read" : /DELIVERY/i.test(status) ? "delivered" : null;
    // "entregue" pode chegar depois de "lida": nunca volta atrás
    if (ack && m.ack !== "read" && m.ack !== ack) this.emit("message", this.deps.store.setAck(m.id, ack));
  }

  // ======================================================================== fila por conversa
  private schedule(conversationId: string): void {
    const s = this.s;
    const minMs = s.attendance.replyDelayMinSec * 1000;
    const maxMs = Math.max(minMs, s.attendance.replyDelayMaxSec * 1000);
    const delay = Math.round(minMs + this.random() * (maxMs - minMs));
    const existing = this.timers.get(conversationId);
    const firstAt = existing?.firstAt ?? this.now();
    if (existing) this.clearTimer(existing.timer);
    const cap = this.deps.maxBatchWaitMs ?? 25_000;
    const wait = Math.max(0, Math.min(delay, firstAt + cap - this.now()));
    this.arm(conversationId, wait, firstAt);
  }

  /** Dispara o atendimento depois de "wait" ms, adiando enquanto o contato estiver digitando. */
  private arm(conversationId: string, wait: number, firstAt: number): void {
    const timer = this.setTimer(() => {
      const typingUntil = this.typingUntil.get(conversationId) ?? 0;
      if (typingUntil > this.now() && this.now() - firstAt < MAX_TYPING_WAIT_MS) {
        // ainda digitando: confere de novo daqui a pouco
        this.arm(conversationId, Math.min(2000, typingUntil - this.now()), firstAt);
        return;
      }
      this.timers.delete(conversationId);
      void this.process(conversationId);
    }, wait);
    this.timers.set(conversationId, { timer, firstAt });
  }

  /** O contato começou/parou de digitar ou gravar áudio. */
  handleTyping(conversationId: string, state: "composing" | "recording" | "available"): void {
    this.emit("typing", { conversationId, state: state === "available" ? null : state });
    if (state === "available") {
      if (!this.typingUntil.delete(conversationId)) return;
      // parou de digitar: se havia resposta esperando, responde logo (pequena folga para a mensagem chegar)
      const t = this.timers.get(conversationId);
      if (t) {
        this.clearTimer(t.timer);
        this.arm(conversationId, 1500, t.firstAt);
      }
      return;
    }
    this.typingUntil.set(conversationId, this.now() + (state === "recording" ? 30_000 : 12_000));
  }

  private cancelSchedule(conversationId: string): void {
    const t = this.timers.get(conversationId);
    if (t) this.clearTimer(t.timer);
    this.timers.delete(conversationId);
    const r = this.retries.get(conversationId);
    if (r?.timer != null) this.clearTimer(r.timer);
    this.retries.delete(conversationId);
  }

  private log(level: "info" | "warn" | "error", msg: string, extra?: unknown): void {
    this.deps.log?.(level, msg, extra);
  }

  /**
   * A IA falhou por um motivo passageiro (limite de uso, fora do ar, sem conexão): as mensagens ficam
   * aguardando e o atendimento tenta de novo sozinho, com esperas cada vez maiores. Se demorar mais que
   * a janela de mensagens antigas, a conversa passa para humano em vez de responder atrasado.
   */
  private scheduleRetry(conversationId: string): number {
    const prev = this.retries.get(conversationId);
    if (prev?.timer != null) this.clearTimer(prev.timer);
    const count = (prev?.count ?? 0) + 1;
    const wait = RETRY_DELAYS_MS[Math.min(count, RETRY_DELAYS_MS.length) - 1]!;
    const entry = { count, timer: null as unknown };
    entry.timer = this.setTimer(() => {
      entry.timer = null;
      void this.process(conversationId);
    }, wait);
    this.retries.set(conversationId, entry);
    return wait;
  }

  /**
   * Botão "Responder com a IA": a IA lê de novo as mensagens do cliente que ficaram sem resposta (chegaram
   * com o programa fechado, fora do horário, com a IA pausada…) e responde agora. Pedido do lojista,
   * então passa por cima da pausa, do horário, da janela de mensagens antigas e do atendimento desligado.
   */
  async replyNow(conversationId: string): Promise<{ sent: boolean; message: string }> {
    const store = this.deps.store;
    const conv = store.getConversation(conversationId);
    if (!conv) throw new Error("Conversa não encontrada.");
    if (conv.state === "ignorado") throw new Error("Este número está na lista de ignorados.");
    const blocked = this.deps.blockedReason();
    if (blocked) throw new Error(`Não dá para responder agora: ${blocked}.`);
    if (this.running.has(conversationId)) throw new Error("A IA já está respondendo esta conversa.");
    const recent = store.listMessages(conversationId, 200).filter((m) => m.origin !== "sistema" && m.status !== "deleted");
    const pending: ChatMessage[] = [];
    for (let i = recent.length - 1; i >= 0 && recent[i]!.origin === "consumidor"; i--) pending.unshift(recent[i]!);
    if (!pending.length) throw new Error("Não há mensagem do cliente sem resposta: a última mensagem já é da loja.");

    this.cancelSchedule(conversationId);
    const updated = store.updateConversation(conversationId, {
      aiPausedUntil: null,
      ...(conv.state === "humano" ? { state: "ia" as const, handoffReason: null } : {}),
    });
    this.emit("conversation", updated);
    store.markUnprocessed(pending.map((m) => m.id));
    this.forcedReply.add(conversationId);
    const startedAt = this.now();
    try {
      await this.process(conversationId);
    } finally {
      this.forcedReply.delete(conversationId);
    }
    const sent = store.listMessages(conversationId, 50).some((m) => m.origin === "ia" && m.createdAt >= startedAt);
    const after = store.getConversation(conversationId)!;
    if (sent) return { sent: true, message: "A IA respondeu o cliente." };
    if (after.state === "humano") return { sent: false, message: "A IA não respondeu: alguém da loja assumiu a conversa." };
    if (after.state === "precisa_humano" && after.handoffReason) return { sent: false, message: `A IA não respondeu: ${after.handoffReason}.` };
    return { sent: false, message: "A IA não conseguiu responder agora. Tente de novo em instantes." };
  }

  /** Processa uma conversa (uma de cada vez por conversa). */
  process(conversationId: string): Promise<void> {
    const current = this.running.get(conversationId);
    if (current) {
      this.rerun.add(conversationId);
      return current;
    }
    const run: Run = { abandoned: false, taken: false };
    this.runs.set(conversationId, run);
    let watchdog: unknown;
    const stuck = new Promise<never>((_, reject) => {
      watchdog = this.setTimer(() => {
        run.abandoned = true;
        reject(new Error("atendimento travado"));
      }, PROCESS_TIMEOUT_MS);
    });
    const work = this.processOnce(conversationId, run);
    work.catch(() => undefined); // se foi abandonado, o erro tardio não interessa
    const p = Promise.race([work, stuck])
      .catch((e) => {
        if (run.taken) return this.log("warn", "atendimento interrompido: alguém da loja assumiu", e);
        if (run.abandoned) {
          // travou (envio ou consulta que nunca terminou): libera a conversa e tenta de novo
          this.stopTyping(conversationId);
          const wait = this.scheduleRetry(conversationId);
          this.log("error", `atendimento travado por mais de ${PROCESS_TIMEOUT_MS / 60_000} min; nova tentativa em ${wait / 1000} s`);
          return;
        }
        this.log("error", "erro no atendimento automático", e);
        if (this.deps.store.getConversation(conversationId)) {
          this.addSystemEvent(conversationId, "error", `Erro no atendimento automático: ${(e as Error).message}`);
        }
      })
      .finally(() => {
        this.clearTimer(watchdog);
        this.running.delete(conversationId);
        if (this.runs.get(conversationId) === run) this.runs.delete(conversationId);
        // terminou sem agendar nova tentativa: zera a contagem
        if (this.retries.get(conversationId)?.timer === null) this.retries.delete(conversationId);
        if (this.rerun.delete(conversationId)) void this.process(conversationId);
      });
    this.running.set(conversationId, p);
    return p;
  }

  /** Retoma as conversas que ficaram esperando enquanto o atendimento estava parado. */
  async resumeWaiting(): Promise<void> {
    for (const id of this.deps.store.conversationsWithUnprocessed()) await this.process(id);
  }

  // ======================================================================== quem está no controle
  /** Alguém da loja está no controle: a IA não envia nada até a conversa ser devolvida. */
  private isHeld(conversationId: string): boolean {
    const c = this.deps.store.getConversation(conversationId);
    return Boolean(c && (c.state === "humano" || (c.aiPausedUntil && c.aiPausedUntil > this.now())));
  }

  private bumpEpoch(conversationId: string): void {
    this.epochs.set(conversationId, (this.epochs.get(conversationId) ?? 0) + 1);
  }

  /**
   * Alguém da loja assumiu (digitou, gravou, enviou, respondeu pelo celular ou clicou em Assumir): cancela na hora
   * o que a IA estiver preparando. Não tem prazo, só volta com "Devolver para a IA". Devolve true se mudou.
   */
  private hold(conversationId: string): boolean {
    const store = this.deps.store;
    const run = this.runs.get(conversationId);
    if (run) run.taken = true;
    this.rerun.delete(conversationId);
    this.returnedAt.delete(conversationId);
    this.regenerations.delete(conversationId);
    this.bumpEpoch(conversationId);
    this.cancelSchedule(conversationId);
    this.stopTyping(conversationId);
    store.markProcessed(store.listUnprocessed(conversationId).map((m) => m.id));
    const conv = store.getConversation(conversationId);
    if (!conv || conv.state === "ignorado" || conv.state === "humano") return false;
    store.updateConversation(conversationId, { state: "humano", aiPausedUntil: null, handoffReason: null });
    return true;
  }

  private async processOnce(conversationId: string, run: Run): Promise<void> {
    const store = this.deps.store;
    const s = this.s;
    let conv = store.getConversation(conversationId);
    if (!conv) return;
    const pending = store.listUnprocessed(conversationId);
    if (!pending.length) return;
    const ids = pending.map((m) => m.id);

    // pedido do lojista pelo botão "Responder com a IA": ignora pausa, horário e janela de mensagens antigas
    const forced = this.forcedReply.has(conversationId);
    // conversa travada pelo antigo limite diário de respostas (removido): volta a ser atendida
    if (conv.handoffReason?.startsWith("limite diário de respostas")) {
      conv = store.updateConversation(conv.id, { state: "ia", aiPausedUntil: null, handoffReason: null });
      this.emit("conversation", conv);
    }
    if (conv.state === "ignorado") return store.markProcessed(ids);
    if (!forced && !s.attendance.autoEnabled) return store.markProcessed(ids);
    if (this.isHeld(conv.id)) return store.markProcessed(ids);
    // Encaminhada para a equipe (triagem): a IA continua atendendo e analisa a nova mensagem, mas a pendência
    // segue marcada até alguém da equipe responder, marcar como resolvida ou a própria IA resolver.
    // Pendência muito antiga sem ninguém mexer: o cliente voltou com outro assunto, recomeça do zero.
    const handoffAt = store.getKv<number>(`handoffAt:${conv.id}`) ?? 0;
    const triageStale = conv.state === "precisa_humano" && this.now() - handoffAt > TRIAGE_STALE_MS;
    if (triageStale) {
      conv = store.updateConversation(conv.id, { state: "ia", aiPausedUntil: null, handoffReason: null });
      this.emit("conversation", conv);
    } else if (conv.state === "precisa_humano" && conv.aiPausedUntil) {
      conv = store.updateConversation(conv.id, { aiPausedUntil: null });
    }
    // Atendimento parado (WhatsApp caiu, IA sem crédito...): as mensagens ficam aguardando.
    if (this.deps.blockedReason()) return;

    // Mensagens antigas (chegaram com o app desligado): não responde automaticamente.
    const windowMs = s.attendance.catchUpWindowMinutes * 60_000;
    // devolvida para a IA: o que já estava esperando conta a partir da devolução
    const returned = this.returnedAt.get(conv.id) ?? 0;
    const fresh = forced ? pending : pending.filter((m) => this.now() - Math.max(m.createdAt, m.createdAt <= returned ? returned : 0) <= windowMs);
    if (!fresh.length) {
      store.markProcessed(ids);
      return this.handoff(conv.id, "mensagem recebida com o atendimento parado", false);
    }

    // regras da loja: conferidas antes de tudo, para a equipe ser chamada até com a loja fechada
    const rules = await this.checkRules(conv.id, fresh, run);
    if (!rules || stopped(run)) return;
    conv = store.getConversation(conv.id)!;

    if (!forced && !isWithinBusinessHours(s, this.now())) {
      store.markProcessed(ids);
      const last = store.getOutOfHoursNoticeAt(conv.id);
      if ((!last || this.now() - last > OUT_OF_HOURS_NOTICE_INTERVAL_MS) && !this.isRecentlyPersonal(conv.id)) {
        const result = await this.sendAutomatic(
          conv.id,
          "o cliente escreveu com a loja fechada; avisar do horário (não faz sentido se ele só agradeceu, confirmou ou se despediu)",
          s.attendance.outOfHoursMessage,
        );
        if (result === "sent") store.updateConversation(conv.id, { outOfHoursNoticeAt: this.now() });
        else if (result === "unavailable") this.handoff(conv.id, "cliente escreveu fora do horário e o aviso não foi enviado");
      }
      return;
    }

    // conversa pessoal do dono com esse contato? então não interfere
    if (!forced && s.attendance.onlyStoreTopics && !this.inActiveAiConversation(conv.id)) {
      const verdict = await this.checkTopic(conv.id);
      if (stopped(run)) return;
      if (verdict && !verdict.store) {
        store.markProcessed(ids);
        store.setKv(`personal:${conv.id}`, this.now());
        const reason = verdict.reason ? ` (${verdict.reason})` : "";
        store.addAiAction(conv.id, { at: this.now(), label: `Não respondeu: parece conversa pessoal${reason}`, kind: "info" });
        if (!this.isRecentlyPersonal(conv.id, 6 * 60 * 60 * 1000, true)) {
          this.addSystemEvent(conv.id, "personal", `A IA não respondeu: parece conversa pessoal, não assunto da loja${reason}`);
        }
        store.setKv(`personalNotice:${conv.id}`, this.now());
        this.emit("conversation", store.getConversation(conv.id)!);
        return;
      }
    }

    // a partir daqui a IA vai trabalhar: lê as mensagens e o cliente vê "digitando…" enquanto ela busca e responde
    this.markAsRead(conv.id);
    this.startTyping(conv.id);
    try {
      await this.replyWithAi(conv, fresh.map((m) => store.getMessage(m.id) ?? m), ids, run, forced, rules);
    } finally {
      if (!run.abandoned) this.stopTyping(conv.id);
    }
    if (run.late?.length && !stopped(run)) {
      const late = await this.checkRules(conv.id, run.late, run);
      // não vai haver nova tentativa para essas mensagens: na dúvida, a equipe é avisada
      if (!late && !stopped(run) && activeRules(s.rules).some((r) => r.action === "chamar")) this.handoff(conv.id, RULES_UNCHECKED_REASON);
    }
  }

  /** Falha passageira da IA: avisa o status, registra e agenda nova tentativa (as mensagens ficam aguardando). */
  private retryLater(conversationId: string, e: AiError, what: string): void {
    this.emit("aiError", e);
    const wait = this.scheduleRetry(conversationId);
    this.log("warn", `falha passageira da IA ${what} (${e.kind}): ${e.message}; nova tentativa em ${wait / 1000} s`);
  }

  private async replyWithAi(conversation: Conversation, fresh: ChatMessage[], ids: string[], run: Run, forced: boolean, rules: StoreRule[]): Promise<void> {
    const store = this.deps.store;
    const s = this.s;
    let conv = conversation;
    // áudios: transcreve antes
    for (const m of fresh.filter((x) => x.kind === "audio" && !x.transcript)) {
      if (!s.audio.transcribe) {
        store.markProcessed(ids);
        return this.handoff(conv.id, "cliente mandou áudio (transcrição desligada)");
      }
      if (m.durationSec && m.durationSec > s.audio.maxSeconds) {
        store.markProcessed(ids);
        return this.handoff(conv.id, `áudio longo (${Math.round(m.durationSec)} s)`);
      }
      let ok: boolean;
      try {
        ok = await this.transcribeMessage(m);
      } catch (e) {
        if (stopped(run)) return;
        if (isTransient(e)) return this.retryLater(conv.id, e, "ao transcrever áudio");
        throw e;
      }
      if (stopped(run)) return;
      if (!ok) {
        store.markProcessed(ids);
        return this.handoff(conv.id, "não foi possível entender o áudio");
      }
    }

    // identificação automática pelo número (só lê o cadastro; nada é mostrado sem verificação)
    if (s.accounts.enabled) {
      try {
        const session = await this.identity.autoIdentifyByPhone(conv.id, conv.phone);
        if (session.customerId && session.verifiedBy && conv.customerId !== session.customerId) {
          conv = store.updateConversation(conv.id, {
            customerId: session.customerId,
            customerName: session.customerName,
            verifiedBy: session.verifiedBy,
          });
          this.emit("conversation", conv);
        }
      } catch {
        // falha de rede na Nive: segue sem identificação
      }
    }

    // guarda CPF/datas digitados antes de montar o texto da IA
    const reloaded = fresh.map((m) => store.getMessage(m.id)!);
    if (this.asksAboutOtherPerson(conv.id)) {
      // dados de outra pessoa não ficam guardados: senão, "e eu, quanto devo?" abriria a conta dela
      this.identity.forgetSensitive(conv.id);
    } else {
      for (const m of reloaded) {
        const g = guardText(m.transcript ?? m.text ?? "");
        this.identity.rememberSensitive(conv.id, g.cpfs, g.dates);
      }
    }

    // conversa já encaminhada para a equipe: a IA segue atendendo, sabendo do motivo
    const triage = conv.state === "precisa_humano" ? (conv.handoffReason ?? "assunto que precisa da equipe") : null;

    let result: { reply: string | null; state: ToolRunState };
    // pedido do lojista ("Responder com a IA") sempre tem resposta; fora isso, a IA pode concluir que não precisa
    const ai = { run, canSkip: !forced, rules };
    try {
      result = await this.runAi(conv.id, false, undefined, triage, ai);
      // Resposta com valor que não veio do sistema, ou sem resposta: tenta de novo uma vez, com o motivo,
      // antes de passar para humano (a maioria era conta de cabeça ou valor repetido do cliente).
      if (!stopped(run) && !result.state.noReply && !result.state.sideEffect && !result.state.handoffReason) {
        const bad = result.reply ? this.findUnconfirmedMoney(conv.id, result.reply, result.state) : [];
        const empty = !result.reply && !result.state.photos.length;
        if (bad.length || empty) {
          const why = bad.length
            ? `Sua resposta anterior citou ${bad.map(formatBRL).join(", ")}, valor que não veio das ferramentas. Refaça a resposta: para preço use buscar_produto, para total ou mais de uma unidade use calcular_total, e cite só valores devolvidos pelas ferramentas (ou não cite valor).`
            : `Você não respondeu ao cliente. Leia a conversa de novo e responda a última mensagem dele, usando as ferramentas se precisar${forced ? "" : ", ou use nao_responder se ele não espera resposta"}.`;
          this.log("info", `refazendo resposta da IA: ${bad.length ? `valor não confirmado (${bad.map(formatBRL).join(", ")})` : "resposta vazia"}`);
          const retry = await this.runAi(conv.id, false, why, triage, ai);
          for (const a of result.state.actions) retry.state.actions.unshift(a);
          result = retry;
        }
      }
      if (!stopped(run)) result = await this.checkSense(conv.id, result, run, (why, textOnly) => this.runAi(conv.id, textOnly, why, triage, textOnly ? { run, rules } : ai));
      // Confirmou uma reserva que não existe: refaz só o texto (sem repetir ações). Errou de novo, vai um texto seguro.
      if (!stopped(run) && result.reply && this.falseReservation(conv.id, result.reply)) {
        this.log("info", "refazendo resposta da IA: confirmou uma reserva que não existe");
        const why =
          "Sua resposta anterior disse que o produto está separado ou reservado, mas NÃO existe reserva para este cliente. Refaça a resposta sem afirmar isso. " +
          "Se ele pediu para separar, diga que a equipe vai confirmar com ele.";
        // se a IA cair aqui, não recomeça o atendimento (repetiria as ações): manda o texto seguro
        const again = await this.runAi(conv.id, true, why, triage, { run, rules }).catch(() => null);
        for (const v of again?.state.money ?? []) result.state.money.add(v);
        const fixed = again?.reply && !this.falseReservation(conv.id, again.reply) ? again.reply : null;
        // a orientação acima manda dizer que a equipe confirma: então ela precisa mesmo ser chamada
        if (!fixed || (!result.state.reserveFailed && /\b(?:equipe|colega)\b/i.test(fixed))) result.state.handoffReason ??= "confirmar reserva com o cliente";
        result = { reply: fixed ?? SAFE_RESERVATION_REPLY, state: result.state };
      }
      // a loja precisa saber que o sistema recusou a reserva, mesmo que a IA esqueça de chamar
      if (result.state.reserveFailed && !result.state.reserved) result.state.handoffReason ??= "falha ao reservar";
    } catch (e) {
      if (stopped(run)) return;
      if (isTransient(e)) return this.retryLater(conv.id, e, "ao gerar resposta");
      if (e instanceof AiError && (e.kind === "no_credit" || e.kind === "invalid_key")) {
        // deixa as mensagens aguardando; o monitor de status mostra o problema e retoma quando voltar
        this.emit("aiError", e);
        this.log("error", `IA parada (${e.kind}): ${e.message}`);
        return;
      }
      this.log("error", "erro ao gerar resposta; conversa passada para humano", e);
      // o status da IA mostra o motivo real (o teste rápido só lista modelos e diria "IA ok")
      if (e instanceof AiError) this.emit("aiError", e);
      store.markProcessed(ids);
      const detail = aiErrorDetail(e);
      return this.handoff(conv.id, detail ? `erro ao gerar resposta: ${detail}` : "erro ao gerar resposta");
    }
    this.emit("aiOk");
    // estourou o tempo máximo e outra tentativa já assumiu: não envia nada
    if (run.abandoned) return;
    // alguém da loja assumiu enquanto a IA pensava: descarta a resposta (o que ela já fez continua registrado)
    if (run.taken) {
      for (const a of result.state.actions) store.addAiAction(conv.id, { at: this.now(), label: a.label, kind: a.kind });
      store.addAiAction(conv.id, { at: this.now(), label: "Não enviou a resposta: alguém da loja assumiu a conversa", kind: "info" });
      this.emit("conversation", store.getConversation(conv.id)!);
      return;
    }
    // Chegou mensagem nova enquanto a IA pensava? Descarta o rascunho e responde tudo de uma vez.
    const arrivedMeanwhile = store.listUnprocessed(conv.id).filter((m) => !ids.includes(m.id));
    const regen = this.regenerations.get(conv.id) ?? 0;
    // ("não precisa responder" nunca vale para uma mensagem que a IA ainda não leu)
    if (arrivedMeanwhile.length && !result.state.sideEffect && (regen < 3 || result.state.noReply)) {
      this.regenerations.set(conv.id, regen + 1);
      // a mensagem nova já agendou o atendimento (e espera o cliente parar de digitar)
      if (!this.timers.has(conv.id)) this.rerun.add(conv.id);
      return;
    }
    this.regenerations.delete(conv.id);
    store.markProcessed([...ids, ...arrivedMeanwhile.map((m) => m.id)]);
    run.late = arrivedMeanwhile;
    const { reply, state } = result;
    // a regra acabou de chamar a equipe: a IA não encerra essa pendência na mesma resposta
    const ruleCalled = rules.some((r) => r.action === "chamar");

    for (const a of state.actions) store.addAiAction(conv.id, { at: this.now(), label: a.label, kind: a.kind });
    if (state.actions.length) this.emit("conversation", store.getConversation(conv.id)!);

    if (state.noReply) {
      store.addAiAction(conv.id, { at: this.now(), label: `${NO_REPLY_LABEL}: ${state.noReply}`, kind: "info" });
      if (state.triageResolved && triage && !ruleCalled) this.resolveTriage(conv.id, state.triageResolved);
      this.emit("conversation", store.getConversation(conv.id)!);
      return;
    }

    // validação final: valores em R$ citados precisam ter vindo das ferramentas ou da conversa
    if (reply) {
      const invalid = this.findUnconfirmedMoney(conv.id, reply, state);
      if (invalid.length) {
        return this.handoff(conv.id, `resposta com valor não confirmado (${invalid.map(formatBRL).join(", ")})`);
      }
    }

    // conferido de novo antes de cada envio: quem assumiu no meio não recebe mais nada da IA por cima
    const allowed = () => !run.taken && !this.isHeld(conv.id);
    const photos = state.photos.slice(0, 2);
    if (photos.length === 1 && reply && reply.length <= 1000) {
      // uma foto: vai junto com a resposta, como legenda (uma mensagem só, como no WhatsApp)
      await this.sendAiMedia(conv.id, photos[0]!.url, photos[0]!.caption, reply, allowed);
    } else {
      for (const photo of photos) if (allowed()) await this.sendAiMedia(conv.id, photo.url, photo.caption, null, allowed);
      if (reply && allowed()) await this.sendAiText(conv.id, reply, { countsAsAiReply: true, allowed });
    }
    if (!allowed()) return;
    // crediário é sempre decisão da equipe, mesmo que a IA não tenha chamado a transferência
    const askedStoreCredit = fresh.some((m) => STORE_CREDIT_RE.test(store.getMessage(m.id)?.transcript ?? m.text ?? ""));
    if (askedStoreCredit && !state.handoffReason) state.handoffReason = "cliente quer crediário";
    // a equipe ficou de retornar e o cliente cobrou: só ela sabe o andamento, então precisa ficar sabendo
    if (!state.handoffReason && this.customerChasesTeam(conv.id, fresh)) state.handoffReason = "cliente cobrou o retorno que a equipe ficou de dar";
    if (state.sendLocation) {
      await this.settleFromMe(conv.id);
      if (!allowed()) return;
      await this.sendStoreLocation(conv.id, "ia").catch((e) => this.log("warn", "falha ao enviar a localização", e));
      if (!allowed()) return;
    }
    const promised = Boolean(reply && promisesTeam(reply));
    // se a resposta ainda conta com a equipe, a pendência continua aberta
    if (state.triageResolved && triage && !ruleCalled && !state.handoffReason && !promised) this.resolveTriage(conv.id, state.triageResolved);
    if (state.handoffReason) return this.handoff(conv.id, state.handoffReason, false);
    // prometeu a equipe sem chamar: chama agora, senão o cliente espera e ninguém fica sabendo
    if (promised && store.getConversation(conv.id)?.state !== "precisa_humano") return this.handoff(conv.id, PROMISED_TEAM_REASON, false);
    if (!reply && !state.photos.length) return this.handoff(conv.id, "a IA não soube responder");
  }

  // ---------------------------------------------------------------- o que a IA está fazendo
  private setActivity(conversationId: string, label: string | null): void {
    this.emit("activity", { conversationId, label });
  }

  // ---------------------------------------------------------------- produtos já mostrados
  private getOffered(conversationId: string): Set<string> {
    const v = this.deps.store.getKv<{ at: number; ids: string[] }>(`offered:${conversationId}`);
    // esquece depois de 3 dias sem conversa
    if (!v || this.now() - v.at > 3 * 24 * 60 * 60 * 1000) return new Set();
    return new Set(v.ids);
  }

  /** Guarda quais produtos da busca apareceram na resposta enviada ao cliente. */
  private rememberOffered(conversationId: string, reply: string, state: ToolRunState): void {
    const text = normalizeName(reply);
    const ids = this.getOffered(conversationId);
    for (const p of state.products.values()) {
      const words = normalizeName(prettyName(p.description)).split(" ").filter((w) => w.length > 2 && !GENERIC_WORDS.has(w));
      const key = words.slice(0, 3).join(" ");
      if (key && (text.includes(key) || (words.length >= 2 && words.slice(0, 2).every((w) => text.includes(w)) && words.filter((w) => text.includes(w)).length >= Math.min(3, words.length))))
        ids.add(p.id);
    }
    this.deps.store.setKv(`offered:${conversationId}`, { at: this.now(), ids: [...ids].slice(-60) });
  }

  // ---------------------------------------------------------------- mensagens proativas
  /** Só manda mensagem por iniciativa própria em horário razoável (e dentro do horário da loja). */
  private canSendProactive(): boolean {
    const d = new Date(this.now());
    const minutes = d.getHours() * 60 + d.getMinutes();
    return minutes >= 8 * 60 && minutes <= 20 * 60 + 30 && isWithinBusinessHours(this.s, this.now());
  }

  private proactiveAllowed(conversationId: string): boolean {
    const c = this.deps.store.getConversation(conversationId);
    if (!c || c.state === "ignorado" || c.state === "precisa_humano") return false;
    if (this.isHeld(conversationId)) return false;
    if (this.autoMessagesOff(conversationId)) return false;
    return true;
  }

  /** A IA está atendendo ou vai responder esta conversa agora. */
  private isBusy(conversationId: string): boolean {
    return this.running.has(conversationId) || this.timers.has(conversationId) || this.deps.store.listUnprocessed(conversationId).length > 0;
  }

  private lastRealMessage(conversationId: string): ChatMessage | null {
    return this.deps.store.listMessages(conversationId, 60).filter((m) => m.origin !== "sistema").at(-1) ?? null;
  }

  /** Muda quando chega ou sai mensagem, e quando alguém assume ou devolve a conversa. */
  private contextMark(conversationId: string): string {
    const last = this.lastRealMessage(conversationId);
    return `${last?.id ?? ""}|${last?.status ?? ""}|${this.epochs.get(conversationId) ?? 0}`;
  }

  /** A IA lê a conversa e decide se a mensagem pronta ainda faz sentido. null = não deu para decidir. */
  private async triageSend(conversationId: string, purpose: string, text: string, write: boolean): Promise<{ send: boolean; reason: string; text: string | null } | null> {
    const store = this.deps.store;
    const last = this.lastRealMessage(conversationId);
    const who: Partial<Record<ChatMessage["origin"], string>> = { consumidor: "do cliente", ia: "da IA", humano_app: "da equipe da loja", humano_celular: "da equipe da loja" };
    const at = (ts: number) => new Date(ts).toLocaleString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    try {
      const v = await checkBeforeSending(this.deps.ai, activeModel(this.s), {
        history: this.buildHistory(conversationId, true),
        purpose,
        text,
        store: await this.aboutStore(),
        write,
        lastMessage: `${last ? `${who[last.origin] ?? "da loja"}, ${at(last.createdAt)}` : "nenhuma"}. Agora: ${at(this.now())}.`,
      });
      const cost = estimateChatCost(activeModel(this.s), v.inputTokens, v.outputTokens);
      store.addUsage(this.now(), { inputTokens: v.inputTokens, outputTokens: v.outputTokens, costUsd: cost });
      const c = store.getConversation(conversationId);
      if (c) store.updateConversation(conversationId, { costUsd: c.costUsd + cost });
      return v;
    } catch (e) {
      this.log("warn", "mensagem automática não enviada: a triagem falhou", e);
      return null;
    }
  }

  /**
   * Único caminho das mensagens prontas. Ninguém no controle, triagem da conversa e, na hora de enviar,
   * confere se nada mudou desde a triagem (mudou: analisa de novo). Na dúvida, não envia.
   * "quiet" (iniciativa da loja): não interrompe um atendimento e, se algo mudar, fica para a próxima rodada.
   */
  private async sendAutomatic(
    conversationId: string,
    purpose: string,
    text: string,
    opts: { quiet?: boolean; since?: string; still?: () => boolean; countsAsAiReply?: boolean; write?: boolean } = {},
  ): Promise<AutoSend> {
    // o rodapé de como parar de receber avisos nunca muda
    const footer = text.endsWith(OPT_OUT_HINT) ? OPT_OUT_HINT : "";
    const facts = footer ? text.slice(0, -footer.length) : text;
    const ok = () => !this.isHeld(conversationId) && (opts.still?.() ?? true) && !(opts.quiet && this.isBusy(conversationId));
    for (let attempt = 0; attempt < (opts.quiet ? 1 : 3); attempt++) {
      if (this.isHeld(conversationId)) return "held";
      const mark = this.contextMark(conversationId);
      if (!ok() || (opts.since !== undefined && opts.since !== mark)) return "unavailable";
      const verdict = await this.triageSend(conversationId, purpose, facts, Boolean(opts.write));
      if (this.isHeld(conversationId)) return "held";
      if (!verdict) return "unavailable";
      if (!ok() || this.contextMark(conversationId) !== mark) continue;
      if (!verdict.send) {
        this.deps.store.addAiAction(conversationId, {
          at: this.now(),
          label: `Não enviou mensagem automática: ${verdict.reason || "não precisava"}`,
          kind: "info",
        });
        this.emit("conversation", this.deps.store.getConversation(conversationId)!);
        return "skipped";
      }
      const body = (opts.write ? safeRewrite(facts, verdict.text && this.fewEmojis(conversationId, verdict.text)) : null) ?? facts;
      const sent = await this.sendAiText(conversationId, body + footer, {
        countsAsAiReply: opts.countsAsAiReply ?? false,
        allowed: () => ok() && this.contextMark(conversationId) === mark,
      });
      if (sent) return "sent";
    }
    return this.isHeld(conversationId) ? "held" : "unavailable";
  }

  // ---------------------------------------------------------------- mensagens automáticas (opt-out)
  /** O cliente pediu para não receber mais lembretes, avisos de chegada e retomadas de conversa. */
  autoMessagesOff(conversationId: string): boolean {
    return Boolean(this.deps.store.getKv(`optout:${conversationId}`));
  }

  /** Liga/desliga as mensagens automáticas deste cliente (pelo próprio cliente na conversa ou pelo lojista no app). */
  setAutoMessages(conversationId: string, on: boolean, by: "cliente" | "loja" = "loja"): Conversation {
    const store = this.deps.store;
    const was = this.autoMessagesOff(conversationId);
    store.setKv(`optout:${conversationId}`, on ? null : { at: this.now(), by });
    if (was === on) {
      this.addSystemEvent(
        conversationId,
        "auto_messages",
        on
          ? `Mensagens automáticas reativadas ${by === "cliente" ? "pelo cliente" : "pela loja"}`
          : `${by === "cliente" ? "Cliente pediu para não receber" : "Loja desligou"} mensagens automáticas (lembretes, avisos e retomadas)`,
      );
    }
    const c = store.getConversation(conversationId)!;
    this.emit("conversation", c);
    return c;
  }

  addWaitlist(conversationId: string, productId: string, description: string): void {
    const list = this.deps.store.getKv<WaitEntry[]>("waitlist") ?? [];
    if (list.some((w) => w.conversationId === conversationId && w.productId === productId && w.status === "waiting")) return;
    list.push({ conversationId, productId, description, at: this.now(), status: "waiting" });
    this.deps.store.setKv("waitlist", list.slice(-500));
  }

  /** Falas do cliente que estão sendo respondidas, as anteriores e a última mensagem da loja antes delas. */
  private currentTurn(conversationId: string): { current: string[]; earlier: string[]; lastStore: string | null } {
    const msgs = this.deps.store.listMessages(conversationId, 20).filter((m) => m.origin !== "sistema");
    const text = (m: ChatMessage) => m.transcript ?? m.text ?? "";
    let start = msgs.length;
    while (start > 0 && msgs[start - 1]!.origin === "consumidor") start--;
    const before = msgs.slice(0, start);
    return {
      current: msgs.slice(start).map(text),
      earlier: before.filter((m) => m.origin === "consumidor").slice(-2).map(text),
      lastStore: before.length ? text(before[before.length - 1]!) : null,
    };
  }

  /** A última mensagem que uma pessoa da loja escreveu prometia retorno, e o cliente está cobrando. */
  private customerChasesTeam(conversationId: string, fresh: ChatMessage[]): boolean {
    const store = this.deps.store;
    const team = store
      .listMessages(conversationId, 60)
      .filter((m) => (m.origin === "humano_app" || m.origin === "humano_celular") && m.status !== "deleted" && m.status !== "failed")
      .at(-1);
    const texts = fresh.filter((m) => team && m.createdAt > team.createdAt).map((m) => store.getMessage(m.id)?.transcript ?? m.text ?? "");
    return chasesTeam(texts, team ? (team.transcript ?? team.text ?? "") : null);
  }

  /** Por que a IA não pode ficar sem responder agora (null = pode). */
  private mustReplyReason(conversationId: string): string | null {
    const msgs = this.deps.store.listMessages(conversationId, 60).filter((m) => m.origin !== "sistema" && m.status !== "deleted");
    let start = msgs.length;
    while (start > 0 && msgs[start - 1]!.origin === "consumidor") start--;
    const current = msgs.slice(start);
    if (current.some((m) => m.kind !== "text" && m.kind !== "sticker" && !(m.kind === "audio" && m.transcript))) return "o cliente mandou um arquivo";
    if (current.some((m) => STORE_CREDIT_RE.test(m.transcript ?? m.text ?? ""))) return "o cliente falou em crediário";
    const lastStore = start > 0 ? msgs[start - 1]! : null;
    // "já vou separar" + "tá bom": ficar em silêncio aqui deixaria a promessa sem cumprir
    if (lastStore?.origin === "ia" && promisesAction(lastStore.text ?? ""))
      return current.length && current[0]!.createdAt - lastStore.createdAt >= NEW_VISIT_GAP_MS
        ? "em outro atendimento você disse que ia fazer algo. Não faça agora sem confirmar: pergunte como pode ajudar"
        : "você disse que ia fazer algo. Se ainda não fez, faça agora com a ferramenta certa; se já fez, confirme";
    return mustReply(
      current.map((m) => m.transcript ?? m.text ?? ""),
      lastStore ? (lastStore.transcript ?? lastStore.text ?? "") : null,
    );
  }

  private asksAboutOtherPerson(conversationId: string): boolean {
    const since = this.now() - CPF_SESSION_TTL_MS;
    return asksAboutOtherPerson(
      this.deps.store
        .listMessages(conversationId, 60)
        .filter((m) => m.origin === "consumidor" && m.createdAt >= since)
        .map((m) => m.transcript ?? m.text ?? ""),
    );
  }

  /** A resposta diz que está separado, mas não há reserva (nem a equipe disse isso ao cliente). */
  private falseReservation(conversationId: string, reply: string): boolean {
    if (!claimsReservation(reply)) return false;
    const store = this.deps.store;
    if (store.listReservations(300).some((r) => r.conversationId === conversationId && ["created", "pending_approval", "completed"].includes(r.status))) return false;
    return !store.listMessages(conversationId, 30).some((m) => m.origin !== "consumidor" && m.origin !== "ia" && m.origin !== "sistema" && claimsReservation(m.text ?? ""));
  }

  private customerWantsStockNotice(conversationId: string): boolean {
    const t = this.currentTurn(conversationId);
    return wantsStockNotice(t.earlier, t.current, t.lastStore);
  }

  listWaitlist(): WaitEntry[] {
    return this.deps.store.getKv<WaitEntry[]>("waitlist") ?? [];
  }

  /** Lembretes de reserva, avisos de chegada e retomada de conversa parada. Chamado de tempos em tempos. */
  async runProactive(): Promise<void> {
    if (!this.s.attendance.autoEnabled || this.deps.blockedReason() || !this.canSendProactive()) return;
    await this.checkBackInStock().catch(() => undefined);
    await this.remindReservations().catch(() => undefined);
    await this.followUps().catch(() => undefined);
  }

  private async checkBackInStock(): Promise<void> {
    if (this.s.attendance.backInStock === false) return;
    const store = this.deps.store;
    // grava um de cada vez: a triagem demora, e um pedido novo pode entrar na lista enquanto isso
    const setStatus = (w: WaitEntry, status: WaitEntry["status"]) =>
      store.setKv(
        "waitlist",
        this.listWaitlist().map((x) => (x.conversationId === w.conversationId && x.productId === w.productId && x.at === w.at ? { ...x, status } : x)),
      );
    const checked = new Map<string, boolean>();
    for (const w of this.listWaitlist()) {
      if (w.status !== "waiting") continue;
      if (this.now() - w.at > 30 * 86_400_000) {
        setStatus(w, "expired");
        continue;
      }
      if (!checked.has(w.productId)) {
        const p = await this.deps.nive.getProduct(w.productId);
        const ok = Boolean(
          p && p.active && (!p.tracksStock || p.variants.some((v) => v.stockQty - store.reservedQuantity(v.id, this.now()) >= 1)),
        );
        checked.set(w.productId, ok);
      }
      if (!checked.get(w.productId) || !this.proactiveAllowed(w.conversationId)) continue;
      // a triagem já disse que não: só analisa de novo se a conversa andar
      const skipKey = `stockSkip:${w.conversationId}:${w.productId}`;
      const lastId = this.lastRealMessage(w.conversationId)?.id ?? "";
      if (store.getKv<string>(skipKey) === lastId) continue;
      const result = await this.sendAutomatic(
        w.conversationId,
        `em ${new Date(w.at).toLocaleDateString("pt-BR")} o cliente pediu para ser avisado quando este produto chegasse, e ele chegou`,
        `Oi! Passando pra avisar que o *${prettyName(w.description)}* que você queria chegou. Quer que eu separe pra você?${OPT_OUT_HINT}`,
        { quiet: true, write: true, still: () => this.proactiveAllowed(w.conversationId) },
      );
      if (result === "skipped") store.setKv(skipKey, lastId);
      if (result !== "sent") continue;
      store.addAiAction(w.conversationId, { at: this.now(), label: `Avisou que chegou: ${prettyName(w.description)}`, kind: "info" });
      setStatus(w, "notified");
    }
  }

  private async remindReservations(): Promise<void> {
    const s = this.s;
    if (s.reservation.reminder === false) return;
    const store = this.deps.store;
    const before = Math.max(1, s.reservation.reminderHours || 3) * 3_600_000;
    for (const r of store.listReservations(300)) {
      if (r.status !== "created" || r.expiresAt <= this.now() || r.expiresAt - this.now() > before) continue;
      if (this.now() - r.createdAt < 60 * 60_000) continue; // validade curta: não lembra logo depois de reservar
      if (store.getKv(`remind:${r.id}`)) continue;
      if (!this.proactiveAllowed(r.conversationId)) {
        store.setKv(`remind:${r.id}`, this.now());
        continue;
      }
      // a reserva ainda vale? confere no ERP na hora (cancelada/excluída/finalizada por lá não recebe lembrete)
      const state = await this.syncReservation(r).catch(() => "error" as const);
      if (state === "error") continue; // ERP fora do ar: tenta na próxima rodada, sem lembrar no escuro
      if (state !== "draft" || store.getReservation(r.id)?.status !== "created") {
        store.setKv(`remind:${r.id}`, this.now());
        continue;
      }
      store.setKv(`remind:${r.id}`, this.now());
      // cliente já disse que desistiu e ninguém cancelou: não lembra, avisa a loja
      if (this.customerGaveUp(r.conversationId, r.createdAt)) {
        store.addAiAction(r.conversationId, { at: this.now(), label: `Não lembrou da reserva de ${prettyName(r.productDescription)}: o cliente disse que desistiu`, kind: "handoff" });
        this.handoff(r.conversationId, `cliente disse que desistiu — confira e cancele a reserva de ${prettyName(r.productDescription)}`);
        continue;
      }
      const prazo =
        s.reservation.showDeadline !== false
          ? ` até ${new Date(r.expiresAt).toLocaleString("pt-BR", { weekday: "long", hour: "2-digit", minute: "2-digit" })}`
          : "";
      const result = await this.sendAutomatic(
        r.conversationId,
        "lembrar o cliente da reserva, que está perto de vencer e ainda não foi retirada",
        `Oi! Passando pra lembrar que o *${prettyName(r.productDescription)}* está separado pra você${prazo}. Consegue passar pra buscar?${OPT_OUT_HINT}`,
        { quiet: true, write: true, still: () => this.proactiveAllowed(r.conversationId) && store.getReservation(r.id)?.status === "created" },
      );
      if (result === "sent") store.addAiAction(r.conversationId, { at: this.now(), label: "Lembrou o cliente da reserva", kind: "info" });
      else if (result === "unavailable") store.setKv(`remind:${r.id}`, null); // não deu para decidir: tenta na próxima rodada
    }
  }

  /** Situação atual das reservas desta conversa, para a IA não falar de reserva que já foi cancelada. */
  private reservationContext(conversationId: string): { active: string[]; closed: string[] } {
    const label = (r: Reservation) =>
      `${r.quantity}× ${prettyName(r.productDescription)}${r.variantLabel && r.variantLabel !== "Único" ? ` (${r.variantLabel})` : ""}`;
    const CLOSED: Record<string, string> = {
      cancelled: "cancelada",
      removed: "cancelada no sistema da loja",
      expired: "venceu",
      rejected: "não aprovada pela loja",
      completed: "já comprada",
    };
    const mine = this.deps.store
      .listReservations(300)
      .filter((r) => r.conversationId === conversationId && this.now() - r.createdAt < (r.status === "completed" ? SALES_LOOKBACK_MS : 14 * 86_400_000));
    return {
      active: mine
        .filter((r) => r.status === "created" || r.status === "pending_approval")
        .map((r) => `${label(r)} — ${r.status === "created" ? "separada" : "aguardando a loja aprovar"}`),
      closed: mine.filter((r) => CLOSED[r.status]).map((r) => `${label(r)} — ${CLOSED[r.status]}`),
    };
  }

  /** Mensagem do cliente depois de `since` dizendo que não quer mais o que pediu para separar. */
  private customerGaveUp(conversationId: string, since: number): boolean {
    return this.deps.store
      .listMessages(conversationId, 60)
      .some((m) => m.origin === "consumidor" && m.createdAt >= since && GAVE_UP_RE.test(normalizeName(m.text ?? "")));
  }

  private async followUps(): Promise<void> {
    const s = this.s;
    if (s.attendance.followUpEnabled === false) return;
    const store = this.deps.store;
    const after = Math.max(1, s.attendance.followUpHours || 4) * 3_600_000;
    for (const c of store.listConversations("ia")) {
      if (!this.proactiveAllowed(c.id) || this.isBusy(c.id)) continue;
      const since = this.contextMark(c.id);
      const msgs = store.listMessages(c.id, 30).filter((m) => m.origin !== "sistema");
      const last = msgs.at(-1);
      const lastCustomer = [...msgs].reverse().find((m) => m.origin === "consumidor");
      if (!last || !lastCustomer || last.origin !== "ia" || last.status !== "sent") continue;
      if (!(last.text ?? "").includes("?")) continue; // só quando a IA ficou esperando uma resposta
      if (this.now() - last.createdAt < after || this.now() - lastCustomer.createdAt > 22 * 3_600_000) continue;
      if (store.listReservations(50).some((r) => r.conversationId === c.id && r.createdAt >= lastCustomer.createdAt)) continue;
      if ((store.getKv<number>(`followup:${c.id}`) ?? 0) >= lastCustomer.createdAt) continue;
      // só cumprimentou e não disse o que quer: não há assunto para retomar
      const visit = this.visit(c.id);
      if (visit.onlyGreeting) continue;
      // já comprou o que estava vendo (no balcão, por exemplo): não retoma
      const bought = await this.salesOf(c.id, visit.current, visit.current[0]!.createdAt);
      if (bought?.some((v) => v.state === "completed" && v.date && Date.parse(v.date) >= visit.current[0]!.createdAt)) {
        store.setKv(`followup:${c.id}`, this.now());
        store.addAiAction(c.id, { at: this.now(), label: "Não retomou a conversa: a venda já foi finalizada no sistema", kind: "info" });
        this.emit("conversation", store.getConversation(c.id)!);
        continue;
      }
      store.setKv(`followup:${c.id}`, this.now());
      const { reply, state } = await this.runAi(
        c.id,
        true,
        "O cliente parou de responder há algumas horas. Pense no que falta para ele decidir e escreva UMA mensagem curta que ajude nisso, específica para esta conversa. Nada genérico, como 'ficou alguma dúvida?'. Não insista, não repita a lista de produtos, não ofereça desconto e não diga que é um lembrete automático.",
      );
      if (!reply || this.findUnconfirmedMoney(c.id, reply, state).length) continue;
      const result = await this.sendAutomatic(c.id, "retomar uma conversa em que o cliente parou de responder (só se houver um motivo concreto e útil para ele; o silêncio não é motivo)", reply, {
        quiet: true,
        since,
        still: () => this.proactiveAllowed(c.id),
        countsAsAiReply: true,
      });
      if (result === "sent") store.addAiAction(c.id, { at: this.now(), label: "Retomou a conversa parada", kind: "info" });
    }
  }

  /** Resumo de um dia (para o app e para o WhatsApp do dono). */
  dailySummary(day = this.now()): DailySummary {
    const d = new Date(day);
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const to = from + 86_400_000;
    const store = this.deps.store;
    const nums = store.daySummary(from, to);
    const usage = store.usageBetween(localDay(from), localDay(from))[0];
    const waiting = this.listWaitlist().filter((w) => w.status === "waiting").length;
    return { day: localDay(from), ...nums, aiReplies: usage?.aiReplies ?? 0, humanReplies: usage?.humanReplies ?? 0, costUsd: usage?.costUsd ?? 0, waitlist: waiting };
  }

  // ---------------------------------------------------------------- apelidos de produtos
  listNicknames(): ProductNickname[] {
    return listNicknames(this.deps.store);
  }

  /** Lojista cadastra: "abelhinha" → "Atheeri". */
  addNickname(apelido: string, termo: string): ProductNickname[] {
    const ok = addNickname(this.deps.store, { apelido, termo, origem: "loja" }, this.now());
    if (!ok) throw new Error("Escreva o apelido e o nome do produto (pelo menos 3 letras cada).");
    return this.listNicknames();
  }

  removeNickname(apelido: string): ProductNickname[] {
    return removeNickname(this.deps.store, apelido);
  }

  // ---------------------------------------------------------------- memória do cliente
  getCustomerNotes(conversationId: string): string[] {
    return (this.deps.store.getKv<Array<{ at: number; text: string }>>(`notes:${conversationId}`) ?? []).map((n) => n.text);
  }

  addCustomerNote(conversationId: string, text: string): void {
    const list = this.deps.store.getKv<Array<{ at: number; text: string }>>(`notes:${conversationId}`) ?? [];
    const norm = normalizeName(text);
    const kept = list.filter((n) => normalizeName(n.text) !== norm);
    kept.push({ at: this.now(), text });
    this.deps.store.setKv(`notes:${conversationId}`, kept.slice(-15));
    this.emit("conversation", this.deps.store.getConversation(conversationId)!);
  }

  removeCustomerNote(conversationId: string, text: string): string[] {
    const list = this.deps.store.getKv<Array<{ at: number; text: string }>>(`notes:${conversationId}`) ?? [];
    this.deps.store.setKv(`notes:${conversationId}`, list.filter((n) => n.text !== text));
    return this.getCustomerNotes(conversationId);
  }

  /** Data URL da foto enviada pelo cliente (só formatos que a IA lê, até 4 MB). */
  private imageForAi(messageId: string): string | null {
    const media = this.deps.store.getMedia(messageId);
    if (!media) return null;
    const mime = media.mime.split(";")[0]!.trim();
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mime) || media.data.length > 4 * 1024 * 1024) return null;
    return `data:${mime};base64,${Buffer.from(media.data).toString("base64")}`;
  }

  /** Exemplos reais de respostas da equipe (para a IA imitar o jeito da loja). Valores e telefones saem. */
  private storeExamples(): string[] {
    if (this.s.ai.learnFromStore === false) return [];
    return this.deps.store
      .listRecentHumanReplies(40)
      .map((t) =>
        guardText(t)
          .safeText.replace(/R\$\s?\d[\d.]*(,\d{2})?/g, "R$ [valor]")
          .replace(/\+?\d[\d\s().-]{7,}\d/g, "[número]")
          .replace(/\s+/g, " ")
          .trim(),
      )
      // o jeito da equipe vale, mas sem ensinar a IA a encher de emoji
      .map((t) => limitEmojis(t, 0))
      .filter((t) => t.length >= 15 && t.length <= 400)
      .slice(0, 8);
  }

  /** Marca como lidas (tracinhos azuis) as mensagens do cliente que a IA vai responder. */
  private markAsRead(conversationId: string): void {
    if (this.s.attendance.markAsRead === false) return;
    const ids = this.deps.store
      .listUnprocessed(conversationId)
      .filter((m) => m.origin === "consumidor" && m.waMessageId)
      .map((m) => m.waMessageId!);
    if (ids.length) void this.deps.wa.markRead?.(conversationId, ids).catch(() => undefined);
  }

  /** A IA está no meio de um atendimento (respondeu há pouco e ninguém da loja entrou depois)? */
  private inActiveAiConversation(conversationId: string): boolean {
    const msgs = this.deps.store.listMessages(conversationId, 30).filter((m) => m.origin !== "consumidor" && m.origin !== "sistema");
    const last = msgs.at(-1);
    return Boolean(last && last.origin === "ia" && this.now() - last.createdAt < 30 * 60 * 1000);
  }

  private isRecentlyPersonal(conversationId: string, windowMs = 30 * 24 * 60 * 60 * 1000, noticeOnly = false): boolean {
    const at = this.deps.store.getKv<number>(`${noticeOnly ? "personalNotice" : "personal"}:${conversationId}`);
    return typeof at === "number" && this.now() - at < windowMs;
  }

  private async checkTopic(conversationId: string): Promise<{ store: boolean; reason: string } | null> {
    this.setActivity(conversationId, "Analisando a mensagem…");
    try {
      const v = await classifyTopic(this.deps.ai, activeModel(this.s), this.buildHistory(conversationId));
      const cost = estimateChatCost(activeModel(this.s), v.inputTokens, v.outputTokens);
      this.deps.store.addUsage(this.now(), { inputTokens: v.inputTokens, outputTokens: v.outputTokens, costUsd: cost });
      const c = this.deps.store.getConversation(conversationId)!;
      this.deps.store.updateConversation(conversationId, { costUsd: c.costUsd + cost });
      return v;
    } catch {
      return null; // falhou a análise: segue o atendimento normal
    } finally {
      this.setActivity(conversationId, null);
    }
  }

  /** Última conferência de cada conversa: uma nova tentativa com as mesmas mensagens não paga de novo. */
  private checkedRules = new Map<string, { key: string; matched: StoreRule[] }>();

  /**
   * Confere as regras da loja nas mensagens novas e já chama a equipe quando a regra manda.
   * Devolve as regras que valem para a resposta, ou null quando o atendimento precisa esperar (IA fora do ar).
   */
  private async checkRules(conversationId: string, fresh: ChatMessage[], run: Run): Promise<StoreRule[] | null> {
    const store = this.deps.store;
    const s = this.s;
    const rules = activeRules(s.rules);
    if (!rules.length) return [];
    const key = JSON.stringify([fresh.map((m) => m.id), rules]);
    const cached = this.checkedRules.get(conversationId);
    let matched = cached?.key === key ? cached.matched : null;
    if (!matched) {
      this.setActivity(conversationId, "Conferindo as regras da loja…");
      try {
        // o áudio também é conferido; o que não der para transcrever segue o caminho normal, que chama a equipe
        for (const m of fresh) {
          if (m.kind !== "audio" || m.transcript || !s.audio.transcribe || (m.durationSec ?? 0) > s.audio.maxSeconds) continue;
          await this.transcribeMessage(m);
          if (stopped(run)) return null;
        }
        const current = fresh.map((m) => {
          const now = store.getMessage(m.id) ?? m;
          return guardText(now.transcript ?? now.text ?? "").safeText.trim().slice(0, 1500) || `[${now.kind}]`;
        });
        matched = await this.askRules(conversationId, rules, current, run);
      } catch (e) {
        if (stopped(run)) return null;
        if (isTransient(e)) {
          this.retryLater(conversationId, e, "ao conferir as regras da loja");
          return null;
        }
        if (e instanceof AiError && (e.kind === "no_credit" || e.kind === "invalid_key")) {
          this.emit("aiError", e);
          return null; // as mensagens ficam aguardando, como na resposta
        }
        this.log("warn", "não foi possível conferir as regras da loja", e);
        // sem conferência não dá para garantir a regra que chama a equipe: na dúvida, ela é avisada
        if (rules.some((r) => r.action === "chamar")) this.handoff(conversationId, RULES_UNCHECKED_REASON);
        return [];
      } finally {
        this.setActivity(conversationId, null);
      }
      if (stopped(run)) return null;
      this.checkedRules.set(conversationId, { key, matched });
      for (const r of matched) {
        if (r.action === "atender") store.addAiAction(conversationId, { at: this.now(), label: `Seguiu a regra da loja: ${r.when.slice(0, 80)}`, kind: "info" });
      }
    }
    // o cliente continua no mesmo assunto com a pendência aberta: a equipe já foi avisada dessa regra
    const open = new Set(openRules(store, store.getConversation(conversationId)!).ids);
    const call = matched.filter((r) => r.action === "chamar" && !open.has(r.id));
    if (call.length) {
      this.handoff(conversationId, `${RULE_REASON} ${call.map((r) => r.when.slice(0, 80)).join(" + ")}`.slice(0, 200), false, call.map((r) => r.id));
    }
    return matched;
  }

  /** Pergunta à IA quais regras valem; resposta confusa tem uma segunda chance. */
  private async askRules(conversationId: string, rules: StoreRule[], current: string[], run: Run): Promise<StoreRule[]> {
    const model = activeModel(this.s);
    const ask = async (): Promise<StoreRule[]> => {
      const v = await matchRules(this.deps.ai, model, { rules, history: this.buildHistory(conversationId, false, this.greetedVisit(conversationId)), current });
      const cost = estimateChatCost(model, v.inputTokens, v.outputTokens);
      this.deps.store.addUsage(this.now(), { inputTokens: v.inputTokens, outputTokens: v.outputTokens, costUsd: cost });
      const c = this.deps.store.getConversation(conversationId)!;
      this.deps.store.updateConversation(conversationId, { costUsd: c.costUsd + cost });
      return v.matched;
    };
    try {
      return await ask();
    } catch (e) {
      if (stopped(run) || !(e instanceof AiError) || e.kind !== "other") throw e;
      return ask();
    }
  }

  /** Mostra "digitando…" para o cliente e renova a cada 8 s (o WhatsApp apaga sozinho depois de uns 25 s). */
  private typing = new Map<string, unknown>();

  private startTyping(jid: string): void {
    if (this.typing.has(jid)) return;
    this.setActivity(jid, "IA pensando na resposta…");
    const tick = () => {
      void this.deps.wa.sendPresence(jid, "composing", 9000).catch(() => undefined);
      this.typing.set(jid, this.setTimer(tick, 8000));
    };
    tick();
  }

  private stopTyping(jid: string): void {
    const t = this.typing.get(jid);
    if (t === undefined) return;
    this.clearTimer(t);
    this.typing.delete(jid);
    this.setActivity(jid, null);
    void this.deps.wa.sendPresence(jid, "paused", 0).catch(() => undefined);
  }

  private findUnconfirmedMoney(conversationId: string, reply: string, state: ToolRunState): number[] {
    const allowed = new Set(state.money);
    // quantidade × preço que veio do sistema ("2 por R$ 19,80") também vale
    for (const v of state.money) for (let k = 2; k <= 24; k++) allowed.add(Math.round(v * k * 100) / 100);
    for (const m of this.deps.store.listMessages(conversationId, 30)) {
      const text = m.text ?? m.transcript ?? "";
      // o cliente escreve valor de qualquer jeito ("até 100 reais"); a IA pode repetir o que ele disse
      const values = m.origin === "consumidor" ? extractCustomerMoneyValues(text) : extractMoneyValues(text);
      for (const v of values) allowed.add(v);
    }
    return extractMoneyValues(reply).filter((v) => !allowed.has(v));
  }

  private async transcribeMessage(m: ChatMessage): Promise<boolean> {
    const store = this.deps.store;
    try {
      let media = store.getMedia(m.id);
      if (!media && m.waMessageId) {
        const fetched = await this.deps.wa.getMediaBase64(m.waMessageId, m.conversationId, false);
        if (fetched) {
          store.saveMedia(m.id, fetched.mimetype, Buffer.from(fetched.base64, "base64"));
          media = store.getMedia(m.id);
        }
      }
      if (!media) return false;
      const mp3 = await this.deps.transcode(media.data);
      const text = await this.deps.ai.transcribe(transcribeModelFor(this.s), mp3, "audio.mp3");
      const seconds = m.durationSec ?? 30;
      const cost = estimateTranscriptionCost(seconds);
      store.addUsage(this.now(), { transcriptionSeconds: seconds, costUsd: cost });
      const conv = store.getConversation(m.conversationId)!;
      store.updateConversation(conv.id, { costUsd: conv.costUsd + cost });
      if (!text) return false;
      const updated = store.updateMessage(m.id, { transcript: text });
      this.emit("message", updated);
      store.addAiAction(m.conversationId, { at: this.now(), label: `Transcreveu áudio${m.durationSec ? ` de ${Math.round(m.durationSec)} s` : ""}`, kind: "info" });
      return true;
    } catch (e) {
      if (isTransient(e)) throw e; // quem chamou tenta de novo depois
      if (e instanceof AiError && (e.kind === "no_credit" || e.kind === "invalid_key")) this.emit("aiError", e);
      this.log("warn", "não foi possível transcrever o áudio", e);
      return false;
    }
  }

  // ======================================================================== IA
  private historySize(): number {
    return Math.max(6, Math.min(100, Math.round(this.s.ai.historyMessages || 40)));
  }

  /** O atendimento de agora e o que é de antes dele. */
  private visit(conversationId: string): Visit {
    const size = this.historySize();
    return splitVisit(
      this.deps.store
        .listMessages(conversationId, size * 2 + 20)
        .filter((m) => m.origin !== "sistema" && m.status !== "deleted")
        .slice(-size),
    );
  }

  /** O cliente voltou depois de um tempo e só cumprimentou: o assunto antigo fica de fora. null = não é o caso. */
  private greetedVisit(conversationId: string): Visit | null {
    const c = this.deps.store.getConversation(conversationId);
    // pendência recente com a equipe: o "oi" pode ser o cliente esperando a resposta
    const handoffAt = this.deps.store.getKv<number>(`handoffAt:${conversationId}`) ?? 0;
    if (c?.state === "precisa_humano" && this.now() - handoffAt <= TRIAGE_STALE_MS) return null;
    const v = this.visit(conversationId);
    return v.old.length && v.onlyGreeting ? v : null;
  }

  private salesCache = new Map<string, { at: number; key: string; sales: NiveSale[] }>();

  /**
   * Vendas do cliente no ERP com os produtos citados nas mensagens. Só do cliente identificado nesta conversa.
   * null = não deu para consultar (não identificado, consulta desligada ou ERP fora do ar).
   */
  private async salesOf(conversationId: string, messages: ChatMessage[], since: number): Promise<NiveSale[] | null> {
    const list = this.deps.nive.listCustomerSales?.bind(this.deps.nive);
    if (!list || !this.s.accounts.enabled || this.asksAboutOtherPerson(conversationId)) return null;
    const customer = this.identity.verifiedCustomerId(conversationId);
    if (!customer) return null;
    const from = new Date(Math.max(since, this.now() - SALES_LOOKBACK_MS)).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
    const key = `${customer.id}|${from}`;
    let hit = this.salesCache.get(conversationId);
    if (!hit || hit.key !== key || this.now() - hit.at > SALES_TTL_MS) {
      try {
        hit = { at: this.now(), key, sales: await list(customer.id, from) };
      } catch (e) {
        this.log("warn", "não foi possível conferir as vendas do cliente", e);
        return null;
      }
      this.salesCache.set(conversationId, hit);
    }
    return salesOfTalkedProducts(hit.sales, messages);
  }

  /** Só o que a IA escreve: o texto do lojista e da equipe não muda. */
  private fewEmojis(conversationId: string, text: string): string {
    const recent = this.deps.store
      .listMessages(conversationId, 60)
      .filter((m) => m.origin === "ia" && m.status !== "deleted" && m.status !== "failed")
      .slice(-EMOJI_GAP);
    return limitEmojis(text, this.s.personality.emojis && !recent.some((m) => hasEmoji(m.text ?? "")) ? 1 : 0);
  }

  // ---------------------------------------------------------------- entender a loja e conferir a resposta
  private addCost(conversationId: string | null, used: { inputTokens: number; outputTokens: number }): void {
    const store = this.deps.store;
    const cost = estimateChatCost(activeModel(this.s), used.inputTokens, used.outputTokens);
    store.addUsage(this.now(), { inputTokens: used.inputTokens, outputTokens: used.outputTokens, costUsd: cost });
    const c = conversationId ? store.getConversation(conversationId) : null;
    if (c) store.updateConversation(c.id, { costUsd: c.costUsd + cost });
  }

  private savedProfile(): { profile: StoreProfile; at: number; text: string; kinds: string } | null {
    return this.deps.store.getKv("storeProfile");
  }

  /** O que a IA sabe da loja, para a tela de Ajustes. */
  storeMind(): StoreMind {
    const p = this.savedProfile();
    return { profile: p?.profile ?? null, profileAt: p?.at ?? null, lessons: listLessons(this.deps.store) };
  }

  removeLesson(id: string): StoreMind {
    removeLesson(this.deps.store, id);
    return this.storeMind();
  }

  private profileJob: Promise<void> | null = null;
  private profileFailedAt = -Infinity;

  /** Refaz o perfil se algo mudou (ou se o lojista pediu). Em segundo plano, não atrasa a resposta. */
  refreshProfile(force = false): Promise<void> {
    if (this.profileJob) return this.profileJob;
    const s = this.s;
    const index = catalogIndex(this.deps.store);
    if (!index.length && !s.personality.context.trim()) {
      return force ? Promise.reject(new Error("Conecte o Nive ERP ou escreva na Personalidade para a IA conhecer a loja.")) : Promise.resolve();
    }
    const text = JSON.stringify([s.personality.storeName, s.personality.context, activeRules(s.rules)]);
    const kinds = [...new Set(index.map((e) => e.tipo))].sort().join("|");
    const saved = this.savedProfile();
    const age = saved ? this.now() - saved.at : Infinity;
    const stale = !saved || saved.text !== text || age > PROFILE_MAX_AGE_MS || (saved.kinds !== kinds && (age > PROFILE_KINDS_MS || !saved.kinds));
    if (!force && (!stale || this.now() - this.profileFailedAt < PROFILE_RETRY_MS)) return Promise.resolve();
    this.profileJob = (async () => {
      try {
        const r = await buildStoreProfile(this.deps.ai, activeModel(s), { settings: s, index });
        this.addCost(null, r);
        this.deps.store.setKv("storeProfile", { profile: r.profile, at: this.now(), text, kinds });
        this.profileFailedAt = -Infinity;
      } catch (e) {
        this.profileFailedAt = this.now();
        this.log("warn", "não foi possível montar o perfil da loja", e);
        if (force) throw e;
      }
    })().finally(() => {
      this.profileJob = null;
    });
    return this.profileJob;
  }

  /** A loja, do jeito que as conferências precisam: Personalidade, regras, perfil, lições e catálogo. */
  private async aboutStore(): Promise<string> {
    const s = this.s;
    const rules = activeRules(s.rules).map((r) => `- Quando o cliente: ${r.when}. ${r.action === "chamar" ? "Chamar a equipe." : ""} ${r.instruction}`.trim());
    return [
      `Nome: ${s.personality.storeName.trim() || "(não informado)"}. Tom: ${s.personality.tone}. ${s.personality.emojis ? "Emoji só de vez em quando." : "Sem emojis."}`,
      ...friendlySeller(s),
      ...(rules.length ? ["Regras da loja:", ...rules] : []),
      ...(s.personality.context.trim() ? [`Personalidade (escrita pelo lojista):\n${s.personality.context.trim().slice(0, 3000)}`] : []),
      ...describeStore(this.savedProfile()?.profile, s.ai.learnFromStore === false ? [] : listLessons(this.deps.store)),
      (await this.catalog.get()) ?? "(catálogo ainda não lido)",
    ].join("\n");
  }

  /** null = conferência desligada ou sem resultado: valem as travas do código. */
  private async reviewDraft(conversationId: string, reply: string, state: ToolRunState): Promise<ReviewVerdict | null> {
    if (this.s.ai.reviewReplies === false) return null;
    try {
      const v = await reviewReply(this.deps.ai, activeModel(this.s), {
        store: await this.aboutStore(),
        consulted: [...state.actions.map((a) => `- ${a.label}`), ...[...state.products.values()].slice(0, 15).map((p) => `- Produto do sistema: ${prettyName(p.description)}`)].join("\n"),
        history: this.buildHistory(conversationId, true, this.greetedVisit(conversationId)),
        reply,
        now: new Date(this.now()).toLocaleString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
      });
      this.addCost(conversationId, v);
      return v;
    } catch (e) {
      this.log("warn", "não foi possível conferir se a resposta faz sentido", e);
      return null;
    }
  }

  /**
   * Confere se a resposta faz sentido para a loja e para o cliente. Reprovada, a IA refaz uma vez (só o texto,
   * se já fez alguma ação). Se o erro grave continuar, nada é enviado e a equipe é chamada.
   */
  private async checkSense(
    conversationId: string,
    first: { reply: string | null; state: ToolRunState },
    run: Run,
    redo: (why: string, textOnly: boolean) => Promise<{ reply: string | null; state: ToolRunState }>,
  ): Promise<{ reply: string | null; state: ToolRunState }> {
    if (!first.reply || first.state.noReply) return first;
    const verdict = await this.reviewDraft(conversationId, first.reply, first.state);
    if (!verdict || verdict.ok || stopped(run)) return first;
    this.log("info", "refazendo resposta da IA: não fazia sentido para a loja ou para o cliente");
    const block = (result: { reply: string | null; state: ToolRunState }, problem: string) => {
      const state = result.state;
      state.photos = [];
      state.sendLocation = false;
      state.noReply = null;
      state.actions.push({ label: `Não enviou a resposta: ${problem || "não fazia sentido"}`, kind: "handoff" });
      state.handoffReason ??= `${REVIEW_BLOCKED_REASON}${problem ? `: ${problem}` : ""}`.slice(0, 200);
      return { reply: null, state };
    };
    // reserva, cancelamento ou equipe chamada: repetir a rodada repetiria a ação
    const acted = Boolean(first.state.sideEffect || first.state.handoffReason || first.state.triageResolved || first.state.reserveFailed);
    const again = await redo(redoInstruction(verdict.problem, first.reply), acted).catch((e) => {
      this.log("warn", "não foi possível refazer a resposta", e);
      return null;
    });
    if (stopped(run)) return first;
    if (!again || (!again.reply && !again.state.noReply && !again.state.photos.length)) return verdict.serious ? block(first, verdict.problem) : first;
    if (acted) for (const v of again.state.money) first.state.money.add(v);
    else again.state.actions.unshift(...first.state.actions);
    // só o texto foi refeito: as ações e as fotos continuam sendo as da primeira rodada
    const result = acted ? { reply: again.reply, state: first.state } : again;
    if (!result.reply) return result;
    const second = await this.reviewDraft(conversationId, result.reply, result.state);
    return second?.serious && !stopped(run) ? block(result, second.problem) : result;
  }

  /** Atendimentos em que a equipe respondeu depois da IA, sem dados nem valores. */
  private teamExamples(since: number): TeamExample[] {
    const out: TeamExample[] = [];
    for (const c of this.deps.store.listConversations("todas").slice(0, 80)) {
      if (c.state === "ignorado" || this.isRecentlyPersonal(c.id)) continue;
      const msgs = this.deps.store.listMessages(c.id, 60).filter((m) => m.origin !== "sistema" && m.status !== "deleted" && m.status !== "failed");
      const team = msgs.findLastIndex((m) => (m.origin === "humano_app" || m.origin === "humano_celular") && m.kind === "text" && m.createdAt > since);
      if (team < 0) continue;
      const before = splitVisit(msgs.slice(0, team + 1)).current.slice(0, -1);
      const said = (origin: ChatMessage["origin"]) => {
        const m = before.filter((x) => x.origin === origin).at(-1);
        return m ? cleanExample(m.transcript ?? m.text ?? "") : "";
      };
      const example = { customer: said("consumidor"), ai: said("ia"), team: cleanExample(msgs[team]!.text ?? "") };
      // só onde a IA estava atendendo: conversa pessoal do dono não ensina nada
      if (example.customer && example.ai && example.team.length >= 15) out.push(example);
    }
    return out.slice(0, 12);
  }

  /** Aprende princípios com a equipe. Uma vez por dia e só com exemplos novos. */
  async learnFromTeam(): Promise<void> {
    const store = this.deps.store;
    if (this.s.ai.learnFromStore === false || this.deps.blockedReason()) return;
    const last = store.getKv<number>("lessonsAt") ?? 0;
    if (this.now() - last < LESSONS_EVERY_MS) return;
    const examples = this.teamExamples(last);
    if (examples.length < LESSONS_MIN) return;
    // conta mesmo se falhar: não fica gastando em tentativas seguidas
    store.setKv("lessonsAt", this.now());
    try {
      const r = await findLessons(this.deps.ai, activeModel(this.s), { store, about: await this.aboutStore(), examples });
      this.addCost(null, r);
      const added = addLessons(store, r.texts, this.now());
      if (added.length) this.log("info", `a IA aprendeu com a equipe: ${added.length} lição(ões)`);
    } catch (e) {
      this.log("warn", "não foi possível aprender com a equipe", e);
    }
  }

  // ---------------------------------------------------------------- apelidos pesquisados na web
  private canSearchWeb(): boolean {
    return this.s.ai.webNicknames !== false && Boolean(this.deps.ai.webSearch) && webSearchProvider(this.s) !== null;
  }

  /** O que a última pesquisa deste atendimento achou na loja (null = ainda não pesquisou). */
  private nicknameFound(conversationId: string): string[] | null {
    const v = this.deps.store.getKv<{ at: number; ids: string[] }>(`nicknameFound:${conversationId}`);
    return v && this.now() - v.at < NEW_VISIT_GAP_MS ? v.ids : null;
  }

  /** Nas últimas falas, o cliente usou um apelido que a loja não conhece e ninguém pesquisou ainda. */
  private needsNicknameSearch(conversationId: string, state: ToolRunState): boolean {
    if (state.nicknameSearched || state.sideEffect || state.handoffReason || state.noReply) return false;
    const asked = this.visit(conversationId)
      .current.filter((m) => m.origin === "consumidor")
      .slice(-3)
      .filter((m) => looksLikeNickname(m.transcript ?? m.text ?? ""))
      .at(-1);
    if (!asked) return false;
    const searched = this.deps.store.getKv<number>(`nicknameAsked:${conversationId}`) ?? 0;
    return searched < asked.createdAt && !matchNicknames(trustedNicknames(this.deps.store), asked.transcript ?? asked.text ?? "").length;
  }

  private async searchNickname(conversationId: string, apelido: string, tipo: string): Promise<WebProduct[] | null> {
    const p = webSearchProvider(this.s);
    const ai = this.deps.ai;
    if (!this.canSearchWeb() || !p || !ai.webSearch) return null;
    const store = this.deps.store;
    // conta como pesquisado mesmo se falhar: não fica insistindo na mesma mensagem
    store.setKv(`nicknameAsked:${conversationId}`, this.now());
    const model = modelFor(this.s, p);
    try {
      return await searchNicknameOnWeb(
        {
          store,
          now: this.now,
          search: (input) => ai.webSearch!(model, input),
          onUsage: (r) => {
            const cost = estimateChatCost(model, r.inputTokens, r.outputTokens) + r.searches * WEB_SEARCH_USD;
            store.addUsage(this.now(), { inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: cost });
            const c = store.getConversation(conversationId);
            if (c) store.updateConversation(conversationId, { costUsd: c.costUsd + cost });
          },
        },
        apelido,
        tipo,
      );
    } catch (e) {
      this.log("warn", "a pesquisa do apelido na web falhou", e);
      return null;
    }
  }

  /**
   * O apelido só é guardado quando a loja perguntou com o nome E o apelido ("É o Atheeri, o da abelhinha?") e o
   * cliente confirmou. "Sim" para a foto ou para separar não vale. Se a web apontou outro produto, também não.
   */
  private nicknameConfirmed(conversationId: string, apelido: string, product: NiveProduct): boolean {
    const found = this.nicknameFound(conversationId);
    // [] = a web achou qual é, mas a loja não tem: nenhum produto daqui pode ficar com o apelido
    if (found && !found.includes(product.id)) return false;
    const turn = this.currentTurn(conversationId);
    if (!turn.lastStore || !turn.current.some((t) => accepts(t))) return false;
    const nick = coreWords(apelido);
    return splitSentences(turn.lastStore).some((s) => isQuestion(s) && namesProduct(s, product.description, product.brand) && wordsMatch(nick, coreWords(s)));
  }

  /** A resposta pergunta quantas unidades, mas o produto só tem 1 disponível. Devolve o nome dele. */
  private async needlessQuantity(conversationId: string, reply: string, state: ToolRunState): Promise<string | null> {
    if (!asksQuantity(reply)) return null;
    const known = new Map<string, string>(catalogIndex(this.deps.store).map((e) => [e.id, e.nome]));
    for (const p of state.products.values()) known.set(p.id, p.description);
    const items = [...known].map(([id, name]) => ({ id, name }));
    // sem produto na resposta ("quantas você quer?"), vale o último citado neste atendimento
    const recent = this.visit(conversationId).current.slice(-4).reverse();
    for (const text of [reply, ...recent.map((m) => m.transcript ?? m.text ?? "")]) {
      const found = bestMentioned(text, items, (x) => x.name);
      if (!found.length) continue;
      if (found.length > 3) return null; // citação vaga: não dá para saber qual é
      for (const f of found) {
        // estoque sempre relido: pode ter mudado desde a busca
        const p = await this.deps.nive.getProduct(f.id).catch(() => null);
        if (!p || !onlyOneAvailable(p, (v) => this.deps.store.reservedQuantity(v, this.now(), conversationId))) return null;
      }
      return prettyName(found[0]!.name);
    }
    return null;
  }

  /**
   * "keepFirst": mantém as mensagens da loja antes da primeira do cliente (a triagem precisa delas).
   * "only": usa só as mensagens deste atendimento.
   */
  private buildHistory(conversationId: string, keepFirst = false, only: Visit | null = null): AiMessage[] {
    const msgs = only ? only.current : ((v) => [...v.old, ...v.current])(this.visit(conversationId));
    const out: AiMessage[] = [];
    let prevAt: number | null = null;
    for (const m of msgs) {
      let content: string;
      const raw = m.transcript ?? m.text ?? "";
      if (m.kind === "audio") content = raw ? `(áudio) ${raw}` : "(áudio que não foi possível entender)";
      else if (m.kind === "image" && m.origin === "ia") content = raw || `Foto enviada: ${m.fileName ?? "produto"}`;
      else if (m.kind === "image") content = `[imagem]${raw ? " " + raw : ""}`;
      else if (m.kind === "sticker") content = "[figurinha]";
      else if (m.kind === "video") content = `[vídeo]${raw ? " " + raw : ""}`;
      else if (m.kind === "document") content = `[documento${m.fileName ? " " + m.fileName : ""}]`;
      else if (m.kind === "location") content = `[localização] ${raw}`;
      else if (m.kind === "contact") content = `[contato] ${raw}`;
      else content = raw;
      // CPF e datas nunca vão para a IA
      content = guardText(content).safeText;
      if (!content.trim()) continue;
      // marca intervalos longos para a IA saber que a conversa foi retomada outro dia
      if (prevAt !== null && m.createdAt - prevAt >= NEW_VISIT_GAP_MS) {
        const d = new Date(m.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
        content = `(conversa retomada em ${d}) ${content}`;
      }
      prevAt = m.createdAt;
      if (m.origin === "consumidor") {
        // foto recente do cliente: a IA vê a imagem para identificar o produto
        const img = m.kind === "image" && this.now() - m.createdAt < 30 * 60_000 ? this.imageForAi(m.id) : null;
        out.push({ role: "user", content: img ? [{ type: "text", text: content }, { type: "image_url", image_url: { url: img, detail: "low" } }] : content });
      }
      else out.push({ role: "assistant", content: m.origin === "ia" ? content : `(resposta da equipe da loja) ${content}` });
    }
    // corta as mais antigas se o texto passar do limite (sempre mantém as mais recentes)
    let total = out.reduce((n, m) => n + messageText(m).length, 0);
    while (out.length > 4 && total > HISTORY_CHAR_BUDGET) total -= messageText(out.shift()!).length;
    while (!keepFirst && out.length && out[0]!.role === "assistant") out.shift();
    return out;
  }

  private async runAi(
    conversationId: string,
    readOnly: boolean,
    extraInstruction?: string,
    triage: string | null = null,
    opts: { run?: Run; canSkip?: boolean; rules?: StoreRule[] } = {},
  ): Promise<{ reply: string | null; state: ToolRunState }> {
    const canSkip = Boolean(opts.canSkip) && !readOnly;
    const store = this.deps.store;
    const s = this.s;
    const conv = store.getConversation(conversationId)!;
    const session = this.identity.load(conversationId);
    const verified = this.identity.verifiedCustomerId(conversationId);
    // só cumprimentou: a IA nem recebe o assunto antigo (conversa, reservas, preferências) e espera o cliente falar
    const greeted = this.greetedVisit(conversationId);
    const visit = this.visit(conversationId);
    void this.refreshProfile().catch(() => undefined);
    const system = buildSystemPrompt({
      settings: s,
      now: new Date(this.now()),
      identity: verified ? { name: verified.name, by: verified.by } : null,
      awaitingBirthDate: Boolean(session.pending),
      blocked: Boolean(session.blockedUntil),
      storeExamples: this.storeExamples(),
      customerNotes: greeted ? [] : this.getCustomerNotes(conversationId),
      catalogSummary: await this.catalog.get(),
      nicknames: trustedNicknames(store),
      webNicknames: this.canSearchWeb(),
      // só cumprimentou: o perfil não vira convite para oferecer
      profile: greeted ? null : this.savedProfile()?.profile,
      lessons: greeted || s.ai.learnFromStore === false ? [] : listLessons(store),
      reservations: greeted ? undefined : this.reservationContext(conversationId),
      autoMessagesOff: this.autoMessagesOff(conversationId),
      canSkipReply: canSkip,
    });
    const messages: AiMessage[] = [{ role: "system", content: system }, ...this.buildHistory(conversationId, false, greeted)];
    if (greeted) messages.push({ role: "system", content: greetingInstruction() });
    else if (visit.old.length) {
      const sales = describeSales(await this.salesOf(conversationId, visit.old, visit.old[0]!.createdAt));
      messages.push({ role: "system", content: newVisitInstruction(visit, sales) });
    }
    if (triage) messages.push({ role: "system", content: triageInstruction(triage) });
    // depois da orientação da pendência: a regra da loja vale mais que "responda o que conseguir"
    if (opts.rules?.length) messages.push({ role: "system", content: rulesInstruction(opts.rules) });
    if (extraInstruction) messages.push({ role: "system", content: extraInstruction });
    // assunto que a loja quer atender pessoalmente: a IA não reserva nada nessa resposta
    const teamOnly = Boolean(opts.rules?.some((r) => r.action === "chamar"));
    const tools = toolsFor(s, readOnly, Boolean(triage), Boolean(this.storeLocation()), canSkip, this.canSearchWeb())
      .filter((t) => !teamOnly || t.name !== "reservar_produto")
      // sem pedido, não há o que consultar (a não ser que uma regra da loja valha para o cumprimento)
      .filter(() => !greeted || Boolean(opts.rules?.length));
    let quantityChecked = false;
    let nicknameAsked = false;
    const state = newRunState();
    let inTok = 0;
    let outTok = 0;
    let reply: string | null = null;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // alguém assumiu: não gasta mais nada nem executa mais nenhuma ação
      if (opts.run && stopped(opts.run)) break;
      const last = round === MAX_TOOL_ROUNDS - 1;
      // última rodada: pede a resposta ao cliente em vez de mais buscas (senão a conversa ia para humano sem resposta)
      if (last) messages.push({ role: "system", content: "Pare de usar ferramentas e responda ao cliente agora, com o que você já encontrou." });
      const res = await this.deps.ai.chat(activeModel(s), messages, tools);
      inTok += res.inputTokens;
      outTok += res.outputTokens;
      if (!res.toolCalls.length || last) {
        reply = res.content ? this.fewEmojis(conversationId, cleanReply(res.content)) || null : null;
        // pediu por apelido e a IA ia responder sem pesquisar: pesquisa antes
        if (reply && !last && !nicknameAsked && tools.some((t) => t.name === "pesquisar_apelido") && this.needsNicknameSearch(conversationId, state)) {
          nicknameAsked = true;
          state.photos = [];
          reply = null;
          messages.push({
            role: "system",
            content: "Seu rascunho não foi enviado: o cliente pediu um produto por apelido ou pela aparência, e você ainda não confirmou qual é. Use pesquisar_apelido agora e só depois responda.",
          });
          continue;
        }
        // perguntou a quantidade de algo que só tem 1: refaz só o texto, uma vez
        const single = reply && !last && !quantityChecked ? await this.needlessQuantity(conversationId, reply, state) : null;
        if (single) {
          quantityChecked = true;
          this.log("info", "refazendo resposta da IA: perguntou a quantidade de um produto com 1 unidade");
          // o rascunho vai na orientação: como fala da loja, o Claude continuaria o texto em vez de refazer
          messages.push({
            role: "system",
            content: `Seu rascunho não foi enviado, porque pergunta a quantidade e só há 1 unidade disponível de ${single}. Responda de novo ao cliente sem perguntar a quantidade (é 1) e mantenha o resto. Rascunho: "${reply}"`,
          });
          continue;
        }
        break;
      }
      messages.push({ role: "assistant", content: res.content, tool_calls: res.toolCalls, ...(res.raw !== undefined ? { raw: res.raw } : {}) });
      for (const call of res.toolCalls) {
        if (opts.run && stopped(opts.run)) break;
        let output: unknown;
        try {
          if (teamOnly && call.function.name === "reservar_produto") {
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify({ resultado: "SO_A_EQUIPE", instrucao: "Nada foi reservado. A equipe já foi chamada e cuida disso; não diga que está separado." }),
            });
            continue;
          }
          output = await runTool(call.function.name, call.function.arguments, {
            conversationId,
            phone: conv.phone,
            settings: s,
            store,
            nive: this.deps.nive,
            identity: this.identity,
            now: this.now,
            offered: this.getOffered(conversationId),
            searchNickname: (apelido, tipo) => this.searchNickname(conversationId, apelido, tipo),
            requestDraft: (item, name) => !readOnly && addDraftRequestItem(store, conversationId, item, name, this.now()),
            draftItemDone: (variantId) => !readOnly && removeDraftRequestItem(store, conversationId, variantId, this.now()),
            dropDraft: () => {
              const turn = this.currentTurn(conversationId);
              const gaveUp = acceptsCancel(turn.current, turn.lastStore) || turn.current.some(asksToCancel);
              return !readOnly && gaveUp && clearDraftRequest(store, conversationId, this.now());
            },
            nicknameFound: (ids) => store.setKv(`nicknameFound:${conversationId}`, { at: this.now(), ids }),
            nicknameConfirmed: (apelido, product) => this.nicknameConfirmed(conversationId, apelido, product),
            addNote: (note) => !readOnly && this.addCustomerNote(conversationId, note),
            learnNickname: (apelido, termo, productId) =>
              !readOnly && Boolean(addNickname(store, { apelido, termo, origem: "ia", produtoId: productId }, this.now())),
            asksAboutOtherPerson: () => this.asksAboutOtherPerson(conversationId),
            askedToCancelSince: (at) => {
              const turn = this.currentTurn(conversationId);
              return (
                acceptsCancel(turn.current, turn.lastStore) ||
                store.listMessages(conversationId, 60).some((m) => m.origin === "consumidor" && m.createdAt > at && asksToCancel(m.transcript ?? m.text ?? ""))
              );
            },
            askedMoreSince: (at) =>
              store.listMessages(conversationId, 60).some((m) => m.origin === "consumidor" && m.createdAt > at && asksForMore(m.transcript ?? m.text ?? "")),
            wantsStockNotice: () => this.customerWantsStockNotice(conversationId),
            mustReply: () => this.mustReplyReason(conversationId),
            triageReason: triage,
            customerDroppedIt: () => customerDroppedIt(this.currentTurn(conversationId).current),
            askedStoreCredit: () => this.currentTurn(conversationId).current.some((t) => STORE_CREDIT_RE.test(t)),
            addWaitlist: (productId, description) => !readOnly && this.addWaitlist(conversationId, productId, description),
            activity: (label) => !readOnly && this.setActivity(conversationId, label),
            reserve: (input) => this.createReservation(conversationId, input),
            activeReservations: () =>
              store
                .listReservations(300)
                .filter((r) => r.conversationId === conversationId && ["pending_approval", "created", "failed"].includes(r.status)),
            cancelReservation: (id) => this.cancelReservation(id, "cliente"),
            setAutoMessages: (on) => !readOnly && this.setAutoMessages(conversationId, on, "cliente"),
          }, state);
        } catch (e) {
          console.error(`[ferramenta ${call.function.name}]`, (e as Error).message);
          this.log("warn", `falha na ferramenta ${call.function.name}`, e);
          output = { erro: "Falha ao consultar o sistema da loja", instrucao: "Diga que não conseguiu consultar agora e use transferir_para_humano." };
          state.actions.push({ label: `Falha em ${call.function.name}`, kind: "error" });
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) });
      }
      if (state.noReply) {
        // fez algo que o cliente precisa saber: aí a resposta é obrigatória
        if (state.sideEffect || state.handoffReason || state.reserveFailed || state.photos.length || state.sendLocation) state.noReply = null;
        else break;
      }
    }

    if (reply && !readOnly) this.rememberOffered(conversationId, reply, state);
    const cost = estimateChatCost(activeModel(s), inTok, outTok);
    store.addUsage(this.now(), { inputTokens: inTok, outputTokens: outTok, costUsd: cost });
    const c = store.getConversation(conversationId)!;
    store.updateConversation(conversationId, { costUsd: c.costUsd + cost });
    this.emit("usage");
    return { reply, state };
  }

  /** "Sugestão da IA" no campo de resposta: só leitura, nada é enviado. */
  async suggestReply(conversationId: string): Promise<string> {
    const { reply, state } = await this.runAi(conversationId, true);
    if (!reply) return "";
    const verdict = await this.reviewDraft(conversationId, reply, state);
    if (!verdict || verdict.ok) return reply;
    const again = await this.runAi(conversationId, true, redoInstruction(verdict.problem, reply)).catch(() => null);
    // quem decide o envio é a pessoa, mas um erro grave não vira sugestão
    return again?.reply ?? (verdict.serious ? "" : reply);
  }

  // ======================================================================== envio
  private async withInFlight<T>(fn: () => Promise<T & { waMessageId: string | null }>): Promise<T & { waMessageId: string | null }> {
    this.inFlightCount++;
    try {
      const r = await fn();
      if (r.waMessageId) {
        this.inFlight.add(r.waMessageId);
        const id = r.waMessageId;
        this.setTimer(() => this.inFlight.delete(id), 30_000);
      }
      return r;
    } finally {
      this.inFlightCount--;
    }
  }

  /**
   * Envia um texto da IA. "allowed" é conferido logo antes do envio, depois de todas as esperas: se alguém
   * assumiu (ou a conversa mudou), nada é gravado nem enviado e o resultado é null.
   */
  private async sendAiText(
    conversationId: string,
    text: string,
    opts: { countsAsAiReply: boolean; allowed?: () => boolean },
  ): Promise<ChatMessage | null> {
    const store = this.deps.store;
    const allowed = opts.allowed ?? (() => !this.isHeld(conversationId));
    // já está "digitando" desde que a IA começou; fora disso, mostra um instante antes de enviar
    if (allowed() && !this.typing.has(conversationId)) {
      const typingMs = Math.min(4000, 800 + text.length * 25);
      await this.deps.wa.sendPresence(conversationId, "composing", typingMs);
    }
    await this.settleFromMe(conversationId);
    if (!allowed()) {
      if (!this.typing.has(conversationId)) void this.deps.wa.sendPresence(conversationId, "paused", 0).catch(() => undefined);
      return null;
    }
    const msg = store.insertMessage({ conversationId, origin: "ia", kind: "text", text, status: "pending", createdAt: this.stamp(conversationId) });
    this.emit("message", msg);
    try {
      const r = await this.withInFlight(() => this.deps.wa.sendText(conversationId, text));
      const sent = store.updateMessage(msg.id, { waMessageId: r.waMessageId, status: "sent" });
      this.emit("message", sent);
      const conv = store.getConversation(conversationId)!;
      const updated = store.updateConversation(conversationId, {
        lastMessageAt: this.now(),
        lastPreview: text.slice(0, 140),
        lastOrigin: "ia",
        ...(opts.countsAsAiReply ? { aiRepliesCount: conv.aiRepliesCount + 1 } : {}),
      });
      if (opts.countsAsAiReply) store.addUsage(this.now(), { aiReplies: 1 });
      this.emit("conversation", updated);
      this.emit("usage");
      return sent;
    } catch (e) {
      const failed = store.updateMessage(msg.id, { status: "failed" });
      this.emit("message", failed);
      throw e;
    }
  }

  /**
   * Envia a foto de um produto. Com "caption", a resposta da IA vai como legenda (conta como resposta);
   * sem legenda, só a foto. O nome do produto fica guardado para o histórico da IA.
   */
  private async sendAiMedia(conversationId: string, url: string, productName: string, caption: string | null, allowed: () => boolean): Promise<void> {
    const store = this.deps.store;
    // baixa a foto uma vez: o mesmo arquivo vai para o cliente e fica visível na conversa do app
    const img = await (this.deps.fetchImage ?? defaultFetchImage)(url).catch(() => null);
    await this.settleFromMe(conversationId);
    if (!allowed()) return;
    const mime = img?.mime ?? "image/jpeg";
    const msg = store.insertMessage({
      conversationId,
      origin: "ia",
      kind: "image",
      text: caption,
      fileName: prettyName(productName),
      mediaMime: mime,
      hasMedia: Boolean(img),
      status: "pending",
      createdAt: this.stamp(conversationId),
    });
    if (img) store.saveMedia(msg.id, mime, img.data);
    this.emit("message", msg);
    try {
      const media = img ? img.data.toString("base64") : url;
      const r = await this.withInFlight(() => this.deps.wa.sendMedia(conversationId, { mediatype: "image", mimetype: mime, media, caption: caption ?? "" }));
      this.emit("message", store.updateMessage(msg.id, { waMessageId: r.waMessageId, status: "sent" }));
      if (caption) {
        const conv = store.getConversation(conversationId)!;
        const updated = store.updateConversation(conversationId, {
          lastMessageAt: this.now(),
          lastPreview: `Foto: ${caption.slice(0, 130)}`,
          lastOrigin: "ia",
          aiRepliesCount: conv.aiRepliesCount + 1,
        });
        store.addUsage(this.now(), { aiReplies: 1 });
        this.emit("conversation", updated);
        this.emit("usage");
      }
    } catch {
      this.emit("message", store.updateMessage(msg.id, { status: "failed" }));
    }
  }

  /** "Apagar para todos" uma mensagem que a loja enviou (pela IA, pelo app ou pelo celular). */
  async deleteMessage(messageId: string): Promise<ChatMessage> {
    const store = this.deps.store;
    const m = store.getMessage(messageId);
    if (!m) throw new Error("Mensagem não encontrada");
    if (m.origin === "consumidor" || m.origin === "sistema") throw new Error("Só dá para apagar mensagens enviadas pela loja.");
    if (m.status === "deleted") return m;
    if (!m.waMessageId || m.status !== "sent") throw new Error("Essa mensagem não chegou a ser enviada.");
    await this.deps.wa.deleteForEveryone(m.conversationId, m.waMessageId);
    const updated = store.updateMessage(m.id, { status: "deleted" });
    this.emit("message", updated);
    return updated;
  }

  /** Apaga a conversa do app (não apaga no celular). Se o cliente escrever de novo, começa uma conversa nova. */
  deleteConversation(conversationId: string): void {
    if (this.running.has(conversationId)) throw new Error("A IA está respondendo esta conversa agora. Tente de novo em alguns segundos.");
    this.deleteMany([conversationId]);
  }

  /**
   * Apaga todas as conversas do app (não apaga no celular). Ficam as que têm reserva em aberto: o cliente
   * ainda pode precisar ser avisado sobre ela.
   */
  deleteAllConversations(): { deleted: number; kept: number } {
    const store = this.deps.store;
    const open = store.conversationsWithOpenReservation();
    const all = store.listConversationIds();
    const ids = all.filter((id) => !open.has(id));
    if (this.inFlightCount > 0 || ids.some((id) => this.running.has(id)))
      throw new Error("Há uma resposta sendo preparada ou enviada agora. Nada foi apagado. Tente de novo em alguns segundos.");
    this.deleteMany(ids);
    return { deleted: ids.length, kept: all.length - ids.length };
  }

  private deleteMany(ids: string[]): void {
    this.deps.store.deleteConversations(ids);
    for (const id of ids) {
      this.cancelSchedule(id);
      this.typingUntil.delete(id);
      this.stopTyping(id);
      this.rerun.delete(id);
      this.regenerations.delete(id);
      this.returnedAt.delete(id);
      this.checkedRules.delete(id);
      this.salesCache.delete(id);
      // uma mensagem automática que ainda está em conferência não pode sair depois
      this.bumpEpoch(id);
    }
    for (const id of ids) this.emit("conversationDeleted", id);
  }

  /** O cliente (ou o celular da loja) apagou uma mensagem para todos. */
  handleRevoke(remoteJid: string, waMessageId: string): void {
    const store = this.deps.store;
    const m = store.getMessageByWaId(waMessageId);
    // só aceita apagar mensagem da mesma conversa
    if (!m || m.conversationId !== remoteJid || m.status === "deleted") return;
    this.emit("message", store.updateMessage(m.id, { status: "deleted" }));
  }

  /** Mensagem digitada pelo lojista no app. */
  async sendHumanText(conversationId: string, text: string, author: string, quotedMessageId?: string): Promise<ChatMessage> {
    const q = quotedMessageId ? this.deps.store.getMessage(quotedMessageId) : null;
    if (!q?.waMessageId || q.conversationId !== conversationId)
      return this.sendHuman(conversationId, { kind: "text", text }, author, (jid) => this.deps.wa.sendText(jid, text));
    const quoted: QuotedMessage = {
      waMessageId: q.waMessageId,
      kind: q.kind,
      text: (q.transcript ?? q.text)?.slice(0, 300) ?? null,
      fromMe: q.origin !== "consumidor",
    };
    return this.sendHuman(conversationId, { kind: "text", text, quoted }, author, (jid) =>
      this.deps.wa.sendText(jid, text, undefined, { waMessageId: quoted.waMessageId, fromMe: quoted.fromMe, text: quoted.text ?? preview(q) }),
    );
  }

  /** A loja reage a uma mensagem (emoji vazio tira). Não conta como resposta: a IA continua atendendo. */
  async reactToMessage(messageId: string, emoji: string): Promise<ChatMessage> {
    const m = this.deps.store.getMessage(messageId);
    if (!m?.waMessageId || m.status === "deleted") throw new Error("Não dá para reagir a esta mensagem.");
    const wa = this.deps.wa;
    if (!wa.sendReaction) throw new Error("Este WhatsApp não envia reações.");
    const target = m.waMessageId;
    await this.withInFlight(() => wa.sendReaction!(m.conversationId, target, m.origin !== "consumidor", emoji));
    const updated = this.deps.store.setReaction(m.id, "store", emoji);
    this.emit("message", updated);
    return updated;
  }

  async sendHumanSticker(conversationId: string, sticker: { mime: string; data: Uint8Array }, author: string): Promise<ChatMessage> {
    const data = Buffer.from(sticker.data);
    return this.sendHuman(conversationId, { kind: "sticker", text: null, mediaMime: sticker.mime, data }, author, (jid) =>
      this.deps.wa.sendSticker(jid, data.toString("base64")),
    );
  }

  async sendHumanMedia(conversationId: string, media: { fileName: string; mime: string; base64: string; caption?: string }, author: string): Promise<ChatMessage> {
    const mediatype = media.mime.startsWith("image/") ? "image" : media.mime.startsWith("video/") ? "video" : "document";
    const kind = mediatype === "image" ? "image" : mediatype === "video" ? "video" : "document";
    return this.sendHuman(
      conversationId,
      { kind, text: media.caption ?? null, mediaMime: media.mime, fileName: media.fileName, data: Buffer.from(media.base64, "base64") },
      author,
      (jid) => this.deps.wa.sendMedia(jid, { mediatype, mimetype: media.mime, media: media.base64, fileName: media.fileName, caption: media.caption }),
    );
  }

  /** A localização salva nas Configurações, ou null se a loja não cadastrou. */
  storeLocation(): { latitude: number; longitude: number; name: string; address: string } | null {
    const l = this.s.location;
    if (!l || l.latitude == null || l.longitude == null) return null;
    return { latitude: l.latitude, longitude: l.longitude, name: l.name.trim() || this.s.personality.storeName.trim(), address: l.address.trim() };
  }

  /** Envia o pino da loja: pela IA (quando o cliente pergunta onde fica) ou pelo botão da equipe. */
  async sendStoreLocation(conversationId: string, by: "ia" | "humano", author = ""): Promise<ChatMessage> {
    const loc = this.storeLocation();
    if (!loc) throw new Error("Cadastre a localização da loja em Configurações → Como a loja fala.");
    const wa = this.deps.wa;
    if (!wa.sendLocation) throw new Error("Este WhatsApp não envia localização.");
    const text = [loc.name, loc.address].filter(Boolean).join(" · ") || null;
    const geo = { lat: loc.latitude, lng: loc.longitude };
    if (by === "humano") {
      return this.sendHuman(conversationId, { kind: "location", text, geo }, author, (jid) => wa.sendLocation!(jid, loc));
    }
    const store = this.deps.store;
    const msg = store.insertMessage({ conversationId, origin: "ia", kind: "location", text, geo, status: "pending", createdAt: this.stamp(conversationId) });
    this.emit("message", msg);
    try {
      const r = await this.withInFlight(() => wa.sendLocation!(conversationId, loc));
      const sent = store.updateMessage(msg.id, { status: "sent", waMessageId: r.waMessageId });
      this.emit("message", sent);
      this.emit("conversation", store.updateConversation(conversationId, { lastMessageAt: this.now(), lastPreview: "📍 Localização da loja", lastOrigin: "ia" }));
      return sent;
    } catch (e) {
      this.emit("message", store.updateMessage(msg.id, { status: "failed" }));
      throw e;
    }
  }

  async sendHumanAudio(conversationId: string, base64: string, mime: string, author: string): Promise<ChatMessage> {
    return this.sendHuman(
      conversationId,
      { kind: "audio", text: null, mediaMime: mime, data: Buffer.from(base64, "base64") },
      author,
      (jid) => this.deps.wa.sendAudio(jid, base64),
    );
  }

  async resendSticker(conversationId: string, messageId: string, author: string): Promise<ChatMessage> {
    const media = this.deps.store.getMedia(messageId);
    if (!media) throw new Error("Figurinha não disponível; abra-a na conversa primeiro.");
    const b64 = Buffer.from(media.data).toString("base64");
    return this.sendHuman(
      conversationId,
      { kind: "sticker", text: null, mediaMime: media.mime, data: Buffer.from(media.data) },
      author,
      (jid) => this.deps.wa.sendSticker(jid, b64),
    );
  }

  private async sendHuman(
    conversationId: string,
    content: { kind: ChatMessage["kind"]; text: string | null; mediaMime?: string; fileName?: string; data?: Buffer; geo?: { lat: number; lng: number }; quoted?: QuotedMessage },
    author: string,
    send: (jid: string) => Promise<{ waMessageId: string | null }>,
  ): Promise<ChatMessage> {
    const store = this.deps.store;
    const conv = store.getConversation(conversationId);
    if (!conv) throw new Error("Conversa não encontrada");
    const msg = store.insertMessage({
      conversationId,
      origin: "humano_app",
      kind: content.kind,
      text: content.text,
      mediaMime: content.mediaMime ?? null,
      hasMedia: Boolean(content.data),
      fileName: content.fileName ?? null,
      geo: content.geo ?? null,
      quoted: content.quoted ?? null,
      status: "pending",
      author: author || "Equipe",
      createdAt: this.stamp(conversationId),
    });
    if (content.data) store.saveMedia(msg.id, content.mediaMime ?? "application/octet-stream", content.data);
    this.emit("message", msg);

    // humano respondendo: pausa a IA antes de enviar (e continua pausada mesmo se o envio falhar)
    if (this.hold(conversationId)) this.emit("conversation", store.getConversation(conversationId)!);
    try {
      const r = await this.withInFlight(() => send(conversationId));
      const sent = store.updateMessage(msg.id, { waMessageId: r.waMessageId, status: "sent" });
      this.emit("message", sent);
      const updated = store.updateConversation(conversationId, {
        lastMessageAt: this.now(),
        lastPreview: preview(sent),
        lastOrigin: "humano_app",
        humanRepliesCount: conv.humanRepliesCount + 1,
        unread: 0,
      });
      store.addUsage(this.now(), { humanReplies: 1 });
      this.emit("conversation", updated);
      this.emit("usage");
      return sent;
    } catch (e) {
      this.emit("message", store.updateMessage(msg.id, { status: "failed" }));
      throw e;
    }
  }

  // ======================================================================== estados
  addSystemEvent(conversationId: string, eventType: SystemEventType, text: string): ChatMessage {
    const msg = this.deps.store.insertMessage({ conversationId, origin: "sistema", kind: "event", text, status: "sent", eventType, createdAt: this.stamp(conversationId) });
    this.emit("message", msg);
    return msg;
  }

  /**
   * Encaminha para a equipe (triagem). A IA não para: continua respondendo o que conseguir e analisa cada nova
   * mensagem do cliente. Só para quando alguém da loja assume.
   */
  handoff(conversationId: string, reason: string, notifyCustomer = false, ruleIds: string[] = []): void {
    const store = this.deps.store;
    const conv = store.getConversation(conversationId);
    if (!conv) return;
    void notifyCustomer;
    // alguém da loja já está no controle: só registra (mudar o estado soltaria a IA de novo)
    if (conv.state === "humano") {
      store.addAiAction(conversationId, { at: this.now(), label: `Assunto para a equipe: ${reason}`, kind: "handoff" });
      this.emit("conversation", store.getConversation(conversationId)!);
      return;
    }
    // assunto novo não apaga da pendência um que só a equipe resolve ("pedido de desconto")
    const open = conv.state === "precisa_humano" ? conv.handoffReason : null;
    const isRule = reason.startsWith(RULE_REASON);
    if (open && ((isTeamOnly(open) && !isTeamOnly(reason)) || isRule || open.includes(RULE_REASON))) {
      // a regra que acabou de valer vem primeiro: é o que aparece no aviso do celular
      reason = (open.includes(reason) ? open : isRule ? `${reason}; ${open}` : `${open}; ${reason}`).slice(0, 240);
    }
    const same = conv.state === "precisa_humano" && conv.handoffReason === reason && !ruleIds.length;
    const updated = store.updateConversation(conversationId, { state: "precisa_humano", handoffReason: reason, aiPausedUntil: null });
    if (conv.state !== "precisa_humano") store.setKv(`handoffAt:${conversationId}`, this.now());
    // antes de avisar a tela: é o que faz o aviso da regra sair como um aviso novo
    if (ruleIds.length) saveOpenRules(store, conversationId, [...openRules(store, updated).ids, ...ruleIds], this.now());
    store.addAiAction(conversationId, { at: this.now(), label: `Passou para humano: ${reason}`, kind: "handoff" });
    if (same) {
      // o cliente voltou a falar do mesmo assunto: não repete aviso nem notificação
      this.emit("conversation", store.getConversation(updated.id)!);
      return;
    }
    this.addSystemEvent(conversationId, "handoff", `IA chamou a equipe · motivo: ${reason} · ela segue atendendo o que conseguir`);
    this.emit("conversation", store.getConversation(updated.id)!);
    if (this.s.app.notify !== "nenhuma") {
      this.emit("notify", {
        kind: "needs_human",
        title: `${conv.customerName ?? conv.displayName} precisa de você`,
        body: `${conv.lastPreview ? `“${conv.lastPreview.slice(0, 80)}” · ` : ""}${reason}`,
        conversationId,
      });
    }
  }

  /** A própria IA resolveu o assunto que tinha encaminhado: tira a conversa das pendências. */
  private resolveTriage(conversationId: string, summary: string): void {
    const store = this.deps.store;
    if (this.isHeld(conversationId)) return;
    const conv = store.updateConversation(conversationId, { state: "ia", handoffReason: null, aiPausedUntil: null });
    store.addAiAction(conversationId, { at: this.now(), label: `Resolveu a pendência: ${summary}`, kind: "info" });
    this.addSystemEvent(conversationId, "handoff_resolved", `IA resolveu a pendência sozinha · ${summary}`);
    this.emit("conversation", conv);
  }

  /** Assume a conversa: pelo botão, ou na primeira letra digitada (pode ser chamado a cada letra). */
  takeOver(conversationId: string, operator: string): Conversation {
    const store = this.deps.store;
    if (!store.getConversation(conversationId)) throw new Error("Conversa não encontrada");
    if (this.hold(conversationId)) {
      this.addSystemEvent(conversationId, "takeover", `${operator || "Equipe"} assumiu a conversa · IA pausada até você devolver`);
      this.emit("conversation", store.getConversation(conversationId)!);
    }
    return store.getConversation(conversationId)!;
  }

  /**
   * Devolve a conversa. Se a última palavra é da loja, a IA não manda nada. Se o cliente ficou sem resposta,
   * ela lê a conversa inteira e decide se precisa responder.
   */
  returnToAi(conversationId: string): Conversation {
    const store = this.deps.store;
    const before = store.getConversation(conversationId);
    if (!before) throw new Error("Conversa não encontrada");
    this.bumpEpoch(conversationId);
    const conv = store.updateConversation(conversationId, { state: "ia", aiPausedUntil: null, handoffReason: null });
    this.addSystemEvent(conversationId, "returned_to_ai", "Conversa devolvida para a IA");
    this.emit("conversation", conv);
    // pendência marcada como resolvida não passa por aqui: a IA já tinha analisado essas mensagens
    if (before.state === "humano") {
      const msgs = store.listMessages(conversationId, 60).filter((m) => m.origin !== "sistema" && m.status !== "deleted");
      const waiting: string[] = [];
      for (let i = msgs.length - 1; i >= 0 && msgs[i]!.origin === "consumidor"; i--) {
        if (this.now() - msgs[i]!.createdAt <= RETURN_REVIEW_MS) waiting.push(msgs[i]!.id);
      }
      if (waiting.length) {
        this.returnedAt.set(conversationId, this.now());
        store.markUnprocessed(waiting);
        this.schedule(conversationId);
      }
    }
    return conv;
  }

  // ======================================================================== reservas
  /** Descobre a quem a reserva pertence no cadastro (sem cadastrar nada ainda). */
  private async resolveReservationCustomer(
    customer: { id: string; name: string } | null,
    name: string | null,
    phone: string,
  ): Promise<{
    customerId: string | null;
    customerName: string | null;
    customerStatus: ReservationCustomerStatus;
    customerCandidates: Array<{ id: string; name: string }>;
  }> {
    if (customer) return { customerId: customer.id, customerName: customer.name, customerStatus: "identified", customerCandidates: [] };
    if (!name) return { customerId: null, customerName: null, customerStatus: "none", customerCandidates: [] };
    const r = await this.resolveByName(name, phone);
    if (r.customerStatus !== "new") return { ...r, customerCandidates: [] };
    // não achou o nome exato: procura cadastros parecidos ("Aliny" → "Aliny Rocker Beltrame") para o lojista confirmar
    try {
      const similar = await this.deps.nive.findSimilarCustomers(name);
      const byPhone = similar.filter((c) => samePhone(c.phone, phone));
      if (byPhone.length === 1) return { customerId: byPhone[0]!.id, customerName: byPhone[0]!.name, customerStatus: "found_by_name", customerCandidates: [] };
      if (similar.length) return { ...r, customerStatus: "confirm", customerCandidates: similar.map((c) => ({ id: c.id, name: c.name })) };
    } catch {
      /* segue como cliente novo */
    }
    return { ...r, customerCandidates: [] };
  }

  private async resolveByName(
    name: string,
    phone: string,
  ): Promise<{ customerId: string | null; customerName: string | null; customerStatus: ReservationCustomerStatus }> {
    try {
      const found = await this.deps.nive.findCustomersByName(name);
      if (found.length === 1) return { customerId: found[0]!.id, customerName: found[0]!.name, customerStatus: "found_by_name" };
      if (found.length > 1) {
        // vários com o mesmo nome: só vincula se o telefone da conversa bater com um deles
        const byPhone = found.filter((c) => samePhone(c.phone, phone));
        if (byPhone.length === 1) return { customerId: byPhone[0]!.id, customerName: byPhone[0]!.name, customerStatus: "found_by_name" };
        return { customerId: null, customerName: name, customerStatus: "ambiguous" };
      }
      return { customerId: null, customerName: name, customerStatus: "new" };
    } catch {
      // sem conexão com a Nive agora: decide de novo ao lançar o rascunho
      return { customerId: null, customerName: name, customerStatus: "new" };
    }
  }

  private async createReservation(
    conversationId: string,
    input: {
      product: NiveProduct;
      variantId: string;
      variantLabel: string;
      quantity: number;
      unitPrice: number;
      customer: { id: string; name: string } | null;
      customerName: string | null;
    },
  ): Promise<Reservation> {
    const store = this.deps.store;
    const s = this.s;
    const conv = store.getConversation(conversationId)!;
    const expiresAt = this.now() + s.reservation.validityHours * 3_600_000;
    const who = await this.resolveReservationCustomer(input.customer, input.customerName, conv.phone);
    // A reserva vai sempre direto para o sistema Nive como rascunho, com a conversa na observação:
    // o lojista confere e aceita por lá (finaliza na retirada ou exclui). A aprovação no app saiu.
    const auto = true;
    let r = store.insertReservation({
      createdAt: this.now(),
      conversationId,
      customerId: who.customerId,
      customerName: who.customerName ?? conv.customerName ?? conv.displayName,
      customerStatus: who.customerStatus,
      customerCandidates: who.customerCandidates,
      phone: conv.phone,
      productId: input.product.id,
      variantId: input.variantId,
      productDescription: input.product.description,
      variantLabel: input.variantLabel,
      quantity: input.quantity,
      unitPrice: input.unitPrice,
      saleId: null,
      orderNumber: null,
      status: auto ? "created" : "pending_approval",
      expiresAt,
      error: null,
    });
    const item = `${r.quantity}× ${prettyName(r.productDescription)}`;
    if (auto) {
      r = await this.pushReservationToErp(r);
      if (r.status === "created") {
        this.addSystemEvent(
          conversationId,
          "reservation_created",
          `Reserva criada como rascunho${r.orderNumber ? ` · pedido #${r.orderNumber}` : ""} · ${r.customerName}${r.customerStatus === "created_new" ? " (cliente cadastrado agora)" : ""}`,
        );
        this.emit("notify", { kind: "reservation_created", title: "Nova reserva pelo WhatsApp", body: `${item} · ${r.customerName}`, conversationId });
      }
    } else {
      this.addSystemEvent(conversationId, "reservation_pending", `Pedido de reserva aguardando sua aprovação: ${item} · em nome de ${r.customerName}${customerNote(r)}`);
      this.emit("notify", { kind: "reservation_pending", title: "Reserva aguardando aprovação", body: `${item} · ${r.customerName}`, conversationId });
    }
    this.emit("reservation", r);
    return r;
  }

  /** Garante o cliente no ERP (cadastra se for novo) antes de lançar o rascunho. */
  private async ensureReservationCustomer(r: Reservation): Promise<Reservation> {
    const store = this.deps.store;
    if (r.customerStatus !== "new" || store.getReservationCustomerId(r.id)) return r;
    // procura de novo (pode ter sido cadastrado entre o pedido e a aprovação, ou numa tentativa anterior)
    const found = await this.deps.nive.findCustomersByName(r.customerName);
    if (found.length === 1) return store.updateReservation(r.id, { customerId: found[0]!.id, customerStatus: "found_by_name" });
    if (found.length > 1) return store.updateReservation(r.id, { customerStatus: "ambiguous" });
    const created = await this.deps.nive.createCustomer({ name: r.customerName, phone: callerNational(r.phone) });
    store.audit(r.phone, created.id, "cadastro_cliente", "cliente cadastrado pela reserva do WhatsApp");
    return store.updateReservation(r.id, { customerId: created.id, customerStatus: "created_new" });
  }

  private async pushReservationToErp(reservation: Reservation): Promise<Reservation> {
    const store = this.deps.store;
    let r = reservation;
    try {
      r = await this.ensureReservationCustomer(r);
    } catch (e) {
      return store.updateReservation(r.id, { status: "failed", error: `Não foi possível cadastrar o cliente: ${(e as Error).message}`.slice(0, 200) });
    }
    const validade = new Date(r.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const header = `Reserva pelo WhatsApp (Nive Atende) · ${r.customerName} · ${callerNational(r.phone) || r.phone} · válida até ${validade}`;
    try {
      const sale = await this.deps.nive.createDraftSale({
        // cadastro parecido com outro: o rascunho sai sem cliente e o nome fica na observação
        customerId: r.customerStatus === "confirm" ? null : store.getReservationCustomerId(r.id),
        variantId: r.variantId,
        quantity: r.quantity,
        notes: reservationNotes(header, store.listMessages(r.conversationId, 60)),
      });
      return store.updateReservation(r.id, { status: "created", saleId: sale.id, orderNumber: sale.orderNumber, error: null });
    } catch (e) {
      return store.updateReservation(r.id, { status: "failed", error: (e as Error).message.slice(0, 200) });
    }
  }

  async approveReservation(id: string, choice?: { customerId?: string | null; createNew?: boolean }): Promise<Reservation> {
    const store = this.deps.store;
    let r = store.getReservation(id);
    if (!r) throw new Error("Reserva não encontrada");
    if (r.status !== "pending_approval" && r.status !== "failed") return r;
    if (r.customerStatus === "confirm") {
      const picked = choice?.customerId ? r.customerCandidates.find((c) => c.id === choice.customerId) : null;
      if (picked) r = store.updateReservation(r.id, { customerId: picked.id, customerName: picked.name, customerStatus: "found_by_name", customerCandidates: [] });
      else if (choice?.createNew) r = store.updateReservation(r.id, { customerStatus: "new", customerCandidates: [] });
      else throw new Error("Confirme qual é o cliente (ou escolha cadastrar um novo) antes de aprovar.");
    }
    if (r.expiresAt <= this.now()) {
      r = store.updateReservation(r.id, { status: "expired" });
      this.emit("reservation", r);
      throw new Error("Essa reserva já venceu. Peça para o cliente confirmar de novo.");
    }
    r = await this.pushReservationToErp(r);
    this.emit("reservation", r);
    if (r.status === "created") {
      this.addSystemEvent(
        r.conversationId,
        "reservation_created",
        `Reserva aprovada e criada como rascunho${r.orderNumber ? ` · pedido #${r.orderNumber}` : ""} · ${r.customerName}${r.customerStatus === "created_new" ? " (cliente cadastrado agora)" : ""}`,
      );
      const validade = new Date(r.expiresAt).toLocaleString("pt-BR", { weekday: "long", hour: "2-digit", minute: "2-digit" });
      const variant = r.variantLabel && r.variantLabel !== "Único" ? ` (${r.variantLabel})` : "";
      const prazo = this.s.reservation.showDeadline !== false ? ` até ${validade}` : "";
      await this.notifyReservation(
        r,
        "a loja aprovou a reserva que o cliente pediu; confirmar para ele",
        "avisar o cliente que a reserva foi aprovada",
        "reservation_created",
        `Separado! ${r.quantity > 1 ? `${r.quantity} unidades de ` : ""}*${prettyName(r.productDescription)}*${variant} fica reservado em nome de ${r.customerName}${prazo}.`,
      );
    }
    return r;
  }

  rejectReservation(id: string): Reservation {
    const store = this.deps.store;
    const r = store.updateReservation(id, { status: "rejected" });
    this.emit("reservation", r);
    void this.tellCustomerReservationDropped(r);
    return r;
  }

  private teamSpokeSince(conversationId: string, at: number): boolean {
    return this.deps.store
      .listMessages(conversationId)
      .some((m) => (m.origin === "humano_app" || m.origin === "humano_celular") && m.status !== "deleted" && m.status !== "failed" && m.createdAt > at);
  }

  /** Avisa o cliente sobre a reserva, com triagem. Se não der para avisar, a equipe fica sabendo. */
  private async notifyReservation(r: Reservation, purpose: string, teamReason: string, event: SystemEventType, text: string): Promise<boolean> {
    let result: AutoSend;
    try {
      result = await this.sendAutomatic(r.conversationId, purpose, text, { write: true });
    } catch (e) {
      this.log("warn", "não foi possível avisar o cliente sobre a reserva", e);
      result = "unavailable";
    }
    if (result === "held") this.addSystemEvent(r.conversationId, event, `A IA não avisou o cliente porque alguém da loja assumiu a conversa · falta ${teamReason}`);
    // a IA achou que não precisava, mas ninguém da equipe falou com o cliente depois da reserva: ele não ficou sabendo
    else if (result === "unavailable" || (result === "skipped" && !this.teamSpokeSince(r.conversationId, r.createdAt))) this.handoff(r.conversationId, teamReason);
    return result === "sent";
  }

  /**
   * A loja não manteve a reserva (recusou, cancelou ou excluiu o rascunho no sistema): o cliente fica sabendo
   * na hora, em vez de esperar por uma confirmação que não vem.
   */
  private async tellCustomerReservationDropped(r: Reservation): Promise<boolean> {
    const variant = r.variantLabel && r.variantLabel !== "Único" ? ` (${r.variantLabel})` : "";
    const item = `${r.quantity > 1 ? `${r.quantity}× ` : ""}*${prettyName(r.productDescription)}*${variant}`;
    return this.notifyReservation(
      r,
      "a loja não manteve a reserva do cliente, e ele precisa saber",
      "avisar o cliente que a reserva não foi mantida",
      "reservation_expired",
      `Sobre a sua reserva: a loja não conseguiu manter ${item} separado no seu nome. Se quiser, te mostro outra opção ou vejo o que dá para fazer.`,
    );
  }

  /** Lojista cancelou a reserva pelo app, ou o cliente desistiu na conversa (by = "cliente"). */
  async cancelReservation(id: string, by: "loja" | "cliente" = "loja"): Promise<Reservation> {
    const store = this.deps.store;
    const r = store.getReservation(id);
    if (!r) throw new Error("Reserva não encontrada");
    if (r.status !== "created" && r.status !== "pending_approval" && r.status !== "failed") return r;
    if (r.status === "created" && r.saleId) {
      const out = await this.deps.nive.cancelDraftSale(
        r.saleId,
        by === "cliente" ? "Cliente desistiu da reserva pelo WhatsApp (Nive Atende)" : "Reserva cancelada pela loja no Nive Atende",
      );
      if (out === "not_draft") {
        const done = store.updateReservation(r.id, { status: "completed" });
        this.emit("reservation", done);
        throw new Error("Essa venda já foi finalizada no sistema Nive; para desfazer, cancele a venda por lá.");
      }
    }
    const updated = store.updateReservation(r.id, { status: "cancelled" });
    this.emit("reservation", updated);
    this.addSystemEvent(
      r.conversationId,
      "reservation_expired",
      `${by === "cliente" ? "Cliente desistiu da reserva" : "Reserva cancelada pela loja"}: ${r.quantity}× ${prettyName(r.productDescription)}${
        r.status === "created" && r.saleId ? ` (rascunho${r.orderNumber ? ` #${r.orderNumber}` : ""} cancelado no sistema e o estoque voltou)` : ""
      }`,
    );
    return updated;
  }

  /**
   * Confere no ERP os rascunhos das reservas ativas: finalizado vira "Finalizada";
   * excluído ou cancelado por lá vira "Removida".
   */
  async syncReservationsWithErp(): Promise<void> {
    for (const r of this.deps.store.listReservations(300)) {
      if (r.status !== "created" || !r.saleId) continue;
      try {
        await this.syncReservation(r);
      } catch {
        // ERP fora do ar: confere de novo depois
      }
    }
  }

  /** Confere uma reserva separada no ERP e atualiza a situação dela aqui. Devolve o estado do rascunho. */
  private async syncReservation(r: Reservation): Promise<"draft" | "completed" | "cancelled" | "not_found"> {
    if (!r.saleId) return "draft";
    const store = this.deps.store;
    const { state, orderNumber } = await this.deps.nive.getSaleState(r.saleId);
    const current = store.getReservation(r.id);
    if (!current || current.status !== "created") return state;
    if (orderNumber && orderNumber !== current.orderNumber) this.emit("reservation", store.updateReservation(r.id, { orderNumber }));
    if (state === "completed") {
      this.emit("reservation", store.updateReservation(r.id, { status: "completed" }));
      this.addSystemEvent(r.conversationId, "reservation_created", `Venda da reserva finalizada no sistema${orderNumber ? ` · pedido #${orderNumber}` : ""}`);
    } else if (state === "cancelled" || state === "not_found") {
      const removed = store.updateReservation(r.id, { status: "removed" });
      this.emit("reservation", removed);
      this.addSystemEvent(r.conversationId, "reservation_expired", `Rascunho da reserva ${state === "not_found" ? "excluído" : "cancelado"} no sistema`);
      if (await this.tellCustomerReservationDropped(removed)) this.addSystemEvent(r.conversationId, "reservation_expired", "Cliente avisado sobre a reserva");
    }
    return state;
  }

  /**
   * Reservas vencidas: pedido não aprovado expira; rascunho que não virou venda é cancelado no ERP
   * (as peças voltam para a loja). Venda já finalizada não é tocada.
   */
  async sweepExpiredReservations(): Promise<void> {
    const store = this.deps.store;
    for (const r of store.listExpiredActiveReservations(this.now())) {
      if (r.status === "pending_approval" || !r.saleId) {
        this.emit("reservation", store.updateReservation(r.id, { status: "expired" }));
        continue;
      }
      if (!this.s.reservation.cancelExpiredDrafts) continue;
      try {
        const out = await this.deps.nive.cancelDraftSale(r.saleId, `Reserva pelo WhatsApp venceu sem finalizar a venda (Nive Atende)`);
        const order = r.orderNumber ? ` #${r.orderNumber}` : "";
        if (out === "not_draft") {
          this.emit("reservation", store.updateReservation(r.id, { status: "completed" }));
        } else {
          this.emit("reservation", store.updateReservation(r.id, { status: "expired" }));
          if (out === "cancelled")
            this.addSystemEvent(r.conversationId, "reservation_expired", `Reserva venceu: rascunho${order} cancelado no sistema e ${r.quantity}× ${prettyName(r.productDescription)} voltou ao estoque`);
        }
      } catch {
        // ERP fora do ar: tenta de novo na próxima verificação
      }
    }
  }

  // ======================================================================== modo restrito
  private async sendSummaryToRegisteredPhone(c: { id: string; name: string; phone: string }): Promise<boolean> {
    const st = await this.deps.nive.getStatement(c.id);
    if (st.customerId !== c.id) return false;
    const store = this.s.personality.storeName || "a loja";
    const first = c.name.split(/\s+/)[0];
    const body =
      st.openBalance > 0.009
        ? `Oi, ${first}! Aqui é ${store}. Alguém pediu informações da sua conta por outro número. Você tem ${formatBRL(st.openBalance)} em aberto${st.overdueBalance > 0.009 ? ` (${formatBRL(st.overdueBalance)} vencido)` : ""}. Se não foi você, pode ignorar esta mensagem.`
        : `Oi, ${first}! Aqui é ${store}. Alguém pediu informações da sua conta por outro número. Não há valores em aberto. Se não foi você, pode ignorar esta mensagem.`;
    const jid = registeredToJid(c.phone);
    if (!jid) return false;
    await this.settleFromMe(jid);
    if (this.isHeld(jid)) return false; // alguém da loja está nessa conversa
    await this.withInFlight(() => this.deps.wa.sendText(jid, body));
    return true;
  }
}

/** Texto curto do erro da IA para o motivo da passagem (nunca leva chave: só a mensagem da plataforma). */
export function aiErrorDetail(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const msg = raw.replace(/\b(sk|AIza)[-\w]{8,}/g, "[chave]").replace(/\s+/g, " ").trim();
  return msg.length > 180 ? `${msg.slice(0, 177)}…` : msg;
}

/**
 * Observação do rascunho no ERP: cabeçalho da reserva + a conversa (do fim para o começo, até caber
 * nos 2.000 caracteres que o sistema aceita). A conversa vem entre os marcadores
 * `[Conversa Nive Atende]` e `[/Conversa Nive Atende]`: o ERP reconhece e mostra como chat
 * (balões de cliente e atendente); fora do ERP (impressão, outros sistemas) continua legível como texto.
 * Cada linha: `dd/mm, HH:MM Cliente|Atendente|Loja: texto`.
 */
export const CONVERSATION_OPEN = "[Conversa Nive Atende]";
export const CONVERSATION_CLOSE = "[/Conversa Nive Atende]";

export function reservationNotes(header: string, messages: ChatMessage[], max = 1990): string {
  const who: Partial<Record<ChatMessage["origin"], string>> = { consumidor: "Cliente", ia: "Atendente", humano_app: "Loja", humano_celular: "Loja" };
  const lines: string[] = [];
  for (const m of messages) {
    const label = who[m.origin];
    if (!label) continue;
    const body = (m.transcript ? `(áudio) ${m.transcript}` : (m.text ?? "")).replace(/\s+/g, " ").trim()
      || (m.kind === "image" ? "(foto)" : m.kind === "location" ? "(localização)" : m.kind === "audio" ? "(áudio)" : "");
    if (!body) continue;
    const time = new Date(m.createdAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    lines.push(`${time} ${label}: ${body.length > 400 ? `${body.slice(0, 399)}…` : body}`);
  }
  const head = `${header}\n\n${CONVERSATION_OPEN}`;
  const tail = `\n${CONVERSATION_CLOSE}`;
  const kept: string[] = [];
  let size = head.length + tail.length + 2; // + "…\n" se cortar o começo
  for (let i = lines.length - 1; i >= 0; i--) {
    const add = lines[i]!.length + 1;
    if (size + add > max) break;
    kept.unshift(lines[i]!);
    size += add;
  }
  if (!kept.length) return header.slice(0, max);
  return `${head}\n${kept.length < lines.length ? "…\n" : ""}${kept.join("\n")}${tail}`;
}
