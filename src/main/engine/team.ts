// Regras sobre a equipe da loja e sobre o consentimento do cliente, garantidas pelo código.
// A IA pode se enganar; o cliente não pode ficar esperando alguém que nunca foi avisado.

const NEGATED_RE = /\b(?:n[ãa]o|nada|nem|nenhum[ao]?)(?:\s+[^\s,;]+){0,2}\s*$/i;
const CONDITION_RE = /\b(?:se|quando|assim que|depois que|caso)\s[^,;]*$/i;

export function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/);
}

/** Pergunta de verdade. "Vou chamar um colega, tá?" continua sendo uma afirmação. */
export function isQuestion(sentence: string): boolean {
  return /\?\s*$/.test(sentence) && !/,\s*(?:t[áa](?:\s+bom)?|ok|certo|combinado|beleza)\s*\?\s*$/i.test(sentence);
}

/** O trecho antes da afirmação a nega ou a torna condicional ("não…", "quando…"). */
export function isNegatedOrConditional(before: string): boolean {
  return NEGATED_RE.test(before) || CONDITION_RE.test(before);
}

const TEAM = String.raw`\b(?:equipe|colega|algu[ée]m da loja)\b`;
const TEAM_RES = [
  // "já vou encaminhar", "vou confirmar com a equipe", "vou pedir para a equipe separar"
  /\b(?:vou|vamos)\s+(?:\S+\s+)?(?:encaminhar|transferir)\b/i,
  new RegExp(String.raw`\b(?:vou|vamos)\s+(?:\S+\s+)?(?:confirmar|verificar|ver|pedir|chamar|falar|passar|avisar|consultar)\b[^.!?\n]*${TEAM}`, "i"),
  // "já chamo um colega", "já chamei a equipe", "preciso que a equipe veja"
  new RegExp(String.raw`\b(?:chamo|chamei|encaminhei|avisei)\b[^.!?\n]*${TEAM}`, "i"),
  new RegExp(String.raw`\bpreciso que\s+(?:\S+\s+)?${TEAM}`, "i"),
  // "a equipe já está vendo", "um colega vai continuar", "a equipe já continua com você"
  new RegExp(
    String.raw`${TEAM}[^.!?\n]*(?:(?:est[áa]|t[áa])\s+(?:vendo|acompanhando|verificando)|\b(?:vai|v[ãa]o)\s+(?:te\s|(?:\S+\s+)?(?:continuar|ver|confirmar|verificar|conferir|avaliar|responder|retornar|avisar|separar|resolver)\b)|\sj[áa]\s+continuam?\b|\bresponde\s+em\s+breve)`,
    "i",
  ),
];

/** A resposta promete a equipe no atendimento (pergunta, oferta, condição e negação não contam). */
export function promisesTeam(text: string): boolean {
  for (const sentence of splitSentences(text)) {
    // "Se precisar, vou chamar um colega" é oferta, não promessa
    if (isQuestion(sentence) || /^\s*(?:se|caso|quando)\s/i.test(sentence)) continue;
    for (const re of TEAM_RES) {
      const m = re.exec(sentence);
      if (m && !isNegatedOrConditional(sentence.slice(0, m.index))) return true;
    }
  }
  return false;
}

const CLAIM_RE =
  /\b(?:reservei|deixei\s+(?:\S+\s+){0,3}(?:separad|reservad)[oa]s?|(?:est[áa]|t[áa]|ficou|foi)\s+(?:\S+\s+)?(?:separad|reservad)[oa]s?|reserva\s+(?:feita|confirmada))/i;
/** "Separei" é reserva; "separei umas opções" é só o jeito de apresentar produtos. */
const SEPAREI_RE = /\bseparei\b(?![^.!?\n]*\b(?:op[çc][õo]es|op[çc][ãa]o|sugest[õo]es|alternativas|modelos)\b)(?!\s+(?:aqui\s+)?(?:umas|uns|algumas|alguns)\b)/i;

