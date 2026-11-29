// 0.3.2: "digitando…" do cliente no app e apagar conversa.
import { describe, expect, it } from "vitest";
import { inbound, reply, setup, toolCall } from "./helpers";
import { parseWebhook } from "../src/main/evolution/parse";

const PHONE = "5521966665555";
const JID = `${PHONE}@s.whatsapp.net`;

describe("cliente digitando", () => {
  it("avisa a interface quando o cliente digita, grava e para", () => {
    const t = setup();
    const seen: Array<string | null> = [];
    t.engine.on("typing", (e) => e.conversationId === JID && seen.push(e.state));
    t.engine.handleTyping(JID, "composing");
    t.engine.handleTyping(JID, "recording");
    t.engine.handleTyping(JID, "available");
    expect(seen).toEqual(["composing", "recording", null]);
  });

  it("Evolution: lê o presence.update do webhook", () => {
    const evs = parseWebhook({ event: "PRESENCE_UPDATE", data: { id: JID, presences: { [JID]: { lastKnownPresence: "composing" } } } });
    expect(evs).toEqual([{ type: "typing", jid: JID, state: "composing" }]);
    expect(parseWebhook({ event: "presence.update", data: { id: "1@g.us", presences: {} } })).toEqual([]);
  });
});

describe("apagar conversa", () => {
  it("apaga mensagens e a conversa; nova mensagem começa do zero", async () => {
    const t = setup();
    t.ai.script(reply("Oi! Como posso ajudar?"));
    await t.engine.handleInbound(inbound(PHONE, "oi"));
    await t.clock.advance(2000);
    expect(t.store.listMessages(JID).length).toBeGreaterThan(0);
    const deleted: string[] = [];
    t.engine.on("conversationDeleted", (id) => deleted.push(id));
    t.engine.deleteConversation(JID);
    expect(deleted).toEqual([JID]);
    expect(t.store.getConversation(JID)).toBeNull();
    expect(t.store.listMessages(JID)).toEqual([]);

    t.ai.script(reply("Olá de novo!"));
    await t.engine.handleInbound(inbound(PHONE, "voltei"));
    await t.clock.advance(2000);
    const c = t.store.getConversation(JID)!;
    expect(c.aiRepliesCount).toBe(1);
    expect(t.store.listMessages(JID).map((m) => m.text)).toEqual(["voltei", "Olá de novo!"]);
  });

  it("cancela a resposta que estava agendada", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(PHONE, "oi"));
    t.engine.deleteConversation(JID);
    await t.clock.advance(30_000);
    expect(t.wa.sent).toHaveLength(0);
  });
});

describe("apagar todas as conversas", () => {
  const A = "5521911110001";
  const B = "5521911110002";
  const jid = (p: string) => `${p}@s.whatsapp.net`;

  it("apaga tudo, inclusive além das 300 da lista, e mantém ajustes e quem pediu para não receber avisos", async () => {
    const t = setup();
    for (let i = 0; i < 320; i++) t.store.ensureConversation(`antiga${i}@s.whatsapp.net`, "", `Antiga ${i}`);
    await t.engine.handleInbound(inbound(A, "oi"));
    await t.clock.advance(2000);
    t.engine.setAutoMessages(jid(A), false);
    t.engine.handoff(jid(A), "teste");
    t.store.setKv("settings", { personality: { storeName: "Loja" } });
    const msg = t.store.listMessages(jid(A))[0]!;
    t.store.saveMedia(msg.id, "image/png", Buffer.from("x"));
    const deleted: string[] = [];
    t.engine.on("conversationDeleted", (id) => deleted.push(id));

    expect(t.engine.deleteAllConversations()).toEqual({ deleted: 321, kept: 0 });
    expect(deleted).toHaveLength(321);
    expect(t.store.listConversationIds()).toEqual([]);
    expect(t.store.listMessages(jid(A))).toEqual([]);
    expect(t.store.getMedia(msg.id)).toBeNull();
    expect(t.store.getKv(`handoffAt:${jid(A)}`)).toBeNull();
    expect(t.engine.autoMessagesOff(jid(A))).toBe(true);
    expect(t.store.getKv("settings")).toEqual({ personality: { storeName: "Loja" } });
    expect(t.engine.deleteAllConversations()).toEqual({ deleted: 0, kept: 0 });
  });

  it("mantém a conversa com reserva em aberto; encerrada a reserva, apaga", async () => {
    const t = setup();
    t.ai.script(toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Pedro Alves" }), reply("Separado!"));
    await t.engine.handleInbound(inbound(A, "separa a bolsa"));
    await t.clock.advance(2000);
    await t.engine.handleInbound(inbound(B, "oi"));
    await t.clock.advance(2000);
    const before = t.store.listMessages(jid(A)).length;
    expect(t.engine.deleteAllConversations()).toEqual({ deleted: 1, kept: 1 });
    expect(t.store.listMessages(jid(A))).toHaveLength(before);
    t.store.updateReservation(t.store.listReservations()[0]!.id, { status: "completed" });
    expect(t.engine.deleteAllConversations()).toEqual({ deleted: 1, kept: 0 });
    expect(t.store.listReservations()).toHaveLength(1);
  });

  it("com a IA respondendo alguém, não apaga nenhuma", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(B, "oi"));
    await t.clock.advance(2000);
    let error = "";
    t.ai.script(() => {
      try {
        t.engine.deleteAllConversations();
      } catch (e) {
        error = (e as Error).message;
      }
      return reply("Oi!");
    });
    await t.engine.handleInbound(inbound(A, "oi"));
    await t.clock.advance(2000);
    expect(error).toContain("Nada foi apagado");
    expect(t.store.listConversationIds()).toHaveLength(2);
  });

  it("cancela respostas agendadas e o cliente que volta começa do zero", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(A, "oi"));
    t.engine.deleteAllConversations();
    await t.clock.advance(30_000);
    expect(t.wa.sent).toHaveLength(0);
    t.ai.script(reply("Olá!"));
    await t.engine.handleInbound(inbound(A, "voltei"));
    await t.clock.advance(2000);
    expect(t.store.listMessages(jid(A)).map((m) => m.text)).toEqual(["voltei", "Olá!"]);
  });
});
