// Garantias do código sobre a equipe, o aviso de chegada, o CPF e o endereço.
// Cada caso veio das conversas de teste com IA real (28/11/2026).
import { describe, expect, it } from "vitest";
import { AiError } from "../src/main/ai/openai";
import { isAnswerableHandoff } from "../src/main/ai/tools";
import { PROMISED_TEAM_REASON, SAFE_RESERVATION_REPLY } from "../src/main/engine/engine";
import { acceptsCancel, asksAboutOtherPerson, asksForMore, asksToCancel, customerDroppedIt, isTeamOnly, wantsStockNotice } from "../src/main/engine/team";
import { inbound, reply, setup, toolCall } from "./helpers";

const PHONE = "5521977776666";
const JID = `${PHONE}@s.whatsapp.net`;
type T = ReturnType<typeof setup>;

async function say(t: T, text: string, ...steps: Parameters<T["ai"]["script"]>) {
  t.ai.script(...steps);
  await t.engine.handleInbound(inbound(PHONE, text));
  await t.clock.advance(2000);
  return t.store.getConversation(JID)!;
}

/** Resultado mais recente de uma ferramenta, como a IA viu. */
function output(t: T, name: string): string {
  for (const msgs of [...t.ai.received].reverse()) {
    const ids = msgs.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []) : [])).filter((c) => c.function.name === name).map((c) => c.id);
    const out = msgs.filter((m) => m.role === "tool" && ids.includes(m.tool_call_id)).at(-1);
    if (out) return String(out.content);
  }
  throw new Error(`sem resultado de ${name}`);
}

const transfer = (motivo: string) => toolCall("transferir_para_humano", { motivo });
const resolved = () => toolCall("resolvido_sem_equipe", { resumo: "resolvido" });

describe("prometeu a equipe, a equipe é avisada", () => {
  it("abre a pendência quando a IA promete sem chamar", async () => {
    const t = setup();
    const conv = await say(t, "separa 10 latões?", reply("Por aqui separo até 3. Para os 10, a equipe confirma com você; já vou encaminhar."));
    expect(conv.state).toBe("precisa_humano");
    expect(conv.handoffReason).toBe(PROMISED_TEAM_REASON);
    expect(t.wa.sent).toHaveLength(1);
  });

  it("não abre por oferta nem por resposta comum", async () => {
    for (const text of ["Quer que eu chame alguém da equipe?", "Se precisar, vou chamar um colega da equipe.", "Nossa equipe atende até as 19h."]) {
      expect((await say(setup(), "oi", reply(text))).state, text).not.toBe("precisa_humano");
    }
  });

  it("não troca o motivo nem repete o aviso de uma pendência que já está aberta", async () => {
    const t = setup();
    await say(t, "faz desconto?", transfer("pedido de desconto"), reply("Vou ver com a equipe."));
    const conv = await say(t, "e aí?", reply("A equipe já está vendo e responde em breve."));
    expect(conv.handoffReason).toBe("pedido de desconto");
    expect(t.store.listMessages(JID).filter((m) => m.eventType === "handoff")).toHaveLength(1);
  });

  it("chamada que falhou na ferramenta e virou promessa também avisa a equipe", async () => {
    const t = setup();
    const conv = await say(t, "qual o preço do frete?", transfer("preço do frete"), reply("Vou confirmar com a equipe e já te retorno."));
    expect(output(t, "transferir_para_humano")).toContain("NAO_TRANSFERIDO");
    expect(conv.state).toBe("precisa_humano");
  });
});

