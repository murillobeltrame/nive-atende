// Separa o atendimento de agora do que é história antiga: quem volta depois de um bom tempo pode querer outra
// coisa, e só o cliente diz qual é o assunto.
import type { ChatMessage } from "../../shared/types";
import type { NiveProduct, NiveSale } from "../nive/client";
import { prettyName } from "../ai/format";
import { isQuestion, plain, splitSentences } from "./team";

/** Sem mensagens por esse tempo, o que vier depois é um atendimento novo. */
export const NEW_VISIT_GAP_MS = 6 * 60 * 60 * 1000;

const GREETING_RE =
  /\b(?:bom dia|boa tarde|boa noite|(?:tudo|td) (?:bem|bom|certo|joia)(?: (?:com )?(?:voce|voces|vc|vcs|ai))?|como (?:vai|vao|esta|estao)(?: (?:voce|voces|vc|vcs))?|tem alguem(?: ai)?|alguem ai|oi+e?|ola+|opa|hey|hello|alo|por favor|pfv|pessoal|gente|moc[oa]|amig[oa]|querid[oa])\b/g;

/** Só cumprimentou ("bom dia", "oi, tudo bem?"): ainda não disse o que quer. "E aí?" fica de fora: pode ser cobrança. */
export function isGreeting(text: string): boolean {
  const t = plain(text);
  if (!/[a-z]/.test(t) || /\d/.test(t)) return false;
  return !/[a-z]/.test(t.replace(GREETING_RE, " "));
}

/** "." ou um emoji não são assunto. */
function hasSubject(text: string): boolean {
  return /[a-z]{2}|\d/.test(plain(text)) && !isGreeting(text);
}

export interface Visit {
  /** Mensagens de antes deste atendimento. */
  old: ChatMessage[];
  /** Mensagens deste atendimento. */
  current: ChatMessage[];
  /** O cliente voltou e, até agora, só cumprimentou (e a loja não puxou nenhum assunto). */
  onlyGreeting: boolean;
}

/** `messages`: sem eventos do sistema nem mensagens apagadas, da mais antiga para a mais nova. */
export function splitVisit(messages: ChatMessage[]): Visit {
  let start = 0;
  for (let i = 1; i < messages.length; i++) {
    if (messages[i]!.createdAt - messages[i - 1]!.createdAt >= NEW_VISIT_GAP_MS) start = i;
  }
  const current = messages.slice(start);
  const said = (m: ChatMessage) => m.transcript ?? m.text ?? "";
  const customer = current.filter((m) => m.origin === "consumidor");
  const first = current.findIndex((m) => m.origin === "consumidor");
  // a equipe, a qualquer momento, ou um lembrete da IA antes de o cliente escrever: aí já existe um assunto
  const storeStarted = current.some(
    (m, i) => m.origin !== "consumidor" && (m.origin !== "ia" || i < first) && ((m.kind !== "text" && m.kind !== "sticker") || hasSubject(said(m))),
  );
  const onlyGreeting =
    customer.length > 0 &&
    !storeStarted &&
    // responder a uma mensagem antiga (citação) já diz qual é o assunto
    customer.every((m) => !m.quoted && (m.kind === "text" || (m.kind === "audio" && m.transcript)) && isGreeting(said(m)));
  return { old: messages.slice(0, start), current, onlyGreeting };
}

const day = (ts: number) => new Date(ts).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });

export const GREETING_TITLE = "O CLIENTE SÓ CUMPRIMENTOU";

/** O cliente voltou e só cumprimentou: espera ele dizer o que quer. */
export function greetingInstruction(): string {
  return [
    `${GREETING_TITLE} e ainda não disse o que quer. Responda só com um cumprimento curto e pergunte em que pode ajudar.`,
    "Não cite produto, reserva, compra nem assunto de outro dia e não ofereça nada. Não diga que a conversa está sendo retomada.",
    "Só faça diferente se uma REGRA DA LOJA disser como responder a um cumprimento.",
  ].join("\n");
}

/** O cliente voltou e disse o que quer: o que veio antes é só referência. */
export function newVisitInstruction(visit: Visit, sales: string | null): string {
  const last = visit.old[visit.old.length - 1]!;
  return [
    `ATENDIMENTO NOVO: começou em ${day(visit.current[0]!.createdAt)}. As mensagens de até ${day(last.createdAt)} são de outro atendimento.`,
    "- Responda ao que o cliente quer agora. O histórico antigo só ajuda a entender uma mensagem que depende dele.",
    "- Não traga de volta produto, oferta, pergunta ou promessa antiga por conta própria, e não conclua que uma compra ficou pendente só porque a conversa antiga parou.",
    "- Se o cliente retomar o assunto antigo ('aquele perfume', 'pode separar então'), siga com ele, mas confira de novo preço e estoque. Se não estiver claro a que ele se refere, pergunte.",
    ...(sales ? [sales] : []),
  ].join("\n");
}

