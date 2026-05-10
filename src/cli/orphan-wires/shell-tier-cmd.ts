/**
 * `wotann ow shell-tier <verb>` — shell-escalation tier classifier CLI.
 *
 * Wires src/security/shell-escalation-tiers.ts to a discoverable user
 * surface.
 *
 * Verbs:
 *   wotann ow shell-tier classify <command...>
 *     Prints the tier classification for a command.
 *
 *   wotann ow shell-tier check <tier> <command...>
 *     Allows / requires-escalation given the authorized tier 0-3.
 *     Exit 0 if allowed, 1 if escalation required.
 *
 *   wotann ow shell-tier list
 *     Lists the 4 tier names.
 */

import type { Command } from "commander";
import {
  TIER_NAMES,
  classifyCommandLine,
  decideEscalation,
  type ShellTier,
} from "../../security/shell-escalation-tiers.js";

function parseTier(s: string): ShellTier | null {
  const n = Number.parseInt(s, 10);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return null;
}

function runClassify(args: readonly string[]): never {
  const cmd = args.join(" ");
  const r = classifyCommandLine(cmd);
  process.stdout.write(
    `tier=${r.tier} (${r.tierName}) command=${r.command}\nreason: ${r.reason}\n`,
  );
  process.exit(0);
}

function runCheck(tierStr: string, args: readonly string[]): never {
  const tier = parseTier(tierStr);
  if (tier === null) {
    process.stderr.write(`tier must be 0/1/2/3, got: ${tierStr}\n`);
    process.exit(2);
  }
  const cmd = args.join(" ");
  const classification = classifyCommandLine(cmd);
  const decision = decideEscalation(classification, tier);
  if (decision.action === "allow") {
    process.stdout.write(`ALLOW (tier ${classification.tier} ≤ authorized ${tier})\n`);
    process.exit(0);
  }
  if (decision.action === "escalate-required") {
    process.stderr.write(
      `ESCALATE-REQUIRED: ${decision.reason}\n  required: tier ${decision.required} (${TIER_NAMES[decision.required]})\n  missing: ${decision.missing} tier(s)\n`,
    );
    process.exit(1);
  }
  process.stderr.write(`BLOCKED: ${decision.reason}\n`);
  process.exit(1);
}

function runList(): never {
  for (const [tier, name] of Object.entries(TIER_NAMES)) {
    process.stdout.write(`  tier ${tier}: ${name}\n`);
  }
  process.exit(0);
}

export function registerShellTierWire(parent: Command): void {
  const cmd = parent
    .command("shell-tier")
    .description("Codex-style shell-escalation tier classifier (0=read-only ... 3=destructive)");

  cmd
    .command("classify <command...>")
    .description("Classify a shell command into a tier (0-3)")
    .action((args: string[]) => runClassify(args));

  cmd
    .command("check <tier> <command...>")
    .description("Check if a command is allowed at the given authorized tier")
    .action((tier: string, args: string[]) => runCheck(tier, args));

  cmd
    .command("list")
    .description("List the 4 tier names")
    .action(() => runList());
}
