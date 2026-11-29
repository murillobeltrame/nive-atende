// O que o cliente pediu para separar e ficou com a equipe (a loja exige cadastro, passou do limite, o ERP
// recusou). O Nive ERP usa isso no botão "Criar rascunho". Fica só aqui, no computador da loja.
import { randomUUID } from "node:crypto";
import type { DraftRequest, DraftRequestItem } from "../../shared/types";
import type { Store } from "../store/db";

/** Pedido parado por mais que isso não vale mais. */
export const DRAFT_REQUEST_TTL_MS = 48 * 60 * 60 * 1000;
/** Tempo que uma tela do ERP tem para criar o rascunho antes de outra poder tentar. */
export const DRAFT_LOCK_MS = 60 * 1000;

interface Saved extends DraftRequest {
  lock?: { token: string; at: number } | null;
}

const key = (conversationId: string) => `draftRequest:${conversationId}`;

function load(store: Store, conversationId: string, now: number): Saved | null {
  const r = store.getKv<Saved>(key(conversationId));
  return r && r.items.length && now - r.at < DRAFT_REQUEST_TTL_MS ? r : null;
}

export function getDraftRequest(store: Store, conversationId: string, now: number): DraftRequest | null {
  const r = load(store, conversationId, now);
  return r ? { id: r.id, at: r.at, customerName: r.customerName, items: r.items, saleId: r.saleId } : null;
}

/** Junta o item ao pedido. O mesmo produto de novo troca a quantidade; depois do rascunho criado, é outro pedido. */
export function addDraftRequestItem(store: Store, conversationId: string, item: DraftRequestItem, customerName: string | null, now: number): void {
  const prev = load(store, conversationId, now);
  const open = prev && !prev.saleId ? prev : null;
  store.setKv(key(conversationId), {
    id: open?.id ?? randomUUID(),
    at: now,
    customerName: customerName ?? open?.customerName ?? null,
    items: [...(open?.items ?? []).filter((i) => i.variantId !== item.variantId), item].slice(-20),
    saleId: null,
    lock: open?.lock ?? null,
  } satisfies Saved);
}

/** A reserva deu certo pelo caminho normal: o item não precisa mais da equipe. */
export function removeDraftRequestItem(store: Store, conversationId: string, variantId: string, now: number): void {
  const r = load(store, conversationId, now);
  if (!r || r.saleId) return;
  const items = r.items.filter((i) => i.variantId !== variantId);
  store.setKv(key(conversationId), items.length ? { ...r, items } : null);
}

/** O cliente desistiu. Com o rascunho já criado, quem cancela é a loja. Devolve true se havia algo. */
export function clearDraftRequest(store: Store, conversationId: string, now: number): boolean {
  const r = load(store, conversationId, now);
  if (!r || r.saleId) return false;
  store.setKv(key(conversationId), null);
  return true;
}

/** Uma tela do ERP vai criar o rascunho: só uma por vez. Já criado, devolve o pedido com o rascunho. */
export function startDraftRequest(store: Store, conversationId: string, requestId: string, token: string, now: number): DraftRequest {
  const r = load(store, conversationId, now);
  if (!r || r.id !== requestId) throw new Error("Este pedido mudou ou não vale mais. Atualize a conversa.");
  if (!r.saleId) {
    if (r.lock && r.lock.token !== token && now - r.lock.at < DRAFT_LOCK_MS) throw new Error("Alguém já está criando este rascunho. Aguarde um instante.");
    store.setKv(key(conversationId), { ...r, lock: { token, at: now } });
  }
  return getDraftRequest(store, conversationId, now)!;
}

/** Terminou: guarda o rascunho criado ou, se não deu certo (saleId null), libera para tentar de novo. */
export function finishDraftRequest(store: Store, conversationId: string, requestId: string, token: string, saleId: string | null, now: number): void {
  const r = load(store, conversationId, now);
  if (!r || r.id !== requestId || r.saleId || r.lock?.token !== token) return;
  store.setKv(key(conversationId), { ...r, saleId, lock: null });
}
