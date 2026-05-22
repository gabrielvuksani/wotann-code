/**
 * `wotann ow handoff <fromAgent> <toAgent> <ctx>` — creates a real
 * registry-backed agent control transfer using WOTANN's built-in specialist
 * registry and the OpenAI Agents SDK-style handoff primitive.
 */

import type { Command } from "commander";
import {
  makeHandoff,
  type ConversationItem,
  type HandoffInputData,
} from "../../core/handoff.js";
import { agentRegistry } from "../../orchestration/agent-registry.js";

export function registerHandoffWire(parent: Command): void {
  parent
    .command("handoff <fromAgent> <toAgent> <ctx>")
    .description("Create a first-class agent handoff between registered WOTANN agents")
    .option("--history <json>", "Conversation history JSON array to pass through the handoff")
    .option("--json", "Emit the outcome as JSON", false)
    .action(
      async (
        fromAgent: string,
        toAgent: string,
        ctx: string,
        opts: { history?: string; json?: boolean },
      ) => {
        if (fromAgent === toAgent) {
          process.stderr.write(`ow handoff: fromAgent and toAgent must differ\n`);
          process.exit(1);
          return;
        }

        if (!agentRegistry.has(fromAgent)) {
          process.stderr.write(`ow handoff: unknown source agent "${fromAgent}"\n`);
          process.exit(1);
          return;
        }
        const target = agentRegistry.get(toAgent);
        if (!target) {
          process.stderr.write(`ow handoff: unknown target agent "${toAgent}"\n`);
          process.exit(1);
          return;
        }

        const history = parseHistory(opts.history);
        const handoff = makeHandoff({
          agentId: toAgent,
          agentName: target.name,
          toolName: `transfer_to_${toAgent}`,
          toolDescription: `Transfer this turn to WOTANN agent "${target.name}" (${toAgent}).`,
        });
        const data: HandoffInputData = {
          input_history: history,
          pre_handoff_items: [],
          new_items: [{ type: "message", role: "user", content: ctx }],
        };
        const outcome = await agentRegistry.handoff(fromAgent, toAgent, handoff, data);

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
        } else {
          const itemCount =
            outcome.downstreamInput.input_items?.length ??
            outcome.downstreamInput.new_items.length;
          process.stdout.write(
            `handoff ok: ${outcome.context.from} -> ${outcome.context.to}; downstream_items=${itemCount}\n`,
          );
        }
        process.exit(0);
      },
    );
}

function parseHistory(source: string | undefined): readonly ConversationItem[] {
  if (!source) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(
      `ow handoff: --history must be valid JSON: ${error instanceof Error ? error.message : "unknown parse error"}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error("ow handoff: --history must be a JSON array");
  }
  return parsed.map((item, index) => {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof (item as { type?: unknown }).type !== "string"
    ) {
      throw new Error(`ow handoff: --history[${index}] must be an object with a string type`);
    }
    return item as ConversationItem;
  });
}
