import type { ShellStateAccessor } from "../ui/slash-commands/handlers/v3-intrinsics.js";
import type { SlashCommand } from "../ui/slash-commands/index.js";
import { CODEX_PARITY_COMMANDS } from "../ui/slash-commands/handlers/codex-parity.js";
import { CROSS_SURFACE_COMMANDS } from "../ui/slash-commands/handlers/cross-surface.js";
import { TERMINAL_COMMANDS } from "../ui/slash-commands/handlers/terminal.js";
import { buildV3IntrinsicCommands } from "../ui/slash-commands/handlers/v3-intrinsics.js";
import { createSlashRouter } from "../ui/slash-commands/index.js";
import { AGENT_TOOL_DEFINITIONS } from "../tools/agent-tools.js";
import { createDefaultPaletteCommands, type PaletteActionCallbacks } from "../desktop/command-palette.js";
import { DEFAULT_SHORTCUTS } from "../desktop/keyboard-shortcuts.js";
import { DEFAULT_TRAY_ACTIONS } from "../desktop/types.js";

export type AffordanceSurface = "cli" | "tui" | "desktop" | "ios" | "android" | "mcp" | "daemon";
export type AffordanceKind =
  | "command"
  | "slash"
  | "palette"
  | "menu"
  | "shortcut"
  | "tray"
  | "rpc"
  | "tool";

export interface AffordanceRoute {
  readonly surface: AffordanceSurface;
  readonly kind: AffordanceKind;
  readonly command?: string;
  readonly path?: string;
  readonly os?: readonly ("macos" | "linux" | "windows" | "ios" | "android")[];
}

export interface AffordanceEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly routes: readonly AffordanceRoute[];
  readonly internalOnly?: boolean;
}

export interface AffordanceFilter {
  readonly surface?: AffordanceSurface;
  readonly kind?: AffordanceKind;
  readonly includeInternal?: boolean;
}

export interface AffordanceDrift {
  readonly missing: readonly string[];
  readonly orphaned: readonly string[];
}

export interface SlashPromptSuggestion {
  readonly cmd: string;
  readonly desc: string;
}

const CLI_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze([
  cli("cli.start", "start", "Start interactive TUI", "Session"),
  cli("cli.init", "init", "Initialize .wotann/ workspace", "Session"),
  cli("cli.auth", "auth", "Provider authentication commands", "Config"),
  cli("cli.providers", "providers", "List providers with auth status", "Config"),
  cli("cli.models", "models", "List provider-default model tiers and auth status", "Config"),
  cli("cli.upgrade", "upgrade", "Detect install mode and upgrade WOTANN", "Config"),
  cli("cli.attach", "attach", "Attach the thin TUI to a running daemon session", "Session"),
  cli("cli.doctor", "doctor", "Health check", "Diagnostics"),
  cli("cli.run", "run", "Non-interactive mode with full harness intelligence", "Execution"),
  cli("cli.mcp", "mcp", "MCP server management", "Tools"),
  cli("cli.mcp.serve", "mcp serve", "Run WOTANN as a stdio MCP server", "Tools"),
  cli("cli.memory", "memory", "Memory operations", "Intelligence"),
  cli("cli.skills", "skills", "Skill management", "Intelligence"),
  cli("cli.daemon", "daemon", "KAIROS daemon management", "Execution"),
  cli("cli.engine", "engine", "Background runtime engine", "Execution"),
  cli("cli.affordances.list", "affordances list", "List registered user-facing affordances", "Diagnostics"),
]);

const TUI_SLASH_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze(buildAppV3SlashAffordances());
const AGENT_TOOL_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze(buildAgentToolAffordances());
const DESKTOP_PALETTE_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze(
  buildDesktopPaletteAffordances(),
);
const DESKTOP_SHORTCUT_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze(
  buildDesktopShortcutAffordances(),
);
const DESKTOP_TRAY_AFFORDANCES: readonly AffordanceEntry[] = Object.freeze(buildDesktopTrayAffordances());

export const AFFORDANCE_REGISTRY: readonly AffordanceEntry[] = Object.freeze([
  ...CLI_AFFORDANCES,
  ...TUI_SLASH_AFFORDANCES,
  ...AGENT_TOOL_AFFORDANCES,
  ...DESKTOP_PALETTE_AFFORDANCES,
  ...DESKTOP_SHORTCUT_AFFORDANCES,
  ...DESKTOP_TRAY_AFFORDANCES,
]);

export function listAffordances(filter: AffordanceFilter = {}): readonly AffordanceEntry[] {
  const includeInternal = filter.includeInternal === true;
  return AFFORDANCE_REGISTRY.filter((entry) => {
    if (!includeInternal && entry.internalOnly === true) return false;
    if (filter.surface !== undefined && !entry.routes.some((route) => route.surface === filter.surface)) {
      return false;
    }
    if (filter.kind !== undefined && !entry.routes.some((route) => route.kind === filter.kind)) {
      return false;
    }
    return true;
  });
}

