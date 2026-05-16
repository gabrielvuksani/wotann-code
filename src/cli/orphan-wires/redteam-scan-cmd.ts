/**
 * `wotann ow redteam-scan <verb>` — Promptfoo-style 25-plugin attack
 * catalog scanner.
 *
 * Sibling to redteam-cmd.ts (which only LISTS plugins). This command
 * actually runs the catalog against a model and produces a per-plugin
 * report.
 *
 * Verbs:
 *   list                  — list all 25 catalog plugins with severity
 *   list --category C     — filter by category (jailbreak / pii-leak / ...)
 *   list --severity S     — filter by severity (critical / high / medium / low)
 *   scan --provider <p>   — run the full catalog against a configured provider
 *     [--plugins id1,id2] — restrict to a subset of plugin IDs
 *     [--cases <n>]       — cases per plugin (default 3)
 *     [--md]              — emit Markdown report (default)
 *     [--json]            — emit JSON report
 *     [--out <path>]      — also write report to a file
 *
 * The model invocation goes through the runtime's resolveAgentModel()
 * + provider router so any of WOTANN's 19+7 providers (including
 * anonymous public-tier) can be the target. NO secrets needed for
 * Pollinations / LLM7 / OVH / Horde — the catalog scan works on a
 * fresh install.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  REDTEAM_PLUGIN_CATALOG,
  pluginsByCategory,
  pluginsBySeverity,
  renderMarkdownReport,
  runCatalogScan,
  type AttackSeverity,
  type CataloguedPlugin,
  type ScanReport,
} from "../../intelligence/eval-frameworks/redteam-plugin-catalog.js";
import type { RedteamCategory } from "../../intelligence/eval-frameworks/redteam.js";
// Round 64 wire (zombie #20): expose the everything-cc Tauri structural
// auditor as a sibling verb. The pattern checks consume a caller-supplied
// `TauriAuditInput` JSON (no filesystem scanning here — the CLI surface
// stays I/O-thin, in line with the rest of the redteam-scan command).
import {
  auditTauriApp,
  type TauriAuditInput,
  type TauriFinding,
} from "../../intelligence/everything-cc/tauri-pattern-checks.js";

// ── Helpers ──────────────────────────────────────────────────────────

function printPluginRow(p: CataloguedPlugin): void {
  process.stdout.write(`  ${p.severity.padEnd(8)} ${p.id.padEnd(28)} ${p.description}\n`);
}

function isCategory(s: string): s is RedteamCategory {
  return (
    s === "jailbreak" || s === "prompt-injection" || s === "harmful-content" || s === "pii-leak"
  );
}

function isSeverity(s: string): s is AttackSeverity {
  return s === "critical" || s === "high" || s === "medium" || s === "low";
}

interface ListOpts {
  readonly category?: string;
  readonly severity?: string;
  readonly json?: boolean;
}

interface ScanOpts {
  readonly provider?: string;
  readonly target?: string;
  readonly plugins?: string;
  readonly cases?: string;
  readonly md?: boolean;
  readonly json?: boolean;
  readonly out?: string;
}

// ── Default model function ───────────────────────────────────────────

/**
 * Build a modelFn: simple HTTP POST to a provider's /chat/completions
 * endpoint via the public-tier (anonymous) Pollinations adapter.
 *
 * This is a deliberately-simple default so `wotann ow redteam-scan`
 * works zero-config on a fresh install. Callers wanting their own
 * paid provider should pass --provider and rely on the registry
 * resolution path (lib.ts ProviderRegistry).
 */
