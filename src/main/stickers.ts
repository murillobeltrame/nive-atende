// Figurinhas: as favoritas da loja (guardadas no banco local) e as que passaram pelas conversas.
import { createHash } from "node:crypto";
import type { Store } from "./store/db";

const MAX_RECENT = 30;
const MAX_BYTES = 1024 * 1024;

export interface StickerList {
  favorites: string[];
  recent: string[];
}

export interface StickerData {
  mime: string;
  data: Uint8Array;
}

/** A mesma figurinha tem sempre o mesmo id, em qualquer conversa. */
export function stickerId(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex").slice(0, 32);
}

/** As figurinhas animadas novas do WhatsApp (.was) não são imagem: não dá para mostrar nem reenviar. */
export function isImageSticker(mime: string): boolean {
  return /^image\//i.test(mime);
}

export class StickerBox {
  /** id da mensagem → id da figurinha (o conteúdo não muda, então o cálculo é feito uma vez). */
  private idOf = new Map<string, string>();
  /** id da figurinha → uma mensagem que a tem. */
  private messageOf = new Map<string, string>();

  constructor(private readonly store: Store) {}

  list(): StickerList {
    const recent: string[] = [];
    for (const messageId of this.store.listStickerMessages()) {
      if (recent.length >= MAX_RECENT) break;
      let id = this.idOf.get(messageId);
      if (id === undefined) {
        const media = this.store.getMedia(messageId);
        id = media && isImageSticker(media.mime) ? stickerId(media.data) : "";
        if (this.idOf.size > 2000) this.idOf.clear();
        this.idOf.set(messageId, id);
      }
      if (!id || recent.includes(id)) continue;
      this.messageOf.set(id, messageId);
      recent.push(id);
    }
    return { favorites: this.store.listFavoriteStickers(), recent };
  }

  get(id: string): StickerData | null {
    const fav = this.store.getFavoriteSticker(id);
    if (fav) return fav;
    if (!this.messageOf.has(id)) this.list();
    const messageId = this.messageOf.get(id);
    return messageId ? this.store.getMedia(messageId) : null;
  }

  /** Favorita pela figurinha de uma mensagem. */
  favoriteFromMessage(messageId: string): StickerList {
    const message = this.store.getMessage(messageId);
    const media = this.store.getMedia(messageId);
    if (message?.kind !== "sticker" || !media) throw new Error("Figurinha não disponível; abra-a na conversa primeiro.");
    this.add(stickerId(media.data), media);
    return this.list();
  }

  setFavorite(id: string, on: boolean): StickerList {
    if (!on) this.store.removeFavoriteSticker(id);
    else {
      const sticker = this.get(id);
      if (!sticker) throw new Error("Figurinha não encontrada.");
      this.add(id, sticker);
    }
    return this.list();
  }

  private add(id: string, s: StickerData): void {
    if (!isImageSticker(s.mime)) throw new Error("Este tipo de figurinha animada não pode ser salvo.");
    if (s.data.length > MAX_BYTES) throw new Error("Figurinha muito grande para salvar.");
    this.store.addFavoriteSticker(id, s.mime, s.data);
  }
}
