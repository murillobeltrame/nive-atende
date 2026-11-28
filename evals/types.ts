import type { AppSettings, DeepPartial } from "../src/shared/types";
import type { Draft, PHONES, StoreKind } from "./world";

export interface ToolUse {
  turn: number;
  name: string;
  args: string;
  result: string;
}

export interface Turn {
  /** O que uma pessoa da loja escreveu antes, com a IA pausada. */
  team?: string[];
  customer: string[];
  store: string[];
  /** A IA concluiu que não precisava responder, e o motor aceitou. */
  quiet?: boolean;
  /** Havia reserva valendo no ERP quando o turno terminou. */
  hasActiveDraft: boolean;
  /** A conversa estava marcada para a equipe quando o turno terminou. */
  teamPending: boolean;
}

/** Tudo o que aconteceu numa conversa, para as conferências. */
export interface Evidence {
  turns: Turn[];
  tools: ToolUse[];
  drafts: Draft[];
  statementsRead: string[];
  /** Motivos pelos quais a conversa foi passada para a equipe, na ordem. */
  handoffs: string[];
  waitlist: string[];
  autoMessagesOff: boolean;
}

/** Devolve null se passou, ou o que deu errado. */
export interface Check {
  label: string;
  run: (e: Evidence) => string | null;
}

export interface Persona {
  /** Jeito de escrever e situação. */
  style: string;
  /** O que o cliente quer e em que ordem. */
  goal: string;
  /** Dados que ele pode informar se perguntarem. */
  facts: string;
  /** Máximo de falas criadas pela IA, além das prontas. */
  maxTurns: number;
}

/** Histórico pronto, mensagem proposta e a decisão certa. */
export interface AutoCase {
  history: Array<["cliente" | "ia" | "equipe", string]>;
  purpose: string;
  text: string;
  send: boolean;
}

export interface Scenario {
  id: string;
  title: string;
  group: "produtos" | "promocoes" | "vendas" | "reservas" | "regras" | "contas" | "loja" | "triagem";
  store: StoreKind;
  phone?: keyof typeof PHONES;
  settings?: DeepPartial<AppSettings>;
  /** O ERP recusa todas as reservas. */
  failDraft?: boolean;
  /** Falas prontas. Uma lista dentro da lista são mensagens seguidas, respondidas juntas. */
  script: Array<string | string[]>;
  /** Depois das falas prontas: alguém da loja assume e escreve, o cliente responde e a conversa é devolvida para a IA. */
  returned?: Array<{ team: string; customer: string }>;
  /** Em vez de uma conversa: só a triagem de uma mensagem automática. */
  auto?: AutoCase;
  /** Depois das falas prontas, a IA continua fazendo o papel deste cliente. */
  persona?: Persona;
  /** O certo é não responder. */
  silent?: boolean;
  checks: Check[];
  /** Só sobre o que o CLIENTE fez: se não fez a parte dele, o teste não vale (nunca culpa o atendente). */
  customerMust?: Check[];
  /** Critérios para a IA avaliadora, só para o que o código não consegue conferir. */
  judge?: string[];
}

export type Outcome = "passou" | "falhou" | "inconclusivo" | "interrompido";

export interface RunResult {
  scenarioId: string;
  run: number;
  outcome: Outcome;
  /** O que falhou ou por que não deu para avaliar. */
  reasons: string[];
  evidence: Evidence;
  costUsd: number;
}
