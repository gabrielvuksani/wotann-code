/**
 * `wotann ow proof-of-work` — Symphony-pattern verification bundle.
 *
 * Round 63 port from openai/symphony's PR-attachment pattern: when
 * the agent finishes a task, ship a structured "proof" bundle alongside
 * the change. Reviewers see what was verified at a glance instead of
 * trusting an "all green!" claim.
 *
 * Bundle contents (all optional — caller selects):
 *   - typecheck output (npm run typecheck)
 *   - lint output (npm run lint)
 *   - test summary (vitest run, capped to last 60 lines)
 *   - git diff stats (origin-relative)
 *   - blast-radius hint (file count, line count)
 *
 * Output: markdown report on stdout (default) or written to a file
 * via --out <path>. Suitable for piping into `gh pr comment` or
 * appending to a PR body.
 *
 * QB#3 honest stub: every section reports SUCCESS / FAILURE / SKIPPED
 * so a reviewer never has to guess whether a section was actually run.
 */

import type { Command } from "commander";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

interface SectionResult {
  readonly title: string;
  readonly status: "success" | "failure" | "skipped";
  readonly summary: string;
  readonly durationMs: number;
}

function runShell(
  label: string,
  cmd: string,
  args: readonly string[],
  timeoutMs = 300_000,
): SectionResult {
  const startedAt = Date.now();
  const result = spawnSync(cmd, [...args], {
    encoding: "utf-8",
    timeout: timeoutMs,
    cwd: process.cwd(),
  });
  const durationMs = Date.now() - startedAt;
  const merged = (result.stdout ?? "") + (result.stderr ?? "");
  const tail = merged.split("\n").slice(-60).join("\n");
  return {
    title: label,
    status: result.status === 0 ? "success" : "failure",
    summary: tail.trim() || "(no output)",
    durationMs,
  };
}

function gitDiffStats(): SectionResult {
  // Best-effort: compare HEAD to origin/main; degrade to HEAD~1 when
  // origin/main isn't fetched.
  const result = spawnSync("git", ["diff", "--stat", "origin/main...HEAD"], {
    encoding: "utf-8",
    timeout: 5000,
  });
  if (result.status !== 0) {
    const fallback = spawnSync("git", ["diff", "--stat", "HEAD~1"], {
      encoding: "utf-8",
      timeout: 5000,
    });
    return {
      title: "Diff stats (HEAD~1, origin not reachable)",
      status: fallback.status === 0 ? "success" : "skipped",
      summary: (fallback.stdout ?? "").trim() || "(no diff)",
      durationMs: 0,
    };
  }
  return {
    title: "Diff stats (origin/main...HEAD)",
    status: "success",
    summary: (result.stdout ?? "").trim() || "(no diff)",
    durationMs: 0,
  };
}

function buildMarkdown(sections: readonly SectionResult[]): string {
  const lines: string[] = [];
  lines.push("# Proof-of-work bundle");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  for (const s of sections) {
    const badge =
      s.status === "success" ? "✅ PASS" : s.status === "failure" ? "❌ FAIL" : "⏭ SKIPPED";
    const dur = s.durationMs > 0 ? ` (${(s.durationMs / 1000).toFixed(1)}s)` : "";
    lines.push(`## ${badge} ${s.title}${dur}`);
    lines.push("");
    lines.push("```");
    lines.push(s.summary);
    lines.push("```");
    lines.push("");
  }
  return lines.join("\n");
}

interface ProofOpts {
  readonly typecheck?: boolean;
  readonly lint?: boolean;
  readonly tests?: boolean;
  readonly diff?: boolean;
  readonly all?: boolean;
  readonly out?: string;
}

export function registerProofOfWorkWire(parent: Command): void {
  parent
    .command("proof-of-work")
    .alias("pow")
    .description(
      "Bundle verification artifacts (typecheck/lint/tests/diff) into a markdown proof report",
    )
    .option("--typecheck", "Include typecheck output", false)
    .option("--lint", "Include lint output", false)
    .option("--tests", "Include test output (slow — runs full suite)", false)
    .option("--diff", "Include git diff stats", false)
    .option("--all", "Run all verifications (default when no flags set)", false)
    .option("--out <path>", "Write markdown to this file instead of stdout")
    .action((opts: ProofOpts) => {
      // When no specific flag is set, default to --all (the most useful
      // mode — full pre-PR verification).
      const noFlags = !opts.typecheck && !opts.lint && !opts.tests && !opts.diff;
      const runAll = opts.all || noFlags;

      const sections: SectionResult[] = [];

      if (runAll || opts.typecheck) {
        process.stderr.write("[proof-of-work] running typecheck...\n");
        sections.push(runShell("npm run typecheck", "npm", ["run", "typecheck"], 120_000));
      }
      if (runAll || opts.lint) {
        process.stderr.write("[proof-of-work] running lint...\n");
        sections.push(runShell("npm run lint", "npm", ["run", "lint"], 120_000));
      }
      if (runAll || opts.tests) {
        process.stderr.write("[proof-of-work] running tests (this may take a few minutes)...\n");
        sections.push(runShell("npm test", "npm", ["test"], 600_000));
      }
      if (runAll || opts.diff) {
        process.stderr.write("[proof-of-work] gathering diff stats...\n");
        sections.push(gitDiffStats());
      }

      const md = buildMarkdown(sections);
      if (opts.out) {
        writeFileSync(opts.out, md);
        process.stderr.write(`[proof-of-work] wrote ${md.length} chars to ${opts.out}\n`);
      } else {
        process.stdout.write(md);
      }

      // Exit code reflects worst-case section status — fail fast for CI.
      const anyFailed = sections.some((s) => s.status === "failure");
      process.exit(anyFailed ? 1 : 0);
    });
}
