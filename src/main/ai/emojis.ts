// Poucos emojis nas mensagens que a IA escreve. Quem garante é o código, porque só pedir à IA não basta.

/** Emoji inteiro: bandeira, tecla (1️⃣) ou desenho com tom de pele e junções. ©, ® e ™ ficam de fora. */
const EMOJI = /\p{Regional_Indicator}{2}|[0-9#*]️?⃣|(?![©®™])(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:️|\p{Emoji_Modifier})*(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})*)*/gu;

/** Depois de usar um emoji, quantas mensagens da IA vão sem nenhum. */
export const EMOJI_GAP = 5;

export function hasEmoji(text: string): boolean {
  return text.search(EMOJI) >= 0;
}

/** Deixa só os primeiros `max` emojis. Texto que era só emoji fica como está: o cliente não fica sem resposta. */
export function limitEmojis(text: string, max: number): string {
  if (!hasEmoji(text)) return text;
  let kept = 0;
  const out = text
    .replace(EMOJI, (e) => (kept++ < max ? e : "\u0000"))
    // tira também o espaço que sobrou, sem juntar palavras nem mexer nas quebras de linha
    .replace(/[ \t]*\u0000(?:[ \t]*\u0000)*(?=[ \t]*(?:[\n.,;:!?)]|$))/g, "")
    .replace(/(^|\n)(?:\u0000[ \t]*)+/g, "$1")
    .replace(/[ \t]*(?:\u0000[ \t]*)+/g, " ")
    .replace(/[ \t]+$/gm, "");
  return out.trim() ? out : text;
}
