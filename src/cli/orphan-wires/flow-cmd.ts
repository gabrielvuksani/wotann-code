/**
 * `wotann ow flow <kind>` — drives flow-primitives (Google ADK port).
 * Runs runSequential | runParallel | runLoop with a step list parsed from
 * the --steps JSON flag. Each step is a label that the runner echoes back
 * via a deterministic step function — sufficient to verify wiring.
 */

import type { Command } from "commander";
import {
  runSequential,
  runParallel,
  runLoop,
  type FlowStep,
} from "../../orchestration/flow-primitives.js";

type FlowKind = "seq" | "par" | "loop";
const VALID: ReadonlySet<string> = new Set<FlowKind>(["seq", "par", "loop"]);

function parseSteps(raw: string | undefined): readonly string[] {
  if (!raw) return ["alpha", "beta", "gamma"];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((s): s is string => typeof s === "string")) {
      return parsed;
    }
  } catch {
    /* fall through */
  }
  throw new Error("--steps must be a JSON array of strings");
}

export function registerFlowWire(parent: Command): void {
  parent
    .command("flow <kind>")
    .description("Run a flow primitive (seq | par | loop) over a list of step labels")
    .option("--steps <json>", "JSON array of step labels (default: ['alpha','beta','gamma'])")
    .option("--max <n>", "max iterations for loop kind", "3")
    .action(async (kind: string, opts: { steps?: string; max?: string }) => {
      if (!VALID.has(kind)) {
        process.stderr.write(`ow flow: kind must be seq | par | loop (got ${kind})\n`);
        process.exit(1);
        return;
      }
      let labels: readonly string[];
      try {
        labels = parseSteps(opts.steps);
      } catch (err) {
        process.stderr.write(`ow flow: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
        return;
      }
      const steps: ReadonlyArray<FlowStep<null, string>> = labels.map(
        (label) => () => `step:${label}`,
      );
      let outcome: { readonly ok: boolean };
      if (kind === "seq") {
        outcome = await runSequential<null, string>(null, steps);
      } else if (kind === "par") {
        outcome = await runParallel<null, string>(null, steps);
      } else {
        const max = Math.max(1, Number.parseInt(opts.max ?? "3", 10) || 3);
        const first = steps[0] ?? (() => "noop");
        outcome = await runLoop<null, string>(null, first, {
          maxIterations: max,
          until: (_o, i) => i >= max,
        });
      }
      process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      process.exit(outcome.ok ? 0 : 1);
    });
}
