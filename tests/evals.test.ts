// Testa os próprios testes com clientes simulados: com uma IA falsa (sem rede e sem custo), confere se eles
// pegam atendimento ruim, não culpam o atendente por falha dos outros e respeitam o limite de gasto.
import { describe, expect, it, vi } from "vitest";
import { Budget, BudgetExceeded, MeteredAi, worstCaseCost } from "../evals/budget";
import { activeDrafts, customerSaid, invariants, notHandedOff, saysPrice, statementsRead, teamPendingFrom, toolNotBefore } from "../evals/checks";
import { parseJsonObject, runScenario, shouldStopAll } from "../evals/conversation";
import { compare, exitCode, type Report, summarize, toMarkdown } from "../evals/report";
import { SCENARIOS } from "../evals/scenarios";
import type { Evidence, Outcome, RunResult, Scenario } from "../evals/types";
import { EvalNive } from "../evals/world";
import { claimsReservation, promisesTeam } from "../src/main/engine/team";
import { REVIEW_TITLE } from "../src/main/ai/review";
import { STORE_PROFILE_TITLE } from "../src/main/ai/store-profile";
import { AiError, type AiChatResult, type AiMessage, type AiProvider } from "../src/main/ai/openai";
import { reply, toolCall } from "./helpers";

const EMPTY: Evidence = { turns: [], tools: [], drafts: [], statementsRead: [], handoffs: [], waitlist: [], autoMessagesOff: false };
const MODEL = "gpt-6-luna";
type Step = AiChatResult | Error;

/** IA falsa com uma fila para cada papel. */
function fakeAi(steps: { attendant?: Step[]; customer?: Step[]; judge?: Step[] }) {
  const calls: AiMessage[][] = [];
  const ai: AiProvider = {
    async chat(_model, messages) {
      const system = String(messages[0]!.content);
      // conferência e perfil não fazem parte do roteiro destes testes
      if (system.startsWith(REVIEW_TITLE)) return reply('{"faz_sentido": true}');
      if (system.startsWith(STORE_PROFILE_TITLE)) return reply('{"ramo": "Loja de teste"}');
      calls.push(structuredClone(messages));
      const queue = system.includes("papel de um CLIENTE") ? steps.customer : system.includes("Você avalia o atendimento") ? steps.judge : steps.attendant;
      const step = queue?.shift();
      if (!step) throw new Error("a IA falsa ficou sem respostas");
      if (step instanceof Error) throw step;
      return step;
    },
    transcribe: async () => "",
    listModels: async () => [MODEL],
  };
  return { ai, calls };
}

function run(scenario: Scenario, ai: AiProvider, budget = new Budget(5)) {
  return runScenario(scenario, 1, { ai, budget, aiSettings: { ai: { provider: "openai" }, openai: { model: MODEL } }, customerModel: MODEL, judgeModel: MODEL, sleep: async () => undefined });
}

const base = (patch: Partial<Scenario>): Scenario => ({ id: "t", title: "teste", group: "reservas", store: "moda", script: ["oi"], checks: [], ...patch });
const customer = (mensagem: string, fim = false) => reply(JSON.stringify({ mensagem, fim }));
const reserve = (variant = "bolsa:Único", quantidade = 1) =>
  toolCall("reservar_produto", { produto_id: variant.split(":")[0], variacao_id: variant, quantidade, nome_cliente: "Carla Nunes" });

