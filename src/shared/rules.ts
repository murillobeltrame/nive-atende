// Regras escritas pelo lojista (Ajustes > Regras).
import type { StoreRule } from "./types";

export const MAX_RULES = 30;
export const MAX_RULE_WHEN = 200;
export const MAX_RULE_INSTRUCTION = 500;

/** Começo do motivo quando quem chamou a equipe foi uma regra da loja. */
export const RULE_REASON = "regra da loja:";

function clean(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Só guarda regra completa: com situação e, se a IA é quem atende, com a orientação. */
export function normalizeRules(value: unknown): StoreRule[] {
  if (!Array.isArray(value)) return [];
  const out: StoreRule[] = [];
  const ids = new Set<string>();
  for (const raw of value as Array<Partial<StoreRule> | null>) {
    if (!raw || typeof raw !== "object") continue;
    const id = clean(raw.id, 40);
    const when = clean(raw.when, MAX_RULE_WHEN);
    const action = raw.action === "atender" ? "atender" : "chamar";
    const instruction = clean(raw.instruction, MAX_RULE_INSTRUCTION);
    if (!id || ids.has(id) || !when || (action === "atender" && !instruction)) continue;
    ids.add(id);
    out.push({ id, when, action, instruction, active: raw.active !== false });
    if (out.length === MAX_RULES) break;
  }
  return out;
}

export function activeRules(rules: StoreRule[] | undefined): StoreRule[] {
  return (rules ?? []).filter((r) => r.active);
}
