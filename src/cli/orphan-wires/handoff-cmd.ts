/**
 * `wotann ow handoff <fromAgent> <toAgent> <ctx>` — drives executeHandoff
 * (OpenAI Agents SDK port). Builds a tiny inline registry containing
 * <toAgent> as a passthrough echo agent and runs the handoff.
 *
 * Honest stub: the registered "agent" is a deterministic echoer; this
 * CLI is a wire-test harness, not a router into real LLM agents.
 */

import type { Command } from "commander";
import {
  createRegistry,
  executeHandoff,
  type HandoffAgent,
  type HandoffRequest,
} from "../../orchestration/handoffs.js";

interface EchoPayload {
  readonly ctx: string;
  readonly fromAgentId: string;
}

export function registerHandoffWire(parent: Command): void {
  parent
    .command("handoff <fromAgent> <toAgent> <ctx>")
    .description("Execute a typed agent handoff (OpenAI Agents SDK port; echoes payload)")
    .option("--json", "Emit the outcome as JSON", false)
    .action(async (fromAgent: string, toAgent: string, ctx: string, opts: { json?: boolean }) => {
      if (fromAgent === toAgent) {
        process.stderr.write(`ow handoff: fromAgent and toAgent must differ\n`);
        process.exit(1);
        return;
      }
      const echo: HandoffAgent<EchoPayload, string> = {
        id: toAgent,
        description: `Echo agent for ${toAgent}`,
        handler: (payload) => `received ctx=${payload.ctx} from=${payload.fromAgentId}`,
      };
      const registry = createRegistry([echo as HandoffAgent]);
      const request: HandoffRequest<EchoPayload> = {
        fromAgentId: fromAgent,
        toAgentId: toAgent,
        reason: { category: "specialist", summary: "ow handoff CLI invocation" },
        payload: { ctx, fromAgentId: fromAgent },
        history: [],
        correlationId: `ow-handoff-${Date.now()}`,
      };
      const outcome = await executeHandoff<EchoPayload, string>(registry, request);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      } else if (outcome.ok) {
        process.stdout.write(`handoff ok: ${outcome.toAgentId} -> ${outcome.result}\n`);
      } else {
        process.stderr.write(`handoff failed: ${outcome.error}\n`);
      }
      process.exit(outcome.ok ? 0 : 1);
    });
}
