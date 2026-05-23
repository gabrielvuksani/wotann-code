/**
 * Orphan-wires registrar — exposes 12 library modules through `wotann ow <verb>`.
 *
 * Each subcommand is a thin Commander wrapper around a previously-orphaned
 * library module. Wires live in sibling files (one per command, ≤80 LOC)
 * and are mounted under a single `ow` parent group so `src/index.ts` adds
 * just ONE `registerOrphanWires(program)` call.
 *
 * Naming choice: `ow` (orphan-wires) avoids collision with existing
 * top-level verbs (`onboard`, `outline`, `markitdown`) that already mount
 * different modules.
 */

import type { Command } from "commander";

import { registerOnboardWire } from "./onboard-cmd.js";
import { registerOutlineWire } from "./outline-cmd.js";
import { registerMultitaskWire } from "./multitask-cmd.js";
import { registerPrivateModeWire } from "./private-mode-cmd.js";
import { registerEffortModeWire } from "./effort-mode-cmd.js";
import { registerDevSearchWire } from "./dev-search-cmd.js";
import { registerPromptCorpusWire } from "./prompt-corpus-cmd.js";
import { registerSkillCatalogWire } from "./skill-catalog-cmd.js";
import { registerAnthropicWriteWire } from "./anthropic-write-cmd.js";
import { registerProofOfWorkWire } from "./proof-of-work-cmd.js";
import { registerPromptFilesWire } from "./prompt-files-cmd.js";
import { registerHandoffWire } from "./handoff-cmd.js";
import { registerFlowWire } from "./flow-cmd.js";
import { registerMarkitdownWire } from "./markitdown-cmd.js";
import { registerRedteamWire } from "./redteam-cmd.js";
import { registerArchonWire } from "./archon-cmd.js";
import { registerN8nTemplateWire } from "./n8n-template-cmd.js";
import { registerCliAnythingWire } from "./cli-anything-cmd.js";
import { registerPromptfooAssertWire } from "./promptfoo-assert-cmd.js";
import { registerPatchWire } from "./patch-cmd.js";
import { registerRedteamScanWire } from "./redteam-scan-cmd.js";
import { registerArenaWire } from "./arena-cmd.js";
import { registerIntegrationsWire } from "./integrations-cmd.js";
import { registerHarnessIntrospectWire } from "./harness-introspect-cmd.js";
import { registerHarnessEvolveWire } from "./harness-evolve-cmd.js";
import { registerArtifactWire } from "./artifact-cmd.js";
import { registerWebappTestWire } from "./webapp-test-cmd.js";
import { registerMcpScaffoldWire } from "./mcp-scaffold-cmd.js";
import { registerAgentManifestWire } from "./agent-manifest-cmd.js";
import { registerScrapeAdaptWire } from "./scrape-adapt-cmd.js";
import { registerSubRecipesWire } from "./sub-recipes-cmd.js";
import { registerMemoryConsolidateWire } from "./memory-consolidate-cmd.js";
import { registerDemoWire } from "./demo-cmd.js";
import { registerShellTierWire } from "./shell-tier-cmd.js";
import { registerExtrasWires } from "./extras-cmd.js";

/**
 * Register every orphan-wire subcommand under `wotann ow <verb>`. Idempotent
 * via Commander's command registry — calling twice would throw, so callers
 * must invoke exactly once during program boot.
 */
export function registerOrphanWires(program: Command): void {
  const ow = program
    .command("ow")
    .description("Orphan-wires: thin CLI surface for previously-unwired library modules");

  registerOnboardWire(ow);
  registerOutlineWire(ow);
  registerMultitaskWire(ow);
  registerPrivateModeWire(ow);
  registerEffortModeWire(ow);
  registerDevSearchWire(ow);
  registerPromptCorpusWire(ow);
  registerSkillCatalogWire(ow);
  registerAnthropicWriteWire(ow);
  registerProofOfWorkWire(ow);
  registerPromptFilesWire(ow);
  registerHandoffWire(ow);
  registerFlowWire(ow);
  registerMarkitdownWire(ow);
  registerRedteamWire(ow);
  registerArchonWire(ow);
  registerN8nTemplateWire(ow);
  registerCliAnythingWire(ow);
  registerPromptfooAssertWire(ow);
  registerPatchWire(ow);
  registerRedteamScanWire(ow);
  registerArenaWire(ow);
  registerIntegrationsWire(ow);
  registerHarnessIntrospectWire(ow);
  registerHarnessEvolveWire(ow);
  registerArtifactWire(ow);
  registerWebappTestWire(ow);
  registerMcpScaffoldWire(ow);
  registerAgentManifestWire(ow);
  registerScrapeAdaptWire(ow);
  registerSubRecipesWire(ow);
  registerMemoryConsolidateWire(ow);
  registerDemoWire(ow);
  registerShellTierWire(ow);
  registerExtrasWires(ow);
}