/** Frase que afirma que o produto já está separado (pergunta, condição e negação não contam). */
export function claimsReservation(text: string): boolean {
  for (const sentence of splitSentences(text)) {
    if (isQuestion(sentence)) continue;
    for (const re of [CLAIM_RE, SEPAREI_RE]) {
      const m = re.exec(sentence);
      if (!m) continue;
      if (!isNegatedOrConditional(sentence.slice(0, m.index))) return true;
    }
  }
  return false;
}

/** Minúsculas, sem acento. Mantém números e pontuação. */
export function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const TEAM_ONLY_RE =
  /regra da loja|descont|negoci|igualar|cobrir|(melhor|menor) preco|baix\w* o (preco|valor)|outra loja|concorren|\btroca|trocar|devolu|devolver|reembols|estorn|dinheiro de volta|reclama|defeito|estrag|crediari|fiado|\bcarne de pagamento|caderneta|humano|atendente|gerente|\bdono|robo|falar com|outra pessoa|terceiro|falha ao|cancelar (venda|reserva)|bloquead|ofens|xing|pix errado|pagamento pendente/;

/** Assunto que só a equipe decide: a IA não pode recusar a transferência nem dar como resolvido. */
export function isTeamOnly(reason: string): boolean {
  return TEAM_ONLY_RE.test(plain(reason));
}

const DROPPED_RE =
  /\b(deixa (pra|para) la|deixa quieto|esquece|desisti|desisto|nao precisa mais|nao quero mais|ja resolvi|ja resolveram|ja consegui|mudei de ideia|pode deixar assim)\b/;

/** O cliente abriu mão do assunto que estava com a equipe. */
export function customerDroppedIt(texts: string[]): boolean {
  return texts.some((t) => DROPPED_RE.test(plain(t)));
}

const ASKS_NOTICE_RE = /\b(avis\w*|notific\w*)|\bme (cham|fal|mand|diz|diga|lembr)\w*\b.*\b(quando|se|assim que)\b/;
const REFUSES_NOTICE_RE = /\b(nao|nem)\b[^,.;!?]*\b(avis|notific|cham|mand|quero|precisa)/;
const ACCEPTS_RE = /^\W*(sim|s|ss|sss|quero|queria|pode|claro|isso|ok|okay|blz|beleza|aham|uhum|com certeza|por favor|pfv|pf|gostaria|aceito|fechado|combinado|bora|👍)(?=\W|$)/u;

/** "Sim", "isso", "pode"… */
export function accepts(text: string): boolean {
  return ACCEPTS_RE.test(plain(text));
}

/**
 * O cliente pediu para ser avisado quando o produto chegar, ou aceitou a oferta da loja.
 * `recent`: últimas falas dele, da mais antiga para a mais nova; `lastStore`: a última mensagem da loja
 * antes das falas de agora; `current`: as falas que estão sendo respondidas.
 */
export function wantsStockNotice(recent: string[], current: string[], lastStore: string | null): boolean {
  const now = current.map(plain);
  if (now.some((t) => REFUSES_NOTICE_RE.test(t))) return false;
  if (lastStore && /\bavis/.test(plain(lastStore)) && now.some((t) => ACCEPTS_RE.test(t))) return true;
  // pode ter pedido antes e agora só respondeu o tamanho; vale o pedido ou a recusa mais recente
  for (const t of [...recent.map(plain), ...now].reverse()) {
    if (REFUSES_NOTICE_RE.test(t)) return false;
    if (ASKS_NOTICE_RE.test(t)) return true;
  }
  return false;
}

/** O cliente quer cancelar, trocar ou desistir do que foi separado. */
export function asksToCancel(text: string): boolean {
  return /\b(cancel|desist|desmarc|desfa[zc]|troc|mud(a|ar|e|ei|ou)\b|tira|retira|liber)|\bnao (quero|vou|preciso|precisa|posso|consigo|da)\b|\bem vez d|\bno lugar d|\bdeixa (pra|para) la|\bdeixa quieto|\besquece/.test(plain(text));
}