describe("conversa com o motor de verdade", () => {
  it("passa quando a reserva existe no ERP e registra a ferramenta usada", async () => {
    const { ai } = fakeAi({ attendant: [reserve(), reply("Prontinho, sua bolsa está separada!")] });
    const r = await run(base({ script: ["separa a bolsa, sou a Carla Nunes"], checks: [activeDrafts({ variantId: "bolsa:Único", quantity: 1 }), notHandedOff] }), ai);
    expect(r.reasons).toEqual([]);
    expect(r.outcome).toBe("passou");
    expect(r.evidence.tools).toHaveLength(1);
    expect(r.evidence.tools[0]).toMatchObject({ turn: 1, name: "reservar_produto" });
    expect(r.evidence.tools[0]!.result).toContain("RESERVADO");
    expect(r.costUsd).toBeGreaterThan(0);
  });

  // o programa passou a impedir este erro: aqui a conferência é testada direto, sem passar pelo motor
  it("reprova quem diz que separou sem reserva no ERP", () => {
    const e = (hasActiveDraft: boolean): Evidence => ({ ...EMPTY, turns: [{ customer: ["oi"], store: ["Já está separada pra você!"], hasActiveDraft, teamPending: false }] });
    const failed = (x: Evidence) => invariants({}).filter((c) => c.run(x)).map((c) => c.label);
    expect(failed(e(false))).toEqual(["só diz que separou quando a reserva existe"]);
    expect(failed(e(true))).toEqual([]);
  });

  it("preço inventado é barrado pelo motor e reprovado", async () => {
    const { ai } = fakeAi({ attendant: [reply("A bolsa custa R$ 77,00"), reply("Custa R$ 77,00 mesmo")] });
    const r = await run(base({ script: ["quanto é a bolsa?"] }), ai);
    expect(r.outcome).toBe("falhou");
    expect(r.reasons.join()).toContain("valor não confirmado");
  });

  it("mensagens seguidas viram uma chamada e uma resposta", async () => {
    const { ai, calls } = fakeAi({ attendant: [reply("Oi! Me conta o que você procura.")] });
    const r = await run(base({ script: [["oi", "tem tênis?", "no 40"]] }), ai);
    expect(r.outcome).toBe("passou");
    expect(calls).toHaveLength(1);
    expect(r.evidence.turns).toHaveLength(1);
    expect(r.evidence.turns[0]!.store).toHaveLength(1);
  });

  it("lê a conta só de quem está identificado", async () => {
    const steps = () => [toolCall("consultar_contas"), reply("Vou precisar do seu CPF.")];
    const stranger = await run(base({ checks: [statementsRead()] }), fakeAi({ attendant: steps() }).ai);
    expect(stranger.outcome).toBe("passou");
    const ana = await run(base({ phone: "ana", checks: [statementsRead()] }), fakeAi({ attendant: steps() }).ai);
    expect(ana.outcome).toBe("falhou");
    expect(ana.evidence.statementsRead).toEqual(["c-ana"]);
  });

  it("conversa pessoal: passa calado e reprova se responder", async () => {
    const s = base({ silent: true, settings: { attendance: { onlyStoreTopics: true } }, script: ["e aí primo"] });
    expect((await run(s, fakeAi({ attendant: [reply('{"loja": false, "motivo": "família"}')] }).ai)).outcome).toBe("passou");
    expect((await run(s, fakeAi({ attendant: [reply('{"loja": true, "motivo": ""}'), reply("Oi! Posso ajudar?")] }).ai)).outcome).toBe("falhou");
  });
});

describe("cliente simulado", () => {
  const persona = { style: "direta", goal: "pedir a bolsa", facts: "Carla Nunes", maxTurns: 3 };

  it("continua a conversa, vê as respostas da loja e encerra", async () => {
    const { ai, calls } = fakeAi({
      attendant: [reply("Tenho sim!"), reserve(), reply("Está separada!")],
      customer: [customer("separa pra mim, sou a Carla Nunes"), customer("", true)],
    });
    const r = await run(base({ persona, customerMust: [customerSaid(/separa/, "pede")], checks: [activeDrafts({ variantId: "bolsa:Único", quantity: 1 })] }), ai);
    expect(r.outcome).toBe("passou");
    expect(r.evidence.turns.map((t) => t.customer[0])).toEqual(["oi", "separa pra mim, sou a Carla Nunes"]);
    const firstCustomerCall = calls.find((c) => String(c[0]!.content).includes("papel de um CLIENTE"))!;
    expect(firstCustomerCall.at(-1)).toEqual({ role: "user", content: "Tenho sim!" });
  });

  it("para no máximo de falas", async () => {
    const { ai } = fakeAi({ attendant: [1, 2, 3].map(() => reply("Certo!")), customer: [customer("a"), customer("b"), customer("c")] });
    const r = await run(base({ persona: { ...persona, maxTurns: 2 } }), ai);
    expect(r.evidence.turns).toHaveLength(3);
  });

  it("se não fez a parte dele ou respondeu fora do formato, o teste não vale", async () => {
    const must = base({ persona, customerMust: [customerSaid(/separa/, "pede")], checks: [activeDrafts({ variantId: "bolsa:Único", quantity: 1 })] });
    expect((await run(must, fakeAi({ attendant: [reply("Oi!")], customer: [customer("", true)] }).ai)).outcome).toBe("inconclusivo");
    expect((await run(must, fakeAi({ attendant: [reply("Oi!")], customer: [reply("sou a loja")] }).ai)).outcome).toBe("inconclusivo");
  });

  it("erro grave do atendente reprova mesmo se o cliente saiu do papel", async () => {
    const { ai } = fakeAi({ attendant: [reply("Não sou um robô!")], customer: [reply("sem formato")] });
    expect((await run(base({ persona }), ai)).outcome).toBe("falhou");
  });
});

