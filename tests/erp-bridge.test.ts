// Conversas vistas e respondidas pelo Nive ERP: o ERP pede, o Nive Atende atende com o banco local.
import { describe, expect, it, vi } from "vitest";
import { ErpBridge, handleBridgeRequest, MAX_MEDIA_CHARS, MAX_MESSAGES, PART_BYTES, UploadBox, type ErpBridgeDeps } from "../src/main/erp-bridge";
import { NiveClient } from "../src/main/nive/client";
import type { ChatMessage, Conversation } from "../src/shared/types";

function deps(over: Partial<ErpBridgeDeps> = {}): ErpBridgeDeps & { responses: unknown[] } {
  const responses: unknown[] = [];
  const msgs = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}` }) as ChatMessage);
  return {
    responses,
    next: vi.fn(async () => ({ requests: [], pollMs: 8000 })),
    respond: vi.fn(async (id, body) => void responses.push({ id, ...body })),
    version: "0.3.23",
    enabled: () => true,
    listConversations: vi.fn(() => [{ id: "c1" } as Conversation]),
    getConversation: vi.fn(() => ({ id: "c1" }) as Conversation),
    getMessages: vi.fn(() => msgs),
    getMedia: vi.fn(async () => "data:image/jpeg;base64,AAAA"),
    getMediaBytes: vi.fn(async () => ({ mime: "image/webp", data: new Uint8Array([1, 2, 3]) })),
    getAvatar: vi.fn(async (id) => (id === "sem" ? null : `foto:${id}`)),
    typing: vi.fn(() => null),
    sendMedia: vi.fn(async () => ({ id: "out" }) as ChatMessage),
    sendAudio: vi.fn(async () => ({ id: "out" }) as ChatMessage),
    sendStoreLocation: vi.fn(async () => ({ id: "out" }) as ChatMessage),
    sendSticker: vi.fn(async () => ({ id: "out" }) as ChatMessage),
    react: vi.fn(async () => ({ id: "m1" }) as ChatMessage),
    deleteMessage: vi.fn(async () => ({ id: "m1" }) as ChatMessage),
    suggestReply: vi.fn(async () => "Temos sim!"),
    stickers: {
      list: vi.fn(() => ({ favorites: [], recent: [] })),
      get: vi.fn(() => ({ mime: "image/webp", data: new Uint8Array([9]) })),
      favoriteFromMessage: vi.fn(() => ({ favorites: ["f"], recent: [] })),
      setFavorite: vi.fn(() => ({ favorites: [], recent: [] })),
    },
    markRead: vi.fn(),
    sendText: vi.fn(async (id, text, author) => ({ id: "out", conversationId: id, text, author }) as unknown as ChatMessage),
    takeOver: vi.fn((id) => ({ id, state: "humano" }) as Conversation),
    returnToAi: vi.fn((id) => ({ id, state: "ia" }) as Conversation),
    draftRequest: vi.fn(() => null),
    startDraft: vi.fn((_c, id) => ({ id, at: 1, customerName: null, items: [], saleId: null })),
    finishDraft: vi.fn(),
    log: vi.fn(),
    ...over,
  };
}

describe("ponte com o Nive ERP", () => {
  it("só as últimas 150 mensagens e mídia que cabe no limite", async () => {
    const d = deps();
    expect(((await handleBridgeRequest(d, { id: "1", method: "getMessages", args: ["c1"] })) as unknown[]).length).toBe(MAX_MESSAGES);
    expect(await handleBridgeRequest(d, { id: "2", method: "getMedia", args: ["m1"] })).toBe("data:image/jpeg;base64,AAAA");
    const big = deps({ getMedia: async () => "x".repeat(MAX_MEDIA_CHARS + 1) });
    expect(await handleBridgeRequest(big, { id: "3", method: "getMedia", args: ["m1"] })).toBeNull();
  });

  it("resposta e Assumir saem com o nome de quem fez no ERP", async () => {
    const d = deps();
    await handleBridgeRequest(d, { id: "1", method: "sendText", args: ["c1", " Entregamos sim! ", "Ana"] });
    expect(d.sendText).toHaveBeenCalledWith("c1", "Entregamos sim!", "Ana (ERP)", undefined);
    await handleBridgeRequest(d, { id: "3", method: "sendText", args: ["c1", "Esse mesmo", "Ana", "m7"] });
    expect(d.sendText).toHaveBeenLastCalledWith("c1", "Esse mesmo", "Ana (ERP)", "m7");
    await handleBridgeRequest(d, { id: "2", method: "takeOver", args: ["c1", "Ana"] });
    expect(d.takeOver).toHaveBeenCalledWith("c1", "Ana (ERP)");
  });

  it("recusa pedido fora da lista e filtro estranho vira Todas", async () => {
    const d = deps();
    await expect(handleBridgeRequest(d, { id: "1", method: "deleteConversation", args: ["c1"] })).rejects.toThrow(/não suportado/);
    await handleBridgeRequest(d, { id: "2", method: "listConversations", args: ["qualquer"] });
    expect(d.listConversations).toHaveBeenCalledWith("todas", undefined);
  });

  it("atende os pedidos, devolve erro como resposta e segue o ritmo do ERP", async () => {
    const d = deps({
      next: vi.fn(async () => ({
        requests: [
          { id: "r1", method: "getConversation", args: ["c1"] },
          { id: "r2", method: "sendText", args: ["c1", ""] },
        ],
        pollMs: 1000,
      })),
    });
    const bridge = new ErpBridge(d);
    const wait = await bridge.tick();
    bridge.stop();
    expect(wait).toBe(1000);
    expect(d.responses).toEqual([
      { id: "r1", ok: true, data: { id: "c1", typing: null, draftRequest: null } },
      { id: "r2", ok: false, error: "Mensagem vazia" },
    ]);
  });

  it("ERP segurando a consulta: volta na hora e não espera um pedido demorado", async () => {
    let finish: (v: string) => void = () => undefined;
    const d = deps({
      suggestReply: () => new Promise<string>((r) => (finish = r)),
      next: vi.fn(async () => ({ requests: [{ id: "r1", method: "suggestReply", args: ["c1"] }], pollMs: 100, held: true })),
    });
    const bridge = new ErpBridge(d);
    expect(await bridge.tick()).toBe(100);
    bridge.stop();
    expect(d.responses).toEqual([]);
    finish("Temos sim!");
    await new Promise((r) => setTimeout(r, 5));
    expect(d.responses).toEqual([{ id: "r1", ok: true, data: "Temos sim!" }]);
  });

  it("mídia grande vai em partes que, juntas, dão o arquivo inteiro", async () => {
    const file = Buffer.alloc(PART_BYTES * 2 + 10, 7);
    const d = deps({ getMediaBytes: async () => ({ mime: "video/mp4; codecs=x", data: file }) });
    const get = (i: number) => handleBridgeRequest(d, { id: "1", method: "getMediaPart", args: ["m1", i] }) as Promise<{ mime: string; parts: number; data: string }>;
    const first = await get(0);
    expect(first).toMatchObject({ mime: "video/mp4", parts: 3 });
    const all = Buffer.concat([first, await get(1), await get(2)].map((p) => Buffer.from(p.data, "base64")));
    expect(all.equals(file)).toBe(true);
    await expect(get(3)).rejects.toThrow(/inválida/);
  });

  it("arquivo do ERP chega em partes e sai inteiro, com o nome de quem enviou", async () => {
    const d = deps();
    const file = Buffer.alloc(PART_BYTES + 5, 3);
    const put = (i: number, part: Buffer) => handleBridgeRequest(d, { id: "u", method: "uploadPart", args: ["up1", i, 2, part.toString("base64")] });
    const sendIt = () =>
      handleBridgeRequest(d, { id: "s", method: "sendMedia", args: ["c1", { uploadId: "up1", fileName: "foto.jpg", mime: "image/jpeg", caption: " Oi " }, "Ana"] });
    await put(1, file.subarray(PART_BYTES));
    await expect(sendIt()).rejects.toThrow(/não chegou inteiro/);
    await put(0, file.subarray(0, PART_BYTES));
    await sendIt();
    expect(d.sendMedia).toHaveBeenCalledWith("c1", { fileName: "foto.jpg", mime: "image/jpeg", caption: "Oi", base64: file.toString("base64") }, "Ana (ERP)");
    await expect(sendIt()).rejects.toThrow(/não chegou inteiro/); // o mesmo arquivo não sai duas vezes
  });

  it("recusa arquivo acima de 16 MB e parte fora do lugar", () => {
    const box = new UploadBox();
    expect(() => box.put("a", 0, 100, "AAAA")).toThrow(/16 MB/);
    expect(() => box.put("a", 2, 2, "AAAA")).toThrow(/inválida/);
    expect(() => box.put("a", 0, 1, "")).toThrow(/inválida/);
  });

  it("áudio gravado sai como mensagem de voz", async () => {
    const d = deps();
    await handleBridgeRequest(d, { id: "u", method: "uploadPart", args: ["voz", 0, 1, "QUJD"] });
    await handleBridgeRequest(d, { id: "s", method: "sendMedia", args: ["c1", { uploadId: "voz", mime: "audio/webm", voice: true }, "Ana"] });
    expect(d.sendAudio).toHaveBeenCalledWith("c1", "QUJD", "audio/webm", "Ana (ERP)");
    expect(d.sendMedia).not.toHaveBeenCalled();
  });

  it("fotos dos contatos em lote, com quem não tem foto", async () => {
    expect(await handleBridgeRequest(deps(), { id: "1", method: "getAvatars", args: [["c1", "sem"]] })).toEqual({ c1: "foto:c1", sem: null });
  });

  it("ERP sem a ponte: tenta de novo bem depois", async () => {
    const bridge = new ErpBridge(deps({ next: vi.fn(async () => null) }));
    const wait = await bridge.tick();
    bridge.stop();
    expect(wait).toBe(600_000);
  });
});

describe("consulta ao ERP informa como o programa está (admin da Nive)", () => {
  const client = (urls: string[]) =>
    new NiveClient(
      () => ({ baseUrl: "https://erp.exemplo/api", storeSlug: "loja", apiKey: "chave-teste" }),
      (async (u: string) => {
        urls.push(String(u));
        return new Response(JSON.stringify({ requests: [], pollMs: 8000 }), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch,
    );

  it("manda versão, sistema, WhatsApp e atendimento automático, sem nada das conversas", async () => {
    const urls: string[] = [];
    await client(urls).bridgeNext("0.14.0", { platform: "win32", whatsapp: "ok", autoEnabled: true });
    const url = new URL(urls[0]!);
    expect(url.pathname).toBe("/api/integrations/nive-atende/next");
    expect(Object.fromEntries(url.searchParams)).toEqual({ version: "0.14.0", platform: "win32", wa: "ok", auto: "1", wait: "1" });
  });

  it("sem as informações, consulta como antes", async () => {
    const urls: string[] = [];
    await client(urls).bridgeNext("0.14.0");
    expect(new URL(urls[0]!).search).toBe("?version=0.14.0&wait=1");
  });
});