// ---------------------------------------------------------------- produtos citados
const COMMON = new Set(["perfume", "feminino", "masculino", "unissex", "com", "para", "edp", "edt", "eau", "parfum", "toilette", "arabe", "kit", "cor", "unico"]);

function nameWords(text: string): string[] {
  return plain(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !COMMON.has(w) && !/^\d+(?:ml|g|kg|l)?$/.test(w));
}

/** Quanto o texto cita este produto: de 0 (não cita) a 1. Precisa de duas palavras do começo do nome. */
export function mentionScore(text: string, description: string): number {
  const own = [...new Set(nameWords(prettyName(description)))].slice(0, 4);
  if (!own.length) return 0;
  const words = new Set(nameWords(text));
  const hits = own.filter((w) => words.has(w)).length;
  return hits >= Math.min(2, own.length) ? hits / own.length : 0;
}

/** Produtos que o texto cita melhor (empate devolve todos). */
export function bestMentioned<T>(text: string, items: T[], name: (item: T) => string): T[] {
  let best = 0;
  let out: T[] = [];
  for (const item of items) {
    const score = mentionScore(text, name(item));
    if (score > best) {
      best = score;
      out = [item];
    } else if (score > 0 && score === best) out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------- vendas no ERP
/** Vendas do cliente com algum produto citado nas mensagens (as outras compras dele não interessam aqui). */
export function salesOfTalkedProducts(sales: NiveSale[], messages: ChatMessage[]): NiveSale[] {
  const texts = messages.map((m) => `${m.transcript ?? m.text ?? ""} ${m.origin === "ia" ? (m.fileName ?? "") : ""}`);
  return sales
    .map((s) => ({ ...s, items: s.items.filter((it) => texts.some((t) => mentionScore(t, it.description) > 0)) }))
    .filter((s) => s.items.length > 0);
}

const SALE_STATE: Record<NiveSale["state"], string> = {
  completed: "venda finalizada",
  draft: "em aberto (a venda NÃO foi finalizada)",
  cancelled: "cancelada (não foi comprado)",
};

/** Situação, no ERP, do que foi conversado antes. null = não deu para consultar. */
export function describeSales(sales: NiveSale[] | null): string {
  if (!sales)
    return "- Vendas no sistema da loja: não deu para conferir agora. Não afirme que o cliente comprou nem que deixou de comprar.";
  if (!sales.length)
    return "- Vendas no sistema da loja: nenhuma venda no cadastro dele com os produtos da conversa antiga. Ele pode ter comprado sem se identificar: não afirme que comprou nem que deixou de comprar.";
  return [
    "- Vendas no sistema da loja com os produtos da conversa antiga (só para você; comente apenas se o cliente falar disso):",
    ...sales
      .slice(0, 5)
      .map((s) => `  • ${s.items.map((it) => `${prettyName(it.description)}${it.returned ? " (devolvido)" : ""}`).join(", ")} — ${SALE_STATE[s.state]}${s.date ? ` em ${day(Date.parse(s.date))}` : ""}`),
    "  O que tem venda finalizada está resolvido: não ofereça separar de novo.",
  ].join("\n");
}

// ---------------------------------------------------------------- quantidade
const ASKS_QUANTITY_RE =
  /\bquant[ao]s\b(?=[^.!?\n]*\b(?:unidades?|quer\w*|vai|precisa\w*|separ\w*|reserv\w*|pecas?|frascos?|levar?)\b)|\bquant[ao]s\s*\?|\b(?:qual|diz|diga|manda|mande|informa|informe|confirma|confirme|passa|passe|fala|fale|escolhe)\b[^.!?\n]*\bquantidade\b/;

/** A resposta pergunta quantas unidades o cliente quer. */
export function asksQuantity(text: string): boolean {
  return splitSentences(text).some((s) => {
    const m = ASKS_QUANTITY_RE.exec(plain(s));
    // "me diz a quantidade" é um pedido mesmo sem interrogação
    return Boolean(m && (m[0].endsWith("quantidade") || isQuestion(s) || /\?/.test(s)));
  });
}

export const ONE_UNIT_HINT = "Só há 1 unidade: não pergunte a quantidade. Se o cliente quiser, é 1.";

/** Todas as variações com estoque têm só 1 unidade disponível. */
export function onlyOneAvailable(p: NiveProduct, reserved: (variantId: string) => number): boolean {
  if (!p.tracksStock) return false;
  const left = p.variants.map((v) => Math.floor(v.stockQty - reserved(v.id))).filter((q) => q > 0);
  return left.length > 0 && left.every((q) => q === 1);
}