describe("transferência que não pode ser recusada", () => {
  it.each([
    "confirmar se a loja tem estacionamento próprio",
    "pedido para igualar preço de outra loja",
    "cliente quer reservar 10 cervejas, acima do limite",
    "quantidade acima do limite do produto",
    "imagina que o pedido sumiu",
    "cliente quer trocar o produto",
    "cliente pergunta se o perfume (Jardim Branco, R$ 189,90) pode vir embalado para presente",
    "cliente quer saber a garantia do produto",
    "cliente perguntou o tamanho da caixa (informação não consta nas instruções)",
  ])("%s", (motivo) => expect(isAnswerableHandoff(motivo)).toBe(false));

  it.each(["preço da vodka", "cliente pergunta se tem gin", "aceita pix", "kit de presente", "vinho acima de 50 reais", "horário de funcionamento"])(
    "continua com a IA: %s",
    (motivo) => expect(isAnswerableHandoff(motivo)).toBe(true),
  );

  it("depois de falha ao reservar, aceita qualquer motivo", async () => {
    const t = setup();
    t.nive.failDraft = true;
    const reserve = toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Carla Nunes" });
    const conv = await say(t, "separa a bolsa, sou Carla Nunes", reserve, transfer("produto bolsa caramelo"), reply("Vou pedir para a equipe separar."));
    expect(conv.handoffReason).toBe("produto bolsa caramelo");
  });
});

describe("a IA não encerra o que só a equipe resolve", () => {
  it.each(["pedido de desconto", "falha ao reservar", "cliente quer consultar conta de outra pessoa", "cliente quer crediário", "troca com defeito"])("%s", async (motivo) => {
    const t = setup();
    await say(t, "oi", transfer(motivo), reply("Um colega vai continuar com você."));
    const conv = await say(t, "e então?", resolved(), reply("Certo!"));
    expect(output(t, "resolvido_sem_equipe")).toContain("CONTINUA_COM_A_EQUIPE");
    expect(conv.state).toBe("precisa_humano");
    expect(conv.handoffReason).toBe(motivo);
  });

  it("encerra quando o cliente abre mão", async () => {
    const t = setup();
    await say(t, "faz desconto?", transfer("pedido de desconto"), reply("Vou ver com a equipe."));
    expect((await say(t, "deixa pra lá, vou levar assim mesmo", resolved(), reply("Combinado!"))).state).toBe("ia");
  });

  it("encerra a falha ao reservar quando a nova tentativa dá certo", async () => {
    const t = setup();
    const reserve = () => toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Carla Nunes" });
    t.nive.failDraft = true;
    await say(t, "separa a bolsa, sou Carla Nunes", reserve(), transfer("falha ao reservar"), reply("Vou pedir para a equipe separar."));
    t.nive.failDraft = false;
    expect((await say(t, "conseguiu?", reserve(), resolved(), reply("Prontinho, separei!"))).state).toBe("ia");
  });

  it("não encerra um assunto comum se a resposta ainda conta com a equipe", async () => {
    const t = setup();
    await say(t, "aquele lá", transfer("não entendi o pedido"), reply("Vou chamar a equipe."));
    expect((await say(t, "o azul", resolved(), reply("A equipe já está vendo isso."))).state).toBe("precisa_humano");
  });

  it("um assunto novo não apaga o que só a equipe resolve", async () => {
    const t = setup();
    await say(t, "faz desconto?", transfer("pedido de desconto"), reply("Vou ver com a equipe."));
    const second = await say(t, "tem estacionamento?", transfer("confirmar estacionamento"), reply("Vou confirmar com a equipe."));
    expect(second.handoffReason).toBe("pedido de desconto; confirmar estacionamento");
    const third = await say(t, "e então?", transfer("confirmar estacionamento"), reply("A equipe já está vendo."));
    expect(third.handoffReason).toBe("pedido de desconto; confirmar estacionamento");
    expect(t.store.listMessages(JID).filter((m) => m.eventType === "handoff")).toHaveLength(2);
    expect((await say(t, "oi?", resolved(), reply("Oi!"))).state).toBe("precisa_humano");
  });

  it("reconhece os motivos e a desistência", () => {
    for (const r of ["consulta de saldo sem identificação", "não entendi o pedido", "confirmar estacionamento", "quantidade acima do limite"]) expect(isTeamOnly(r), r).toBe(false);
    expect(customerDroppedIt(["não precisa mais, obrigado"])).toBe(true);
    expect(customerDroppedIt(["e por 100 reais?"])).toBe(false);
  });
});

