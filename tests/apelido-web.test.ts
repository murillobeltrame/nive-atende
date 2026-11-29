// "Perfume da abelhinha": pesquisa o nome real na web antes de responder e não troca o esgotado por outro.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AnthropicProvider } from "../src/main/ai/anthropic";
import { CatalogSummary } from "../src/main/ai/catalog";
import { GeminiProvider } from "../src/main/ai/gemini";
import { addNickname, catalogIndex, listNicknames, trustedNicknames } from "../src/main/ai/nicknames";
import { isWebProduct, looksLikeNickname, namesProduct, MAX_SEARCHES_PER_DAY, parseWebProducts, searchableNickname, searchNicknameOnWeb } from "../src/main/ai/nickname-search";
import { OpenAiProvider } from "../src/main/ai/openai";
import type { NiveProduct } from "../src/main/nive/client";
import { Store } from "../src/main/store/db";
import { webSearchProvider } from "../src/shared/ai-catalog";
import { inbound, makeSettings, PRODUCTS, reply, setup, toolCall } from "./helpers";

const PHONE = "5548933334444";
const JID = `${PHONE}@s.whatsapp.net`;
const product = (id: string, description: string, stockQty: number, brand: string): NiveProduct => ({
  id, description, priceCash: 290, priceCredit: 319.9, active: true, tracksStock: true, imageUrl: `https://cdn.exemplo/${id}.jpg`, brand,
  variants: [{ id: `v-${id}`, label: "Único", stockQty }],
});
const ATHEERI = product("w-atheeri", "PERFUME ATHEERI EAU DE PARFUM FEMININO 100 ML", 0, "ATHEERI");
const YARA = product("w-yara", "PERFUME LATTAFA YARA ELIXIR FEMININO EAU DE PARFUM 100 ML", 1, "LATTAFA");
const WEB = [{ nome: "Atheeri", marca: "Lattafa" }];

beforeAll(() => void PRODUCTS.push(ATHEERI, YARA));
afterAll(() => void PRODUCTS.splice(PRODUCTS.indexOf(ATHEERI), 2));

function start(answer: unknown = WEB, patch = {}) {
  const t = setup({ settings: { openai: { hasApiKey: true }, ...patch } as never });
  t.ai.useWeb(answer);
  return t;
}
type T = ReturnType<typeof setup>;
async function say(t: T, text: string, ...steps: Parameters<T["ai"]["script"]>) {
  t.ai.script(...steps);
  await t.engine.handleInbound(inbound(PHONE, text));
  await t.clock.advance(3000);
}
const search = () => toolCall("pesquisar_apelido", { apelido: "abelhinha", tipo: "perfume" });
const text = (t: T) => t.ai.received.flat().map((m) => String(m.content)).join("\n");

describe("pesquisa antes de responder", () => {
  it("a IA ia chutar: pesquisa, acha o Atheeri esgotado e não manda a foto errada", async () => {
    const t = start();
    await say(
      t,
      "tem o perfume da abelhinha?",
      toolCall("buscar_produto", { termo: "yara" }),
      toolCall("mostrar_foto_produto", { produto_id: "w-yara" }),
      reply("É o Yara Elixir! Quer que eu separe?"),
      search(),
      reply("É o *Atheeri*, o da abelhinha? Ele acabou. Quer que eu te avise quando chegar?"),
    );
    expect(t.ai.webSeen).toHaveLength(1);
    expect(t.wa.sent).toHaveLength(1);
    expect(t.wa.sent[0]!.type).toBe("text");
    expect(t.wa.sent[0]!.body).toContain("Atheeri");
    expect(text(t)).toContain("ESGOTADO");
    // o gasto da pesquisa entra no custo da conversa
    expect(t.store.getConversation(JID)!.costUsd).toBeGreaterThan(0.01);
  });

  it('"Sim" depois de uma pergunta sem o nome: ainda pesquisa antes de responder', async () => {
    const t = start();
    t.ai.webSearch = undefined;
    await say(t, "tem o perfume da abelhinha?", reply("Você fala do frasco com a abelhinha?"));
    t.ai.useWeb(WEB);
    await say(t, "Sim", reply("É o Yara Elixir!"), search(), reply("É o *Atheeri*, o da abelhinha?"));
    expect(t.wa.sent.at(-1)!.body).toContain("Atheeri");
  });

  it("pesquisa uma vez por pedido, inclusive quando falha", async () => {
    const t = start(new Error("fora do ar"));
    await say(t, "tem o perfume da abelhinha?", reply("É o Yara!"), search(), reply("Lembra a marca dele?"));
    expect(t.wa.sent.at(-1)!.body).toBe("Lembra a marca dele?");
    expect(text(t)).toContain("SEM_PESQUISA");
    await say(t, "não lembro", reply("Consegue me mandar uma foto?"));
    expect(t.ai.webSeen).toHaveLength(1);
  });

  it("apelido já cadastrado pela loja não gasta pesquisa", async () => {
    const t = start();
    t.engine.addNickname("abelhinha", "Atheeri");
    await say(t, "tem o perfume da abelhinha?", reply("É o *Atheeri*, o da abelhinha?"));
    expect(t.ai.webSeen).toHaveLength(0);
    expect(t.ai.received).toHaveLength(1);
  });

  it("também na sugestão; não aparece se desligada ou sem plataforma que pesquise", async () => {
    const t = start();
    await t.engine.handleInbound(inbound(PHONE, "oi, tem perfume?"));
    await t.engine.suggestReply(JID);
    expect(t.ai.toolsSeen.at(-1)).toContain("pesquisar_apelido");
    t.setSettings({ ai: { webNicknames: false } });
    await t.engine.suggestReply(JID);
    expect(t.ai.toolsSeen.at(-1)).not.toContain("pesquisar_apelido");
    expect(webSearchProvider(makeSettings({ ai: { provider: "gemini" }, gemini: { hasApiKey: true } } as never))).toBeNull();
    expect(webSearchProvider(makeSettings({ ai: { provider: "gemini" }, gemini: { hasApiKey: true }, anthropic: { hasApiKey: true } } as never))).toBe("anthropic");
  });
});

