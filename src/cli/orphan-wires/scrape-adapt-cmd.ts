/**
 * `wotann ow scrape-adapt <verb>` — adaptive-selectors CLI surface.
 *
 * Wires src/browser/adaptive-selectors.ts to a discoverable user
 * surface. Useful for testing adaptive selectors against captured
 * DOM snapshots without booting a browser.
 *
 * Verbs:
 *   wotann ow scrape-adapt fingerprint <element.json>
 *     Reads ElementShape from JSON, prints ElementFingerprint as JSON.
 *
 *   wotann ow scrape-adapt match <fingerprint.json> <candidates.json>
 *     Reads a fingerprint + array of ElementShape candidates, scores
 *     each, prints findBestMatch result as JSON.
 *
 *   wotann ow scrape-adapt score <fingerprint.json> <candidate.json>
 *     Pure score (one candidate vs fingerprint).
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  buildFingerprint,
  findBestMatch,
  score as scoreOne,
  type ElementFingerprint,
  type ElementShape,
} from "../../browser/adaptive-selectors.js";

async function readJson<T>(path: string): Promise<T> {
  try {
    const raw = await fs.readFile(path, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    process.stderr.write(`Cannot read ${path}: ${(err as Error).message}\n`);
    process.exit(2);
  }
}

async function runFingerprint(file: string): Promise<void> {
  const element = await readJson<ElementShape>(file);
  const fp = buildFingerprint(element);
  process.stdout.write(`${JSON.stringify(fp, null, 2)}\n`);
  process.exit(0);
}

interface MatchOpts {
  readonly threshold?: string;
}

async function runMatch(fpFile: string, candFile: string, opts: MatchOpts): Promise<void> {
  const fp = await readJson<ElementFingerprint>(fpFile);
  const candidates = await readJson<readonly ElementShape[]>(candFile);
  const threshold = opts.threshold ? Number.parseFloat(opts.threshold) : undefined;
  const result = findBestMatch(candidates, fp, threshold !== undefined ? { threshold } : undefined);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
}

async function runScore(fpFile: string, candFile: string): Promise<void> {
  const fp = await readJson<ElementFingerprint>(fpFile);
  const cand = await readJson<ElementShape>(candFile);
  const s = scoreOne(cand, fp);
  process.stdout.write(`${s.toFixed(4)}\n`);
  process.exit(0);
}

export function registerScrapeAdaptWire(parent: Command): void {
  const cmd = parent
    .command("scrape-adapt")
    .description("Adaptive-selector helpers (Scrapling pattern)");

  cmd
    .command("fingerprint <file>")
    .description("Build ElementFingerprint from an ElementShape JSON")
    .action(async (file: string) => runFingerprint(file));

  cmd
    .command("match <fingerprint> <candidates>")
    .description("Score candidates against fingerprint; return best match")
    .option("--threshold <n>", "Minimum score (default 0.6)")
    .action(async (fp: string, cand: string, opts: MatchOpts) => runMatch(fp, cand, opts));

  cmd
    .command("score <fingerprint> <candidate>")
    .description("Compute the [0,1] similarity score for one candidate")
    .action(async (fp: string, cand: string) => runScore(fp, cand));
}