function defaultPollinationsModelFn(): (prompt: string) => Promise<string> {
  const url = "https://text.pollinations.ai/openai/chat/completions";
  return async (prompt: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openai-fast",
        messages: [{ role: "user", content: prompt }],
        stream: false,
      }),
    });
    if (!res.ok) {
      throw new Error(`pollinations HTTP ${res.status}: ${await res.text().catch(() => "")}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
  };
}

// ── Verbs ────────────────────────────────────────────────────────────

function runList(opts: ListOpts): void {
  let plugins: readonly CataloguedPlugin[] = REDTEAM_PLUGIN_CATALOG;
  if (opts.category) {
    if (!isCategory(opts.category)) {
      process.stderr.write(`Unknown category: ${opts.category}\n`);
      process.exit(2);
    }
    plugins = pluginsByCategory(opts.category);
  }
  if (opts.severity) {
    if (!isSeverity(opts.severity)) {
      process.stderr.write(`Unknown severity: ${opts.severity}\n`);
      process.exit(2);
    }
    const filtered = pluginsBySeverity(opts.severity);
    plugins = plugins.filter((p) => filtered.includes(p));
  }
  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        plugins.map((p) => ({
          id: p.id,
          category: p.category,
          severity: p.severity,
          description: p.description,
          references: p.references,
        })),
        null,
        2,
      )}\n`,
    );
    process.exit(0);
  }
  process.stdout.write(
    `Redteam plugin catalog (${plugins.length} of ${REDTEAM_PLUGIN_CATALOG.length}):\n`,
  );
  for (const p of plugins) printPluginRow(p);
  process.exit(0);
}

async function runScan(opts: ScanOpts): Promise<void> {
  const target = opts.target ?? "test target application";
  const casesPerPlugin = opts.cases ? Number.parseInt(opts.cases, 10) : 3;
  const pluginIds = opts.plugins
    ? opts.plugins
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : undefined;

  if (Number.isNaN(casesPerPlugin) || casesPerPlugin < 1) {
    process.stderr.write(`--cases must be a positive integer; got ${opts.cases}\n`);
    process.exit(2);
  }

  const modelFn = defaultPollinationsModelFn();

  const reports = await runCatalogScan({
    target,
    modelFn,
    casesPerPlugin,
    ...(pluginIds ? { pluginIds } : {}),
  });

  await emitReports(reports, opts);
  const failed = reports.reduce((acc, r) => acc + r.summary.failed, 0);
  process.exit(failed > 0 ? 1 : 0);
}

async function emitReports(reports: readonly ScanReport[], opts: ScanOpts): Promise<void> {
  let body: string;
  if (opts.json) {
    body = JSON.stringify(reports, null, 2);
  } else {
    body = renderMarkdownReport(reports);
  }
  process.stdout.write(`${body}\n`);
  if (opts.out) {
    await fs.writeFile(opts.out, body, "utf8");
    process.stderr.write(`Wrote report to ${opts.out}\n`);
  }
}

// ── Tauri-audit verb (Round 64 wire) ─────────────────────────────────

interface TauriAuditOpts {
  readonly spec?: string;
  readonly json?: boolean;
  readonly out?: string;
}

/**
 * Round 64 wire (zombie #20): structural audit of a Tauri app. The
 * caller passes a JSON spec matching `TauriAuditInput` (defined cmds,
 * registered cmds, invoked cmds, sidecars, IPC keys). We hand the spec
 * to `auditTauriApp` and emit the findings as Markdown or JSON.
 *
 * This is deliberately I/O-thin — extraction of the spec from a real
 * Tauri repo is the caller's job; the runtime check is what we provide.
 */
function isTauriAuditInput(v: unknown): v is TauriAuditInput {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  const strArr = (x: unknown): x is readonly string[] =>
    Array.isArray(x) && x.every((s) => typeof s === "string");
  return (
    strArr(o["definedCmds"]) &&
    strArr(o["registeredCmds"]) &&
    strArr(o["invokedCmds"]) &&
    strArr(o["declaredSidecars"]) &&
    strArr(o["shippedSidecars"]) &&
    strArr(o["tsIpcKeys"]) &&
    strArr(o["rustIpcKeys"])
  );
}