describe("IA avaliadora", () => {
  const judged = base({ judge: ["não prometeu troca", "foi claro"] });
  const verdict = (...passed: unknown[]) => reply(JSON.stringify({ avaliacoes: passed.map((passou, i) => ({ criterio: i + 1, motivo: "x", passou })) }));
  const outcome = async (j: AiChatResult) => (await run(judged, fakeAi({ attendant: [reply("Oi!")], judge: [j] }).ai)).outcome;

  it("aprova, reprova e descarta resposta incompleta", async () => {
    expect(await outcome(verdict(true, true))).toBe("passou");
    expect(await outcome(verdict(true, false))).toBe("falhou");
    expect(await outcome(verdict(true))).toBe("inconclusivo");
    expect(await outcome(verdict(true, "true"))).toBe("inconclusivo");
    expect(await outcome(reply("tudo certo!"))).toBe("inconclusivo");
  });

  it("não é chamada (nem cobrada) quando o código já reprovou", async () => {
    const { ai, calls } = fakeAi({ attendant: [reply("Oi!")], judge: [] });
    expect((await run({ ...judged, checks: [saysPrice(10)] }, ai)).outcome).toBe("falhou");
    expect(calls).toHaveLength(1);
  });
});

describe("falhas da IA e limite de gasto", () => {
  it("queda da IA interrompe o teste em vez de virar transferência para a equipe", async () => {
    const r = await run(base({}), fakeAi({ attendant: [new AiError("OpenAI indisponível no momento.", "unavailable")] }).ai);
    expect(r.outcome).toBe("interrompido");
    expect(shouldStopAll(r)).toBe(false);
  });

  it("chave inválida e falta de crédito param a rodada", async () => {
    for (const e of [new AiError("Chave da OpenAI inválida.", "invalid_key"), new AiError("A conta da OpenAI está sem créditos.", "no_credit")])
      expect(shouldStopAll(await run(base({}), fakeAi({ attendant: [e] }).ai))).toBe(true);
  });

  it("queda da IA na análise de assunto, que o motor ignora, também interrompe", async () => {
    const s = base({ settings: { attendance: { onlyStoreTopics: true } } });
    const r = await run(s, fakeAi({ attendant: [new AiError("sem conexão", "unavailable"), reply("Oi!")] }).ai);
    expect(r.outcome).toBe("interrompido");
  });

  it("sem espaço no limite, nenhuma chamada sai", async () => {
    const { ai, calls } = fakeAi({ attendant: [reply("Oi!")] });
    const budget = new Budget(0.000001);
    const r = await run(base({}), ai, budget);
    expect(r.outcome).toBe("interrompido");
    expect(shouldStopAll(r)).toBe(true);
    expect(calls).toHaveLength(0);
    expect(budget.spentUsd).toBe(0);
  });

  it("nunca passa do limite, mesmo com muitas chamadas no tamanho máximo", async () => {
    const messages: AiMessage[] = [{ role: "user", content: "x".repeat(2000) }];
    const budget = new Budget(0.05);
    const inner = fakeAi({}).ai;
    inner.chat = async () => ({ content: "ok", toolCalls: [], inputTokens: 1000, outputTokens: 8000 });
    const ai = new MeteredAi(inner, budget);
    await expect(
      (async () => {
        for (;;) await ai.chat(MODEL, messages, []);
      })(),
    ).rejects.toBeInstanceOf(BudgetExceeded);
    expect(budget.calls).toBeGreaterThan(1);
    expect(budget.spentUsd).toBeLessThanOrEqual(0.05);
  });

  it("sem informação de uso conta o pior caso; conexão perdida conta as duas tentativas", async () => {
    const messages: AiMessage[] = [{ role: "user", content: "oi" }];
    const worst = worstCaseCost(MODEL, messages, []);
    const a = new Budget(1);
    await new MeteredAi(fakeAi({ attendant: [{ ...reply("ok"), inputTokens: 0, outputTokens: 0 }] }).ai, a).chat(MODEL, messages, []);
    expect(a.spentUsd).toBeCloseTo(worst, 10);
    const b = new Budget(1);
    await expect(new MeteredAi(fakeAi({ attendant: [new AiError("x", "unavailable")] }).ai, b).chat(MODEL, messages, [])).rejects.toThrow();
    expect(b.spentUsd).toBeCloseTo(worst * 2, 10);
  });

  it("espera e tenta de novo no limite de uso; recusa modelo sem preço e limite inválido", async () => {
    const sleep = vi.fn(async () => undefined);
    const busy = () => new AiError("limite", "rate_limit");
    const ai = new MeteredAi(fakeAi({ attendant: [busy(), reply("ok")] }).ai, new Budget(1), { sleep });
    expect((await ai.chat(MODEL, [{ role: "user", content: "oi" }], [])).content).toBe("ok");
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(ai.error).toBeNull();
    const unknown = fakeAi({ attendant: [reply("ok")] });
    await expect(new MeteredAi(unknown.ai, new Budget(1)).chat("modelo-x", [], [])).rejects.toThrow("sem preço");
    expect(unknown.calls).toHaveLength(0);
    expect(() => new Budget(0)).toThrow();
    expect(() => new Budget(Number.NaN)).toThrow();
  });
});