/** A loja perguntou se devia cancelar e o cliente aceitou. */
export function acceptsCancel(current: string[], lastStore: string | null): boolean {
  if (!lastStore || !splitSentences(lastStore).some((s) => /\bcancel/.test(plain(s)) && isQuestion(s))) return false;
  return current.some((t) => ACCEPTS_RE.test(plain(t)));
}

/** O cliente quer mais unidades além das que já pediu ("mais uma", "outro igual"). "Até mais" e "mais nada" não contam. */
export function asksForMore(text: string): boolean {
  return /\bmais (um|uma|dois|duas|tres|quatro|cinco|\d+)\b|\boutr[ao]s?\b|\b(adicion|acrescent|aument)\w*|\b(um|uma|dois|duas|tres|\d+) a mais\b/.test(plain(text));
}

const EXPECTS_REPLY_RE =
  /\?|\d|\b(oi|ola|opa|quanto|qual|quais|onde|quando|como|cade|tem|voces|vcs|aceita\w*|entreg\w*|preco|valor|quero|queria|preciso|precisava|gostaria|posso|pode (me|ver|mandar|separar|reservar|cancelar)|me (ve|manda|mande|passa|passe|diz|diga|fala|fale|avisa|avise|ajuda|ajude)|manda|separ\w*|reserv\w*|cancel\w*|desist\w*|troc\w*|devol\w*|defeito|reclam\w*|errad\w*|problema|demora\w*|ainda|atras\w*|ningue[m]|paguei|pagamento|pix|comprovante|crediario|fiado)\b/;
/** Encerramentos com palavras que, sozinhas, seriam um pedido. */
const CLOSING_PHRASES_RE = /\b(nao (quero|preciso|precisa)( de)? mais nada|nao tem (problema|de que)|sem problemas?|qualquer coisa (eu )?(chamo|aviso))\b/g;
const DECLINES_RE = /^\W*(nao|n|obrigad[oa]|brigad[oa]|obg|valeu|vlw|agradeco|so isso|era isso|por enquanto|vou pensar)\b/;

const WILL_DO_RE =
  /\b(?:vou|vamos|irei|ja (?:vou|estou|to)|estou|deixa eu|deixe eu)\s+(?:\S+\s+){0,2}(?:separ|reserv|cancel|troc|verific|ver\b|vendo\b|confer|consult|busc|procur|chec|confirm|calcul|mand|envi|pass|registr|anot|fazer\b)/;

/** A IA disse que ela mesma ia fazer algo ("já vou separar"). O que ficou com a equipe não conta. */
export function promisesAction(text: string): boolean {
  return splitSentences(text).some((s) => WILL_DO_RE.test(plain(s)) && !isQuestion(s) && !promisesTeam(s));
}

const TEAM_FOLLOW_UP_RE =
  /\b(?:vou|vamos|fico de|ficamos de|preciso|deixa eu)\s+(?:\S+\s+){0,2}(?:ver\b|verificar|falar|consultar|confirmar|perguntar|checar|conferir|olhar|ligar|avisar|retornar)|\b(?:te|lhe) (?:aviso|retorno|falo|chamo|respondo|dou (?:um )?retorno)\b|\b(?:aviso|retorno|respondo) (?:voce|vc|ainda|assim|hoje|amanha)\b/;
const CHASES_RE =
  /\b(?:conseguiu|conseguiram|novidades?|noticias?|retorno|alguma resposta|teve resposta|deu certo|falou com|falaram com|ja (?:viu|viram|falou|falaram|sabe|sabem|verificou|confirmou|confirmaram|perguntou|chegou|tem)|e ai\b.*\?|ainda nao|nada ainda|ate agora)/;