describe("guardar o apelido", () => {
  const learn = (id: string) => toolCall("aprender_apelido", { apelido: "abelhinha", produto_id: id });

  it('"sim" para separar o Yara não liga a abelhinha a ele', async () => {
    const t = start();
    t.ai.webSearch = undefined;
    await say(t, "tem o perfume da abelhinha?", reply("É o Yara Elixir 🐝 Quer que eu separe?"));
    await say(t, "sim", toolCall("buscar_produto", { termo: "yara" }), learn("w-yara"), reply("Me passa seu nome completo?"));
    expect(t.engine.listNicknames()).toEqual([]);
  });

  it("guarda o produto confirmado pelo nome e recusa outro que a web não apontou", async () => {
    const t = start();
    await say(t, "tem o perfume da abelhinha?", search(), reply("É o *Atheeri*, o da abelhinha?"));
    await say(t, "isso", toolCall("buscar_produto", { termo: "yara atheeri" }), learn("w-yara"), learn("w-atheeri"), reply("Ele acabou."));
    expect(t.engine.listNicknames().map((n) => [n.produtoId, n.confirmado])).toEqual([["w-atheeri", true]]);
  });

  it("se a loja não tem o produto da web, nenhum outro fica com o apelido", async () => {
    const t = start([{ nome: "Produto Inexistente", marca: "X" }]);
    await say(t, "tem o perfume da abelhinha?", search(), reply("É o Yara Elixir, o da abelhinha?"));
    await say(t, "sim", toolCall("buscar_produto", { termo: "yara" }), learn("w-yara"), reply("Certo!"));
    expect(t.engine.listNicknames()).toEqual([]);
  });

  it("apelido antigo sem confirmação fica na lista, mas a IA não usa; o da loja vale", () => {
    const store = new Store(":memory:");
    store.setKv("productNicknames", [{ apelido: "abelhinha", termo: "Yara Elixir", origem: "ia", produtoId: "w-yara", criadoEm: 1 }]);
    expect(listNicknames(store)).toHaveLength(1);
    expect(trustedNicknames(store)).toEqual([]);
    addNickname(store, { apelido: "abelhinha", termo: "Atheeri", origem: "loja" }, 2);
    expect(trustedNicknames(store).map((n) => n.termo)).toEqual(["Atheeri"]);
  });
});