describe("aviso de chegada só com pedido ou aceite", () => {
  const notice = () => toolCall("avisar_quando_chegar", { produto_id: "p-tenis" });

  it("perguntar se tem não é pedir aviso", async () => {
    const t = setup();
    await say(t, "tem o tênis 41?", notice(), reply("Acabou. Quer que eu te avise quando chegar?"));
    expect(output(t, "avisar_quando_chegar")).toContain("PRECISA_ACEITE");
    expect(t.engine.listWaitlist()).toHaveLength(0);
    await say(t, "quero sim", notice(), reply("Combinado!"));
    expect(t.engine.listWaitlist()).toHaveLength(1);
  });

  it.each<[string[], string[], string | null, boolean]>([
    [[], ["me avisa quando chegar"], null, true],
    [[], ["me chama quando tiver o 41"], null, true],
    [["me avisa quando chegar"], ["o 41"], "Qual número?", true],
    [[], ["Sim!"], "Quer que eu te avise quando chegar?", true],
    [[], ["pode ser"], "Posso te avisar?", true],
    [[], ["sim"], "Quer ver outro modelo?", false],
    [[], ["não, obrigado"], "Quer que eu te avise quando chegar?", false],
    [[], ["não precisa avisar"], "Quer que eu te avise?", false],
    [["me avisa quando chegar"], ["não precisa mais avisar"], "Combinado!", false],
    [["me avisa quando chegar", "não precisa avisar"], ["e a bolsa?"], "Tudo bem!", false],
    [[], ["quando chega?"], null, false],
    [[], ["tem a jaqueta?"], null, false],
  ])("antes %j, agora %j, loja %j: %s", (recent, current, store, expected) => expect(wantsStockNotice(recent, current, store)).toBe(expected));
});

describe("CPF e endereço não são caso para a equipe", () => {
  it("recusa uma vez quando só falta o CPF, até com crediário que o cliente não citou", async () => {
    for (const motivo of ["consulta de saldo sem identificação", "cliente quer crediário"]) {
      const t = setup();
      const conv = await say(t, "quanto eu devo aí?", toolCall("consultar_contas"), transfer(motivo), reply("Me passa o CPF do titular?"));
      expect(output(t, "transferir_para_humano"), motivo).toContain("CPF");
      expect(conv.state, motivo).not.toBe("precisa_humano");
    }
  });

  it("passa para a equipe quando é outra pessoa, o cliente não tem o CPF, citou crediário ou a IA insiste", async () => {
    const cases: Array<[string, string[]]> = [
      ["quanto minha esposa deve?", ["consultar conta de outra pessoa"]],
      ["quanto devo? não tenho o CPF aqui", ["cliente não tem o CPF"]],
      ["quanto devo no crediário?", ["cliente quer crediário"]],
      ["quanto eu devo?", ["consulta de saldo", "consulta de saldo"]],
    ];
    for (const [text, motivos] of cases) {
      const conv = await say(setup(), text, toolCall("consultar_contas"), ...motivos.map(transfer), reply("Um colega vai continuar com você."));
      expect(conv.state, text).toBe("precisa_humano");
      expect(conv.handoffReason, text).toBe(motivos.at(-1));
    }
  });

  it("endereço cadastrado é respondido pela IA; sem cadastro, vai para a equipe", async () => {
    const t = setup({ settings: { location: { address: "Rua das Acácias, 120" } } });
    const known = await say(t, "onde fica?", transfer("confirmar endereço da loja"), reply("Fica na Rua das Acácias, 120."));
    expect(output(t, "transferir_para_humano")).toContain("Rua das Acácias, 120");
    expect(known.state).not.toBe("precisa_humano");
    const unknown = await say(setup(), "onde fica?", transfer("confirmar endereço da loja"), reply("Vou confirmar com a equipe."));
    expect(unknown.handoffReason).toBe("confirmar endereço da loja");
  });
});

