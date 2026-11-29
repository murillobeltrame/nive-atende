// Mensagens que a loja manda por iniciativa própria: a IA escreve para aquela conversa, mas os fatos não mudam.
import { extractMoneyValues } from "../engine/guard";
import { claimsReservation, plain, promisesTeam } from "../engine/team";
import { toWhatsApp } from "./format";

const tokens = (text: string, re: RegExp) => [...new Set(plain(text).match(re) ?? [])].sort().join("|");
const NUMBERS = /\d+/g;
const DAYS = /\b(?:domingo|segunda|terca|quarta|quinta|sexta|sabado|hoje|amanha|ontem|semana|mes)\b/g;
const OFFERS = /\b(?:desconto|promocao|brinde|gratis|frete|parcel\w*|entrega\w*|garant\w*|ultim[ao]s?|corre|aproveit\w*)\b/g;
const bold = (text: string) => [...text.matchAll(/\*([^*\n]+)\*/g)].map((m) => plain(m[1]!).trim());

/**
 * O texto da IA só vale se mantiver produto, números, dias e o sentido do original, sem oferta nem promessa
 * nova. Senão, null (vai o texto original).
 */
export function safeRewrite(original: string, candidate: string | null | undefined): string | null {
  const text = toWhatsApp((candidate ?? "").trim());
  if (text.length < 15 || text.length > 500 || /https?:|www\.|[[\]{}]/i.test(text)) return null;
  for (const re of [NUMBERS, DAYS, OFFERS]) if (tokens(text, re) !== tokens(original, re)) return null;
  if (extractMoneyValues(text).length !== extractMoneyValues(original).length) return null;
  const said = plain(text).replace(/\*/g, "");
  if (!bold(original).every((item) => said.includes(item))) return null;
  // "não conseguiu manter" não pode virar uma confirmação, e vice-versa
  if (/\bnao\b/.test(plain(original)) !== /\bnao\b/.test(plain(text))) return null;
  if (claimsReservation(text) && !claimsReservation(original)) return null;
  return promisesTeam(text) && !promisesTeam(original) ? null : text;
}
