// Figurinhas favoritas, citação, reações e confirmação de leitura.
import { describe, expect, it } from "vitest";
import { parseMessage } from "../src/main/evolution/parse";
import { StickerBox, stickerId } from "../src/main/stickers";
import { flushPromises, inbound, setup } from "./helpers";

const PHONE = "5548999992210";
const JID = `${PHONE}@s.whatsapp.net`;

describe("leitura das mensagens", () => {
  const read = (message: Record<string, unknown>) => parseMessage({ key: { remoteJid: JID, id: "X1" }, message });

  it("traz a mensagem citada em qualquer tipo de mensagem", () => {
    expect(read({ extendedTextMessage: { text: "quero esse", contextInfo: { stanzaId: "FOTO1", quotedMessage: { imageMessage: { caption: "Bolsa" } } } } })!.quoted).toEqual({
      waMessageId: "FOTO1",
      kind: "image",
      text: "Bolsa",
    });
    expect(read({ stickerMessage: { contextInfo: { stanzaId: "T1", quotedMessage: { conversation: "Oi" } } } })!.quoted).toMatchObject({ waMessageId: "T1", text: "Oi" });
    expect(read({ conversation: "oi" })!.quoted).toBeNull();
  });

  it("reação diz em qual mensagem foi; vazia é a reação tirada", () => {
    expect(read({ reactionMessage: { text: "👍", key: { id: "ALVO" } } })).toMatchObject({ kind: "reaction", reactionTo: "ALVO", ignorable: false });
    expect(read({ reactionMessage: { text: "", key: { id: "ALVO" } } })).toMatchObject({ reactionTo: "ALVO", ignorable: true });
  });

  it("figurinha animada nova, vídeo redondo e contato com telefone", () => {
    expect(read({ lottieStickerMessage: { message: { stickerMessage: { mimetype: "application/was" } } } })).toMatchObject({ kind: "sticker", mimetype: "application/was" });
    expect(read({ ptvMessage: { mimetype: "video/mp4" } })).toMatchObject({ kind: "video" });
    expect(read({ contactMessage: { displayName: "Ana", vcard: "TEL;waid=5548999992210:+55 48 99999-2210" } })!.text).toBe("Ana · +5548999992210");
  });
});

describe("conversa", () => {
  it("mostra e tira a reação do cliente, só na conversa dele", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(PHONE, "oi", { waMessageId: "A1" }));
    await t.engine.handleInbound(inbound("5548911112222", "❤️", { kind: "reaction", reactionTo: "A1" }));
    expect(t.store.getMessageByWaId("A1")!.reactions).toBeNull();
    await t.engine.handleInbound(inbound(PHONE, "❤️", { kind: "reaction", reactionTo: "A1" }));
    expect(t.store.getMessageByWaId("A1")!.reactions).toEqual({ customer: "❤️" });
    await t.engine.handleInbound(inbound(PHONE, "", { kind: "reaction", reactionTo: "A1", ignorable: true }));
    expect(t.store.getMessageByWaId("A1")!.reactions).toBeNull();
  });

  it("reação da loja não pausa a IA nem volta como resposta do celular", async () => {
    const t = setup();
    const sent: string[] = [];
    Object.assign(t.wa, {
      sendReaction: async (_jid: string, id: string, fromMe: boolean, emoji: string) => {
        sent.push(`${id}|${fromMe}|${emoji}`);
        return { waMessageId: "REACAO1" };
      },
    });
    await t.engine.handleInbound(inbound(PHONE, "oi", { waMessageId: "A1" }));
    const m = t.store.getMessageByWaId("A1")!;
    await t.engine.reactToMessage(m.id, "👍");
    expect(sent).toEqual(["A1|false|👍"]);
    expect(t.store.getMessage(m.id)!.reactions).toEqual({ store: "👍" });
    // o WhatsApp devolve a própria reação como mensagem enviada pela loja
    await t.engine.handleInbound(inbound(PHONE, "👍", { waMessageId: "REACAO1", fromMe: true, kind: "reaction", reactionTo: "A1" }));
    await t.clock.advance(6000);
    expect(t.store.getConversation(JID)!.state).toBe("ia");
    expect(t.store.listMessages(JID).some((x) => x.origin === "humano_celular")).toBe(false);
  });

  it("responde citando, e só mensagem da mesma conversa", async () => {
    const t = setup();
    const quotes: unknown[] = [];
    const original = t.wa.sendText.bind(t.wa);
    t.wa.sendText = (jid: string, text: string, ...rest: unknown[]) => {
      quotes.push(rest[1] ?? null);
      return original(jid, text);
    };
    await t.engine.handleInbound(inbound(PHONE, "tem bolsa?", { waMessageId: "A1" }));
    await t.engine.handleInbound(inbound("5548911112222", "outra", { waMessageId: "B1" }));
    const a = t.store.getMessageByWaId("A1")!;
    const out = await t.engine.sendHumanText(JID, "Temos!", "Ana", a.id);
    expect(out.quoted).toEqual({ waMessageId: "A1", kind: "text", text: "tem bolsa?", fromMe: false });
    const other = await t.engine.sendHumanText(JID, "Oi", "Ana", t.store.getMessageByWaId("B1")!.id);
    expect(other.quoted).toBeNull();
    expect(quotes).toEqual([{ waMessageId: "A1", fromMe: false, text: "tem bolsa?" }, null]);
  });

  it("entregue e lida, sem voltar atrás", async () => {
    const t = setup();
    await t.engine.handleInbound(inbound(PHONE, "oi", { waMessageId: "A1" }));
    const out = await t.engine.sendHumanText(JID, "Oi!", "Ana");
    const ack = () => t.store.getMessage(out.id)!.ack;
    t.engine.handleAck(out.waMessageId!, "DELIVERY_ACK");
    expect(ack()).toBe("delivered");
    t.engine.handleAck(out.waMessageId!, "READ");
    t.engine.handleAck(out.waMessageId!, "DELIVERY_ACK");
    expect(ack()).toBe("read");
    t.engine.handleAck("A1", "READ");
    expect(t.store.getMessageByWaId("A1")!.ack).toBeNull();
    await flushPromises();
  });
});

describe("figurinhas", () => {
  it("recentes sem repetir; a favorita continua mesmo se a conversa for apagada", async () => {
    const t = setup();
    const box = new StickerBox(t.store);
    const sticker = (id: string, content: string, mimetype = "image/webp") =>
      t.engine.handleInbound(inbound(PHONE, null, { waMessageId: id, kind: "sticker", mimetype, base64: Buffer.from(content).toString("base64") }));
    await sticker("S1", "gato");
    await sticker("S2", "gato");
    await sticker("S3", "animada", "application/was");
    const gato = stickerId(Buffer.from("gato"));
    expect(box.list()).toEqual({ favorites: [], recent: [gato] });
    expect(() => box.favoriteFromMessage(t.store.getMessageByWaId("S3")!.id)).toThrow(/não pode ser salvo/);

    expect(box.favoriteFromMessage(t.store.getMessageByWaId("S1")!.id).favorites).toEqual([gato]);
    const sent = await t.engine.sendHumanSticker(JID, box.get(gato)!, "Ana");
    expect(sent).toMatchObject({ kind: "sticker", status: "sent", author: "Ana" });
    expect(t.wa.sent.at(-1)!.type).toBe("sticker");

    t.store.deleteConversation(JID);
    expect(Buffer.from(new StickerBox(t.store).get(gato)!.data).toString()).toBe("gato");
    expect(box.setFavorite(gato, false).favorites).toEqual([]);
  });
});
