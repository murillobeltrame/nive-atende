// Cliente que volta dias depois: espera ele dizer o que quer; assunto antigo só com a venda conferida no ERP.
import { describe, expect, it } from "vitest";
import { asksQuantity, describeSales, GREETING_TITLE, isGreeting, mentionScore, onlyOneAvailable, salesOfTalkedProducts } from "../src/main/engine/visit";
import { NiveClient, type NiveSale } from "../src/main/nive/client";
import { inbound, PRODUCTS, reply, setup, toolCall } from "./helpers";

const DAY = 86_400_000;
const UNKNOWN = "5548920000000";
const ANA = "5548999992210";
const jid = (p: string) => `${p}@s.whatsapp.net`;
type T = ReturnType<typeof setup>;

async function say(t: T, phone: string, text: string, ...steps: Parameters<T["ai"]["script"]>) {
  t.ai.script(...steps);
  await t.engine.handleInbound(inbound(phone, text));
  await t.clock.advance(3000);
}
const seen = (t: T) => t.ai.received.at(-1)!.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
const oldTalk = (t: T, phone: string) => say(t, phone, "o que me diz da bolsa caramelo?", reply("A Bolsa caramelo é linda! Quer que eu separe uma pra você?"));
const sale = (state: NiveSale["state"], description = "Bolsa caramelo", date = "2026-11-02T15:00:00Z"): NiveSale => ({ state, date, items: [{ description, returned: false }] });

describe("o cliente voltou e só cumprimentou", () => {
  it("não recebe o assunto antigo, não tem ferramentas e não consulta as vendas", async () => {
    const t = setup();
    await oldTalk(t, ANA);
    t.engine.addCustomerNote(jid(ANA), "gosta de bolsa vermelha");
    await t.clock.advance(29 * DAY);
    t.nive.calls = [];
    await say(t, ANA, "bom dia", reply("Bom dia! Como posso ajudar?"));
    expect(seen(t)).toContain(GREETING_TITLE);
    expect(seen(t)).not.toContain("Quer que eu separe uma pra você?");
    expect(seen(t)).not.toContain("bolsa vermelha");
    expect(t.ai.toolsSeen.at(-1)).toEqual([]);
    expect(t.nive.calls.some((c) => c.startsWith("sales:"))).toBe(false);
    expect(t.wa.sent.at(-1)!.body).toBe("Bom dia! Como posso ajudar?");
  });

  it('o "." enviado pelo celular não vira assunto; vale para a sugestão e para "Responder com a IA"', async () => {
    const t = setup();
    await oldTalk(t, UNKNOWN);
    await t.clock.advance(29 * DAY);
    await t.engine.handleInbound(inbound(UNKNOWN, ".", { fromMe: true }));
    await t.clock.advance(5000);
    await t.engine.handleInbound(inbound(UNKNOWN, "bom dia"));
    await t.engine.suggestReply(jid(UNKNOWN));
    expect(seen(t)).toContain(GREETING_TITLE);
    expect(seen(t)).not.toContain("Quer que eu separe uma");
    await t.engine.replyNow(jid(UNKNOWN));
    expect(seen(t)).toContain(GREETING_TITLE);
    expect(seen(t)).not.toContain("Quer que eu separe uma");
  });

  it("no mesmo atendimento, ou se a equipe puxou um assunto hoje, a conversa continua normal", async () => {
    const t = setup();
    await oldTalk(t, UNKNOWN);
    await say(t, UNKNOWN, "oi", reply("Oi!"));
    expect(seen(t)).not.toContain(GREETING_TITLE);
    await t.clock.advance(5 * DAY);
    await t.engine.sendHumanText(jid(UNKNOWN), "Sua encomenda chegou", "Ana");
    await t.engine.handleInbound(inbound(UNKNOWN, "bom dia"));
    await t.engine.suggestReply(jid(UNKNOWN));
    expect(seen(t)).not.toContain(GREETING_TITLE);
    expect(seen(t)).toContain("Sua encomenda chegou");
  });

  it("pendência recente com a equipe: o cumprimento pode ser cobrança", async () => {
    const t = setup();
    await say(t, UNKNOWN, "quero trocar a bolsa", toolCall("transferir_para_humano", { motivo: "troca" }), reply("A equipe já continua com você."));
    expect(t.store.getConversation(jid(UNKNOWN))!.state).toBe("precisa_humano");
    await t.clock.advance(8 * 3_600_000);
    await say(t, UNKNOWN, "boa noite", reply("A equipe já está vendo."));
    expect(seen(t)).not.toContain(GREETING_TITLE);
  });

  it("não retoma sozinha quem só cumprimentou", async () => {
    const t = setup({ settings: { attendance: { followUpEnabled: true, followUpHours: 1 } } });
    await oldTalk(t, UNKNOWN);
    await t.clock.advance(5 * DAY);
    await say(t, UNKNOWN, "oi", reply("Oi! Como posso ajudar?"));
    await t.clock.advance(2 * 3_600_000);
    const before = t.ai.attempts;
    await t.engine.runProactive();
    expect(t.ai.attempts).toBe(before);
  });

  it.each(["bom dia", "Bom dia!! 😊", "oi, tudo bem?", "Olá, boa tarde", "oiii", "oi moça, tem alguém aí?"])("cumprimento: %s", (x) => expect(isGreeting(x)).toBe(true));
  it.each(["sim", "quero", "bom dia, quero o perfume", "oi, chegou?", "e aí?", "pode separar", "👍", "ok", "2", "obrigada"])("não é cumprimento: %s", (x) => expect(isGreeting(x)).toBe(false));
});

