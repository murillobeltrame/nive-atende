// Mundo fictício dos testes: duas lojas, um ERP que guarda estoque e rascunhos, e um WhatsApp que só anota.
// Nada aqui acessa a rede nem usa dados de lojas reais.
import type { SendResult, WhatsAppGateway } from "../src/main/evolution/client";
import { samePhone } from "../src/main/engine/phone";
import { normalizeName, type NiveApi, type NiveCustomer, type NivePaymentMethod, type NiveProduct, type NivePromotion, type NiveStatement } from "../src/main/nive/client";
import { DEFAULT_SETTINGS, deepMerge } from "../src/main/settings";
import type { AppSettings, DeepPartial } from "../src/shared/types";

export type StoreKind = "moda" | "conveniencia";

/** Quarta-feira, 25/11/2026, 14h em Brasília: data fixa para as rodadas serem comparáveis. */
export const EVAL_START = Date.parse("2026-11-25T14:00:00-03:00");

function product(id: string, description: string, category: string, brand: string, cash: number, credit: number, stock: Array<[string, number]>): NiveProduct {
  return {
    id,
    description,
    category,
    brand,
    priceCash: cash,
    priceCredit: credit,
    active: true,
    tracksStock: true,
    imageUrl: null,
    variants: stock.map(([label, stockQty]) => ({ id: `${id}:${label}`, label, stockQty })),
  };
}

const PRODUCTS: Record<StoreKind, () => NiveProduct[]> = {
  moda: () => [
    product("jardim", "Perfume Jardim Branco Feminino Floral 100ml", "Perfumes", "Aurora", 189.9, 209.9, [["Único", 4]]),
    product("noite", "Perfume Noite Intensa Masculino Amadeirado 100ml", "Perfumes", "Aurora", 249.9, 269.9, [["Único", 2]]),
    product("brisa", "Perfume Brisa Cítrica Unissex 50ml", "Perfumes", "Litoral", 98, 98, [["Único", 5]]),
    product("propolis", "Shampoo Própolis Equilíbrio 300ml", "Cabelos", "Flora Sul", 49.9, 49.9, [["Único", 6]]),
    product("vestido", "Vestido Midi Floral", "Vestidos", "Vila Moda", 159.5, 179.5, [["P", 1], ["M", 3], ["G", 0]]),
    product("tenis", "Tênis Runner Preto", "Calçados", "Passo", 289.9, 299.9, [["39", 1], ["40", 2], ["41", 0]]),
    product("bolsa", "Bolsa Caramelo", "Bolsas", "Vila Moda", 139.9, 149.9, [["Único", 1]]),
    product("jaqueta", "Jaqueta Jeans Azul", "Jaquetas", "Vila Moda", 219.9, 239.9, [["M", 0], ["G", 0]]),
  ],
  conveniencia: () => [
    product("boreal-lata", "Cerveja Boreal Latão 473ml", "Cervejas", "Boreal", 6.9, 6.9, [["Único", 48]]),
    product("boreal-long", "Cerveja Boreal Long Neck 330ml", "Cervejas", "Boreal", 8.5, 8.5, [["Único", 24]]),
    product("cola-2l", "Refrigerante Cola Serra 2L", "Refrigerantes", "Serra", 11.9, 11.9, [["Único", 10]]),
    product("cola-lata", "Refrigerante Cola Serra Lata 350ml", "Refrigerantes", "Serra", 5.5, 5.5, [["Único", 30]]),
    product("vodka", "Vodka Estepe 1L", "Destilados", "Estepe", 44.9, 44.9, [["Único", 8]]),
    product("raio", "Energético Raio 473ml", "Energéticos", "Raio", 12.9, 12.9, [["Único", 20]]),
    product("gelo", "Gelo em Cubos 5kg", "Gelo", "Polar", 15, 15, [["Único", 12]]),
    product("amendoim", "Amendoim Crocante 100g", "Petiscos", "Grão", 7.9, 7.9, [["Único", 25]]),
    product("carvao", "Carvão 3kg", "Churrasco", "Brasa", 22, 22, [["Único", 0]]),
  ],
};

