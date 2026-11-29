// Regras escritas pelo lojista: a IA atende do jeito dele ou a equipe é chamada (ERP e celular).
import { describe, expect, it } from "vitest";
import { ActionAlertSync } from "../src/main/action-alerts";
import { AiError } from "../src/main/ai/openai";
import { SettingsService } from "../src/main/settings";
import { Store } from "../src/main/store/db";
import type { ActionAlertInput } from "../src/main/nive/client";
import type { StoreRule } from "../src/shared/types";
import { inbound, reply, setup, toolCall } from "./helpers";

const PHONE = "5521977776666";
const JID = `${PHONE}@s.whatsapp.net`;
const EVENTO: StoreRule = { id: "evento", when: "pedir orçamento para evento", action: "chamar", instruction: "", active: true };
const ENTREGA: StoreRule = { id: "entrega", when: "perguntar sobre entrega", action: "atender", instruction: "Pergunte o bairro.", active: true };
const ATACADO: StoreRule = { id: "atacado", when: "pedir preço de atacado", action: "chamar", instruction: "Diga que o gerente já responde.", active: true };

type T = ReturnType<typeof setup>;
async function say(t: T, text: string | null, extra = {}) {
  await t.engine.handleInbound(inbound(PHONE, text, extra));
  await t.clock.advance(2000);
}
const conv = (t: T) => t.store.getConversation(JID)!;
const system = (t: T, i = -1) => t.ai.received.at(i)!.filter((m) => m.role === "system").map((m) => m.content).join("\n");

/** ERP que conta como push cada aviso que abre, igual ao de verdade. */
function withErp(t: T) {
  const open = new Set<string>();
  const pushes: ActionAlertInput[] = [];
  const sync = new ActionAlertSync({
    store: t.store,
    nive: {
      async upsertActionAlert(a: ActionAlertInput) {
        if (!open.has(a.externalRef)) pushes.push(a);
        open.add(a.externalRef);
        return true;
      },
      async resolveActionAlert(_s: string, ref: string) {
        open.delete(ref);
      },
      async getActionAlerts() {
        return [];
      },
    },
    now: () => t.clock.t,
    log: () => undefined,
    onAlarm: () => undefined,
  });
  // como no programa: qualquer mudança na conversa dispara a atualização dos avisos
  t.engine.on("conversation", () => void sync.sync());
  return { open, pushes, sync };
}

describe("regra que chama a equipe", () => {
  it("chama mesmo se a IA não transferir, e o cliente recebe resposta", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    const erp = withErp(t);
    t.ai.rules = [1];
    t.ai.script(reply("Claro, me conta mais!"));
    await say(t, "qto fica as bebidas p meu casamento?");
    expect(conv(t)).toMatchObject({ state: "precisa_humano", handoffReason: "regra da loja: pedir orçamento para evento" });
    expect(t.wa.sent.map((m) => m.body)).toEqual(["Claro, me conta mais!"]);
    expect(system(t)).toContain("A equipe JÁ foi chamada");
    await erp.sync.sync();
    expect(erp.pushes).toHaveLength(1);
    expect(erp.pushes[0]).toMatchObject({ kind: "handoff", title: "Regra da loja: cliente precisa de você" });
    expect(erp.pushes[0]!.message).toContain("pedir orçamento para evento");
  });

  it("o mesmo assunto não repete o push; outra regra na mesma pendência avisa de novo", async () => {
    const t = setup({ settings: { rules: [EVENTO, ATACADO] } });
    const erp = withErp(t);
    t.ai.rules = [1];
    await say(t, "orçamento pro meu evento");
    await say(t, "são 80 pessoas");
    await erp.sync.sync();
    expect(erp.pushes).toHaveLength(1);
    expect(system(t)).toContain("A equipe JÁ foi chamada");
    t.ai.rules = [2];
    await say(t, "e no atacado?");
    await erp.sync.sync();
    expect(erp.pushes).toHaveLength(2);
    expect(erp.open.size).toBe(1);
    expect(conv(t).handoffReason).toBe("regra da loja: pedir preço de atacado; regra da loja: pedir orçamento para evento");
    expect(system(t)).toContain("Diga que o gerente já responde.");
  });

  it("pendência comum já aberta não esconde a regra", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    const erp = withErp(t);
    t.ai.script(toolCall("transferir_para_humano", { motivo: "pedido de desconto" }), reply("A equipe já continua."));
    await say(t, "faz desconto?");
    await erp.sync.sync();
    t.ai.rules = [1];
    await say(t, "e orçamento pra evento?");
    await erp.sync.sync();
    expect(erp.pushes.map((p) => p.title)).toEqual(["Cliente aguardando alguém da loja", "Regra da loja: cliente precisa de você"]);
    expect(conv(t).handoffReason).toBe("regra da loja: pedir orçamento para evento; pedido de desconto");
  });

  it("depois de resolvida, a regra volta a avisar", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    const erp = withErp(t);
    t.ai.rules = [1];
    await say(t, "orçamento pro evento");
    t.engine.returnToAi(JID);
    await erp.sync.sync();
    expect(erp.open.size).toBe(0);
    await say(t, "outro evento, me passa orçamento");
    await erp.sync.sync();
    expect(erp.pushes).toHaveLength(2);
  });

  it("a IA não reserva nem encerra a pendência nessa resposta", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.rules = [1];
    t.ai.script(
      toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Pedro Alves" }),
      toolCall("resolvido_sem_equipe", { resumo: "respondido" }),
      reply("A equipe vai continuar com você."),
    );
    await say(t, "deixa pra lá o resto, separa a bolsa pro evento");
    expect(t.nive.drafts).toHaveLength(0);
    expect(t.ai.toolsSeen[0]).not.toContain("reservar_produto");
    expect(conv(t).state).toBe("precisa_humano");
  });

  it("avisa com a loja fechada e em conversa que parece pessoal", async () => {
    const closed = setup({ settings: { rules: [EVENTO], attendance: { businessHours: { enabled: true, days: [], start: "08:00", end: "18:00" } } } });
    closed.ai.rules = [1];
    await say(closed, "orçamento pro evento");
    expect(conv(closed).handoffReason).toContain("regra da loja");

    const personal = setup({ settings: { rules: [EVENTO], attendance: { onlyStoreTopics: true } } });
    personal.ai.rules = [1];
    personal.ai.script(reply('{"loja": false, "motivo": "amigo"}'));
    await say(personal, "e aí, orçamento pra minha festa?");
    expect(conv(personal).handoffReason).toContain("regra da loja");
    expect(personal.wa.sent).toHaveLength(0);
  });

  it("confere o áudio transcrito", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.rules = [1];
    t.ai.transcript = "queria bebida pra uma formatura";
    await say(t, null, { kind: "audio", base64: Buffer.from("x").toString("base64"), mimetype: "audio/ogg", durationSec: 5 });
    expect(JSON.stringify(t.ai.rulesSeen[0])).toContain("queria bebida pra uma formatura");
    expect(conv(t).handoffReason).toContain("regra da loja");
  });

  it("confere a foto que o cliente mandou", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.rules = [1];
    await say(t, null, { kind: "image", base64: Buffer.from("foto").toString("base64"), mimetype: "image/jpeg" });
    expect(JSON.stringify(t.ai.rulesSeen[0])).toContain("data:image/jpeg;base64");
    expect(conv(t).handoffReason).toContain("regra da loja");
  });

  it("confere também a mensagem que chegou enquanto a IA fazia uma reserva", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.script(
      toolCall("reservar_produto", { produto_id: "p-bolsa", variacao_id: "v-bolsa", quantidade: 1, nome_cliente: "Pedro Alves" }),
      async () => {
        await t.engine.handleInbound(inbound(PHONE, "e orçamento pra evento?"));
        t.ai.rules = [1];
        return reply("Separado!");
      },
    );
    await say(t, "separa a bolsa");
    expect(t.nive.drafts).toHaveLength(1);
    expect(conv(t).handoffReason).toContain("regra da loja");
  });

  it("não chama nem responde se alguém assumiu durante a conferência", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.rules = [1];
    t.ai.onRules = () => void t.engine.takeOver(JID, "Ana");
    await say(t, "orçamento pro evento");
    expect(conv(t).state).toBe("humano");
    expect(t.wa.sent).toHaveLength(0);
  });
});