describe("o cliente voltou e disse o que quer", () => {
  async function back(sales: T["nive"]["sales"], phone = ANA) {
    const t = setup();
    await oldTalk(t, phone);
    await t.clock.advance(29 * DAY);
    t.nive.sales = sales;
    await say(t, phone, "oi, vocês têm tênis?", reply("Temos sim!"));
    return t;
  }

  it("mostra a venda finalizada do produto conversado, sem as outras compras", async () => {
    const t = await back({ "c-ana": [sale("completed"), sale("completed", "Vestido longo azul")] });
    expect(seen(t)).toContain("ATENDIMENTO NOVO");
    expect(seen(t)).toContain("venda finalizada em 02/11/2026");
    expect(seen(t)).not.toContain("Vestido longo");
    expect(t.nive.calls).toContain("sales:c-ana:2026-10-31");
  });

  it("rascunho e cancelada não contam como compra", async () => {
    expect(seen(await back({ "c-ana": [sale("draft")] }))).toContain("NÃO foi finalizada");
    expect(seen(await back({ "c-ana": [sale("cancelled")] }))).toContain("não foi comprado");
  });

  it("sem venda, com o ERP fora do ar ou sem cadastro, não afirma nada", async () => {
    expect(seen(await back({}))).toContain("nenhuma venda no cadastro dele");
    const down = await back(new Error("fora do ar"));
    expect(seen(down)).toContain("não deu para conferir agora");
    expect(down.wa.sent.at(-1)!.body).toBe("Temos sim!");
    const unknown = await back({}, UNKNOWN);
    expect(seen(unknown)).toContain("não deu para conferir agora");
    expect(unknown.nive.calls.some((c) => c.startsWith("sales:"))).toBe(false);
  });

  it("comprou no balcão depois da conversa: a IA não retoma", async () => {
    const t = setup({ settings: { attendance: { followUpEnabled: true, followUpHours: 1 } } });
    await oldTalk(t, ANA);
    await t.clock.advance(2 * 3_600_000);
    t.nive.sales = { "c-ana": [sale("completed", "Bolsa caramelo", new Date(t.clock.now() - 60_000).toISOString())] };
    const before = t.ai.attempts;
    await t.engine.runProactive();
    expect(t.ai.attempts).toBe(before);
    expect(t.wa.sent).toHaveLength(1);
  });

  it("compara produtos pelo nome e mostra devolução", () => {
    expect(mentionScore("O Yara Elixir é um gourmand", "PERFUME LATTAFA YARA ELIXIR FEMININO EAU DE PARFUM 100 ML")).toBeGreaterThan(0);
    expect(mentionScore("Temos perfume feminino 100 ml", "PERFUME LATTAFA YARA ELIXIR FEMININO EAU DE PARFUM 100 ML")).toBe(0);
    expect(salesOfTalkedProducts([sale("completed")], [])).toEqual([]);
    expect(describeSales([{ ...sale("completed"), items: [{ description: "Bolsa caramelo", returned: true }] }])).toContain("(devolvido)");
  });

  it("lê a lista de vendas do ERP e descarta venda de outro cliente", async () => {
    let url = "";
    const row = (customerId: string, status: string, extra = {}) => ({
      customerId, status, nature: "SALE", completedAt: "2026-11-02T15:00:00Z",
      items: [{ quantity: 1, returnedQuantity: 1, variant: { product: { description: "Bolsa" } } }], ...extra,
    });
    const items = [row("c1", "COMPLETED"), row("c2", "COMPLETED"), row("c1", "DRAFT_CANCELLED"), row("c1", "COMPLETED", { nature: "BONUS" })];
    const fetchImpl = (async (u: string) => {
      url = String(u);
      return new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const nive = new NiveClient(() => ({ baseUrl: "https://erp.exemplo", storeSlug: "loja", apiKey: "chave-teste" }), fetchImpl);
    const out = await nive.listCustomerSales("c1", "2026-10-31");
    expect(url).toContain("/sales?customerId=c1&activityFrom=2026-10-31");
    expect(out.map((x) => x.state)).toEqual(["completed", "cancelled"]);
    expect(out[0]!.items).toEqual([{ description: "Bolsa", returned: true }]);
  });
});

describe("produto com 1 unidade", () => {
  const search = () => toolCall("buscar_produto", { termo: "bolsa" });
  const ask = "Quer que eu reserve a Bolsa caramelo? Me diz a quantidade e o nome completo.";

  it("a busca avisa e a pergunta de quantidade é refeita antes de enviar", async () => {
    const t = setup();
    await say(t, UNKNOWN, "quero a bolsa caramelo", search(), reply(ask), reply("Me passa seu nome completo pra eu separar a Bolsa caramelo?"));
    expect(t.ai.received[1]!.some((m) => m.role === "tool" && String(m.content).includes("Só há 1 unidade"))).toBe(true);
    expect(t.wa.sent.map((s) => s.body)).toEqual(["Me passa seu nome completo pra eu separar a Bolsa caramelo?"]);
    // o rascunho não entra como fala da loja (com o Claude, a conversa precisa terminar no cliente)
    expect(t.ai.received.at(-1)!.some((m) => m.role === "assistant" && m.content === ask)).toBe(false);
    expect(seen(t)).toContain("Seu rascunho não foi enviado");
  });

  it("também na sugestão da IA, e sem repetir o nome do produto", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(UNKNOWN, "quero a bolsa caramelo"));
    t.ai.script(search(), reply("Claro! Quantas você quer?"), reply("Claro! Posso separar?"));
    expect(await t.engine.suggestReply(jid(UNKNOWN))).toBe("Claro! Posso separar?");
  });

  it("com mais de 1 no estoque, pode perguntar", async () => {
    const t = setup();
    await say(t, UNKNOWN, "quero o tênis runner preto 40", toolCall("buscar_produto", { termo: "tênis" }), reply("Quantas unidades do Tênis Runner preto você quer?"));
    expect(t.wa.sent.at(-1)!.body).toContain("Quantas unidades");
  });

  it("conta só o que está disponível", () => {
    const [bolsa, tenis] = PRODUCTS as [(typeof PRODUCTS)[0], (typeof PRODUCTS)[0]];
    expect(onlyOneAvailable(bolsa, () => 0)).toBe(true);
    expect(onlyOneAvailable(bolsa, () => 1)).toBe(false);
    expect(onlyOneAvailable(tenis, () => 0)).toBe(false);
    expect(onlyOneAvailable(tenis, () => 1)).toBe(true);
    expect(onlyOneAvailable({ ...bolsa, tracksStock: false }, () => 0)).toBe(false);
  });

  it.each(["Quantas unidades você quer?", "Quantos?", "Se quiser, me diz a quantidade e o nome completo.", "Qual a quantidade?"])("pergunta a quantidade: %s", (x) => expect(asksQuantity(x)).toBe(true));
  it.each(["Quanto você quer gastar?", "Temos boa quantidade.", "Quer que eu separe?", "Custa R$ 290,00."])("não pergunta: %s", (x) => expect(asksQuantity(x)).toBe(false));
});