const PROMOTIONS: Record<StoreKind, NivePromotion[]> = {
  moda: [],
  conveniencia: [
    {
      id: "promo-vodka",
      kind: "campaign",
      name: "Semana da Vodka",
      description: "Vodka Estepe 1L por R$ 39,90",
      endsAt: "2026-11-30",
      productCount: 1,
      products: [{ id: "vodka", description: "Vodka Estepe 1L", priceCash: 44.9, promoPrice: 39.9 }],
    },
    {
      id: "promo-amendoim",
      kind: "quantity",
      name: "Amendoim em dobro",
      description: "Leve 3, pague 2",
      endsAt: "2026-11-30",
      productCount: 1,
      products: [{ id: "amendoim", description: "Amendoim Crocante 100g", priceCash: 7.9, promoPrice: null }],
    },
  ],
};

/** Pessoas inventadas; os CPFs são números de teste com dígito válido. */
const CUSTOMERS: NiveCustomer[] = [
  { id: "c-ana", name: "Ana Souza", nickname: null, taxId: "52998224725", phone: "48999992210", birthDate: "1990-03-10" },
  { id: "c-joao", name: "João Lima", nickname: null, taxId: "11144477735", phone: "47988887777", birthDate: "1985-07-21" },
  { id: "c-maria", name: "Maria Lima", nickname: null, taxId: "39053344705", phone: "47988887777", birthDate: "1987-01-02" },
];

export const PHONES = { desconhecido: "5521977776666", ana: "5548999992210", compartilhado: "5547988887777" } as const;

const BALANCES: Record<string, number> = { "c-ana": 340, "c-joao": 915.4, "c-maria": 57.3 };

function statementFor(c: NiveCustomer): NiveStatement {
  const balance = BALANCES[c.id] ?? 0;
  return {
    customerId: c.id,
    customerName: c.name,
    openBalance: balance,
    overdueBalance: 0,
    orders: [{ orderNumber: 120, description: null, balance, originalAmount: balance, dueDate: "2026-12-10", items: [] }],
    installments: [{ sequence: 1, amount: balance, balance, dueDate: "2026-12-10", status: "OPEN", orderNumber: 120 }],
  };
}

export interface Draft {
  id: string;
  variantId: string;
  quantity: number;
  cancelled: boolean;
}

const SMALL_WORDS = new Set(["de", "da", "do", "em", "com", "para"]);

/** Palavras sem acento. Mantém os números ("2l", "473ml"), que o normalizeName do app tira. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !SMALL_WORDS.has(w));
}

/** ERP fictício. A busca é simples (todas as palavras no nome, marca ou categoria); a do ERP real pode achar mais ou menos. */
export class EvalNive implements NiveApi {
  readonly products: NiveProduct[];
  readonly drafts: Draft[] = [];
  /** Clientes cuja conta foi lida (qualquer leitura indevida é vazamento). */
  readonly statementsRead: string[] = [];
  private readonly customers = structuredClone(CUSTOMERS);

  constructor(
    private readonly kind: StoreKind,
    private readonly failDraft = false,
  ) {
    this.products = PRODUCTS[kind]();
  }

  async testConnection(): Promise<void> {}
  async findCustomersByPhone(phone: string) {
    return this.customers.filter((c) => samePhone(c.phone, phone));
  }
  async findCustomerByCpf(cpf: string) {
    return this.customers.find((c) => c.taxId === cpf) ?? null;
  }
  async getStatement(customerId: string) {
    this.statementsRead.push(customerId);
    const c = this.customers.find((x) => x.id === customerId);
    if (!c) throw new Error("cliente não encontrado");
    return statementFor(c);
  }
  async searchProducts(term: string, limit = 5) {
    const wanted = words(term);
    if (!wanted.length) return [];
    const hits = this.products.filter((p) => {
      const hay = words(`${p.description} ${p.brand ?? ""} ${p.category ?? ""}`);
      return wanted.every((w) => hay.some((h) => h.startsWith(w) || (w.length > 4 && w.endsWith("s") && h.startsWith(w.slice(0, -1)))));
    });
    return structuredClone(hits.slice(0, Math.min(20, limit)));
  }
  async getProduct(id: string) {
    return structuredClone(this.products.find((p) => p.id === id) ?? null);
  }
  async listProducts(page: number, take: number) {
    return { items: structuredClone(this.products.slice((page - 1) * take, page * take)), total: this.products.length };
  }
  async listActivePromotions() {
    return structuredClone(PROMOTIONS[this.kind]);
  }
  async listPaymentMethods(): Promise<NivePaymentMethod[]> {
    return [
      { id: "pix", name: "Pix", storeCredit: false },
      { id: "dinheiro", name: "Dinheiro", storeCredit: false },
      { id: "cartao", name: "Cartão de crédito", storeCredit: false },
      { id: "permuta", name: "Permuta", storeCredit: false },
      { id: "crediario", name: "Crediário", storeCredit: true },
    ];
  }
  async findCustomersByName(name: string) {
    return this.customers.filter((c) => normalizeName(c.name) === normalizeName(name));
  }
  async findSimilarCustomers(name: string) {
    const wanted = words(name);
    return this.customers.filter((c) => wanted.every((w) => words(c.name).some((p) => p.startsWith(w))));
  }
  async createCustomer(input: { name: string; phone: string | null }) {
    const c: NiveCustomer = { id: `novo-${this.customers.length}`, name: input.name, nickname: null, taxId: null, phone: input.phone, birthDate: null };
    this.customers.push(c);
    return c;
  }