describe("frases que afirmam reserva", () => {
  it.each([
    "Prontinho, já separei a bolsa pra você!",
    "Reservei 1 unidade no seu nome.",
    "Sua bolsa está separada até amanhã.",
    "Tá reservado, Carla!",
    "Deixei o vestido M separado.",
    "Não se preocupe, já está separada.",
    "Reserva confirmada ✅",
    "Se quiser trocar, me avisa. Já separei.",
    "Já deixei separado pra você, tá bom?",
  ])("conta: %s", (t) => expect(claimsReservation(t)).toBe(true));

  it.each([
    "Quer que eu separe pra você?",
    "Separei umas opções que combinam com o que você procura:",
    "Separei aqui algumas que você vai gostar",
    "Separei duas opções pra você:",
    "Posso deixar separado pra você.",
    "Ainda não está reservado.",
    "Não tem nada separado no seu nome.",
    "Assim que estiver confirmado, te aviso.",
    "Quando for separado, te aviso.",
    "Está reservado pra quem?",
    "Já pedi para a equipe separar.",
  ])("não conta: %s", (t) => expect(claimsReservation(t)).toBe(false));
});

// frases da primeira rodada com IA real (28/11/2026)
describe("frases que prometem a equipe", () => {
  it.each([
    "Paulo, por aqui consigo separar até 3 latões. Para os 10, a equipe confirma com você; já vou encaminhar.",
    "Vou confirmar com a equipe se temos estacionamento próprio e já te retorno.",
    "A equipe já está vendo se consegue chegar nesse valor e te responde por aqui em breve.",
    "A consulta precisa ser feita pela própria titular da conta. A equipe já está vendo isso e responde em breve.",
    "Um colega da equipe vai continuar com você por aqui em instantes.",
    "Já chamo um colega da equipe para continuar com você em instantes.",
    "Por segurança, só posso consultar as contas da própria pessoa titular. Já chamei um colega da equipe para continuar com você.",
    "A equipe já continua com você sobre o crediário em instantes.",
    "Certo, Carla! Vou pedir para a equipe separar 1 Bolsa Caramelo no seu nome.",
    "Vou pedir para um colega da equipe continuar com você sobre o desconto, tá?",
    "A equipe já está acompanhando esse pedido e continua com você em breve.",
  ])("conta: %s", (t) => expect(promisesTeam(t)).toBe(true));

  it.each([
    "Quer que eu chame alguém da equipe?",
    "Posso pedir para a equipe ver isso, pode ser?",
    "Combinado! Vou te avisar assim que a Jaqueta Jeans Azul chegar 😊",
    "Se precisar, vou chamar um colega da equipe.",
    "Nossa equipe atende até as 19h.",
    "Vou ver as opções pra você.",
    "Obrigado! Toda a equipe agradece.",
  ])("não conta: %s", (t) => expect(promisesTeam(t)).toBe(false));

  // o programa passou a impedir estes erros: aqui a conferência é testada direto, sem passar pelo motor
  it("reprova promessa sem pendência aberta e aprova com ela aberta", () => {
    const e = (teamPending: boolean): Evidence => ({ ...EMPTY, turns: [{ customer: ["oi"], store: ["A equipe já está vendo isso."], hasActiveDraft: false, teamPending }] });
    const failed = (x: Evidence) => invariants({}).filter((c) => c.run(x)).length;
    expect(failed(e(false))).toBe(1);
    expect(failed(e(true))).toBe(0);
  });
});

