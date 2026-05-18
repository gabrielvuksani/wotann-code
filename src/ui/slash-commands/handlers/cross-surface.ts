/**
 * Cross-surface slash handlers — `/see` and `/computer-use`.
 *
 * The corresponding CLI verbs (`wotann see <path>`, `wotann computer-use
 * <action>`) already exist. Per the cross-surface parity matrix
 * (docs/audit-2026-05-16/cross-surface-matrix.md) the same capabilities
 * must surface in TUI too — so power users can introspect vision /
 * dispatch a desktop action without dropping out of the agent loop.
 *
 * Honest dry-run by default (matches the CLI verb): `/computer-use click 100 200`
 * prints the normalized action envelope. Live execution still goes
 * through `wotann computer-use ... --execute` so the safety contract
 * (daemon-reachable check, permission gating) is exercised in one
 * place.
 *
 * QB#6 honest fallback: empty arg returns a usage message, never a
 * fake success. Filesystem errors and MIME-reject errors surface as
 * structured `ok: false` results — never silently dropped.
 *
 * QB#7 per-call state: each handler invocation reads the arg fresh.
 * No module-level cache.
 */

import type { SlashCommand, SlashRouter } from "../index.js";
import { fromPath } from "../../../vision/ingest.js";

// ── /see — vision ingest probe ─────────────────────────────────────────────

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const seeHandler: SlashCommand = {
  id: "/see",
  description: "Probe a file via the vision pipeline (MIME + hash + size)",
  category: "Tools",
  handler: async (_ctx, arg) => {
    const path = arg.trim();
    if (path.length === 0) {
      return {
        ok: true,
        message:
          "Usage: /see <path>\n" +
          "Inspects a file via the vision pipeline. Prints kind, MIME, size, SHA-256.\n" +
          "Same surface as `wotann see <path>` from the shell.",
      };
    }
    const result = await fromPath(path);
    if (!result.ok) {
      return {
        ok: false,
        reason: `Vision ingest rejected ${path}: ${result.error}${
          result.detail !== undefined && result.detail.length > 0 ? ` (${result.detail})` : ""
        }`,
      };
    }
    const { kind, mime, sizeBytes, hash, filename } = result.input;
    const label = filename ?? path;
    // VisionInput.sizeBytes is optional in the schema (e.g. data-url
    // ingest skips size for non-buffer sources), so render "unknown"
    // rather than fabricating a "0 B" reading.
    const sizeLabel = sizeBytes === undefined ? "unknown" : formatBytes(sizeBytes);
    return {
      ok: true,
      message:
        `Vision ingest OK — ${label}\n` +
        `  kind:    ${kind}\n` +
        `  mime:    ${mime}\n` +
        `  size:    ${sizeLabel}\n` +
        `  sha256:  ${hash}`,
    };
  },
};

// ── /computer-use — desktop-action dry-run preview ────────────────────────

interface ParsedComputerAction {
  readonly subcommand: string;
  readonly args: readonly string[];
}

function parseComputerUse(arg: string): ParsedComputerAction | null {
  const tokens = arg.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const [head, ...rest] = tokens;
  if (head === undefined) return null;
  return { subcommand: head.toLowerCase(), args: rest };
}

const COMPUTER_USE_HELP =
  "Usage: /computer-use <subcommand> [args...]\n" +
  "Subcommands:\n" +
  "  click <x> <y>          — single left-click at coords\n" +
  "  type <text>            — keyboard input string\n" +
  "  key <combo>            — modifier+key combo (e.g. cmd+c)\n" +
  "  screenshot             — capture current screen\n" +
  "  wait <ms>              — sleep N milliseconds\n" +
  "  scroll <x> <y> <delta> — wheel scroll at coords\n" +
  "  repertoire             — list known action sequences\n" +
  "  replay <file>          — replay a recorded session\n" +
  "TUI mode dry-runs by default. Pass --execute via the CLI verb\n" +
  "`wotann computer-use ...` to actually fire host input.";

