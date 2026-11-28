// Empacota e roda os testes com clientes simulados (evals/). Não faz parte do programa instalado na loja.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// fora de dist/, que vai inteira para o instalador
const outfile = join(root, "out", "evals", "cli.cjs");

await build({
  absWorkingDir: root,
  entryPoints: ["evals/cli.ts"],
  outfile,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["electron", "ffmpeg-static"],
  logLevel: "warning",
});

// as instruções da IA levam a hora local: usa sempre a de Brasília
const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", outfile, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, TZ: "America/Sao_Paulo" },
});
process.exit(r.status ?? 1);
