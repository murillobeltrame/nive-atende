// Regras da loja que chamaram a equipe na pendência aberta de cada conversa.
import type { Conversation } from "../../shared/types";
import type { Store } from "../store/db";

/** "handoffAt" prende as regras à pendência em que valeram: pendência nova começa sem nenhuma. */
interface OpenRules {
  handoffAt: number;
  ids: string[];
  /** Quando a última regra chamou a equipe. */
  at: number;
}

const handoffAt = (store: Store, id: string): number => store.getKv<number>(`handoffAt:${id}`) ?? 0;

export function openRules(store: Store, conv: Pick<Conversation, "id" | "state">): { ids: string[]; at: number | null } {
  const saved = conv.state === "precisa_humano" ? store.getKv<OpenRules>(`openRules:${conv.id}`) : null;
  return saved && saved.handoffAt === handoffAt(store, conv.id) ? { ids: saved.ids, at: saved.at } : { ids: [], at: null };
}

export function saveOpenRules(store: Store, conversationId: string, ids: string[], at: number): void {
  store.setKv(`openRules:${conversationId}`, { handoffAt: handoffAt(store, conversationId), ids: [...new Set(ids)], at } satisfies OpenRules);
}