describe("catálogo e conferências", () => {
  it("o índice guarda os esgotados, e o resumo da loja continua sem eles", async () => {
    const store = new Store(":memory:");
    const nive = { listProducts: async () => ({ items: [ATHEERI, YARA], total: 2 }) };
    const summary = await new CatalogSummary(store, nive as never, () => 1).refresh();
    expect(catalogIndex(store).map((e) => [e.id, Boolean(e.esgotado)])).toEqual([["w-atheeri", true], ["w-yara", false]]);
    expect(summary).not.toContain("ATHEERI");
  });

  it("só aceita o mesmo produto", () => {
    expect(isWebProduct(WEB[0]!, ATHEERI.description)).toBe(true);
    expect(isWebProduct(WEB[0]!, YARA.description)).toBe(false);
    expect(isWebProduct({ nome: "Lattafa Yara Moi", marca: "Lattafa" }, YARA.description)).toBe(false);
    expect(namesProduct("É o *Atheeri*, o da abelhinha?", "PERFUME ARABE ATHEERI LATTAFA 100ML", "Lattafa")).toBe(true);
    expect(namesProduct("É o Yara Elixir?", "PERFUME LATTAFA YARA MOI 100 ML", "Lattafa")).toBe(false);
    expect(isWebProduct({ nome: "Atheeri Eau de Parfum 100ml", marca: "Lattafa" }, ATHEERI.description)).toBe(true);
  });

  it.each(["tem o perfume da abelhinha?", "quero o do frasco dourado", "aquele com a tampa de abelha", "tem o da coroinha?"])("parece apelido: %s", (x) => expect(looksLikeNickname(x)).toBe(true));
  it.each(["tem perfume?", "é da minha mãe", "cerveja da latinha", "tem o Atheeri?", "perfume de vinho", "quero o da linha azul"])("não parece apelido: %s", (x) => expect(looksLikeNickname(x)).toBe(false));

  it("não pesquisa dados do cliente e entende só a resposta no formato certo", () => {
    expect(searchableNickname("abelhinha")).toBe("abelhinha");
    for (const x of ["529.982.247-25", "abelhinha 48 99999-2210", "ana@exemplo.com", "a"]) expect(searchableNickname(x)).toBeNull();
    expect(parseWebProducts('Achei: {"produtos":[{"nome":"Atheeri https://x.y","marca":"Lattafa"},{"nome":""}]}')).toEqual(WEB);
    expect(parseWebProducts("não sei")).toBeNull();
  });

  it("repete o resultado guardado, ignora palpite sem pesquisa e respeita o limite do dia", async () => {
    let calls = 0;
    let searches = 1;
    const deps = {
      store: new Store(":memory:"), now: () => 1_000_000, onUsage: () => undefined,
      search: async () => (calls++, { text: JSON.stringify({ produtos: WEB }), inputTokens: 1, outputTokens: 1, searches }),
    };
    expect(await searchNicknameOnWeb(deps, "da abelhinha", "perfume")).toEqual(WEB);
    expect(await searchNicknameOnWeb(deps, "abelhinha", "perfume")).toEqual(WEB);
    expect(calls).toBe(1);
    searches = 0;
    expect(await searchNicknameOnWeb(deps, "coroinha", "perfume")).toBeNull();
    for (let i = 0; i < MAX_SEARCHES_PER_DAY; i++) await searchNicknameOnWeb(deps, `frasco ${"abcdefghijklmnopqrstuvwxyzabcdefgh".slice(i, i + 4)}`, "");
    expect(calls).toBe(MAX_SEARCHES_PER_DAY);
  });
});

describe("pesquisa em cada plataforma", () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });

  it("OpenAI: usa web_search e conta só as pesquisas", async () => {
    let url = "";
    let sent: Record<string, unknown> = {};
    const fetchImpl = (async (u: unknown, init: RequestInit) => {
      url = String(u);
      sent = JSON.parse(String(init.body));
      return json({
        id: "r", object: "response", usage: { input_tokens: 9, output_tokens: 3 },
        output: [
          { type: "web_search_call", id: "1", status: "completed", action: { type: "search" } },
          { type: "web_search_call", id: "2", status: "completed", action: { type: "open_page" } },
          { type: "message", id: "m", role: "assistant", status: "completed", content: [{ type: "output_text", text: '{"produtos":[]}', annotations: [] }] },
        ],
      });
    }) as unknown as typeof fetch;
    const r = await new OpenAiProvider(() => "chave-teste", { fetchImpl }).webSearch("gpt-6-luna", { system: "s", query: "q" });
    expect(url).toContain("/responses");
    expect(sent).toMatchObject({ instructions: "s", input: "q", tool_choice: "required", tools: [{ type: "web_search" }] });
    expect(r).toEqual({ text: '{"produtos":[]}', inputTokens: 9, outputTokens: 3, searches: 1 });
  });

  it("Claude: continua depois de uma pausa sem mudar a resposta", async () => {
    const bodies: Array<{ messages: unknown[]; tools: unknown[] }> = [];
    const paused = [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }];
    const answers = [
      { content: paused, stop_reason: "pause_turn", usage: { input_tokens: 5, output_tokens: 1, server_tool_use: { web_search_requests: 1 } } },
      { content: [{ type: "text", text: '{"produtos":[]}' }], stop_reason: "end_turn", usage: { input_tokens: 6, output_tokens: 2 } },
    ];
    const fetchImpl = (async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json(answers[bodies.length - 1]);
    }) as unknown as typeof fetch;
    const r = await new AnthropicProvider(() => "chave-teste", fetchImpl).webSearch("claude-haiku-5-5", { system: "s", query: "q" });
    expect(bodies[0]!.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 2 }]);
    expect(bodies[1]!.messages.at(-1)).toEqual({ role: "assistant", content: paused });
    expect(r).toEqual({ text: '{"produtos":[]}', inputTokens: 11, outputTokens: 3, searches: 1 });
  });

  it("Gemini: não pesquisa", async () => {
    await expect(new GeminiProvider(() => "chave-teste").webSearch()).rejects.toThrow("Gemini");
  });
});
