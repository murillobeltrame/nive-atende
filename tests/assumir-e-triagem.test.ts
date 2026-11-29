// Quem começou a responder está no controle; e a IA lê a conversa antes de qualquer envio.
import { describe, expect, it } from "vitest";
import { checkBeforeSending } from "../src/main/ai/triage";
import { chasesTeam, mustReply, promisesAction, promisesTeam } from "../src/main/engine/team";
import { FakeAi, inbound, reply, setup, toolCall } from "./helpers";
import type { AiChatResult } from "../src/main/ai/openai";

const PHONE = "5521977776666";
const JID = `${PHONE}@s.whatsapp.net`;

/** Passo da IA que fica "pensando" até o teste liberar. */
function slow(result: AiChatResult) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  return { step: async () => (await gate, result), release: () => release() };
}

type T = ReturnType<typeof setup>;

async function talk(t: T, text: string, answer = "Temos sim!") {
  t.ai.script(reply(answer));
  await t.engine.handleInbound(inbound(PHONE, text));
  await t.clock.advance(2000);
}

const texts = (t: T) => t.wa.sent.map((s) => s.body);

describe("assumir o controle", () => {
  it("assumir (primeira letra) cancela a resposta que ainda ia começar", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    t.engine.takeOver(JID, "Ana");
    await t.clock.advance(60_000);
    expect(t.ai.attempts).toBe(0);
    expect(t.wa.sent).toHaveLength(0);
  });

  it("assumir com a IA pensando descarta a resposta, sem reabrir a conversa", async () => {
    const t = setup();
    const s = slow(reply("Temos sim!"));
    t.ai.script(s.step);
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(2000);
    expect(t.ai.attempts).toBe(1);
    t.engine.takeOver(JID, "Ana");
    s.release();
    await t.clock.advance(60_000);
    expect(t.wa.sent).toHaveLength(0);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
    expect(t.store.listMessages(JID).some((m) => m.origin === "ia")).toBe(false);
  });

  it("assumir no meio impede a ação que a IA ia fazer (reserva)", async () => {
    const t = setup({ settings: { reservation: { autoEnabled: true } } });
    const s = slow(toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Maria Teste" }));
    t.ai.script(s.step, reply("Separado!"));
    await t.engine.handleInbound(inbound(PHONE, "separa a bolsa pra mim, Maria Teste"));
    await t.clock.advance(2000);
    t.engine.takeOver(JID, "Ana");
    s.release();
    await t.clock.advance(5000);
    expect(t.nive.drafts).toHaveLength(0);
    expect(t.ai.attempts).toBe(1);
    expect(t.wa.sent).toHaveLength(0);
  });

  it("assumir e devolver enquanto a IA pensa: o rascunho antigo não sai, ela lê tudo de novo", async () => {
    const t = setup();
    const s = slow(reply("rascunho antigo"));
    t.ai.script(s.step, reply("resposta nova"));
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(2000);
    t.engine.takeOver(JID, "Ana");
    t.engine.returnToAi(JID);
    s.release();
    await t.clock.advance(5000);
    expect(texts(t)).toEqual(["resposta nova"]);
  });

  it("falha da IA depois de alguém assumir não chama a equipe nem tenta de novo", async () => {
    const t = setup();
    let fail!: (e: Error) => void;
    t.ai.script(() => new Promise((_, reject) => (fail = reject)));
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(2000);
    t.engine.takeOver(JID, "Ana");
    fail(new Error("caiu"));
    await t.clock.advance(10 * 60_000);
    expect(t.ai.attempts).toBe(1);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("assumir entre a foto e o texto: o texto não sai", async () => {
    const t = setup();
    t.ai.script(toolCall("buscar_produto", { termo: "bolsa caramelo" }), toolCall("mostrar_foto_produto", { produto_id: "p-bolsa" }), reply("Olha que linda! ".repeat(80)));
    const send = t.wa.sendMedia.bind(t.wa);
    t.wa.sendMedia = async (jid, media) => {
      const r = await send(jid, media);
      t.engine.takeOver(JID, "Ana");
      return r;
    };
    await t.engine.handleInbound(inbound(PHONE, "tem foto da bolsa caramelo?"));
    await t.clock.advance(3000);
    expect(t.wa.sent.map((x) => x.type)).toEqual(["media"]);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("atendimento que tinha travado não envia mais nada depois que alguém assume", async () => {
    const t = setup();
    t.ai.script(toolCall("buscar_produto", { termo: "bolsa caramelo" }), toolCall("mostrar_foto_produto", { produto_id: "p-bolsa" }), reply("Olha que linda! ".repeat(80)));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const send = t.wa.sendMedia.bind(t.wa);
    t.wa.sendMedia = async (jid, media) => (await gate, send(jid, media));
    await t.engine.handleInbound(inbound(PHONE, "tem foto da bolsa caramelo?"));
    await t.clock.advance(6 * 60_000); // passou do tempo máximo: outro atendimento pode começar
    t.engine.takeOver(JID, "Ana");
    release();
    await t.clock.advance(5000);
    expect(t.wa.sent.map((x) => x.type)).toEqual(["media"]);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("pode ser chamado a cada letra: um aviso só, e não expira", async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    for (let i = 0; i < 5; i++) t.engine.takeOver(JID, "Ana");
    expect(t.store.listMessages(JID).filter((m) => m.eventType === "takeover")).toHaveLength(1);
    t.clock.t += 5 * 24 * 3600_000;
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(5000);
    expect(t.wa.sent).toHaveLength(1);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("conversa pausada pela versão antiga, com prazo vencido, continua com a equipe", async () => {
    const t = setup();
    t.store.ensureConversation(JID, PHONE, "Cliente");
    t.store.updateConversation(JID, { state: "humano", aiPausedUntil: t.clock.now() - 1000 });
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(5000);
    expect(t.ai.attempts).toBe(0);
  });

  it("enviar pelo app pausa antes do envio e continua pausado se o envio falhar", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    let during = "";
    t.wa.sendText = async () => {
      during = t.store.getConversation(JID)!.state;
      throw new Error("sem conexão");
    };
    await expect(t.engine.sendHumanText(JID, "Oi!", "Ana")).rejects.toThrow("sem conexão");
    expect(during).toBe("humano");
    await t.clock.advance(60_000);
    expect(t.ai.attempts).toBe(0);
  });

  it("resposta pelo celular segura a IA mesmo antes de ser reconhecida", async () => {
    const t = setup();
    const s = slow(reply("Temos sim!"));
    t.ai.script(s.step);
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    await t.clock.advance(2000);
    await t.engine.handleInbound(inbound(PHONE, "Oi, aqui é a Ana", { fromMe: true }));
    s.release();
    await t.clock.advance(5000);
    expect(t.wa.sent).toHaveLength(0);
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("assunto para a equipe não solta a IA quando já tem alguém no controle", async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    t.engine.takeOver(JID, "Ana");
    t.engine.handoff(JID, "pedido de desconto");
    expect(t.store.getConversation(JID)!.state).toBe("humano");
  });

  it("número ignorado continua ignorado", () => {
    const t = setup();
    t.store.ensureConversation(JID, PHONE, "Cliente");
    t.store.updateConversation(JID, { state: "ignorado" });
    expect(t.engine.takeOver(JID, "Ana").state).toBe("ignorado");
  });

  it('"Responder com a IA" é interrompido se alguém começa a digitar', async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    t.engine.takeOver(JID, "Ana");
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    const s = slow(reply("Temos sim!"));
    t.ai.script(s.step);
    const p = t.engine.replyNow(JID);
    await t.clock.advance(0);
    t.engine.takeOver(JID, "Ana");
    s.release();
    expect(await p).toEqual({ sent: false, message: expect.stringContaining("assumiu") });
    expect(t.wa.sent).toHaveLength(1);
  });
});

describe("devolver para a IA", () => {
  it("se a última mensagem é da equipe, não chama a IA nem envia nada", async () => {
    const t = setup();
    await talk(t, "tem bolsa?");
    await t.engine.sendHumanText(JID, "Separei a sua, pode vir amanhã", "Ana");
    const before = t.ai.attempts;
    t.engine.returnToAi(JID);
    await t.clock.advance(60_000);
    expect(t.ai.attempts).toBe(before);
    expect(t.wa.sent).toHaveLength(2);
  });

  it("com pergunta sem resposta (mesmo de horas atrás), lê a conversa com a fala da equipe e responde", async () => {
    const t = setup();
    await talk(t, "tem bolsa?");
    await t.engine.sendHumanText(JID, "Oi, aqui é a Ana", "Ana");
    await t.engine.handleInbound(inbound(PHONE, "e qual o preço?"));
    t.clock.t += 6 * 3600_000;
    t.ai.script(toolCall("buscar_produto", { termo: "bolsa" }), reply("A bolsa sai por R$ 159,90."));
    t.engine.returnToAi(JID);
    await t.clock.advance(5000);
    expect(texts(t).at(-1)).toContain("159,90");
    expect(JSON.stringify(t.ai.received.at(-1))).toContain("(resposta da equipe da loja) Oi, aqui é a Ana");
  });

  it('cliente só disse "ok, obrigada": a IA analisa e não manda nada', async () => {
    const t = setup();
    await talk(t, "tem bolsa?");
    await t.engine.sendHumanText(JID, "Separei a sua, pode vir amanhã", "Ana");
    await t.engine.handleInbound(inbound(PHONE, "ok, obrigada"));
    t.ai.script(toolCall("nao_responder", { motivo: "cliente só agradeceu" }));
    t.engine.returnToAi(JID);
    await t.clock.advance(5000);
    expect(t.wa.sent).toHaveLength(2);
    const c = t.store.getConversation(JID)!;
    expect(c.state).toBe("ia");
    expect(c.lastAiActions.at(-1)!.label).toContain("cliente só agradeceu");
    expect(t.store.listUnprocessed(JID)).toHaveLength(0);
  });

  it("mensagem de dias atrás sem resposta não é respondida do nada", async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    t.engine.takeOver(JID, "Ana");
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    t.clock.t += 3 * 24 * 3600_000;
    t.engine.returnToAi(JID);
    await t.clock.advance(5000);
    expect(t.wa.sent).toHaveLength(1);
    expect(t.store.getConversation(JID)!.state).toBe("ia");
  });
});

describe("não precisa responder", () => {
  it("é recusado quando o cliente fez uma pergunta", async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    t.ai.script(toolCall("nao_responder", { motivo: "nada" }), (msgs) => {
      expect(String(msgs.at(-1)!.content)).toContain("PRECISA_RESPONDER");
      return reply("Abrimos amanhã cedo.");
    });
    await t.engine.handleInbound(inbound(PHONE, "vocês abrem amanhã?"));
    await t.clock.advance(3000);
    expect(texts(t).at(-1)).toBe("Abrimos amanhã cedo.");
  });

  it("não vale para mensagem que chegou enquanto a IA pensava", async () => {
    const t = setup();
    await talk(t, "tem bolsa?");
    const s = slow(toolCall("nao_responder", { motivo: "só agradeceu" }));
    t.ai.script(s.step, reply("rascunho sem ler a pergunta"), reply("Custa pouco!"));
    await t.engine.handleInbound(inbound(PHONE, "obrigada"));
    await t.clock.advance(2000);
    await t.engine.handleInbound(inbound(PHONE, "ah, e quanto custa?"));
    s.release();
    await t.clock.advance(5000);
    expect(texts(t).at(-1)).toBe("Custa pouco!");
  });

  it('"já vou separar" + "tá bom": não pode ficar em silêncio, e a reserva é feita', async () => {
    const t = setup({ settings: { reservation: { autoEnabled: true } } });
    await talk(t, "separa a bolsa caramelo, Maria Teste", "Claro! Já vou separar 1 para você, Maria Teste.");
    t.ai.script(
      toolCall("nao_responder", { motivo: "cliente só confirmou" }),
      (msgs) => {
        expect(String(msgs.at(-1)!.content)).toContain("disse que ia fazer algo");
        return toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Maria Teste" });
      },
      reply("Separado!"),
    );
    await t.engine.handleInbound(inbound(PHONE, "tá bom"));
    await t.clock.advance(3000);
    expect(t.nive.drafts).toHaveLength(1);
  });

  it.each([
    ["Já vou separar 1 para você, Juliana.", true],
    ["Vou verificar o preço pra você.", true],
    ["Deixa eu conferir aqui.", true],
    ["Vou confirmar isso com a equipe.", false],
    ["Um colega da equipe vai continuar o atendimento com você.", false],
    ["Quer que eu separe para você?", false],
    ["Pronto! Separei o P para você.", false],
    ["Quando decidir, é só chamar aqui que eu separo.", false],
  ])("promessa de fazer algo: %s → %s", (text, expected) => expect(promisesAction(text)).toBe(expected));

  it('não existe no "Responder com a IA" nem na sugestão', async () => {
    const t = setup();
    await talk(t, "oi", "Oi!");
    expect(t.ai.toolsSeen.at(-1)).toContain("nao_responder");
    t.engine.takeOver(JID, "Ana");
    await t.engine.handleInbound(inbound(PHONE, "obrigada"));
    await t.engine.suggestReply(JID);
    expect(t.ai.toolsSeen.at(-1)).not.toContain("nao_responder");
    await t.engine.replyNow(JID);
    expect(t.ai.toolsSeen.at(-1)).not.toContain("nao_responder");
  });

  it.each([
    [["obrigada!"], "Separado, pode vir buscar."],
    [["ok"], "A loja abre de manhã."],
    [["ok, fico no aguardo", "👍"], "A equipe já está vendo."],
    [["não, obrigado"], "Posso ajudar em algo mais?"],
    [["não quero mais nada, valeu"], "Posso ajudar em algo mais?"],
  ])("pode ficar sem resposta: %j", (current, last) => expect(mustReply(current, last)).toBeNull());

  it.each([
    [["obrigada"], null],
    [["e o preço"], "Temos sim."],
    [["pode"], "Quer que eu separe?"],
    [["ok", "cancela a minha reserva"], "Separado."],
    [["ainda não recebi"], "A equipe já vai ver."],
    [["oi"], "Até mais!"],
    [["529.982.247-25"], "Me manda o CPF."],
    [["já paguei"], "Combinado."],
  ])("precisa de resposta: %j", (current, last) => expect(mustReply(current, last)).not.toBeNull());
});

describe("prometeu a equipe, a equipe é chamada", () => {
  it("texto refeito depois de uma confirmação falsa de reserva sempre abre a pendência", async () => {
    const t = setup();
    t.ai.script(reply("Separei o P pra você!"), reply("Temos o P; com a equipe eu confirmo a separação."));
    await t.engine.handleInbound(inbound(PHONE, "troca o M pelo P"));
    await t.clock.advance(3000);
    expect(texts(t)).toEqual(["Temos o P; com a equipe eu confirmo a separação."]);
    expect(t.store.getConversation(JID)).toMatchObject({ state: "precisa_humano", handoffReason: "confirmar reserva com o cliente" });
  });

  it.each([
    ["a equipe vai confirmar a separação com você.", true],
    ["A equipe vai verificar e te responde.", true],
    ["Os colegas da loja atendem até as 19h.", false],
    ["Quer que a equipe confirme?", false],
    ["Se precisar, a equipe vai confirmar com você.", false],
  ])("%s → %s", (text, expected) => expect(promisesTeam(text)).toBe(expected));
});

describe("cliente cobra o retorno da equipe", () => {
  it("a equipe é chamada mesmo que a IA responda sem chamar", async () => {
    const t = setup();
    await talk(t, "conseguem trazer a jaqueta no M?", "Acabou agora.");
    await t.engine.sendHumanText(JID, "Oi, aqui é a Ana! Vou falar com o fornecedor e te aviso ainda hoje.", "Ana");
    await t.engine.handleInbound(inbound(PHONE, "conseguiu falar com o fornecedor?"));
    t.ai.script(reply("A Ana está cuidando disso."));
    t.engine.returnToAi(JID);
    await t.clock.advance(5000);
    expect(t.store.getConversation(JID)).toMatchObject({ state: "precisa_humano", handoffReason: "cliente cobrou o retorno que a equipe ficou de dar" });
  });

  it.each([
    [["conseguiu ver?"], "Vou ver com o fornecedor e te aviso", true],
    [["alguma novidade?"], "Te retorno amanhã", true],
    [["já falou com ela?"], "Fico de falar com a gerente", true],
    [["obrigada!"], "Vou ver e te aviso", false],
    [["qual o preço?"], "Vou ver e te aviso", false],
    [["conseguiu ver?"], "Temos sim, pode vir buscar", false],
    [["conseguiu ver?"], null, false],
  ])("%j depois de %j → %s", (current, team, expected) => expect(chasesTeam(current as string[], team as string | null)).toBe(expected));
});

describe("triagem das mensagens automáticas", () => {
  async function followUp(settings = {}) {
    const t = setup({ settings: { attendance: { followUpHours: 4, ...settings } } });
    await talk(t, "tem perfume?", "Temos! É pra você ou pra presente?");
    t.clock.t += 5 * 3_600_000;
    t.ai.script(reply("Oi! Conseguiu pensar no perfume?"));
    return t;
  }

  it("não envia quando a IA decide que não precisa, e registra o motivo", async () => {
    const t = await followUp();
    t.ai.triage = { enviar: false, motivo: "assunto já resolvido" };
    await t.engine.runProactive();
    expect(t.wa.sent).toHaveLength(1);
    expect(t.store.getConversation(JID)!.lastAiActions.at(-1)!.label).toContain("assunto já resolvido");
  });

  it("recebe a conversa, o motivo e o texto proposto", async () => {
    const t = await followUp();
    await t.engine.runProactive();
    const seen = JSON.stringify(t.ai.triageSeen.at(-1));
    expect(seen).toContain("tem perfume?");
    expect(seen).toContain("É pra você ou pra presente?");
    expect(seen).toContain("Conseguiu pensar no perfume?");
    expect(seen).toContain("da IA");
    expect(t.wa.sent).toHaveLength(2);
  });

  it("sem decisão clara ou com a IA fora do ar, não envia", async () => {
    for (const bad of ["não sei", new Error("fora do ar")]) {
      const t = await followUp();
      t.ai.triage = bad;
      await t.engine.runProactive();
      expect(t.wa.sent).toHaveLength(1);
    }
  });

  it("alguém assume, ou o cliente escreve, durante a triagem: não envia", async () => {
    for (const interrupt of [
      (t: T) => void t.engine.takeOver(JID, "Ana"),
      (t: T) => t.engine.handleInbound(inbound(PHONE, "já comprei, obrigada")),
      (t: T) => void (t.engine.takeOver(JID, "Ana"), t.engine.returnToAi(JID)),
    ]) {
      const t = await followUp();
      t.ai.onTriage = () => interrupt(t);
      await t.engine.runProactive();
      expect(t.wa.sent).toHaveLength(1);
    }
  });

  it("alguém assume enquanto mostra 'digitando' (última espera): não envia nem deixa balão na conversa", async () => {
    const t = await followUp();
    t.wa.sendPresence = async () => void t.engine.takeOver(JID, "Ana");
    await t.engine.runProactive();
    expect(t.wa.sent).toHaveLength(1);
    expect(t.store.listMessages(JID).filter((m) => m.origin === "ia")).toHaveLength(1);
  });

  it("lembrete de reserva: a triagem indisponível tenta de novo depois; a recusa vale de vez", async () => {
    const t = setup({ settings: { reservation: { autoEnabled: true, validityHours: 24, reminderHours: 3 } } });
    t.ai.script(toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Pedro Alves" }), reply("Separado!"));
    await t.engine.handleInbound(inbound(PHONE, "separa a bolsa"));
    await t.clock.advance(2000);
    t.clock.t += 22 * 3_600_000;
    t.ai.triage = new Error("fora do ar");
    await t.engine.runProactive();
    t.ai.triage = { enviar: false, motivo: "cliente já avisou que vem" };
    await t.engine.runProactive();
    t.ai.triage = { enviar: true, motivo: "" };
    await t.engine.runProactive();
    expect(t.ai.triageSeen).toHaveLength(2);
    expect(t.wa.sent).toHaveLength(1);
  });

  it("reserva que falhou e a equipe refez: com alguém no controle não envia e avisa na conversa; sem triagem chama a equipe", async () => {
    for (const [prepare, check] of [
      [
        (t: T) => void t.engine.takeOver(JID, "Ana"),
        (t: T) => expect(t.store.listMessages(JID).some((m) => m.origin === "sistema" && m.text?.includes("falta avisar o cliente"))).toBe(true),
      ],
      [
        (t: T) => void (t.ai.triage = new Error("fora do ar")),
        (t: T) => expect(t.store.getConversation(JID)!.handoffReason).toContain("avisar o cliente que a reserva foi aprovada"),
      ],
    ] as Array<[(t: T) => void, (t: T) => void]>) {
      const t = setup();
      t.nive.failDraft = true;
      t.ai.script(toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Ana Souza" }), reply("Já confirmo com você!"));
      await t.engine.handleInbound(inbound(PHONE, "separa a bolsa, Ana Souza"));
      await t.clock.advance(2000);
      const sent = t.wa.sent.length;
      t.nive.failDraft = false;
      prepare(t);
      const r = await t.engine.approveReservation(t.store.listReservations(10)[0]!.id);
      expect(r.status).toBe("created");
      expect(t.wa.sent).toHaveLength(sent);
      check(t);
    }
  });

  it("reserva que caiu: se a IA decide não avisar e ninguém da equipe falou com o cliente, a equipe é chamada", async () => {
    for (const teamTold of [false, true]) {
      const t = setup();
      t.ai.script(toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Ana Souza" }), reply("Separado!"));
      await t.engine.handleInbound(inbound(PHONE, "separa a bolsa, Ana Souza"));
      await t.clock.advance(2000);
      if (teamTold) {
        await t.clock.advance(60_000);
        await t.engine.sendHumanText(JID, "Não conseguimos manter a reserva, desculpa!", "Ana");
        t.engine.returnToAi(JID);
      }
      t.nive.saleStatus[t.store.listReservations(10)[0]!.saleId!] = "GONE";
      t.ai.triage = { enviar: false, motivo: "já avisado" };
      const sent = t.wa.sent.length;
      await t.engine.syncReservationsWithErp();
      expect(t.wa.sent).toHaveLength(sent);
      const c = t.store.getConversation(JID)!;
      expect(c.state).toBe(teamTold ? "ia" : "precisa_humano");
      if (!teamTold) expect(c.handoffReason).toContain("a reserva não foi mantida");
    }
  });

  it("entende o JSON mesmo com texto em volta e não aceita decisão que não seja true/false", async () => {
    const ai = new FakeAi();
    const input = { history: [], purpose: "p", text: "t", lastMessage: "nenhuma" };
    ai.triage = 'Claro:\n{"enviar": false, "motivo": "já resolvido"}';
    expect(await checkBeforeSending(ai, "m", input)).toMatchObject({ send: false, reason: "já resolvido" });
    ai.triage = '{"enviar": "false"}';
    await expect(checkBeforeSending(ai, "m", input)).rejects.toThrow("sem decisão");
  });
});
