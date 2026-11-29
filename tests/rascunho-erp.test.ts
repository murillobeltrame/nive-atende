// "Criar rascunho" no ERP: o pedido que ficou com a equipe leva produto, quantidade e nome, sem passar do estoque.
import { describe, expect, it, vi } from "vitest";
import { ActionAlertSync } from "../src/main/action-alerts";
import { addDraftRequestItem, DRAFT_LOCK_MS, DRAFT_REQUEST_TTL_MS, finishDraftRequest, getDraftRequest, startDraftRequest } from "../src/main/engine/draft-request";
import { handleBridgeRequest, type ErpBridgeDeps } from "../src/main/erp-bridge";
import { Store } from "../src/main/store/db";
import { inbound, reply, setup, toolCall } from "./helpers";

const PHONE = "5548944445555";
const JID = `${PHONE}@s.whatsapp.net`;
type T = ReturnType<typeof setup>;
async function say(t: T, text: string, ...steps: Parameters<T["ai"]["script"]>) {
  t.ai.script(...steps);
  await t.engine.handleInbound(inbound(PHONE, text));
  await t.clock.advance(3000);
}
const reserve = (quantidade: number, produto_id = "p-tenis", variacao_id = "v-40") =>
  toolCall("reservar_produto", { produto_id, variacao_id, quantidade, nome_cliente: "Cliente Teste" });
const request = (t: T) => getDraftRequest(t.store, JID, t.clock.now());
const item = (variantId: string, quantity = 1) => ({ productId: "p", variantId, description: "Produto", variantLabel: "Único", quantity });

describe("pedido que fica com a equipe", () => {
  it("loja exige cadastro: guarda quantidade e nome, e chama a equipe mesmo que a IA esqueça", async () => {
    const t = setup({ settings: { reservation: { requireCustomer: true } } as never });
    await say(t, "quero 2 do tênis 40, Cliente Teste", reserve(2), reply("Já vejo para você."));
    expect(request(t)).toMatchObject({ customerName: "Cliente Teste", saleId: null, items: [{ variantId: "v-40", quantity: 2 }] });
    expect(t.store.getConversation(JID)).toMatchObject({ state: "precisa_humano", handoffReason: "finalizar reserva (precisa cadastro)" });
    expect(t.nive.drafts).toHaveLength(0);
  });

  it("pediu mais do que há: avisa quanto tem e não guarda nada, mesmo acima do limite por pedido", async () => {
    const t = setup({ settings: { reservation: { requireCustomer: true, maxQtyPerOrder: 3 } } as never });
    await say(t, "quero 5 do tênis 40", reserve(5), reply("Tenho 2. Quer as 2?"));
    expect(JSON.stringify(t.ai.received.at(-1))).toContain("SEM_ESTOQUE_SUFICIENTE");
    expect(request(t)).toBeNull();
    await say(t, "quero as 2", reserve(2), reply("Já vejo para você."));
    expect(request(t)!.items).toMatchObject([{ quantity: 2 }]);
  });

  it("acima do limite por pedido, mas com estoque: a equipe recebe a quantidade pedida", async () => {
    const t = setup({ settings: { reservation: { maxQtyPerOrder: 1 } } as never });
    await say(t, "quero 2 do tênis 40", reserve(2), reply("Por aqui separo 1."));
    expect(request(t)!.items).toMatchObject([{ quantity: 2 }]);
  });

  it("ERP recusou a reserva: fica com a equipe; se der certo depois, sai do pedido", async () => {
    const t = setup();
    t.nive.failDraft = true;
    await say(t, "quero 1 do tênis 40", reserve(1), reply("Já vejo para você."));
    expect(request(t)!.items).toHaveLength(1);
    t.nive.failDraft = false;
    await say(t, "conseguiu? quero mais um", reserve(1), reply("Pronto, separei."));
    expect(request(t)).toBeNull();
  });

  it("cliente desistiu: o pedido sai; um agradecimento não tira", async () => {
    const t = setup({ settings: { reservation: { requireCustomer: true } } as never });
    const cancel = () => toolCall("cancelar_reserva", { reserva_id: "" });
    await say(t, "quero o tênis 40", reserve(1), reply("Já vejo."));
    await say(t, "obrigada!", cancel(), reply("Por nada!"));
    expect(request(t)).not.toBeNull();
    await say(t, "desisti, não quero mais", cancel(), reply("Tudo bem!"));
    expect(request(t)).toBeNull();
  });
});

