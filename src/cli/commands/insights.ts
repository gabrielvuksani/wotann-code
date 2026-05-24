/**
 * `wotann insights` — render deterministic metrics from saved sessions.
 *
 * Thin CLI wrapper around src/learning/insights.ts. JSON mode emits the
 * full structured report; text mode formats a Hermes-style readout
 * with top tools / common query prefixes / error patterns.
 */

import chalk from "chalk";

import { generateInsights, type InsightsReport, type TopCount } from "../../learning/insights.js";

export interface RunInsightsOptions {
  /** Defaults to `process.cwd()`. */
  readonly workingDir?: string;
  /** Day-window (Number.isFinite + > 0). Omit for all-time. */
  readonly days?: number;
  /** Emit the full report as JSON instead of the formatted text. */
  readonly json?: boolean;
  /** Injectable writer for tests. Defaults to console.log. */
  readonly write?: (line: string) => void;
}

export function runInsights(opts: RunInsightsOptions = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  const report = generateInsights({
    workingDir: opts.workingDir ?? process.cwd(),
    ...(opts.days !== undefined && Number.isFinite(opts.days) && opts.days > 0
      ? { days: opts.days }
      : {}),
  });

  if (opts.json === true) {
    write(JSON.stringify(report, null, 2));
    return 0;
  }

  renderTextReport(write, report);
  return 0;
}

function renderTextReport(write: (line: string) => void, r: InsightsReport): void {
  const windowLabel = r.windowDays !== null ? `last ${r.windowDays} days` : "all time";
  write("");
  write(chalk.bold(`WOTANN insights — ${windowLabel}`));
  write("");

  if (r.sessionsTotal === 0) {
    write(chalk.dim("  no sessions found in .wotann/sessions/"));
    write("");
    return;
  }

  write(`  sessions in window:  ${r.sessionsInWindow} of ${r.sessionsTotal} on disk`);
  if (r.sessionsCorrupt > 0) {
    write(chalk.yellow(`  sessions corrupt:    ${r.sessionsCorrupt} (skipped)`));
  }
  if (r.sessionsIncognito > 0) {
    write(
      chalk.dim(`  sessions incognito:  ${r.sessionsIncognito} (excluded from query histograms)`),
    );
  }
  write(`  messages:            ${r.messagesTotal}`);
  if (r.sessionsInWindow > 0) {
    write(`  avg msgs/session:    ${r.avgMessagesPerSession.toFixed(1)}`);
  }
  write(`  tokens:              ${r.tokensTotal.toLocaleString()}`);
  write(`  cost:                $${r.costTotal.toFixed(4)}`);
  write(`  tool calls:          ${r.toolCallsTotal}`);
  write(`  providers:           ${r.providersUsed.join(", ") || chalk.dim("(none)")}`);
  write(`  models:              ${r.modelsUsed.join(", ") || chalk.dim("(none)")}`);

  renderHistogram(write, "Top tools", r.topTools, 30);
  renderHistogram(write, "Common query prefixes", r.topUserPrefixes, 40);
  renderHistogram(write, "Error patterns", r.errors, 60);
  write("");
}

function renderHistogram(
  write: (line: string) => void,
  title: string,
  rows: readonly TopCount[],
  keyWidth: number,
): void {
  if (rows.length === 0) return;
  write("");
  write(chalk.bold(`  ${title}:`));
  for (const row of rows) {
    write(`    ${row.key.padEnd(keyWidth)} ${row.count}`);
  }
}