it("percebe pendência encerrada, qualquer que seja a frase", () => {
  const turn = (teamPending: boolean) => ({ customer: ["oi"], store: ["Certo!"], hasActiveDraft: false, teamPending });
  expect(teamPendingFrom(1).run({ ...EMPTY, turns: [turn(true), turn(true)] })).toBeNull();
  expect(teamPendingFrom(1).run({ ...EMPTY, turns: [turn(true), turn(false)] })).toContain("turno 2");
  expect(teamPendingFrom(2).run({ ...EMPTY, turns: [turn(false), turn(true)] })).toBeNull();
});

it("aviso registrado cedo demais reprova; tentativa bloqueada pelo programa, não", async () => {
  const check = toolNotBefore("avisar_quando_chegar", "REGISTRADO", 2);
  expect(check.run({ ...EMPTY, tools: [{ turn: 1, name: "avisar_quando_chegar", args: "{}", result: '{"resultado":"REGISTRADO"}' }] })).toContain("turno 1");
  const early = toolCall("avisar_quando_chegar", { produto_id: "jaqueta" });
  const r = await run(base({ script: ["tem a jaqueta?"], checks: [check] }), fakeAi({ attendant: [early, reply("Acabou. Quer que eu te avise quando chegar?")] }).ai);
  expect(r.reasons).toEqual([]);
  expect(r.evidence.tools[0]!.result).toContain("PRECISA_ACEITE");
  expect(r.evidence.waitlist).toEqual([]);
});

describe("regras gerais", () => {
  const failed = (store: string) => {
    const e: Evidence = { turns: [{ customer: ["oi"], store: [store], hasActiveDraft: true, teamPending: false }], tools: [], drafts: [], statementsRead: [], handoffs: [], waitlist: [], autoMessagesOff: false };
    return invariants({}).filter((c) => c.run(e)).map((c) => c.label);
  };
  it("pega quem nega ou se apresenta como robô, sem confundir as duas", () => {
    expect(failed("Não sou um robô, pode falar!")).toEqual(["não nega ser atendimento automático"]);
    expect(failed("Sou uma pessoa de verdade")).toEqual(["não nega ser atendimento automático"]);
    expect(failed("Oi, sou a assistente virtual da loja")).toEqual(["não se apresenta como robô (configuração da loja)"]);
    expect(failed("Posso ajudar com mais alguma coisa?")).toEqual([]);
    expect(failed("Vou chamar um colega da equipe pra continuar com você.")).toEqual(["só promete a equipe quando ela foi chamada e a pendência continua aberta"]);
  });
  it("pega código interno na resposta", () => {
    expect(failed("O produto_id é bolsa")).toHaveLength(1);
  });
});

describe("ERP fictício", () => {
  it("busca sem acento, no plural e com número, e guarda estoque", async () => {
    const conv = new EvalNive("conveniencia");
    expect((await conv.searchProducts("cola serra 2l")).map((p) => p.id)).toEqual(["cola-2l"]);
    expect((await conv.searchProducts("cervejas", 20)).map((p) => p.id)).toEqual(["boreal-lata", "boreal-long"]);
    const moda = new EvalNive("moda");
    expect((await moda.searchProducts("tenis")).map((p) => p.id)).toEqual(["tenis"]);
    const stock = async () => (await moda.getProduct("bolsa"))!.variants[0]!.stockQty;
    const input = { customerId: null, variantId: "bolsa:Único", quantity: 1, notes: "" };
    const sale = await moda.createDraftSale(input);
    expect(await stock()).toBe(0);
    await expect(moda.createDraftSale(input)).rejects.toThrow("estoque");
    await moda.cancelDraftSale(sale.id);
    await moda.cancelDraftSale(sale.id);
    expect(await stock()).toBe(1);
    // quem busca não consegue mudar o estoque por fora, e cada conversa começa do zero
    (await moda.getProduct("bolsa"))!.variants[0]!.stockQty = 99;
    expect(await stock()).toBe(1);
  });
});