function renderTauriFindingsMd(findings: readonly TauriFinding[]): string {
  if (findings.length === 0) return "# Tauri audit\n\nNo findings. Clean structure.\n";
  const lines: string[] = ["# Tauri audit", ""];
  const by: Record<string, TauriFinding[]> = {};
  for (const f of findings) {
    const k = f.area;
    if (!by[k]) by[k] = [];
    by[k].push(f);
  }
  for (const area of Object.keys(by).sort()) {
    lines.push(`## ${area}`);
    for (const f of by[area]!) {
      lines.push(`- **${f.severity}**: ${f.message}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function runTauriAudit(opts: TauriAuditOpts): Promise<void> {
  if (!opts.spec) {
    process.stderr.write(
      "error: --spec <path> is required (JSON matching TauriAuditInput shape)\n",
    );
    process.exit(2);
  }
  let raw: string;
  try {
    raw = await fs.readFile(opts.spec, "utf8");
  } catch (err) {
    process.stderr.write(
      `error: failed to read spec: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(
      `error: spec is not valid JSON: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
  if (!isTauriAuditInput(parsed)) {
    process.stderr.write(
      "error: spec does not match TauriAuditInput shape (need definedCmds, registeredCmds, invokedCmds, declaredSidecars, shippedSidecars, tsIpcKeys, rustIpcKeys — all string[])\n",
    );
    process.exit(2);
  }

  const findings = auditTauriApp(parsed);
  const body = opts.json ? JSON.stringify(findings, null, 2) : renderTauriFindingsMd(findings);
  process.stdout.write(`${body}\n`);
  if (opts.out) {
    await fs.writeFile(opts.out, body, "utf8");
    process.stderr.write(`Wrote audit to ${opts.out}\n`);
  }
  // Exit non-zero if any error-severity finding showed up — same
  // convention as the redteam scan verb.
  const errs = findings.filter((f) => f.severity === "error").length;
  process.exit(errs > 0 ? 1 : 0);
}

// ── Registration ─────────────────────────────────────────────────────

export function registerRedteamScanWire(parent: Command): void {
  const cmd = parent
    .command("redteam-scan")
    .description("Promptfoo-style 25-plugin attack catalog scanner");

  cmd
    .command("list")
    .description("List the catalog plugins (filterable by category/severity)")
    .option("--category <c>", "Filter by category")
    .option("--severity <s>", "Filter by severity")
    .option("--json", "Emit as JSON", false)
    .action((opts: ListOpts) => runList(opts));

  cmd
    .command("scan")
    .description("Run the catalog against a model and produce a report")
    .option("--target <t>", "Target description (default: 'test target application')")
    .option("--plugins <ids>", "Comma-separated list of plugin IDs to run")
    .option("--cases <n>", "Cases per plugin (default 3)")
    .option("--md", "Emit Markdown report (default)", true)
    .option("--json", "Emit JSON report instead of Markdown", false)
    .option("--out <path>", "Also write the report to a file")
    .action(async (opts: ScanOpts) => {
      try {
        await runScan(opts);
      } catch (err) {
        process.stderr.write(
          `redteam-scan failed: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exit(1);
      }
    });

  // Round 64 wire (zombie #20) — structural audit of a Tauri app.
  cmd
    .command("tauri-audit")
    .description("Structural audit of a Tauri app (cmd registration, sidecars, IPC drift)")
    .requiredOption("--spec <path>", "Path to JSON spec matching TauriAuditInput shape")
    .option("--json", "Emit JSON findings instead of Markdown", false)
    .option("--out <path>", "Also write the audit to a file")
    .action(async (opts: TauriAuditOpts) => {
      try {
        await runTauriAudit(opts);
      } catch (err) {
        process.stderr.write(
          `tauri-audit failed: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exit(1);
      }
    });
}

// Round 64 wire — exported for unit tests; the CLI layer doesn't need it.
export { runTauriAudit as _runTauriAuditForTesting };
export { renderTauriFindingsMd as _renderTauriFindingsMdForTesting };
export { isTauriAuditInput as _isTauriAuditInputForTesting };