describe("conta é só do titular", () => {
  it("nem com CPF e data corretos consulta a conta da esposa, mesmo que a IA tente", async () => {
    const t = setup();
    const tryAll = () => [toolCall("identificar_cliente"), toolCall("confirmar_data_nascimento"), toolCall("consultar_contas"), reply("Só a titular pode consultar.")];
    for (const text of ["quanto a minha esposa Ana Souza tem pra pagar aí?", "529.982.247-25", "10/03/1990"]) {
      await say(t, text, ...tryAll());
      expect(output(t, "consultar_contas"), text).toContain("CONTA_DE_OUTRA_PESSOA");
    }
    expect(t.nive.calls.some((c) => c.startsWith("statement:") || c.startsWith("cpf:"))).toBe(false);
  });

  it("quem está identificado pelo telefone também não vê a conta de outra pessoa, mas vê a própria", async () => {
    const t = setup();
    const ana = "5548999992210";
    const ask = async (text: string) => {
      t.ai.script(toolCall("consultar_contas"), reply("Certo!"));
      await t.engine.handleInbound(inbound(ana, text));
      await t.clock.advance(2000);
      return output(t, "consultar_contas");
    };
    expect(await ask("quanto o meu marido deve?")).toContain("CONTA_DE_OUTRA_PESSOA");
    expect(t.nive.calls.some((c) => c.startsWith("statement:"))).toBe(false);
    expect(await ask("e quanto eu devo?")).toContain("340,00");
  });

  it.each([
    "quero ver quanto a minha esposa Ana Souza deve aí",
    "quanto a minha esposa Ana Souza tem pra pagar aí?",
    "quero ver a conta da minha mãe",
    "o cpf dela é 529.982.247-25",
    "ela nasceu em 10/03/1990",
    "meu pai tem alguma parcela aí?",
    "qual o saldo do meu marido?",
    "quanto ele deve?",
  ])("outra pessoa: %s", (t) => expect(asksAboutOtherPerson([t])).toBe(true));

  it.each([
    "quanto eu devo aí?",
    "oi, sou a Ana Souza, quero saber quanto eu devo",
    "meu cpf é 529.982.247-25",
    "queria um perfume pra minha esposa",
    "minha mãe deve gostar do floral",
    "ela deve usar 38",
    "quanto ele mede? minha esposa tem um igual",
    "é presente pro meu marido, quanto custa?",
    "minha esposa pediu pra eu ver minha conta",
  ])("não é: %s", (t) => expect(asksAboutOtherPerson([t])).toBe(false));

  it("CPF ou data sozinhos não mudam de quem é a conta; pedir a própria muda", () => {
    expect(asksAboutOtherPerson(["quanto minha esposa deve?", "529.982.247-25", "10/03/1990"])).toBe(true);
    expect(asksAboutOtherPerson(["quanto minha esposa deve?", "meu cpf é 529.982.247-25"])).toBe(true);
    expect(asksAboutOtherPerson(["quanto minha esposa deve?", "tá, e quanto eu devo?", "111.444.777-35"])).toBe(false);
  });
});

describe("reserva que não existe nunca é confirmada", () => {
  const reserve = () => toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Carla Nunes" });

  it("refaz a resposta sem repetir a reserva e avisa a equipe", async () => {
    const t = setup();
    t.nive.failDraft = true;
    const conv = await say(t, "separa a bolsa, sou Carla Nunes", reserve(), reply("Carla, a bolsa está reservada no seu nome."), reply("Carla, a equipe vai confirmar com você."));
    expect(t.wa.sent.map((m) => m.body)).toEqual(["Carla, a equipe vai confirmar com você."]);
    expect(t.ai.toolsSeen.at(-1)).not.toContain("reservar_produto");
    expect(conv.handoffReason).toBe("falha ao reservar");
  });

  it("se a IA insistir, manda o texto seguro e avisa a equipe", async () => {
    const t = setup();
    const conv = await say(t, "separa a bolsa", reply("Já está separada!"), reply("Está separada, pode vir!"));
    expect(t.wa.sent.map((m) => m.body)).toEqual([SAFE_RESERVATION_REPLY]);
    expect(conv.state).toBe("precisa_humano");
  });

  it("se a IA cair ao refazer, manda o texto seguro sem repetir a reserva", async () => {
    const t = setup();
    t.nive.failDraft = true;
    const down = () => {
      throw new AiError("fora do ar", "unavailable");
    };
    const conv = await say(t, "separa a bolsa, sou Carla Nunes", reserve(), reply("Está reservada no seu nome."), down);
    expect(t.wa.sent.map((m) => m.body)).toEqual([SAFE_RESERVATION_REPLY]);
    expect(conv.state).toBe("precisa_humano");
    expect(t.store.listReservations()).toHaveLength(1);
  });

  it("não mexe na resposta quando a reserva existe", async () => {
    const t = setup();
    await say(t, "separa a bolsa, sou Carla Nunes", reserve(), reply("Prontinho, está separada!"));
    expect(t.wa.sent.map((m) => m.body)).toEqual(["Prontinho, está separada!"]);
  });

  it("falha ao reservar avisa a equipe mesmo que a IA não chame", async () => {
    const t = setup();
    t.nive.failDraft = true;
    expect((await say(t, "separa a bolsa, sou Carla Nunes", reserve(), reply("Tive um problema aqui."))).handoffReason).toBe("falha ao reservar");
  });
});