describe("um rascunho por pedido", () => {
  const start = () => {
    const store = new Store(":memory:");
    addDraftRequestItem(store, "c", item("a"), "Ana", 0);
    return { store, id: getDraftRequest(store, "c", 0)!.id };
  };

  it("junta produtos, troca a quantidade do mesmo e vence em 48 horas", () => {
    const { store, id } = start();
    addDraftRequestItem(store, "c", item("b"), null, 1);
    addDraftRequestItem(store, "c", item("a", 3), null, 2);
    expect(getDraftRequest(store, "c", 3)).toMatchObject({ id, customerName: "Ana", items: [{ variantId: "b" }, { variantId: "a", quantity: 3 }] });
    expect(getDraftRequest(store, "c", 2 + DRAFT_REQUEST_TTL_MS)).toBeNull();
  });

  it("duas telas não criam dois; quem falha libera; criado, devolve o mesmo rascunho", () => {
    const { store, id } = start();
    startDraftRequest(store, "c", id, "tela1", 0);
    expect(() => startDraftRequest(store, "c", id, "tela2", 1000)).toThrow("já está criando");
    finishDraftRequest(store, "c", id, "tela2", "errado", 1000);
    expect(getDraftRequest(store, "c", 1000)!.saleId).toBeNull();
    finishDraftRequest(store, "c", id, "tela1", null, 1000);
    startDraftRequest(store, "c", id, "tela2", 1001);
    finishDraftRequest(store, "c", id, "tela2", "venda1", 1002);
    expect(startDraftRequest(store, "c", id, "tela3", 1003).saleId).toBe("venda1");
    addDraftRequestItem(store, "c", item("z"), "Ana", 2000);
    expect(getDraftRequest(store, "c", 2000)).toMatchObject({ saleId: null, items: [{ variantId: "z" }] });
    expect(() => startDraftRequest(store, "c", id, "tela3", 2001)).toThrow("mudou");
  });

  it("tela que travou não segura o pedido para sempre", () => {
    const { store, id } = start();
    startDraftRequest(store, "c", id, "tela1", 0);
    expect(startDraftRequest(store, "c", id, "tela2", DRAFT_LOCK_MS).saleId).toBeNull();
  });
});

describe("o que chega ao ERP", () => {
  it("o aviso leva o produto e o botão, e atualiza o link depois do rascunho criado", async () => {
    const t = setup({ settings: { reservation: { requireCustomer: true } } as never });
    await say(t, "quero 2 do tênis 40", reserve(2), reply("Já vejo."));
    const upsertActionAlert = vi.fn(async (_input: { message: string; linkUrl?: string | null }) => true);
    const sync = new ActionAlertSync({
      store: t.store, now: t.clock.now, log: () => undefined, onAlarm: () => undefined,
      nive: { upsertActionAlert, resolveActionAlert: async () => undefined, getActionAlerts: async () => [] } as never,
    });
    await sync.sync();
    expect(upsertActionAlert.mock.calls[0]![0].message).toContain("2× Tênis Runner");
    expect(upsertActionAlert.mock.calls[0]![0].linkUrl).toMatch(/&rascunho=1$/);
    const id = request(t)!.id;
    startDraftRequest(t.store, JID, id, "x", t.clock.now());
    finishDraftRequest(t.store, JID, id, "x", "venda1", t.clock.now());
    await sync.sync();
    expect(upsertActionAlert).toHaveBeenCalledTimes(2);
    expect(upsertActionAlert.mock.calls[1]![0].linkUrl).not.toContain("rascunho");
  });

  it("a tela recebe o pedido só quando ele está com a equipe", async () => {
    const draftRequest = { id: "r1" };
    const deps = (state: string) =>
      ({ getConversation: () => ({ id: "c1", state }), typing: () => null, draftRequest: () => draftRequest }) as unknown as ErpBridgeDeps;
    const get = (state: string) => handleBridgeRequest(deps(state), { id: "1", method: "getConversation", args: ["c1"] });
    expect(await get("precisa_humano")).toMatchObject({ draftRequest });
    expect(await get("humano")).toMatchObject({ draftRequest });
    expect(await get("ia")).toMatchObject({ draftRequest: null });
  });
});
