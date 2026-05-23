/**
 * v3 capability slash commands backed by real runtime modules.
 *
 * These commands intentionally avoid "menu-only" scaffolding: each one
 * calls a production path that already powers another surface.
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { runPersonaCommand, type PersonaAction } from "../../../cli/commands/persona.js";
import { loadPlugins } from "../../../marketplace/plugin-loader.js";
import { addSandboxReadDir, setupDefaultSandbox } from "../../../sandbox/user-policy-config.js";
import { TUIVoiceController } from "../../voice-controller.js";
import { resolveWotannHomeSubdir } from "../../../utils/wotann-home.js";
import type { SlashCommand, SlashContext, SlashHandler, SlashRouter } from "../index.js";

export type PetMode = "off" | "raven";

export interface CapabilityCommandAccessor {
  readonly getPetMode?: () => PetMode;
  readonly setPetMode?: (mode: PetMode) => void;
}

interface SurfaceDescriptor {
  readonly id: string;
  readonly label: string;
  readonly path: string;
}

const SURFACES: readonly SurfaceDescriptor[] = Object.freeze([
  { id: "cli", label: "CLI", path: "src/index.ts" },
  { id: "tui", label: "TUI", path: "src/ui/components/v3/AppV3.tsx" },
  { id: "desktop", label: "Desktop", path: "desktop-app/src-tauri/tauri.conf.json" },
  { id: "ios", label: "iOS", path: "ios/WOTANN" },
  { id: "android", label: "Android", path: "android" },
]);

function workingDirectory(ctx: SlashContext): string {
  return ctx.getWorkingDirectory?.() ?? process.cwd();
}

const sandboxAddReadDirHandler: SlashHandler = (_ctx, _arg) => {
  const arg = _arg.trim();
  if (arg.length === 0) {
    return { ok: false, reason: "Usage: /sandbox-add-read-dir <directory>" };
  }
  try {
    const result = addSandboxReadDir({
      cwd: workingDirectory(_ctx),
      inputPath: arg,
    });
    return {
      ok: true,
      message:
        `Sandbox read allowlist updated (${result.config.readDirs.length} director` +
        `${result.config.readDirs.length === 1 ? "y" : "ies"}).\n` +
        `Saved to ${result.configPath}\n` +
        result.config.readDirs.map((dir) => `  - ${dir}`).join("\n"),
    };
  } catch (err) {
    return { ok: false, reason: `Could not add sandbox read dir: ${describeError(err)}` };
  }
};

const setupDefaultSandboxHandler: SlashHandler = (ctx, arg) => {
  const target = arg.trim().length > 0 ? arg.trim() : ".";
  try {
    const result = setupDefaultSandbox({
      workingDirectory: resolve(workingDirectory(ctx), target),
    });
    return {
      ok: true,
      message:
        `Default sandbox policy ready.\n` +
        `Backend chain: ${result.config.defaultBackendChain.join(" -> ")}\n` +
        `Read allowlist:\n${result.config.readDirs.map((dir) => `  - ${dir}`).join("\n")}\n` +
        `Saved to ${result.configPath}`,
    };
  } catch (err) {
    return { ok: false, reason: `Could not set up default sandbox: ${describeError(err)}` };
  }
};

const pluginsHandler: SlashHandler = () => {
  const root = resolveWotannHomeSubdir("plugins");
  const result = loadPlugins({ pluginsRoot: root, qualifyNames: true });
  if (!result.ok) {
    return { ok: false, reason: `Plugin scan failed for ${root}: ${result.error}` };
  }
  if (result.plugins.length === 0) {
    const skipped =
      result.skipped.length > 0
        ? `\nSkipped:\n${result.skipped.map((s) => `  - ${s.dir}: ${s.reason}`).join("\n")}`
        : "";
    return {
      ok: true,
      message: `No local plugins installed in ${root}.${skipped}`,
    };
  }
  const lines: string[] = [`Plugins in ${root}:`];
  for (const plugin of result.plugins) {
    lines.push(`  ${plugin.name} (${plugin.bins.length} bin${plugin.bins.length === 1 ? "" : "s"})`);
    for (const bin of plugin.bins) {
      lines.push(`    - ${bin.name}: ${bin.executable}`);
    }
  }
  if (result.skipped.length > 0) {
    lines.push("");
    lines.push("Skipped:");
    for (const skipped of result.skipped) lines.push(`  - ${skipped.dir}: ${skipped.reason}`);
  }
  return { ok: true, message: lines.join("\n") };
};

const appsHandler: SlashHandler = (ctx) => {
  const root = workingDirectory(ctx);
  const lines = ["WOTANN surfaces detected from this checkout:"];
  for (const surface of SURFACES) {
    const fullPath = join(root, surface.path);
    lines.push(
      `  ${existsSync(fullPath) ? "[ok]" : "[missing]"} ${surface.label.padEnd(8)} ${surface.path}`,
    );
  }
  return { ok: true, message: lines.join("\n") };
};

const realtimeHandler: SlashHandler = async (_ctx, arg) => {
  const requested = arg.trim().toLowerCase();
  if (requested.length > 0 && requested !== "status") {
    return { ok: false, reason: "Usage: /realtime [status]" };
  }
  const controller = new TUIVoiceController();
  const status = await controller.getStatus();
  return {
    ok: true,
    message:
      `Realtime voice status:\n` +
      `  enabled:    ${status.enabled ? "yes" : "no"}\n` +
      `  listening:  ${status.listening ? "yes" : "no"}\n` +
      `  STT:        ${status.stt ?? "unavailable"}\n` +
      `  TTS:        ${status.tts ?? "unavailable"}\n` +
      `  canListen:  ${status.canListen ? "yes" : "no"}\n` +
      `  canSpeak:   ${status.canSpeak ? "yes" : "no"}`,
  };
};

const personalityHandler: SlashHandler = async (ctx, arg) => {
  const { action, name } = parsePersonalityArgs(arg);
  const result = await runPersonaCommand({
    action,
    ...(name !== undefined ? { name } : {}),
    wotannDir: join(workingDirectory(ctx), ".wotann"),
  });
  if (!result.success) {
    return { ok: false, reason: result.error ?? "Personality command failed." };
  }
  return { ok: true, message: result.lines.join("\n") };
};

const titleHandler: SlashHandler = (ctx, arg) => {
  const title = arg.trim();
  if (title.length === 0) {
    const current = ctx.getSessionTitle?.();
    return {
      ok: true,
      message: current !== undefined && current.length > 0 ? `Session title: ${current}` : "No title set.",
    };
  }
  if (typeof ctx.setSessionTitle !== "function") {
    return { ok: false, reason: "Session title is not wired in this shell." };
  }
  ctx.setSessionTitle(title);
  return { ok: true, message: `Session title set: ${title}` };
};

function buildPetsHandler(accessor: CapabilityCommandAccessor): SlashHandler {
  return (_ctx, arg) => {
    const requested = arg.trim().toLowerCase();
    const current = accessor.getPetMode?.() ?? "off";
    if (requested.length === 0 || requested === "status") {
      return {
        ok: true,
        message:
          `Pet companion: ${current}\n` +
          "Usage: /pets raven | /pets off | /pets status",
      };
    }
    const next: PetMode | null =
      requested === "raven" || requested === "on" ? "raven" : requested === "off" ? "off" : null;
    if (next === null) {
      return { ok: false, reason: "Usage: /pets raven | /pets off | /pets status" };
    }
    if (typeof accessor.setPetMode !== "function") {
      return { ok: false, reason: "Pet companion mode is not wired in this shell." };
    }
    accessor.setPetMode(next);
    return {
      ok: true,
      message:
        next === "raven"
          ? "Raven companion enabled. It appears above the composer while idle."
          : "Pet companion disabled.",
    };
  };
}

function parsePersonalityArgs(arg: string): { readonly action: PersonaAction; readonly name?: string } {
  const tokens = arg
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  const action = tokens[0];
  if (action === undefined || action === "active") return { action: "active" };
  if (action === "list" || action === "init") return { action };
  if (action === "show" || action === "switch") {
    return { action, ...(tokens[1] !== undefined ? { name: tokens[1] } : {}) };
  }
  return { action: "show", name: action };
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function buildV3CapabilityCommands(
  accessor: CapabilityCommandAccessor = {},
): readonly SlashCommand[] {
  return Object.freeze([
    {
      id: "/sandbox-add-read-dir",
      description: "Allow an existing directory to be read by default sandbox policy",
      category: "Execution",
      handler: sandboxAddReadDirHandler,
    },
    {
      id: "/setup-default-sandbox",
      description: "Persist Docker -> local default sandbox policy for this workspace",
      category: "Execution",
      handler: setupDefaultSandboxHandler,
    },
    {
      id: "/apps",
      description: "Show which WOTANN app surfaces exist in this checkout",
      category: "Diagnostics",
      handler: appsHandler,
    },
    {
      id: "/plugins",
      description: "List installed local plugins and executable bins",
      category: "Tools",
      handler: pluginsHandler,
    },
    {
      id: "/realtime",
      description: "Show realtime voice capability status",
      category: "Diagnostics",
      handler: realtimeHandler,
    },
    {
      id: "/personality",
      description: "Inspect or switch active persona (`list`, `show`, `switch`, `init`)",
      category: "Config",
      handler: personalityHandler,
    },
    {
      id: "/title",
      description: "Show or set the current TUI session title",
      category: "Session",
      handler: titleHandler,
    },
    {
      id: "/pets",
      description: "Show or toggle the idle raven companion",
      category: "Config",
      handler: buildPetsHandler(accessor),
    },
  ]);
}

export const V3_CAPABILITY_COMMANDS: readonly SlashCommand[] = buildV3CapabilityCommands();

export function registerV3CapabilityCommands(
  router: SlashRouter,
  accessor: CapabilityCommandAccessor = {},
): void {
  for (const cmd of buildV3CapabilityCommands(accessor)) router.register(cmd);
}
