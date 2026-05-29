/**
 * v3 TUI intrinsic slash handlers — `/model`, `/provider`, `/help`,
 * `/clear`, `/quit`, `/exit`, `/status`.
 *
 * The user-visible "slash command does nothing" bug had a single root
 * cause: AppV3's submit handler echoed `/model` into the transcript as
 * a user message instead of routing it through `slashRouter.dispatch()`.
 * Wiring dispatch is the fix; this file ships the missing intrinsic
 * handlers that the wire needs.
 *
 * Intrinsics read and mutate the live AppV3 shell through a tiny
 * accessor. Hosts that cannot mutate return explicit failures; the
 * production shell wires real model/provider state.
 *
 * Quality bars:
 *   - QB#6 honest fallback — every handler either returns a real
 *     message OR explains in plain text why mutation is unavailable.
 *     No silent successes.
 *   - QB#7 per-call state — the handlers close over a `ShellState`
 *     accessor passed in at registration time. No module-level mutable
 *     state.
 *   - QB#19 zombie-free — every command emitted by this file is
 *     exercised by `tests/ui/slash-commands/v3-intrinsics.test.ts`.
 */

import type { SlashCommand, SlashContext, SlashHandler } from "../index.js";

/**
 * Minimal accessor the AppV3 shell threads into the registration step so
 * the intrinsic handlers can read live model/provider/mode without taking
 * a hard React-state dependency. The accessor is called fresh on every
 * dispatch — never cached — so handler output always reflects the
 * latest shell state.
 */
export interface ShellStateAccessor {
  readonly getModel: () => string;
  readonly getProvider: () => string;
  readonly getMode: () => string;
  readonly listProviders: () => readonly { readonly name: string; readonly available: boolean }[];
  readonly listCommands: () => readonly { readonly id: string; readonly description: string }[];
  readonly getVimMode?: () => boolean;
  /** Replace the active model for subsequent runtime calls. */
  readonly setModel?: (model: string) => void;
  /** Replace the active provider for subsequent runtime calls. */
  readonly setProvider?: (provider: string) => void;
  /**
   * Optional clear-transcript callback. The handler returns a message
   * regardless of whether clearing actually fires — when the caller
   * threads a real clear, the message reflects the action.
   */
  readonly clearTranscript?: () => void;
  /** Enable/disable Vim composer mode for the active shell. */
  readonly setVimMode?: (enabled: boolean) => void;
  /** Current theme name (e.g. "dark"). */
  readonly getTheme?: () => string;
  /** All selectable theme names — for `/theme` listing + validation. */
  readonly listThemes?: () => readonly string[];
  /** Switch the active theme; returns false if the name is unknown. */
  readonly setTheme?: (name: string) => boolean;
  /** Current tool-approval mode (e.g. "smart"). */
  readonly getPermission?: () => string;
  /** All selectable approval modes — for /permission listing + validation. */
  readonly listPermissions?: () => readonly string[];
  /** Switch the approval mode; returns false if the mode is unknown. */
  readonly setPermission?: (mode: string) => boolean;
  /**
   * Optional quit handler. When provided, /quit and /exit will invoke
   * it; otherwise the handler returns an informational message.
   */
  readonly quit?: () => void;
}

/** Build the canonical `/model` handler bound to a state accessor. */
function buildModelHandler(state: ShellStateAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const arg0 = arg.trim();
    if (arg0.length === 0) {
      const m = state.getModel();
      const p = state.getProvider();
      const mode = state.getMode();
      return {
        ok: true,
        message:
          `Current model: ${m.length > 0 ? m : "(unset)"}\n` +
          `Provider:      ${p.length > 0 ? p : "(unset)"}\n` +
          `Mode:          ${mode}\n` +
          `\nUsage: \`/model <id>\` switches the active model for subsequent turns.`,
      };
    }
    if (typeof state.setModel !== "function") {
      return {
        ok: false,
        reason: "Model switching is not wired in this shell.",
      };
    }
    state.setModel(arg0);
    return {
      ok: true,
      message: `Model switched to "${arg0}". Subsequent turns will use it.`,
    };
  };
}