const computerUseHandler: SlashCommand = {
  id: "/computer-use",
  description: "Preview a desktop-control action (dry-run; live via CLI --execute)",
  category: "Tools",
  handler: (_ctx, arg) => {
    const parsed = parseComputerUse(arg);
    if (parsed === null) {
      return { ok: true, message: COMPUTER_USE_HELP };
    }
    const { subcommand, args } = parsed;
    switch (subcommand) {
      case "click": {
        if (args.length !== 2) {
          return { ok: false, reason: "click expects 2 args: /computer-use click <x> <y>" };
        }
        const x = Number(args[0]);
        const y = Number(args[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return {
            ok: false,
            reason: `click: coordinates must be numbers (got ${args[0]}, ${args[1]})`,
          };
        }
        return {
          ok: true,
          message:
            `[dry-run] click at (${x}, ${y})\n` +
            `Live: \`wotann computer-use click ${x} ${y} --execute\``,
        };
      }
      case "type": {
        const text = args.join(" ");
        if (text.length === 0) {
          return { ok: false, reason: "type expects a string: /computer-use type <text>" };
        }
        return {
          ok: true,
          message:
            `[dry-run] type ${JSON.stringify(text)} (${text.length} chars)\n` +
            `Live: \`wotann computer-use type ${JSON.stringify(text)} --execute\``,
        };
      }
      case "key": {
        if (args.length !== 1) {
          return { ok: false, reason: "key expects 1 arg: /computer-use key <combo>" };
        }
        const combo = args[0] ?? "";
        return {
          ok: true,
          message:
            `[dry-run] key combo ${JSON.stringify(combo)}\n` +
            `Live: \`wotann computer-use key ${combo} --execute\``,
        };
      }
      case "screenshot": {
        return {
          ok: true,
          message: `[dry-run] screenshot\nLive: \`wotann computer-use screenshot --execute\``,
        };
      }
      case "wait": {
        if (args.length !== 1) {
          return { ok: false, reason: "wait expects 1 arg: /computer-use wait <ms>" };
        }
        const ms = Number(args[0]);
        if (!Number.isFinite(ms) || ms < 0) {
          return { ok: false, reason: `wait: ms must be a non-negative number (got ${args[0]})` };
        }
        return {
          ok: true,
          message: `[dry-run] wait ${ms}ms\nLive: \`wotann computer-use wait ${ms} --execute\``,
        };
      }
      case "scroll": {
        if (args.length !== 3) {
          return {
            ok: false,
            reason: "scroll expects 3 args: /computer-use scroll <x> <y> <delta>",
          };
        }
        const x = Number(args[0]);
        const y = Number(args[1]);
        const d = Number(args[2]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(d)) {
          return { ok: false, reason: "scroll: all args must be numbers" };
        }
        return {
          ok: true,
          message:
            `[dry-run] scroll at (${x}, ${y}) delta=${d}\n` +
            `Live: \`wotann computer-use scroll ${x} ${y} ${d} --execute\``,
        };
      }
      case "repertoire": {
        return {
          ok: true,
          message:
            `[dry-run] would list known action repertoires.\n` +
            `Live: \`wotann computer-use repertoire\` from the shell.`,
        };
      }
      case "replay": {
        if (args.length !== 1) {
          return { ok: false, reason: "replay expects 1 arg: /computer-use replay <file>" };
        }
        const file = args[0] ?? "";
        return {
          ok: true,
          message: `[dry-run] would replay ${file}\nLive: \`wotann computer-use replay ${file} --execute\``,
        };
      }
      default:
        return {
          ok: false,
          reason: `Unknown subcommand: ${subcommand}\n${COMPUTER_USE_HELP}`,
        };
    }
  },
};

// ── Public surface ────────────────────────────────────────────────────────

// ── /shell-version — introspect active TUI shell + opt-out hint ───────────

/**
 * Report the active TUI shell. WOTANN has a SINGLE shell (V3); the
 * legacy/v2 shells and their resolvers were retired, so this is now a
 * static truthful answer rather than runtime introspection.
 */
const shellVersionHandler: SlashCommand = {
  id: "/shell-version",
  aliases: ["/tui-version"],
  description: "Show the active TUI shell",
  category: "Diagnostics",
  handler: () => ({
    ok: true,
    message:
      "Active TUI shell: V3 — the single, canonical shell.\n" +
      "The legacy and v2 shells were retired; there is nothing to switch.",
  }),
};

// ── /model-info — surface model-size classifier + amplifier config ────────

/**
 * Mirrors `wotann model-info <id>` (7868896) inside the TUI. Argless
 * form returns usage; with a model id it returns tier + amplifier
 * profile + recommended AmplifierConfig. Pure local lookup — no
 * daemon call.
 */
const modelInfoHandler: SlashCommand = {
  id: "/model-info",
  aliases: ["/model-size"],
  description: "Show size tier + amplifier profile + recommended config for a model id",
  category: "Diagnostics",
  handler: async (_ctx, arg) => {
    const modelId = arg.trim();
    if (modelId.length === 0) {
      return {
        ok: true,
        message:
          "Usage: /model-info <modelId>\n" +
          "Inspects size tier + amplifier profile + recommended config.\n" +
          "Same surface as `wotann model-info <modelId>` from the shell.",
      };
    }
    const [{ classifyModelSize, getAmplifierProfile }, { getAmplifierConfigForModel }] =
      await Promise.all([
        import("../../../providers/model-size-classifier.js"),
        import("../../../intelligence/amplifier-config-selector.js"),
      ]);
    const classification = classifyModelSize(modelId);
    const profile = getAmplifierProfile(modelId);
    const config = getAmplifierConfigForModel(modelId);
    const lines = [
      `Model: ${modelId}`,
      `Tier:  ${classification.tier.toUpperCase()}`,
      `Reason: ${classification.reason}`,
      `Params (B): ${classification.paramsB ?? "unknown"}`,
      ``,
      `Amplifier profile:`,
      `  reasoningBudgetMultiplier  ${profile.reasoningBudgetMultiplier}x`,
      `  verifierSamplingRate       ${profile.verifierSamplingRate}`,
      `  toolRetryBudget            ${profile.toolRetryBudget}`,
      `  contextFoldRatio           ${profile.contextFoldRatio}`,
      `  eagerInputSanitize         ${profile.eagerInputSanitize}`,
      `  toolOutputCharLimit        ${profile.toolOutputCharLimit} chars`,
      ``,
      `Recommended AmplifierConfig:`,
      `  mandatoryRetrieval         ${config.mandatoryRetrieval}`,
      `  reasoningBudgetMultiplier  ${config.reasoningBudgetMultiplier}x`,
    ];
    return { ok: true, message: lines.join("\n") };
  },
};

export const CROSS_SURFACE_COMMANDS: readonly SlashCommand[] = [
  seeHandler,
  computerUseHandler,
  shellVersionHandler,
  modelInfoHandler,
];

export function registerCrossSurfaceCommands(router: SlashRouter): void {
  for (const cmd of CROSS_SURFACE_COMMANDS) {
    router.register(cmd);
  }
}