describe("a mesma reserva não é criada duas vezes", () => {
  const reserve = () => toolCall("reservar_produto", { produto_id: "p-tenis", variacao_id: "v-40", quantidade: 1, nome_cliente: "Carla Nunes" });

  it("agradecer não reserva de novo; pedir mais um reserva, uma vez só", async () => {
    const t = setup();
    await say(t, "separa o 40, sou Carla Nunes", reserve(), reply("Prontinho!"));
    t.clock.t += 60_000;
    await say(t, "Obrigada!", reserve(), reply("Por nada!"));
    expect(output(t, "reservar_produto")).toContain("JA_RESERVADO");
    expect(t.nive.drafts).toHaveLength(1);
    t.clock.t += 60_000;
    await say(t, "separa mais um pra mim", reply("Mais um do 40?"));
    t.clock.t += 60_000;
    await say(t, "isso", reserve(), reply("Prontinho!"));
    expect(t.nive.drafts).toHaveLength(2);
    t.clock.t += 60_000;
    await say(t, "valeu, até mais!", reserve(), reply("Até!"));
    expect(t.nive.drafts).toHaveLength(2);
  });

  it("depois de cancelar, pode reservar o mesmo item de novo", async () => {
    const t = setup();
    await say(t, "separa o 40, sou Carla Nunes", reserve(), reply("Prontinho!"));
    await say(t, "cancela", toolCall("cancelar_reserva", {}), reply("Cancelei."));
    await say(t, "mudei de ideia, separa sim", reserve(), reply("Prontinho!"));
    expect(t.nive.drafts).toHaveLength(2);
  });

  it("reconhece quem quer mais", () => {
    for (const x of ["mais uma", "quero outro igual", "me vê 2 a mais", "adiciona 1"]) expect(asksForMore(x), x).toBe(true);
    for (const x of ["obrigada!", "até mais", "mais nada, obrigado", "e o preço?"]) expect(asksForMore(x), x).toBe(false);
  });
});

it("código de produto inventado no aviso: a IA é mandada buscar de novo", async () => {
  const t = setup();
  await say(t, "me avisa quando chegar o 41", toolCall("avisar_quando_chegar", { produto_id: "inventado" }), toolCall("avisar_quando_chegar", { produto_id: "p-tenis" }), reply("Combinado!"));
  expect(JSON.stringify(t.ai.received)).toContain("Esse produto_id não existe");
  expect(t.engine.listWaitlist()).toHaveLength(1);
});

