/**
 * `wotann ow memory-consolidate <verb>` — Codex 2-phase memory pipeline CLI.
 *
 * Wires src/memory/two-phase-consolidator.ts to the user surface.
 *
 * Verbs:
 *   wotann ow memory-consolidate extract <rollout.json>
 *     Phase 1: read a rollout (array of RolloutTurn) from JSON, run
 *     the heuristic extractor, print extracted facts as JSON.
 *
 *   wotann ow memory-consolidate consolidate <facts.json> [--prior <file>]
 *     Phase 2: read facts (array) and optional prior memories, run
 *     the dedup consolidator, print added/updated/dropped + final
 *     merged set as JSON.
 *
 *   wotann ow memory-consolidate roundtrip <rollout.json> [--prior <file>]
 *     Run both phases end-to-end through an in-memory store.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  createInMemoryStore,
  dedupConsolidator,
  heuristicExtractor,
  runPhaseOne,
  runPhaseTwo,
  type ExtractedFact,
  type MemoryEntry,
  type RolloutTurn,
} from "../../memory/two-phase-consolidator.js";

async function readJson<T>(path: string): Promise<T> {
  try {
    const raw = await fs.readFile(path, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    process.stderr.write(`Cannot read ${path}: ${(err as Error).message}\n`);
    process.exit(2);
  }
}

async function runExtract(file: string): Promise<void> {
  const rollout = await readJson<readonly RolloutTurn[]>(file);
  const facts = await heuristicExtractor(rollout);
  process.stdout.write(`${JSON.stringify(facts, null, 2)}\n`);
  process.exit(0);
}

interface ConsolidateOpts {
  readonly prior?: string;
}

async function runConsolidate(factsFile: string, opts: ConsolidateOpts): Promise<void> {
  const facts = await readJson<readonly ExtractedFact[]>(factsFile);
  const prior = opts.prior ? await readJson<readonly MemoryEntry[]>(opts.prior) : [];
  const consolidator = dedupConsolidator();
  const result = await consolidator(facts, prior);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(0);
}

async function runRoundtrip(rolloutFile: string, opts: ConsolidateOpts): Promise<void> {
  const rollout = await readJson<readonly RolloutTurn[]>(rolloutFile);
  const store = createInMemoryStore();
  if (opts.prior) {
    const prior = await readJson<readonly MemoryEntry[]>(opts.prior);
    await store.save(prior);
  }
  const phase1 = await runPhaseOne({ rollout, store });
  const phase2 = await runPhaseTwo({ store });
  process.stdout.write(
    `${JSON.stringify(
      {
        phase1: { extracted: phase1.extracted.length, durationMs: phase1.durationMs },
        phase2: {
          added: phase2.added.length,
          updated: phase2.updated.length,
          dropped: phase2.dropped.length,
          totalAfter: phase2.totalAfter,
          durationMs: phase2.durationMs,
        },
        memory: await store.loadAll(),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}

export function registerMemoryConsolidateWire(parent: Command): void {
  const cmd = parent
    .command("memory-consolidate")
    .description("Codex 2-phase memory consolidation (extract + consolidate)");

  cmd
    .command("extract <rollout>")
    .description("Phase 1: extract facts from a rollout JSON")
    .action(async (file: string) => runExtract(file));

  cmd
    .command("consolidate <facts>")
    .description("Phase 2: consolidate facts (with optional prior)")
    .option("--prior <file>", "Prior memory entries JSON")
    .action(async (file: string, opts: ConsolidateOpts) => runConsolidate(file, opts));

  cmd
    .command("roundtrip <rollout>")
    .description("Run both phases end-to-end through an in-memory store")
    .option("--prior <file>", "Prior memory entries JSON")
    .action(async (file: string, opts: ConsolidateOpts) => runRoundtrip(file, opts));
}
