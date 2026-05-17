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
 * Intrinsics for the bones shell are intentionally read-only — they
 * surface the current state rather than mutate it. The mutation path
 * (real model picker overlay, provider rotation, etc.) belongs to the
 * promoted v3 shell where the runtime is fully threaded; honest stubs
 * that print the current state are the right ergonomic for today.
 *
 * Quality bars:
 *   - QB#6 honest fallback — every handler either returns a real
 *     message OR explains in plain text why the action is informational
 *     only. No silent successes.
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
  /**
   * Optional clear-transcript callback. The handler returns a message
   * regardless of whether clearing actually fires — when the caller
   * threads a real clear, the message reflects the action.
   */
  readonly clearTranscript?: () => void;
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
          `\nUsage: \`/model <id>\` switches the model (interactive picker in the promoted shell).`,
      };
    }
    // The bones shell can't actually switch models — that requires
    // the runtime wire which lands in promotion. Return an honest
    // informational result rather than a silent success.
    return {
      ok: true,
      message:
        `Would switch model to "${arg0}".\n` +
        `(Bones shell — model switching lands when the v3 shell is promoted to runtime-aware.)`,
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
    return {
      ok: true,
      message:
        `Would switch provider to "${arg0}".\n` +
        `(Bones shell — provider switching lands when the v3 shell is promoted to runtime-aware.)`,
    };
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
      description: "Show current model (or switch — `/model <id>` in the promoted shell)",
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
