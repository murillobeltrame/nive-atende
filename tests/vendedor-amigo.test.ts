// Vendedor amigo e poucos emojis: o jeito é orientação; o limite de emojis é garantido pelo código.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMOJI_GAP, hasEmoji, limitEmojis } from "../src/main/ai/emojis";
import { buildSystemPrompt } from "../src/main/ai/prompt";
import { DEFAULT_SETTINGS } from "../src/main/settings";
import { inbound, reply, setup } from "./helpers";

const PHONE = "5548966667777";
const JID = `${PHONE}@s.whatsapp.net`;
type T = ReturnType<typeof setup>;
async function say(t: T, msg: string, ...steps: Parameters<T["ai"]["script"]>) {
  t.ai.script(...steps);
  await t.engine.handleInbound(inbound(PHONE, msg));
  await t.clock.advance(3000);
}
const prompt = (friendlySeller: boolean) => {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.personality = { ...s.personality, friendlySeller, context: "Trate por 'meu bem'" };
  return buildSystemPrompt({ settings: s, now: new Date(), identity: null, awaitingBirthDate: false, blocked: false });
};

describe("vendedor amigo", () => {
  it("vem ligado, dá para desligar, e a Personalidade continua valendo", () => {
    expect(DEFAULT_SETTINGS.personality.friendlySeller).toBe(true);
    expect(prompt(true)).toContain("VENDEDOR AMIGO");
    expect(prompt(true)).toContain("Trate por 'meu bem'");
    expect(prompt(true)).toContain("Nunca dê desconto");
    expect(prompt(false)).not.toContain("VENDEDOR AMIGO");
  });

  it("a conferência da resposta conhece o mesmo jeito de atender", async () => {
    const t = setup();
    await say(t, "oi", reply("Oi! Como posso ajudar?"));
    expect(JSON.stringify(t.ai.reviewSeen[0])).toContain("VENDEDOR AMIGO");
    t.setSettings({ personality: { friendlySeller: false } });
    await say(t, "tem bolsa?", reply("Temos!"));
    expect(JSON.stringify(t.ai.reviewSeen[1])).not.toContain("VENDEDOR AMIGO");
  });
});

describe("limite de emojis no texto", () => {
  it.each([
    ["Oi! 😊 Tudo bem? 🎉", 1, "Oi! 😊 Tudo bem?"],
    ["Oi! 😊 Tudo bem? 🎉", 0, "Oi! Tudo bem?"],
    ["Chegou 😊. Quer ver?", 0, "Chegou. Quer ver?"],
    ["😊 Oi", 0, "Oi"],
    ["Temos😊sim", 0, "Temos sim"],
    ["Linha 1 😊\n\n• *Bolsa* ❤️\n  Item", 0, "Linha 1\n\n• *Bolsa*\n  Item"],
    ["Família 👨‍👩‍👧‍👦, 👍🏽 e 🇧🇷 1️⃣ fim", 0, "Família, e fim"],
    ["Marca® 2× R$ 10,00 (3 un.) #1 *", 0, "Marca® 2× R$ 10,00 (3 un.) #1 *"],
    ["  • Item recuado", 0, "  • Item recuado"],
  ])("%j com %i", (input, max, expected) => expect(limitEmojis(input, max)).toBe(expected));

  it("resposta só de emoji não vira mensagem vazia", () => {
    expect(limitEmojis("👍", 0)).toBe("👍");
    expect(hasEmoji("Preço: R$ 10,00 • 2 un. #1 ©")).toBe(false);
  });
});

describe("limite de emojis na conversa", () => {
  it("um, e depois pelo menos cinco mensagens da IA sem nenhum", async () => {
    const t = setup();
    for (let i = 0; i < EMOJI_GAP + 2; i++) await say(t, `mensagem ${"abcdefghij"[i]}`, reply(`Resposta ${"abcdefghij"[i]} 😊🎉`));
    expect(t.wa.sent.map((s) => hasEmoji(s.body))).toEqual([true, ...Array(EMOJI_GAP).fill(false), true]);
    expect(t.wa.sent[0]!.body).toBe("Resposta a 😊");
  });

  it("desligado, nenhum, nem na sugestão; o que a equipe escreve não muda", async () => {
    const t = setup({ settings: { personality: { emojis: false } } });
    await say(t, "oi", reply("Oi! 😊"));
    expect(t.wa.sent.at(-1)!.body).toBe("Oi!");
    await t.engine.sendHumanText(JID, "Combinado 😊 até amanhã!", "Ana");
    expect(t.wa.sent.at(-1)!.body).toBe("Combinado 😊 até amanhã!");
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?"));
    t.ai.script(reply("Temos sim! 🎉"));
    expect(await t.engine.suggestReply(JID)).toBe("Temos sim!");
    // o exemplo da equipe ensina o jeito, sem os emojis
    const sent = JSON.stringify(t.ai.received.at(-1)![0]);
    expect(sent).toContain("Combinado até amanhã!");
  });

  it("a mensagem do lojista fora do horário sai como ele escreveu", async () => {
    const t = setup({ settings: { personality: { emojis: false }, attendance: { outOfHoursMessage: "Voltamos amanhã 🌙", businessHours: { enabled: true, days: [], start: "08:00", end: "09:00" } } } });
    await say(t, "oi, estão abertos?");
    expect(t.wa.sent.map((s) => s.body)).toEqual(["Voltamos amanhã 🌙"]);
  });

  it("os textos fixos enviados ao cliente não têm emoji", async () => {
    const t = setup();
    await say(t, "PARAR");
    await say(t, "VOLTAR");
    expect(t.wa.sent).toHaveLength(2);
    expect(t.wa.sent.some((s) => hasEmoji(s.body))).toBe(false);
    const source = readFileSync("src/main/engine/engine.ts", "utf8").split("\n").filter((l) => !l.includes("lastPreview"));
    expect(source.filter(hasEmoji)).toEqual([]);
  });
});
