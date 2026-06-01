/**
 * `wotann ow harness-introspect` — print a self-audit of the WOTANN
 * installation. Provider configuration, keyed remote readiness,
 * capabilities present on disk, CLI surface, MCP handler count, skill
 * inventory, feature flags.
 *
 * Verbs:
 *   wotann ow harness-introspect              — text report
 *   wotann ow harness-introspect --json       — JSON report
 *   wotann ow harness-introspect --md         — Markdown report
 *   wotann ow harness-introspect --root <dir> — workspace root override
 */

import type { Command } from "commander";
import {
  introspect,
  renderSummaryMarkdown,
  renderSummaryText,
} from "../../intelligence/harness-introspect.js";

interface IntrospectOpts {
  readonly json?: boolean;
  readonly md?: boolean;
  readonly root?: string;
}

export function registerHarnessIntrospectWire(parent: Command): void {
  parent
    .command("harness-introspect")
    .description("Self-audit: providers, keyed remotes, capabilities, CLI/MCP/skills")
    .option("--json", "Emit as JSON", false)
    .option("--md", "Emit as Markdown", false)
    .option("--root <dir>", "Workspace root (default: cwd)")
    .action(async (opts: IntrospectOpts) => {
      const root = opts.root ?? process.cwd();
      const summary = await introspect({ workspaceRoot: root });
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      } else if (opts.md) {
        process.stdout.write(`${renderSummaryMarkdown(summary)}\n`);
      } else {
        process.stdout.write(`${renderSummaryText(summary)}\n`);
      }
      process.exit(summary.hasError ? 1 : 0);
    });
}