export function buildSlashPromptSuggestions(): readonly SlashPromptSuggestion[] {
  return listAffordances({ surface: "tui", kind: "slash" })
    .map((entry) => {
      const slashRoute = entry.routes.find((route) => route.surface === "tui" && route.kind === "slash");
      return {
        cmd: slashRoute?.command ?? `/${entry.id.replace(/^tui\.slash\./, "")}`,
        desc: entry.description,
      };
    })
    .filter((entry, index, entries) => entries.findIndex((candidate) => candidate.cmd === entry.cmd) === index);
}

export function listAppV3SlashCommandIds(): readonly string[] {
  return listAppV3SlashCommands().flatMap((cmd) => [cmd.id, ...(cmd.aliases ?? [])]);
}

export function listAgentToolNames(): readonly string[] {
  return AGENT_TOOL_DEFINITIONS.map((tool) => tool.name);
}

export function listDesktopPaletteCommandIds(): readonly string[] {
  return listDesktopPaletteCommands().map((command) => command.id);
}

export function listDesktopShortcutIds(): readonly string[] {
  return DEFAULT_SHORTCUTS.map((shortcut) => shortcut.id);
}

export function listDesktopTrayActionIds(): readonly string[] {
  return DEFAULT_TRAY_ACTIONS.map((action) => action.id);
}

export function normalizeSlashUsage(usage: string): string {
  const canonical = usage.trim().split(/\s+/)[0] ?? "";
  return canonical.startsWith("/") ? canonical : `/${canonical}`;
}

export function renderAffordanceList(entries: readonly AffordanceEntry[]): string {
  if (entries.length === 0) return "(no affordances)";
  const commandWidth = Math.max(
    ...entries.map((entry) => Math.max(...entry.routes.map((route) => route.command?.length ?? 0))),
  );
  const surfaceWidth = Math.max(...entries.map((entry) => entry.routes[0]?.surface.length ?? 0));
  return entries
    .map((entry) => {
      const primary = entry.routes[0];
      const surface = (primary?.surface ?? "").padEnd(surfaceWidth);
      const command = (primary?.command ?? entry.id).padEnd(commandWidth);
      return `${surface}  ${command}  ${entry.description}`;
    })
    .join("\n");
}

export function findSlashAffordanceDrift(
  actualSlashCommandIds: readonly string[],
  registryEntries: readonly AffordanceEntry[] = AFFORDANCE_REGISTRY,
): AffordanceDrift {
  const registered = new Set(
    registryEntries
      .filter((entry) => entry.routes.some((route) => route.surface === "tui" && route.kind === "slash"))
      .flatMap((entry) => entry.routes.map((route) => route.command).filter(isString)),
  );
  const actual = new Set(actualSlashCommandIds.map(normalizeSlashUsage));
  const missing = [...actual].filter((id) => !registered.has(id)).sort();
  const orphaned = [...registered].filter((id) => !actual.has(id)).sort();
  return { missing, orphaned };
}

export function findToolAffordanceDrift(
  actualToolNames: readonly string[],
  registryEntries: readonly AffordanceEntry[] = AFFORDANCE_REGISTRY,
): AffordanceDrift {
  const registered = new Set(
    registryEntries
      .filter((entry) => entry.routes.some((route) => route.kind === "tool"))
      .flatMap((entry) => entry.routes.map((route) => route.command).filter(isString)),
  );
  const actual = new Set(actualToolNames);
  const missing = [...actual].filter((name) => !registered.has(name)).sort();
  const orphaned = [...registered].filter((name) => !actual.has(name)).sort();
  return { missing, orphaned };
}

export function findDesktopPaletteAffordanceDrift(
  actualPaletteCommandIds: readonly string[],
  registryEntries: readonly AffordanceEntry[] = AFFORDANCE_REGISTRY,
): AffordanceDrift {
  return findDesktopAffordanceDrift("palette", actualPaletteCommandIds, registryEntries);
}

export function findDesktopShortcutAffordanceDrift(
  actualShortcutIds: readonly string[],
  registryEntries: readonly AffordanceEntry[] = AFFORDANCE_REGISTRY,
): AffordanceDrift {
  return findDesktopAffordanceDrift("shortcut", actualShortcutIds, registryEntries);
}

export function findDesktopTrayAffordanceDrift(
  actualTrayActionIds: readonly string[],
  registryEntries: readonly AffordanceEntry[] = AFFORDANCE_REGISTRY,
): AffordanceDrift {
  return findDesktopAffordanceDrift("tray", actualTrayActionIds, registryEntries);
}

export function findRpcAffordanceDrift(
  actualRpcMethods: readonly string[],
  registryEntries: readonly AffordanceEntry[],
): AffordanceDrift {
  const registered = new Set(
    registryEntries
      .filter((entry) => entry.routes.some((route) => route.surface === "daemon" && route.kind === "rpc"))
      .flatMap((entry) => entry.routes.map((route) => route.command).filter(isString)),
  );
  const actual = new Set(actualRpcMethods);
  const missing = [...actual].filter((method) => !registered.has(method)).sort();
  const orphaned = [...registered].filter((method) => !actual.has(method)).sort();
  return { missing, orphaned };
}