/** Build the canonical `/provider` handler bound to a state accessor. */
function buildProviderHandler(state: ShellStateAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const arg0 = arg.trim().toLowerCase();
    const list = state.listProviders();
    if (arg0.length === 0 || arg0 === "status") {
      const lines = ["Providers:"];
      const current = state.getProvider();
      for (const p of list) {
        const marker = p.name === current ? "* " : "  ";
        const status = p.available ? "available" : "no-key";
        lines.push(`${marker}${p.name.padEnd(12)}${status}`);
      }
      lines.push("");
      lines.push("Usage: `/provider <name>` switches the active provider.");
      return { ok: true, message: lines.join("\n") };
    }
    const target = list.find((p) => p.name === arg0);
    if (target === undefined) {
      return {
        ok: false,
        reason: `Unknown provider "${arg0}". Available: ` + list.map((p) => p.name).join(", "),
      };
    }
    if (!target.available) {
      return {
        ok: false,
        reason:
          `Provider "${arg0}" is registered but has no credentials. ` +
          `Run \`wotann init\` or set the relevant API key.`,
      };
    }
    if (typeof state.setProvider !== "function") {
      return {
        ok: false,
        reason: "Provider switching is not wired in this shell.",
      };
    }
    state.setProvider(target.name);
    return { ok: true, message: `Provider switched to "${arg0}". Subsequent turns will use it.` };
  };
}

/** Build the canonical `/help` handler. */
function buildHelpHandler(state: ShellStateAccessor): SlashHandler {
  return (): ReturnType<SlashHandler> => {
    const cmds = state.listCommands();
    if (cmds.length === 0) {
      return { ok: true, message: "No slash commands registered." };
    }
    const sorted = [...cmds].sort((a, b) => a.id.localeCompare(b.id));
    const widest = sorted.reduce((acc, c) => Math.max(acc, c.id.length), 0);
    const lines = ["Slash commands:"];
    for (const c of sorted) {
      lines.push(`  ${c.id.padEnd(widest + 2)}${c.description}`);
    }
    lines.push("");
    lines.push("Open the modal palette with Ctrl+K / Ctrl+P, or type `/` to autocomplete.");
    return { ok: true, message: lines.join("\n") };
  };
}

/** Build the canonical `/status` handler. */
function buildStatusHandler(state: ShellStateAccessor): SlashHandler {
  return (): ReturnType<SlashHandler> => {
    const list = state.listProviders();
    const available = list.filter((p) => p.available).length;
    return {
      ok: true,
      message:
        `Model:    ${state.getModel() || "(unset)"}\n` +
        `Provider: ${state.getProvider() || "(unset)"}\n` +
        `Mode:     ${state.getMode()}\n` +
        `Providers ready: ${available}/${list.length}`,
    };
  };
}

/** Build the canonical `/clear` handler. */
function buildClearHandler(state: ShellStateAccessor): SlashHandler {
  return (): ReturnType<SlashHandler> => {
    if (typeof state.clearTranscript !== "function") {
      return {
        ok: false,
        reason: "Transcript clear not wired in this shell.",
      };
    }
    state.clearTranscript();
    return { ok: true, message: "Transcript cleared." };
  };
}

/** Build the canonical `/vim` handler. */
function buildVimHandler(state: ShellStateAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const requested = arg.trim().toLowerCase();
    const current = state.getVimMode?.() ?? false;
    let next: boolean;
    if (requested.length === 0 || requested === "toggle") {
      next = !current;
    } else if (requested === "on" || requested === "1" || requested === "true") {
      next = true;
    } else if (requested === "off" || requested === "0" || requested === "false") {
      next = false;
    } else if (requested === "status") {
      return {
        ok: true,
        message: `Vim composer mode is ${current ? "ON" : "OFF"}.\nUsage: /vim [on|off|toggle|status]`,
      };
    } else {
      return { ok: false, reason: "Usage: /vim [on|off|toggle|status]" };
    }

    if (typeof state.setVimMode !== "function") {
      return { ok: false, reason: "Vim composer mode is not wired in this shell." };
    }
    state.setVimMode(next);
    return {
      ok: true,
      message:
        `Vim composer mode ${next ? "ON" : "OFF"}.` +
        (next ? " Esc enters NORMAL; i/a/A/I return to INSERT; h/l/0/$/x edit in NORMAL." : ""),
    };
  };
}