describe("regra que a IA atende", () => {
  it("a orientação vai para a resposta sem chamar a equipe", async () => {
    const t = setup({ settings: { rules: [EVENTO, ENTREGA] } });
    t.ai.rules = [2];
    t.ai.script(reply("Qual é o seu bairro?"));
    await say(t, "vcs levam em casa?");
    expect(system(t)).toContain("Atenda assim: Pergunte o bairro.");
    expect(system(t)).not.toContain("A equipe JÁ foi chamada");
    expect(conv(t).state).toBe("ia");
    expect(t.wa.sent[0]!.body).toBe("Qual é o seu bairro?");
  });
});

describe("conferência", () => {
  it("sem regra ligada não gasta consulta", async () => {
    const t = setup({ settings: { rules: [{ ...EVENTO, active: false }] } });
    await say(t, "orçamento pro evento");
    expect(t.ai.rulesSeen).toHaveLength(0);
    expect(system(t)).not.toContain("REGRAS DA LOJA (");
  });

  it("resposta confusa: tenta de novo e, na dúvida, chama a equipe", async () => {
    for (const bad of ["não sei", '{"regras": [9]}']) {
      const t = setup({ settings: { rules: [EVENTO] } });
      t.ai.rules = bad;
      await say(t, "oi");
      expect(t.ai.rulesSeen).toHaveLength(2);
      expect(conv(t).handoffReason).toBe("não foi possível conferir as regras da loja");
    }
  });

  it("IA fora do ar: nada é respondido sem conferir, e tenta de novo depois", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    t.ai.rules = new AiError("fora", "unavailable");
    await say(t, "orçamento pro evento");
    expect(t.wa.sent).toHaveLength(0);
    t.ai.rules = [1];
    await t.clock.advance(20_000);
    expect(conv(t).handoffReason).toContain("regra da loja");
    expect(t.wa.sent).toHaveLength(1);
  });

  it("CPF do cliente não vai para a conferência", async () => {
    const t = setup({ settings: { rules: [EVENTO] } });
    await say(t, "meu cpf é 529.982.247-25");
    expect(JSON.stringify(t.ai.rulesSeen)).not.toMatch(/529\.?982/);
  });
});

describe("salvar regras", () => {
  it("guarda só regras completas e mantém as outras configurações", () => {
    const box = { isAvailable: () => true, encrypt: (s: string) => Buffer.from(s), decrypt: (b: Uint8Array) => Buffer.from(b).toString() };
    const svc = new SettingsService(new Store(":memory:"), box);
    svc.save({ personality: { storeName: "Loja" } });
    svc.save({ rules: [{ ...EVENTO, when: "  pedir   orçamento " }, { ...ENTREGA, instruction: " " }, { ...ATACADO, when: "" }, EVENTO] });
    expect(svc.get().rules).toEqual([{ ...EVENTO, when: "pedir orçamento" }]);
    expect(svc.save({ rules: null as never }).rules).toEqual([]);
    expect(svc.get().personality.storeName).toBe("Loja");
  });
});