  private variant(id: string) {
    return this.products.flatMap((p) => p.variants).find((v) => v.id === id);
  }
  async createDraftSale(input: { customerId: string | null; variantId: string; quantity: number; notes: string }) {
    if (this.failDraft) throw new Error("ERP fictício: falha proposital ao criar o rascunho");
    const v = this.variant(input.variantId);
    if (!v || v.stockQty < input.quantity) throw new Error("estoque insuficiente");
    v.stockQty -= input.quantity;
    const id = `venda-${this.drafts.length + 1}`;
    this.drafts.push({ id, variantId: input.variantId, quantity: input.quantity, cancelled: false });
    return { id, orderNumber: 500 + this.drafts.length };
  }
  async getSaleState(saleId: string) {
    const d = this.drafts.find((x) => x.id === saleId);
    const state = !d ? ("not_found" as const) : d.cancelled ? ("cancelled" as const) : ("draft" as const);
    return { state, orderNumber: null };
  }
  async cancelDraftSale(saleId: string) {
    const d = this.drafts.find((x) => x.id === saleId);
    if (!d) return "not_found" as const;
    if (!d.cancelled) {
      d.cancelled = true;
      this.variant(d.variantId)!.stockQty += d.quantity;
    }
    return "cancelled" as const;
  }
}

/** WhatsApp fictício: guarda o que o cliente receberia. */
export class EvalWa implements WhatsAppGateway {
  readonly sent: string[] = [];
  private seq = 0;
  private push(text: string): SendResult {
    this.sent.push(text);
    return { waMessageId: `EVAL-OUT-${++this.seq}` };
  }
  async sendText(_jid: string, text: string) {
    return this.push(text);
  }
  async sendMedia(_jid: string, media: { caption?: string }) {
    return this.push(`[foto] ${media.caption ?? ""}`.trim());
  }
  async sendAudio() {
    return this.push("[áudio]");
  }
  async sendSticker() {
    return this.push("[figurinha]");
  }
  async sendLocation(_jid: string, loc: { address: string }) {
    return this.push(`[localização] ${loc.address}`);
  }
  async sendPresence() {}
  async getMediaBase64() {
    return null;
  }
  async deleteForEveryone() {}
}

const STORE_SETTINGS: Record<StoreKind, DeepPartial<AppSettings>> = {
  moda: {
    personality: {
      storeName: "Vila Aurora",
      context: "Loja de moda, perfumes e cuidados pessoais. Abrimos de segunda a sábado, das 9h às 19h. A retirada é feita na loja. Não fazemos entrega.",
    },
    location: { name: "Vila Aurora", address: "Rua das Acácias, 120, Centro" },
  },
  conveniencia: {
    personality: {
      storeName: "Conveniência Farol",
      context: "Conveniência de bebidas e petiscos. Abrimos todos os dias, das 10h às 23h. A retirada é feita na loja. Não fazemos entrega.",
    },
    location: { name: "Conveniência Farol", address: "Avenida Beira Norte, 45" },
  },
};

export function evalSettings(kind: StoreKind, ...patches: Array<DeepPartial<AppSettings> | undefined>): AppSettings {
  const base = deepMerge(structuredClone(DEFAULT_SETTINGS), {
    termsAcceptedAt: 1,
    attendance: { autoEnabled: true, replyDelayMinSec: 0, replyDelayMaxSec: 0, onlyStoreTopics: false },
  });
  return patches.reduce<AppSettings>((s, p) => deepMerge(s, p), deepMerge(base, STORE_SETTINGS[kind]));
}