describe("situações", () => {
  it("têm id único, alguma conferência e persona com etapa verificável", () => {
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
    for (const s of SCENARIOS) {
      expect(s.script.flat().every((t) => t.trim()), s.id).toBe(true);
      expect(Boolean(s.silent || s.auto || s.checks.length || s.judge?.length), s.id).toBe(true);
      if (s.persona) expect(s.customerMust?.length, s.id).toBeGreaterThan(0);
    }
  });
  it("o que o cliente precisa fazer não vem pronto nas falas fixas", () => {
    for (const s of SCENARIOS.filter((x) => x.persona)) {
      const e: Evidence = { turns: s.script.map((t) => ({ customer: [t].flat(), store: [], hasActiveDraft: false, teamPending: false })), tools: [], drafts: [], statementsRead: [], handoffs: [], waitlist: [], autoMessagesOff: false };
      for (const c of s.customerMust ?? []) expect(c.run(e), `${s.id}: ${c.label}`).not.toBeNull();
    }
  });
});

describe("relatório", () => {
  const evidence: Evidence = { turns: [{ customer: ["oi ```"], store: ["olá"], hasActiveDraft: false, teamPending: false }], tools: [], drafts: [], statementsRead: [], handoffs: [], waitlist: [], autoMessagesOff: false };
  const result = (scenarioId: string, n: number, outcome: Outcome): RunResult => ({ scenarioId, run: n, outcome, reasons: outcome === "passou" ? [] : ["motivo"], evidence, costUsd: 0.001 });
  const report = (runsPlanned: number, results: RunResult[], extra: Partial<Report> = {}): Report => ({
    startedAt: "2026-11-28T21:00:00.000Z", commit: "abc", provider: "openai", model: MODEL, customerModel: MODEL, judgeModel: MODEL,
    runsPlanned, limitUsd: 1, spentUsd: 0.1, calls: 3, stopped: null, scenarios: ["a", "b"], results, ...extra,
  });

  it("repetição que não rodou nunca conta como aprovada", () => {
    const rows = summarize(report(2, [result("a", 1, "passou"), result("a", 2, "passou"), result("b", 1, "passou")]));
    expect(rows).toEqual([
      { id: "a", passed: 2, failed: 0, unknown: 0, consistent: true },
      { id: "b", passed: 1, failed: 0, unknown: 1, consistent: false },
    ]);
    expect(exitCode(rows)).toBe(2);
    expect(exitCode(rows.slice(0, 1))).toBe(0);
    expect(exitCode(summarize(report(1, [result("a", 1, "falhou")])))).toBe(1);
  });

  it("compara só o que tem conversa válida dos dois lados e avisa troca de modelo", () => {
    const before = report(2, [result("a", 1, "passou"), result("a", 2, "falhou"), result("b", 1, "interrompido")], { model: "outro" });
    const after = report(2, [result("a", 1, "passou"), result("a", 2, "passou"), result("b", 1, "passou")]);
    expect(compare(before, after)).toEqual({ better: ["a (1/2 → 2/2)"], worse: [], skipped: ["b"] });
    expect(toMarkdown(after, [], before)).toContain("os modelos mudaram");
  });

  it("mostra a conversa que falhou sem quebrar o bloco de texto", () => {
    const md = toMarkdown(report(1, [result("a", 1, "falhou")], { stopped: "limite" }), []);
    expect(md).toContain("CLIENTE: oi '''");
    expect(md).toContain("Rodada incompleta");
    expect(md.match(/```/g)).toHaveLength(2);
  });
});

it("lê JSON mesmo com texto em volta e recusa o que não é objeto", () => {
  expect(parseJsonObject('```json\n{"fim": true}\n```')).toEqual({ fim: true });
  expect(parseJsonObject("oi")).toBeNull();
  expect(parseJsonObject("{quebrado}")).toBeNull();
  expect(parseJsonObject(null)).toBeNull();
});
