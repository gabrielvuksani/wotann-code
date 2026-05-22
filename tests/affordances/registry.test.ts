import { describe, expect, it } from "vitest";
import { runAffordanceChecks } from "../../src/affordances/checks.js";
import {
  buildSlashPromptSuggestions,
  findDesktopPaletteAffordanceDrift,
  findDesktopShortcutAffordanceDrift,
  findDesktopTrayAffordanceDrift,
  findRpcAffordanceDrift,
  findToolAffordanceDrift,
  findSlashAffordanceDrift,
  listAgentToolNames,
  listAffordances,
  normalizeSlashUsage,
  renderAffordanceList,
} from "../../src/affordances/registry.js";
import { buildKairosRpcAffordances, listKairosRpcMethods } from "../../src/affordances/runtime-rpc.js";
import { createSlashRouter } from "../../src/ui/slash-commands/index.js";
import { buildV3IntrinsicCommands, type ShellStateAccessor } from "../../src/ui/slash-commands/handlers/v3-intrinsics.js";
import { TERMINAL_COMMANDS } from "../../src/ui/slash-commands/handlers/terminal.js";
import { CODEX_PARITY_COMMANDS } from "../../src/ui/slash-commands/handlers/codex-parity.js";
import { CROSS_SURFACE_COMMANDS } from "../../src/ui/slash-commands/handlers/cross-surface.js";

describe("affordance registry", () => {
  it("normalizes slash usages to dispatchable command ids", () => {
    expect(normalizeSlashUsage("/save [name]")).toBe("/save");
    expect(normalizeSlashUsage("help")).toBe("/help");
  });

  it("lists CLI and TUI affordances with filters", () => {
    const cli = listAffordances({ surface: "cli" });
    const tuiSlash = listAffordances({ surface: "tui", kind: "slash" });
    const desktopPalette = listAffordances({ surface: "desktop", kind: "palette" });
    const desktopShortcuts = listAffordances({ surface: "desktop", kind: "shortcut" });
    const desktopTray = listAffordances({ surface: "desktop", kind: "tray" });

    expect(cli.some((entry) => entry.id === "cli.affordances.list")).toBe(true);
    expect(tuiSlash.some((entry) => entry.routes.some((route) => route.command === "/help"))).toBe(true);
    expect(tuiSlash.some((entry) => entry.routes.some((route) => route.command === "/terminal-setup"))).toBe(true);
    expect(listAffordances({ kind: "tool" }).some((entry) => entry.routes.some((route) => route.command === "Bash"))).toBe(true);
    expect(desktopPalette.some((entry) => entry.routes.some((route) => route.command === "prompt-enhance"))).toBe(true);
    expect(desktopShortcuts.some((entry) => entry.routes.some((route) => route.command === "command-palette"))).toBe(true);
    expect(desktopTray.some((entry) => entry.routes.some((route) => route.command === "new-chat"))).toBe(true);
  });

  it("renders a human-readable affordance list", () => {
    const rendered = renderAffordanceList(
      listAffordances({ surface: "cli" }).filter((entry) => entry.id === "cli.affordances.list"),
    );

    expect(rendered).toContain("cli");
    expect(rendered).toContain("wotann affordances list");
  });

  it("feeds PromptInput slash suggestions from normalized affordances", () => {
    const suggestions = buildSlashPromptSuggestions();
    const commands = suggestions.map((entry) => entry.cmd);

    expect(commands).toContain("/terminal-setup");
    expect(commands).not.toContain("/save");
    expect(commands).not.toContain("/save [name]");
  });

  it("covers every live AppV3 slash-router command with a slash affordance", () => {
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

    const actual = router
      .list()
      .flatMap((cmd) => [cmd.id, ...(cmd.aliases ?? [])]);
    const drift = findSlashAffordanceDrift(actual);

    expect(drift.missing).toEqual([]);
    expect(drift.orphaned).toEqual([]);
  });

  it("fails the affordance check when a live slash command has no affordance", () => {
    const summary = runAffordanceChecks({ actualSlashCommands: ["/not-registered"] });

    expect(summary.passed).toBe(false);
    expect(summary.checks[0]?.failures).toEqual(["/not-registered"]);
  });

  it("passes the affordance check for the AppV3 slash router", () => {
    const summary = runAffordanceChecks();

    expect(summary.passed).toBe(true);
  });

  it("covers every agent tool definition with a tool affordance", () => {
    const drift = findToolAffordanceDrift(listAgentToolNames());

    expect(drift.missing).toEqual([]);
    expect(drift.orphaned).toEqual([]);
  });

  it("fails the affordance check when an agent tool has no affordance", () => {
    const summary = runAffordanceChecks({ actualToolNames: ["MissingTool"] });

    expect(summary.passed).toBe(false);
    expect(summary.checks.find((check) => check.id === "agent.tools.registry-coverage")?.failures).toEqual([
      "MissingTool",
    ]);
  });

  it("covers every default desktop palette command, shortcut, and tray action", () => {
    expect(findDesktopPaletteAffordanceDrift(["prompt-enhance", "open-settings"]).missing).toEqual([]);
    expect(findDesktopShortcutAffordanceDrift(["command-palette", "settings"]).missing).toEqual([]);
    expect(findDesktopTrayAffordanceDrift(["new-chat", "context"]).missing).toEqual([]);
  });

  it("fails the affordance check when a desktop affordance source drifts", () => {
    const summary = runAffordanceChecks({
      actualDesktopPaletteCommandIds: ["not-registered"],
      actualDesktopShortcutIds: ["missing-shortcut"],
      actualDesktopTrayActionIds: ["missing-tray"],
    });

    expect(summary.passed).toBe(false);
    expect(
      summary.checks.find((check) => check.id === "desktop.palette.registry-coverage")?.failures,
    ).toEqual(["not-registered"]);
    expect(
      summary.checks.find((check) => check.id === "desktop.shortcuts.registry-coverage")?.failures,
    ).toEqual(["missing-shortcut"]);
    expect(summary.checks.find((check) => check.id === "desktop.tray.registry-coverage")?.failures).toEqual([
      "missing-tray",
    ]);
  });

  it("generates daemon RPC affordances from the live KAIROS handler surface", () => {
    const methods = listKairosRpcMethods();
    const rpcAffordances = buildKairosRpcAffordances(methods);
    const drift = findRpcAffordanceDrift(methods, rpcAffordances);

    expect(methods).toContain("status");
    expect(methods).toContain("chat.send");
    expect(rpcAffordances.some((entry) => entry.routes.some((route) => route.command === "status"))).toBe(true);
    expect(drift.missing).toEqual([]);
    expect(drift.orphaned).toEqual([]);
  });

  it("detects an RPC method missing from the generated affordance entries", () => {
    const drift = findRpcAffordanceDrift(
      ["status", "missing.method"],
      buildKairosRpcAffordances(["status"]),
    );

    expect(drift.missing).toEqual(["missing.method"]);
  });
});
