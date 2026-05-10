/**
 * `wotann ow <module>` — bundled CLI wires for the 8 remaining
 * lib-only modules. Each verb is small + composable.
 *
 * Modules wired here:
 *   - mode-model-preference       → `wotann ow mode-tier <mode>`
 *   - constraint-guided-explorer  → `wotann ow explore <candidates>`
 *   - memory-mcp                  → `wotann ow memory-mcp list/read/write/delete`
 *   - agent-kanban                → `wotann ow kanban render`
 *   - review-pipeline             → `wotann ow review-pipeline plan`
 *   - seatbelt-policy             → `wotann ow seatbelt render`
 *   - process-hardening           → `wotann ow harden`
 *   - auto-verify-policy          → `wotann ow risk-check`
 *
 * Each one is intentionally minimal — a real surface for the library
 * with enough behavior to test/demo it from the command line.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  actTierFor,
  getModelPreference,
  type ModelPreference,
} from "../../core/mode-model-preference.js";
import type { WotannMode } from "../../core/mode-cycling.js";
import {
  exploreWithConstraints,
  type Candidate,
  type NamedConstraint,
} from "../../intelligence/research-loops/constraint-guided-explorer.js";
import {
  buildMcpToolDefs,
  memoryDelete,
  memoryList,
  memoryRead,
  memoryWrite,
  type MemoryMcpFs,
} from "../../mcp/memory-mcp.js";
import {
  applyAction,
  createKanban,
  renderTextBoard,
  type KanbanAction,
} from "../../orchestration/agent-kanban.js";
import {
  renderReviewSummary,
  runReviewPipeline,
  type ReviewPipelineRequest,
} from "../../orchestration/review-pipeline.js";
import {
  buildPolicy as buildSeatbeltPolicy,
  renderSbpl,
  READ_ONLY_WORKSPACE_POLICY,
  READ_WRITE_WORKSPACE_POLICY,
  NET_OFFLINE_POLICY,
  INSTALL_POLICY,
  type SeatbeltPolicy,
} from "../../sandbox/seatbelt-policy.js";
import { hardenProcess } from "../../security/process-hardening.js";
import {
  decideAutoVerify,
  explainDecision,
  type TurnArtifact,
} from "../../verification/auto-verify-policy.js";

// ── mode-tier ────────────────────────────────────────────────────────

function registerModeTier(parent: Command): void {
  parent
    .command("mode-tier <mode>")
    .description("Show preferred model tier for a WOTANN mode (Plan/Act port)")
    .option("--act", "Show the ACT-phase tier (defaults to PLAN-phase preference)")
    .action((mode: string, opts: { act?: boolean }) => {
      const pref: ModelPreference = opts.act
        ? actTierFor(mode as WotannMode)
        : getModelPreference(mode as WotannMode);
      process.stdout.write(`tier=${pref.tier} mode=${pref.mode}\nrationale: ${pref.rationale}\n`);
      process.exit(0);
    });
}

// ── explore ──────────────────────────────────────────────────────────

interface ExplorerInput {
  readonly candidates: readonly Candidate[];
  readonly constraints: ReadonlyArray<{
    readonly name: string;
    readonly tokens: readonly string[];
    readonly threshold?: number;
    readonly cost?: number;
  }>;
}

function registerExplore(parent: Command): void {
  parent
    .command("explore <input>")
    .description("Constraint-guided candidate exploration (tokens-overlap demo)")
    .action(async (input: string) => {
      try {
        const raw = await fs.readFile(input, "utf8");
        const parsed = JSON.parse(raw) as ExplorerInput;
        const constraints: readonly NamedConstraint[] = parsed.constraints.map((c) => {
          const tokens = new Set(c.tokens.map((t) => t.toLowerCase()));
          return Object.freeze({
            name: c.name,
            estimatedCost: c.cost ?? 1,
            threshold: c.threshold ?? 0.5,
            fn: async (cand: Candidate): Promise<number> => {
              const candTokens = cand.content.toLowerCase().split(/\s+/);
              const matches = candTokens.filter((t) => tokens.has(t)).length;
              return Math.min(1, matches / tokens.size);
            },
          });
        });
        const r = await exploreWithConstraints(parsed.candidates, constraints);
        process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
        process.exit(0);
      } catch (err) {
        process.stderr.write(`explore failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}

// ── memory-mcp ───────────────────────────────────────────────────────

function memoryFs(): MemoryMcpFs {
  // Production fs shim — uses real disk path via node:fs
  return {
    readFile: async (path) => {
      try {
        return await fs.readFile(path, "utf8");
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e.code === "ENOENT") return null;
        throw err;
      }
    },
    appendFile: async (path, content) => {
      await fs.appendFile(path, content, "utf8");
    },
    writeFile: async (path, content) => {
      await fs.writeFile(path, content, "utf8");
    },
    mkdirRecursive: async (path) => {
      await fs.mkdir(path, { recursive: true });
    },
  };
}

function registerMemoryMcp(parent: Command): void {
  const cmd = parent.command("memory-mcp").description("Codex-style MCP memory store CLI");

  cmd
    .command("list")
    .option("--filter <text>")
    .option("--limit <n>")
    .action(async (opts: { filter?: string; limit?: string }) => {
      const r = await memoryList({
        fs: memoryFs(),
        ...(opts.filter ? { filter: opts.filter } : {}),
        ...(opts.limit ? { limit: Number.parseInt(opts.limit, 10) } : {}),
      });
      process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      process.exit(r.ok ? 0 : 1);
    });

  cmd.command("read <id>").action(async (id: string) => {
    const r = await memoryRead({ fs: memoryFs(), id });
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    process.exit(r.ok ? 0 : 1);
  });

  cmd
    .command("write <id> <content>")
    .option("--tags <list>", "Comma-separated tags")
    .action(async (id: string, content: string, opts: { tags?: string }) => {
      const tags = opts.tags
        ? opts.tags
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : undefined;
      const r = await memoryWrite({
        fs: memoryFs(),
        id,
        content,
        ...(tags ? { tags } : {}),
      });
      process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      process.exit(r.ok ? 0 : 1);
    });

  cmd.command("delete <id>").action(async (id: string) => {
    const r = await memoryDelete({ fs: memoryFs(), id });
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    process.exit(r.ok ? 0 : 1);
  });

  cmd
    .command("tools")
    .description("Print MCP tool descriptors for memory.* tools")
    .action(() => {
      process.stdout.write(`${JSON.stringify(buildMcpToolDefs(), null, 2)}\n`);
      process.exit(0);
    });
}

// ── kanban ───────────────────────────────────────────────────────────

interface KanbanFile {
  readonly actions: readonly KanbanAction[];
}

function registerKanban(parent: Command): void {
  parent
    .command("kanban <input>")
    .description("Render an agent-Kanban board from an actions JSON file")
    .action(async (input: string) => {
      try {
        const raw = await fs.readFile(input, "utf8");
        const parsed = JSON.parse(raw) as KanbanFile;
        let state = createKanban();
        for (const action of parsed.actions) state = applyAction(state, action);
        process.stdout.write(`${renderTextBoard(state)}\n`);
        process.exit(0);
      } catch (err) {
        process.stderr.write(`kanban failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}

// ── review-pipeline ──────────────────────────────────────────────────

interface ReviewInput {
  readonly patchSource: string;
  readonly workspaceRoot: string;
  readonly reviewerLabels: readonly string[]; // we synthesize fake reviewers per label
  readonly fakeResponses?: readonly string[];
}

function registerReviewPipeline(parent: Command): void {
  parent
    .command("review-pipeline <input>")
    .description("Run a review-pipeline composition demo (uses fake reviewers)")
    .action(async (input: string) => {
      try {
        const raw = await fs.readFile(input, "utf8");
        const parsed = JSON.parse(raw) as ReviewInput;
        const responses = parsed.fakeResponses ?? parsed.reviewerLabels.map((l) => `${l}: APPROVE`);
        const reviewers = parsed.reviewerLabels.map((label, i) => ({
          id: label,
          fn: async (): Promise<string> => responses[i] ?? "APPROVE",
        }));
        const req: ReviewPipelineRequest = {
          patchSource: parsed.patchSource,
          workspaceRoot: parsed.workspaceRoot,
          reviewers,
        };
        const result = await runReviewPipeline(req);
        process.stdout.write(`${renderReviewSummary(result)}\n`);
        process.exit(result.status === "ok" ? 0 : 1);
      } catch (err) {
        process.stderr.write(`review-pipeline failed: ${(err as Error).message}\n`);
        process.exit(1);
      }
    });
}

// ── seatbelt ─────────────────────────────────────────────────────────

function buildPresets(): Readonly<Record<string, SeatbeltPolicy>> {
  const root = process.cwd();
  return Object.freeze({
    "read-only": READ_ONLY_WORKSPACE_POLICY(root),
    "read-write": READ_WRITE_WORKSPACE_POLICY(root),
    "net-offline": NET_OFFLINE_POLICY(root),
    install: INSTALL_POLICY(root),
  });
}

function registerSeatbelt(parent: Command): void {
  const cmd = parent.command("seatbelt").description("macOS Apple Seatbelt SBPL policy generator");
  cmd
    .command("list")
    .description("List built-in preset policies")
    .action(() => {
      const presets = buildPresets();
      for (const name of Object.keys(presets)) process.stdout.write(`  ${name}\n`);
      process.exit(0);
    });
  cmd
    .command("render <preset>")
    .description("Render a preset policy as canonical SBPL text")
    .action((preset: string) => {
      const presets = buildPresets();
      const p = presets[preset];
      if (!p) {
        process.stderr.write(
          `unknown preset: ${preset}; choose from ${Object.keys(presets).join(", ")}\n`,
        );
        process.exit(2);
      }
      process.stdout.write(`${renderSbpl(p)}\n`);
      process.exit(0);
    });
  cmd
    .command("custom-deny-default")
    .description("Render a minimal default-deny policy (no allows)")
    .action(() => {
      const p = buildSeatbeltPolicy({ defaultDeny: true, allows: [] });
      process.stdout.write(`${renderSbpl(p)}\n`);
      process.exit(0);
    });
}

// ── harden ───────────────────────────────────────────────────────────

function registerHarden(parent: Command): void {
  parent
    .command("harden")
    .description("Strip dangerous env vars from this process (Codex pre-main port)")
    .option("--values", "Include stripped values in the report (NOT for production logs)")
    .action((opts: { values?: boolean }) => {
      const r = hardenProcess({ includeValues: opts.values });
      process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      process.exit(0);
    });
}

// ── risk-check ───────────────────────────────────────────────────────

function registerRiskCheck(parent: Command): void {
  parent
    .command("risk-check <task>")
    .description("Classify a turn's risk + auto-verify decision (auto-verify-policy)")
    .option("--draft <text>", "Draft response (default: empty)")
    .option("--hint <list>", "Comma-separated hints (production-tag/destructive/auth/...)")
    .action((task: string, opts: { draft?: string; hint?: string }) => {
      const hints = opts.hint
        ? opts.hint
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : undefined;
      const turn: TurnArtifact = {
        userTask: task,
        draftResponse: opts.draft ?? "",
        ...(hints ? { hints } : {}),
      };
      const decision = decideAutoVerify(turn);
      process.stdout.write(`${explainDecision(decision)}\n`);
      process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
      process.exit(0);
    });
}

// ── Registration ─────────────────────────────────────────────────────

export function registerExtrasWires(parent: Command): void {
  registerModeTier(parent);
  registerExplore(parent);
  registerMemoryMcp(parent);
  registerKanban(parent);
  registerReviewPipeline(parent);
  registerSeatbelt(parent);
  registerHarden(parent);
  registerRiskCheck(parent);
}
