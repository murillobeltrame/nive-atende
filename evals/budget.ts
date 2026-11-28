// Limite de gasto dos testes. Antes de cada chamada, calcula o pior caso (entrada inteira + resposta no
// tamanho máximo); se não couber no limite, a chamada nem é feita.
import { AiError, type AiChatResult, type AiMessage, type AiProvider, type AiToolDef } from "../src/main/ai/openai";
import { estimateChatCost, findModel } from "../src/shared/ai-catalog";

export class BudgetExceeded extends Error {}

/** Maior limite de resposta usado pelas plataformas (Claude e Gemini: 8000; OpenAI: 4000). */
const MAX_OUTPUT_TOKENS = 8000;

/** Estimativa folgada: em português, um token costuma ter mais de 3 letras; aqui contamos 2. */
export function worstCaseCost(model: string, messages: AiMessage[], tools: AiToolDef[]): number {
  const chars = JSON.stringify(messages).length + JSON.stringify(tools).length;
  return estimateChatCost(model, Math.ceil(chars / 2), MAX_OUTPUT_TOKENS);
}

export class Budget {
  spentUsd = 0;
  calls = 0;

  constructor(readonly limitUsd: number) {
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) throw new Error("O limite de gasto precisa ser maior que zero.");
  }

  check(worst: number): void {
    if (this.spentUsd + worst > this.limitUsd)
      throw new BudgetExceeded(`A próxima chamada poderia passar do limite de US$ ${this.limitUsd.toFixed(2)} (gasto estimado até aqui: US$ ${this.spentUsd.toFixed(4)}).`);
  }
}

export interface MeteredOptions {
  sleep?: (ms: number) => Promise<void>;
  /** Vê cada chamada antes de ela sair (usado para ler o resultado das ferramentas). */
  onCall?: (messages: AiMessage[]) => void;
}

const RATE_LIMIT_WAITS_MS = [5_000, 20_000];

/** Plataforma de IA com o gasto contado. Guarda o primeiro erro: o motor o esconderia, passando para humano. */
export class MeteredAi implements AiProvider {
  error: Error | null = null;

  constructor(
    private readonly inner: AiProvider,
    private readonly budget: Budget,
    private readonly opts: MeteredOptions = {},
  ) {}

  async chat(model: string, messages: AiMessage[], tools: AiToolDef[]): Promise<AiChatResult> {
    this.opts.onCall?.(messages);
    try {
      return await this.call(model, messages, tools);
    } catch (e) {
      this.error ??= e as Error;
      throw e;
    }
  }

  private async call(model: string, messages: AiMessage[], tools: AiToolDef[]): Promise<AiChatResult> {
    if (!findModel(model)) throw new Error(`Modelo sem preço no catálogo: ${model}. Sem o preço, o limite de gasto não funciona.`);
    const worst = worstCaseCost(model, messages, tools);
    for (let attempt = 0; ; attempt++) {
      // a chamada pode ser feita duas vezes pelo SDK da OpenAI quando a conexão cai
      this.budget.check(worst * 2);
      this.budget.calls++;
      try {
        const res = await this.inner.chat(model, messages, tools);
        // sem os números de uso, conta o pior caso
        this.budget.spentUsd += res.inputTokens > 0 ? estimateChatCost(model, res.inputTokens, res.outputTokens) : worst;
        return res;
      } catch (e) {
        const kind = e instanceof AiError ? e.kind : "other";
        if (kind === "rate_limit" && attempt < RATE_LIMIT_WAITS_MS.length) {
          await (this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(RATE_LIMIT_WAITS_MS[attempt]!);
          continue;
        }
        // queda de conexão: a plataforma pode ter cobrado as duas tentativas
        if (kind === "unavailable") this.budget.spentUsd += worst * 2;
        throw e;
      }
    }
  }

  async transcribe(): Promise<string> {
    throw new Error("Os testes não usam áudio.");
  }
  async listModels(): Promise<string[]> {
    return this.inner.listModels();
  }
}
