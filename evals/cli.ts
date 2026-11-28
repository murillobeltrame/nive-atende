// Comando dos testes com clientes simulados. Rode com: node scripts/eval.mjs --help
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AnthropicProvider } from "../src/main/ai/anthropic";
import { GeminiProvider } from "../src/main/ai/gemini";
import { type AiProvider, OpenAiProvider } from "../src/main/ai/openai";
import { findModel, isProviderId, PROVIDERS } from "../src/shared/ai-catalog";
import type { AiProviderId, AppSettings, DeepPartial } from "../src/shared/types";
import { Budget } from "./budget";
import { runScenario, shouldStopAll } from "./conversation";
import { exitCode, type Report, summarize, toMarkdown } from "./report";
import { SCENARIOS } from "./scenarios";

const KEY_FILE = ".env.evals";
const RESULTS_DIR = join("evals", "results");
/** Nomes próprios, para nunca usar sem querer a chave de outro projeto. */
const KEY_VARS: Record<AiProviderId, string> = {
  openai: "NIVE_EVAL_OPENAI_KEY",
  anthropic: "NIVE_EVAL_ANTHROPIC_KEY",
  gemini: "NIVE_EVAL_GEMINI_KEY",
};

const HELP = `Testes do Nive Atende com clientes simulados

  node scripts/eval.mjs --list              mostra as situações (não gasta nada)
  node scripts/eval.mjs                     roda todas uma vez (limite de US$ 0,50)
  node scripts/eval.mjs --runs 3 --max-usd 2
  node scripts/eval.mjs --only reservas,preco-direto

  --provider   openai, anthropic ou gemini (padrão: openai)
  --model      modelo do atendente (padrão: o recomendado da plataforma)
  --customer-model, --judge-model   quem faz o cliente e quem avalia (padrão: o recomendado)
  --runs       repetições de cada situação, de 1 a 10 (padrão: 1)
  --max-usd    limite de gasto estimado em dólar (padrão: 0.50)
  --only       ids ou grupos, separados por vírgula
  --compare    relatório .json anterior para comparar

A chave fica em ${KEY_FILE}, na pasta do projeto (o git ignora esse arquivo):
  ${KEY_VARS.openai}=...
`;

function fail(message: string): never {
  console.error(message);
  process.exit(3);
}

function createProvider(p: AiProviderId, key: string): AiProvider {
  if (p === "anthropic") return new AnthropicProvider(() => key);
  if (p === "gemini") return new GeminiProvider(() => key);
  return new OpenAiProvider(() => key);
}

function currentCommit(): string {
  try {
    const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
    return git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? " com alterações não commitadas" : "");
  } catch {
    return "desconhecido";
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" },
      list: { type: "boolean" },
      provider: { type: "string", default: "openai" },
      model: { type: "string" },
      "customer-model": { type: "string" },
      "judge-model": { type: "string" },
      runs: { type: "string", default: "1" },
      "max-usd": { type: "string", default: "0.50" },
      only: { type: "string" },
      compare: { type: "string" },
    },
  });
  if (values.help) return console.log(HELP);

  const wanted = values.only?.split(",").map((x) => x.trim()).filter(Boolean);
  const unknown = wanted?.filter((w) => !SCENARIOS.some((s) => s.id === w || s.group === w)) ?? [];
  if (unknown.length) fail(`Situação ou grupo desconhecido: ${unknown.join(", ")}. Use --list para ver os nomes.`);
  const scenarios = wanted?.length ? SCENARIOS.filter((s) => wanted.includes(s.id) || wanted.includes(s.group)) : SCENARIOS;
  if (values.list) {
    for (const s of scenarios) console.log(`${s.group.padEnd(10)} ${s.id.padEnd(26)} ${s.title}`);
    return console.log(`\n${scenarios.length} situações`);
  }

  if (!isProviderId(values.provider)) fail("Plataforma inválida: use openai, anthropic ou gemini.");
  const provider = values.provider;
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail("--runs precisa ser um número inteiro de 1 a 10.");
  const limit = Number(values["max-usd"].replace(",", "."));
  if (!Number.isFinite(limit) || limit <= 0) fail("--max-usd precisa ser maior que zero.");

  const fallback = PROVIDERS[provider].defaultModel;
  const model = values.model ?? fallback;
  const customerModel = values["customer-model"] ?? fallback;
  const judgeModel = values["judge-model"] ?? fallback;
  for (const m of [model, customerModel, judgeModel])
    if (findModel(m)?.provider !== provider) fail(`O modelo ${m} não está no catálogo da plataforma ${provider}.`);

  // lê a comparação antes de gastar: arquivo errado não desperdiça a rodada
  const previous = values.compare ? (JSON.parse(readFileSync(values.compare, "utf8")) as Report) : undefined;
  if (previous && !(Array.isArray(previous.scenarios) && Array.isArray(previous.results))) fail("O arquivo de --compare não é um relatório destes testes.");

  if (existsSync(KEY_FILE)) process.loadEnvFile(KEY_FILE);
  const key = process.env[KEY_VARS[provider]]?.trim();
  if (!key) fail(`Falta a chave da IA. Crie o arquivo ${KEY_FILE} na pasta do projeto com a linha:\n  ${KEY_VARS[provider]}=sua-chave`);

  const aiSettings: DeepPartial<AppSettings> = { ai: { provider }, [provider]: { model } };
  const budget = new Budget(limit);
  const ai = createProvider(provider, key);
  const report: Report = {
    startedAt: new Date().toISOString(),
    commit: currentCommit(),
    provider,
    model,
    customerModel,
    judgeModel,
    runsPlanned: runs,
    limitUsd: limit,
    spentUsd: 0,
    calls: 0,
    stopped: null,
    scenarios: scenarios.map((s) => s.id),
    results: [],
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  const base = join(RESULTS_DIR, report.startedAt.replace(/[:.]/g, "-"));
  const save = () => {
    report.spentUsd = budget.spentUsd;
    report.calls = budget.calls;
    writeFileSync(`${base}.json`, JSON.stringify(report, null, 2));
    writeFileSync(`${base}.md`, toMarkdown(report, scenarios, previous));
  };

  console.log(`${scenarios.length} situações × ${runs} · ${model} · limite de US$ ${limit.toFixed(2)}\n`);
  // uma repetição de tudo por vez: se o limite acabar, todas as situações já rodaram algumas vezes
  outer: for (let run = 1; run <= runs; run++) {
    for (const scenario of scenarios) {
      const result = await runScenario(scenario, run, { ai, budget, aiSettings, customerModel, judgeModel });
      report.results.push(result);
      console.log(`${result.outcome.toUpperCase().padEnd(13)} ${scenario.id}${runs > 1 ? ` (${run}/${runs})` : ""}${result.reasons.length ? `\n              ${result.reasons.join("\n              ")}` : ""}`);
      if (shouldStopAll(result)) {
        report.stopped = result.reasons.join("; ");
        save();
        break outer;
      }
      save();
    }
  }

  const rows = summarize(report);
  console.log(`\nPassaram em todas as repetições: ${rows.filter((r) => r.consistent).length} de ${rows.length}`);
  if (report.stopped) console.log(`Rodada incompleta: ${report.stopped}`);
  console.log(`Gasto estimado: US$ ${budget.spentUsd.toFixed(4)} em ${budget.calls} chamadas`);
  console.log(`Relatório: ${base}.md`);
  process.exitCode = exitCode(rows);
}

main().catch((e: unknown) => fail(`Erro: ${(e as Error).message}`));