function cli(id: string, command: string, description: string, category: string): AffordanceEntry {
  return {
    id,
    title: command,
    description,
    category,
    routes: [{ surface: "cli", kind: "command", command: `wotann ${command}` }],
  };
}

function slash(id: string, usage: string, description: string, category: string): AffordanceEntry {
  return {
    id: `tui.slash.${id.slice(1)}`,
    title: usage,
    description,
    category,
    routes: [{ surface: "tui", kind: "slash", command: id }],
  };
}

function buildAppV3SlashAffordances(): readonly AffordanceEntry[] {
  return dedupeById(
    listAppV3SlashCommands().flatMap((cmd) => {
      const canonical = slash(cmd.id, cmd.id, cmd.description, cmd.category);
      const aliases = (cmd.aliases ?? []).map((alias) =>
        slash(alias, alias, `Alias for ${cmd.id}: ${cmd.description}`, cmd.category),
      );
      return [canonical, ...aliases];
    }),
  );
}

function buildAgentToolAffordances(): readonly AffordanceEntry[] {
  return AGENT_TOOL_DEFINITIONS.map((tool) => ({
    id: `agent.tool.${tool.name}`,
    title: tool.name,
    description: tool.description,
    category: "Tools",
    routes: [
      { surface: "tui", kind: "tool", command: tool.name },
      { surface: "daemon", kind: "tool", command: tool.name },
    ],
  }));
}

function buildDesktopPaletteAffordances(): readonly AffordanceEntry[] {
  return listDesktopPaletteCommands().map((command) => ({
    id: `desktop.palette.${command.id}`,
    title: command.label,
    description: command.description,
    category: command.category,
    routes: [
      {
        surface: "desktop",
        kind: "palette",
        command: command.id,
        ...(command.shortcut ? { path: command.shortcut } : {}),
      },
    ],
  }));
}

function buildDesktopShortcutAffordances(): readonly AffordanceEntry[] {
  return DEFAULT_SHORTCUTS.map((shortcut) => ({
    id: `desktop.shortcut.${shortcut.id}`,
    title: shortcut.label,
    description: shortcut.action,
    category: shortcut.scope,
    routes: [
      {
        surface: "desktop",
        kind: "shortcut",
        command: shortcut.id,
        path: shortcut.keys,
        os: ["macos", "linux", "windows"],
      },
    ],
  }));
}

function buildDesktopTrayAffordances(): readonly AffordanceEntry[] {
  return DEFAULT_TRAY_ACTIONS.map((action) => ({
    id: `desktop.tray.${action.id}`,
    title: action.label,
    description: `Tray quick action dispatches ${action.command}`,
    category: "tray",
    routes: [
      {
        surface: "desktop",
        kind: "tray",
        command: action.id,
        path: action.command,
        os: ["macos", "linux", "windows"],
      },
    ],
  }));
}

function listAppV3SlashCommands(): readonly SlashCommand[] {
  const router = createSlashRouter();
  const shellState: ShellStateAccessor = {
    getModel: () => "model",
    getProvider: () => "provider",
    getMode: () => "ask",
    listProviders: () => [],
    listCommands: () => router.list().map((cmd) => ({ id: cmd.id, description: cmd.description })),
    clearTranscript: () => {},
  };
  for (const cmd of buildV3IntrinsicCommands(shellState)) router.register(cmd);
  for (const cmd of TERMINAL_COMMANDS) router.register(cmd);
  for (const cmd of CODEX_PARITY_COMMANDS) router.register(cmd);
  for (const cmd of CROSS_SURFACE_COMMANDS) router.register(cmd);
  return router.list();
}

function listDesktopPaletteCommands() {
  const noop = () => {};
  const callbacks: PaletteActionCallbacks = {
    enhancePrompt: noop,
    newConversation: noop,
    clearHistory: noop,
    openSettings: noop,
    switchModel: noop,
    toggleMode: noop,
    showCost: noop,
    showMemory: noop,
    showProviders: noop,
    showHelp: noop,
    showHealth: noop,
    showFleet: noop,
    compactContext: noop,
  };
  return createDefaultPaletteCommands(callbacks);
}

function findDesktopAffordanceDrift(
  kind: "palette" | "shortcut" | "tray",
  actualIds: readonly string[],
  registryEntries: readonly AffordanceEntry[],
): AffordanceDrift {
  const registered = new Set(
    registryEntries
      .filter((entry) => entry.routes.some((route) => route.surface === "desktop" && route.kind === kind))
      .flatMap((entry) => entry.routes.map((route) => route.command).filter(isString)),
  );
  const actual = new Set(actualIds);
  const missing = [...actual].filter((id) => !registered.has(id)).sort();
  const orphaned = [...registered].filter((id) => !actual.has(id)).sort();
  return { missing, orphaned };
}

function dedupeById(entries: readonly AffordanceEntry[]): readonly AffordanceEntry[] {
  const seen = new Set<string>();
  const out: AffordanceEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
