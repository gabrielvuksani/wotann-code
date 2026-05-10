/**
 * `wotann ow patch <verb>` — apply_patch DSL CLI surface.
 *
 * Exposes the apply-patch executor pipeline at the command line:
 *
 *   wotann ow patch parse <file>
 *     Parses a patch file and prints the structured ParsedPatch as JSON.
 *
 *   wotann ow patch preview <file> [--root <dir>] [--policy <preset>]
 *     Dry-run the patch against the workspace. Prints what would happen
 *     per-operation. No writes.
 *
 *   wotann ow patch apply <file> [--root <dir>] [--policy <preset>]
 *     Execute the patch end-to-end. Writes files, appends an audit
 *     entry per operation to .wotann/patch-audit.jsonl by default.
 *
 *   wotann ow patch policies
 *     Lists the built-in scope-policy presets that --policy accepts.
 *
 * Quality bars:
 *   - QB#3 honest stub: every error path exits with non-zero AND
 *     surfaces a structured reason
 *   - QB#11 sibling-site: composes apply-patch-executor.ts +
 *     file-scope-policy.ts; doesn't re-implement either
 *   - QB#13 no env reads outside `--root` resolution
 */

import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import {
  executePatch,
  joinPath,
  previewPatch,
  type ExecuteResult,
} from "../../intelligence/apply-patch-executor.js";
import { parsePatch } from "../../intelligence/apply-patch-dsl.js";
import {
  DOCS_ONLY_POLICY,
  I18N_ONLY_POLICY,
  READ_ONLY_POLICY,
  TESTS_ONLY_POLICY,
  type AgentScopePolicy,
} from "../../agents/file-scope-policy.js";

// ── Policy lookup ────────────────────────────────────────────────────

const POLICY_PRESETS: Readonly<Record<string, AgentScopePolicy>> = {
  "read-only": READ_ONLY_POLICY,
  "tests-only": TESTS_ONLY_POLICY,
  "docs-only": DOCS_ONLY_POLICY,
  "i18n-only": I18N_ONLY_POLICY,
};

function resolvePolicy(name?: string): AgentScopePolicy | undefined {
  if (!name) return undefined;
  const p = POLICY_PRESETS[name];
  if (!p) {
    process.stderr.write(
      `Unknown policy preset: ${name}. Available: ${Object.keys(POLICY_PRESETS).join(", ")}\n`,
    );
    process.exit(2);
  }
  return p;
}

// ── Output formatting ────────────────────────────────────────────────

function printResultPlain(r: ExecuteResult): void {
  if (r.status === "rejected") {
    process.stderr.write(`PATCH REJECTED: ${r.reason}\n`);
    return;
  }
  process.stdout.write(
    `${r.dryRun ? "DRY-RUN: " : ""}${r.counts.add} adds, ${r.counts.update} updates, ${r.counts.delete} deletes\n`,
  );
  for (const op of r.operations) {
    const symbol = op.status === "applied" ? "✓" : op.status === "skipped" ? "·" : "✗";
    process.stdout.write(`  ${symbol} [${op.kind}] ${op.path} — ${op.reason}\n`);
  }
}

function printResultJson(r: ExecuteResult): void {
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
}

function exitFromResult(r: ExecuteResult): never {
  if (r.status === "rejected") process.exit(1);
  const anyFailed = r.operations.some((op) => op.status === "failed");
  process.exit(anyFailed ? 1 : 0);
}

// ── Verb implementations ─────────────────────────────────────────────

async function readPatchFile(path: string): Promise<string> {
  try {
    return await fs.readFile(path, "utf8");
  } catch (err) {
    process.stderr.write(
      `Cannot read patch file ${path}: ${err instanceof Error ? err.message : err}\n`,
    );
    process.exit(2);
  }
}

interface CommonOpts {
  readonly root?: string;
  readonly policy?: string;
  readonly json?: boolean;
  readonly audit?: string;
}

// ── Registration ─────────────────────────────────────────────────────

export function registerPatchWire(parent: Command): void {
  const cmd = parent
    .command("patch")
    .description("Apply Codex apply_patch DSL files (parse / preview / apply / list policies)");

  cmd
    .command("parse <file>")
    .description("Parse a patch file and emit the ParsedPatch as JSON")
    .action(async (file: string) => {
      const source = await readPatchFile(file);
      const parsed = parsePatch(source);
      if (!parsed.ok) {
        process.stderr.write(
          `PARSE ERROR: ${parsed.error}${parsed.line ? ` (line ${parsed.line})` : ""}\n`,
        );
        process.exit(1);
      }
      process.stdout.write(`${JSON.stringify(parsed.patch, null, 2)}\n`);
      process.exit(0);
    });

  cmd
    .command("preview <file>")
    .description("Dry-run a patch against the workspace; no writes")
    .option("--root <dir>", "Workspace root (default: cwd)")
    .option("--policy <preset>", "File-scope policy preset to enforce")
    .option("--json", "Emit ExecuteResult as JSON", false)
    .action(async (file: string, opts: CommonOpts) => {
      const source = await readPatchFile(file);
      const root = resolve(opts.root ?? process.cwd());
      const policy = resolvePolicy(opts.policy);
      const r = await previewPatch(source, root, policy);
      if (opts.json) printResultJson(r);
      else printResultPlain(r);
      exitFromResult(r);
    });

  cmd
    .command("apply <file>")
    .description("Apply a patch end-to-end (writes files + audit log)")
    .option("--root <dir>", "Workspace root (default: cwd)")
    .option("--policy <preset>", "File-scope policy preset to enforce")
    .option("--audit <path>", "JSONL audit log path (default: .wotann/patch-audit.jsonl)")
    .option("--json", "Emit ExecuteResult as JSON", false)
    .action(async (file: string, opts: CommonOpts) => {
      const source = await readPatchFile(file);
      const root = resolve(opts.root ?? process.cwd());
      const policy = resolvePolicy(opts.policy);
      const audit = opts.audit ?? joinPath(root, ".wotann", "patch-audit.jsonl");
      const r = await executePatch({
        source,
        workspaceRoot: root,
        dryRun: false,
        ...(policy ? { scopePolicy: policy } : {}),
        auditLogPath: audit,
      });
      if (opts.json) printResultJson(r);
      else printResultPlain(r);
      exitFromResult(r);
    });

  cmd
    .command("policies")
    .description("List built-in file-scope policy presets")
    .action(() => {
      for (const name of Object.keys(POLICY_PRESETS)) {
        process.stdout.write(`  ${name}\n`);
      }
      process.exit(0);
    });
}