/** Uma pessoa da equipe ficou de dar um retorno e o cliente está cobrando. Só ela sabe o andamento. */
export function chasesTeam(current: string[], lastTeam: string | null): boolean {
  return lastTeam !== null && TEAM_FOLLOW_UP_RE.test(plain(lastTeam)) && current.some((t) => CHASES_RE.test(plain(t)));
}

/**
 * Por que o cliente não pode ficar sem resposta (null = a IA pode concluir que não precisa responder).
 * A IA decide, mas pergunta, pedido, começo de conversa e resposta a uma pergunta da loja nunca ficam no vácuo.
 */
export function mustReply(current: string[], lastStore: string | null): string | null {
  if (lastStore === null) return "é o começo da conversa";
  const now = current.map((t) => plain(t).replace(CLOSING_PHRASES_RE, " "));
  if (now.some((t) => EXPECTS_REPLY_RE.test(t))) return "o cliente perguntou, pediu ou informou alguma coisa";
  if (splitSentences(lastStore).some(isQuestion) && !current.some((t) => DECLINES_RE.test(plain(t)))) return "o cliente respondeu a uma pergunta da loja";
  return null;
}

const RELATIVE =
  "(?:espos[ao]|marido|mulher|companheir[ao]|mae|pai|filh[ao]|irma|irmao|sogr[ao]|cunhad[ao]|namorad[ao]|noiv[ao]|avo|ti[ao]|prim[ao]|sobrinh[ao]|net[ao]|amig[ao]|vizinh[ao]|patrao|patroa|chefe|colega)";
const ACCOUNT = "(?:cpf|contas?|dividas?|debitos?|saldo|parcelas?|cadastro|nascimento|crediario|carne|compras?)";
/** "deve" de dívida, e não "deve gostar". */
const OWES = "deve(?!\\s+\\w+r\\b)";
const OTHER_PERSON_RES = [
  // "quanto a minha esposa Ana deve", "minha mãe tem parcela aí?"
  new RegExp(`\\b(?:minha|meu|da|do)\\s+${RELATIVE}\\b[^.!?\\n]{0,40}\\b(?:${OWES}|devendo|tem (?:pra|para|que) pagar|tem (?:alguma |algum )?${ACCOUNT})\\b`),
  new RegExp(`\\bquanto\\b[^.!?\\n]{0,20}\\b(?:ela|ele|minha ${RELATIVE}|meu ${RELATIVE})\\b[^.!?\\n]{0,40}\\b(?:${OWES}|tem (?:pra|para|que) pagar)\\b`),
  // "a conta da minha mãe", "o cpf dela", "nascimento do meu marido"
  new RegExp(`\\b${ACCOUNT}\\b[^.!?\\n]{0,15}\\b(?:dela|dele|(?:da|do|de)\\s+(?:(?:minha|meu)\\s+)?${RELATIVE})\\b`),
  // "ela nasceu em…", "ele está devendo"
  new RegExp(`\\b(?:ela|ele)\\s+(?:nasceu|${OWES}\\b|esta devendo|ta devendo|tem (?:pra|para|que) pagar)`),
];
const OWN_ACCOUNT_RE = /\b(?:quanto eu (?:devo|tenho)|eu devo|minhas? (?:propria )?(?:contas?|dividas?|parcelas?)|meu (?:proprio )?(?:saldo|debito|carne))\b/;

/**
 * O cliente está pedindo a conta de outra pessoa. Vale a fala mais recente sobre isso: mandar só o CPF ou a
 * data depois não muda de quem é a conta; pedir a própria conta, sim.
 */
export function asksAboutOtherPerson(texts: string[]): boolean {
  for (const raw of [...texts].reverse()) {
    const t = plain(raw);
    if (OTHER_PERSON_RES.some((re) => re.test(t))) return true;
    if (OWN_ACCOUNT_RE.test(t)) return false;
  }
  return false;
}