/** Build the canonical `/theme` handler bound to a state accessor. */
function buildThemeHandler(state: ShellStateAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const arg0 = arg.trim();
    const names = state.getTheme !== undefined ? (state.listThemes?.() ?? []) : [];
    if (arg0.length === 0 || arg0.toLowerCase() === "list") {
      const current = state.getTheme?.() ?? "";
      const lines = ["Themes:"];
      for (const n of names) lines.push(`${n === current ? "* " : "  "}${n}`);
      lines.push("");
      lines.push("Usage: `/theme <name>` switches the active theme (Ctrl+Y cycles).");
      return { ok: true, message: lines.join("\n") };
    }
    if (typeof state.setTheme !== "function") {
      return { ok: false, reason: "Theme switching is not wired in this shell." };
    }
    if (!state.setTheme(arg0)) {
      return {
        ok: false,
        reason:
          `Unknown theme "${arg0}".` + (names.length > 0 ? ` Available: ${names.join(", ")}.` : ""),
      };
    }
    return { ok: true, message: `Theme switched to "${arg0}".` };
  };
}

/** Build the canonical `/permission` handler bound to a state accessor. */
function buildPermissionHandler(state: ShellStateAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const arg0 = arg.trim().toLowerCase();
    const modes = state.getPermission !== undefined ? (state.listPermissions?.() ?? []) : [];
    if (arg0.length === 0 || arg0 === "status") {
      const current = state.getPermission?.() ?? "";
      const lines = ["Approval modes:"];
      for (const m of modes) lines.push(`${m === current ? "* " : "  "}${m}`);
      lines.push("");
      lines.push("Usage: `/permission <mode>` sets how tool calls are approved.");
      return { ok: true, message: lines.join("\n") };
    }
    if (typeof state.setPermission !== "function") {
      return { ok: false, reason: "Approval-mode switching is not wired in this shell." };
    }
    if (!state.setPermission(arg0)) {
      return {
        ok: false,
        reason:
          `Unknown approval mode "${arg0}".` +
          (modes.length > 0 ? ` Available: ${modes.join(", ")}.` : ""),
      };
    }
    return { ok: true, message: `Approval mode set to "${arg0}".` };
  };
}

/** Build the canonical `/quit` handler (also bound to `/exit`). */
function buildQuitHandler(state: ShellStateAccessor): SlashHandler {
  return (): ReturnType<SlashHandler> => {
    if (typeof state.quit !== "function") {
      return {
        ok: true,
        message:
          "Quit not wired in this shell. Press Ctrl+C twice to exit (or close the terminal).",
      };
    }
    state.quit();
    return { ok: true };
  };
}

/**
 * Build the canonical intrinsic command bundle bound to a state accessor.
 * Call once per shell mount; pass the result to `slashRouter.register()`.
 */
export function buildV3IntrinsicCommands(state: ShellStateAccessor): readonly SlashCommand[] {
  return [
    {
      id: "/model",
      description: "Show or switch the active model",
      category: "Config",
      handler: buildModelHandler(state),
    },
    {
      id: "/provider",
      description: "List or switch provider (`status` for auth list)",
      category: "Config",
      handler: buildProviderHandler(state),
    },
    {
      id: "/help",
      description: "List slash commands",
      category: "Misc",
      handler: buildHelpHandler(state),
    },
    {
      id: "/status",
      description: "Show model / provider / mode / provider-auth count",
      category: "Diagnostics",
      handler: buildStatusHandler(state),
    },
    {
      id: "/vim",
      description: "Toggle Vim composer keybindings",
      category: "Config",
      handler: buildVimHandler(state),
    },
    {
      id: "/theme",
      description: "Show or switch the color theme (Ctrl+Y cycles)",
      category: "Config",
      handler: buildThemeHandler(state),
    },
    {
      id: "/permission",
      aliases: ["/permissions"],
      description: "Show or set the tool-approval mode",
      category: "Config",
      handler: buildPermissionHandler(state),
    },
    {
      id: "/clear",
      description: "Clear the transcript",
      category: "Session",
      handler: buildClearHandler(state),
    },
    {
      id: "/quit",
      aliases: ["/exit"],
      description: "Quit WOTANN",
      category: "Session",
      handler: buildQuitHandler(state),
    },
  ];
}