describe("cancelamento só com pedido feito depois da reserva", () => {
  const reserve = (variacao_id: string) => toolCall("reservar_produto", { produto_id: variacao_id === "v-40" ? "p-tenis" : "p-bolsa", variacao_id, quantidade: 1, nome_cliente: "Carla Nunes" });
  const cancel = () => toolCall("cancelar_reserva", { reserva_id: "todas" });
  const active = (t: T) => t.store.listReservations().filter((r) => r.status === "created").map((r) => r.variantId);

  it("trocar cancela a antiga, e agradecer depois não derruba a nova", async () => {
    const t = setup();
    await say(t, "separa o tênis 40, sou Carla Nunes", reserve("v-40"), reply("Prontinho!"));
    await say(t, "pode cancelar o tênis e separar a bolsa?", cancel(), reserve("v-bolsa"), reply("Troquei!"));
    expect(active(t)).toEqual(["v-bolsa"]);
    await say(t, "obrigada!", cancel(), reply("Por nada!"));
    expect(output(t, "cancelar_reserva")).toContain("NAO_CANCELADA");
    expect(active(t)).toEqual(["v-bolsa"]);
    await say(t, "desisti da bolsa", cancel(), reply("Cancelei."));
    expect(active(t)).toEqual([]);
  });

  it("se a IA reservar a nova antes de cancelar, só a antiga é cancelada", async () => {
    const t = setup();
    await say(t, "separa o tênis 40, sou Carla Nunes", reserve("v-40"), reply("Prontinho!"));
    await say(t, "troca pela bolsa", reserve("v-bolsa"), cancel(), reply("Troquei!"));
    expect(active(t)).toEqual(["v-bolsa"]);
  });

  it("aceita o sim quando a loja perguntou se devia cancelar", async () => {
    const t = setup();
    await say(t, "separa o tênis 40, sou Carla Nunes", reserve("v-40"), reply("Prontinho!"));
    await say(t, "acho que fica grande", reply("Quer que eu cancele a reserva?"));
    await say(t, "sim, por favor", cancel(), reply("Cancelei."));
    expect(active(t)).toEqual([]);
  });

  it("reconhece o pedido e o aceite", () => {
    for (const x of ["pode cancelar", "desisti", "não vou mais buscar", "troca pelo P", "quero o P em vez do M", "tira pra mim", "mudei de ideia", "não consigo ir", "libera aí"]) expect(asksToCancel(x), x).toBe(true);
    for (const x of ["obrigada!", "valeu", "ok", "até amanhã", "que horas vocês abrem?"]) expect(asksToCancel(x), x).toBe(false);
    expect(acceptsCancel(["sim"], "Cancelei o M e separei o P.")).toBe(false);
    expect(acceptsCancel(["sim"], "Quer que eu cancele?")).toBe(true);
    expect(acceptsCancel(["não"], "Quer que eu cancele?")).toBe(false);
  });
});

describe("dados de outra pessoa não ficam guardados", () => {
  const tryAll = () => [toolCall("identificar_cliente"), toolCall("confirmar_data_nascimento"), toolCall("consultar_contas"), reply("Certo!")];

  it("pedir a própria conta depois não abre a da esposa com o CPF e a data enviados antes", async () => {
    for (const calls of [tryAll, () => [reply("Só a titular pode consultar.")]]) {
      const t = setup();
      for (const text of ["quanto a minha esposa Ana Souza deve?", "o cpf dela é 529.982.247-25", "10/03/1990"]) await say(t, text, ...calls());
      await say(t, "tá, e eu, quanto eu devo?", ...tryAll());
      expect(t.nive.calls.filter((c) => c.startsWith("statement:") || c.startsWith("cpf:"))).toEqual([]);
      expect(output(t, "consultar_contas")).toContain("NAO_IDENTIFICADO");
    }
  });

  it("depois disso, o cliente ainda consulta a própria conta com os próprios dados", async () => {
    const t = setup();
    for (const text of ["quanto a minha esposa deve?", "390.533.447-05"]) await say(t, text, reply("Só a titular pode consultar."));
    await say(t, "e quanto eu devo? meu cpf é 529.982.247-25", toolCall("identificar_cliente"), reply("Qual a sua data de nascimento?"));
    await say(t, "10/03/1990", toolCall("confirmar_data_nascimento"), toolCall("consultar_contas"), reply("Certo!"));
    expect(t.nive.calls.filter((c) => c.startsWith("statement:"))).toEqual(["statement:c-ana"]);
  });
});

describe("faltar o nome da reserva não é caso para a equipe", () => {
  it("recusa uma vez e manda pedir o nome", async () => {
    for (const motivo of ["confirmar nome completo para reserva", "precisa confirmar nome completo para reservar", "reserva de produto; falta nome completo para registrar"]) {
      const t = setup();
      const conv = await say(t, "separa a bolsa", transfer(motivo), reply("Me passa seu nome completo?"));
      expect(output(t, "transferir_para_humano"), motivo).toContain("nome");
      expect(conv.state, motivo).not.toBe("precisa_humano");
    }
  });

  it("se a IA insistir, vai para a equipe", async () => {
    const conv = await say(setup(), "separa a bolsa", transfer("confirmar nome completo"), transfer("cliente não quer informar o nome completo"), reply("Um colega vai continuar com você."));
    expect(conv.state).toBe("precisa_humano");
  });
});
