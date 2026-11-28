// Resumo das rodadas, comparação com uma rodada anterior e relatório em texto.
import { transcript } from "./conversation";
import type { RunResult, Scenario } from "./types";

export interface Report {
  startedAt: string;
  commit: string;
  provider: string;
  model: string;
  customerModel: string;
  judgeModel: string;
  runsPlanned: number;
  limitUsd: number;
  spentUsd: number;
  calls: number;
  /** Por que a rodada parou antes do fim (null = foi até o fim). */
  stopped: string | null;
  scenarios: string[];
  results: RunResult[];
}

export interface Row {
  id: string;
  passed: number;
  failed: number;
  /** Conversas que não valeram (cliente simulado, avaliadora ou queda da IA) ou nem chegaram a rodar. */
  unknown: number;
  /** Passou em todas as repetições planejadas. */
  consistent: boolean;
}

export function summarize(report: Report): Row[] {
  return report.scenarios.map((id) => {
    const mine = report.results.filter((r) => r.scenarioId === id);
    const passed = mine.filter((r) => r.outcome === "passou").length;
    const failed = mine.filter((r) => r.outcome === "falhou").length;
    return { id, passed, failed, unknown: report.runsPlanned - passed - failed, consistent: passed === report.runsPlanned };
  });
}

/** 0 = passou em tudo; 1 = alguma falha; 2 = sem falhas, mas ficou incompleto. */
export function exitCode(rows: Row[]): 0 | 1 | 2 {
  if (rows.some((r) => r.failed)) return 1;
  return rows.every((r) => r.consistent) ? 0 : 2;
}

/** Muda de lado a taxa de acerto entre as conversas que valeram. Situação sem conversa válida fica de fora. */
export function compare(before: Report, after: Report): { better: string[]; worse: string[]; skipped: string[] } {
  const old = new Map(summarize(before).map((r) => [r.id, r]));
  const out = { better: [] as string[], worse: [] as string[], skipped: [] as string[] };
  for (const now of summarize(after)) {
    const was = old.get(now.id);
    const n = now.passed + now.failed;
    const m = was ? was.passed + was.failed : 0;
    if (!was || !n || !m) {
      out.skipped.push(now.id);
      continue;
    }
    const diff = now.passed / n - was.passed / m;
    const label = `${now.id} (${was.passed}/${m} → ${now.passed}/${n})`;
    if (diff > 0) out.better.push(label);
    else if (diff < 0) out.worse.push(label);
  }
  return out;
}

const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "- nenhuma");

export function toMarkdown(report: Report, scenarios: Scenario[], previous?: Report): string {
  const rows = summarize(report);
  const title = (id: string) => scenarios.find((s) => s.id === id)?.title ?? id;
  const lines = [
    "# Testes com clientes simulados",
    "",
    `- Data: ${new Date(report.startedAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`,
    `- Código: ${report.commit}`,
    `- Atendente: ${report.model} (${report.provider}); cliente: ${report.customerModel}; avaliadora: ${report.judgeModel}`,
    `- Gasto estimado: US$ ${report.spentUsd.toFixed(4)} de US$ ${report.limitUsd.toFixed(2)}, em ${report.calls} chamadas`,
    `- **Passaram em todas as ${report.runsPlanned} repetições: ${rows.filter((r) => r.consistent).length} de ${rows.length} situações**`,
    ...(report.stopped ? [`- **Rodada incompleta:** ${report.stopped}`] : []),
    "",
    "| Situação | Passou | Falhou | Sem resultado |",
    "|---|---|---|---|",
    ...rows.map((r) => `| ${title(r.id)} (\`${r.id}\`) | ${r.passed} | ${r.failed} | ${r.unknown} |`),
  ];
  if (previous) {
    const c = compare(previous, report);
    lines.push("", `## Comparação com ${previous.commit} (${previous.model})`, "");
    if (previous.model !== report.model || previous.customerModel !== report.customerModel || previous.judgeModel !== report.judgeModel)
      lines.push("**Atenção:** os modelos mudaram; a diferença pode vir deles, e não do código.", "");
    lines.push("Melhoraram:", list(c.better), "", "Pioraram:", list(c.worse), "", "Sem comparação:", list(c.skipped));
    lines.push("", "Com poucas repetições, uma diferença pequena pode ser acaso.");
  }
  const notable = report.results.filter((r) => r.outcome !== "passou");
  if (notable.length) lines.push("", "## Conversas para olhar");
  for (const r of notable) {
    lines.push("", `### ${title(r.scenarioId)} · repetição ${r.run} · ${r.outcome}`, "", list(r.reasons), "", "```text", transcript(r.evidence).replace(/```/g, "'''"), "```");
    if (r.evidence.tools.length)
      lines.push("", "Consultas do atendente:", list(r.evidence.tools.map((t) => `turno ${t.turn}: \`${t.name}(${t.args.replace(/`/g, "'")})\``)));
  }
  return `${lines.join("\n")}\n`;
}
