/**
 * Terminal-domain slash handlers — `/tui` (codex parity) and
 * `/terminal-setup` (claude parity).
 *
 * Extracted from App.tsx's 82-arm switch (case-arms at App.tsx:1654 and
 * App.tsx:1683 in the pre-extraction tree). Both are pure, side-effect-
 * scoped handlers that live cleanly inside the slash-router contract:
 *   - read state via ctx.env
 *   - mutate state via ctx.setEnv
 *   - communicate via the HandlerResult message
 *   - never touch React state directly
 *
 * Quality bars:
 *   - QB#6 honest fallback — every error path returns ok:false with a
 *     concrete reason. Unknown subcommand is rejected explicitly.
 *   - QB#7 per-call state — no module-level mutable state.
 *   - QB#13 env guard — process.env reads route through ctx.env (the
 *     frozen snapshot). ctx.setEnv mutates the live env so the change
 *     actually sticks.
 */

import type { SlashCommand, SlashRouter } from "../index.js";

const ALT_SCREEN_ENV = "WOTANN_TUI_ALT_SCREEN";
const VALID_TUI_ARGS = new Set(["always", "never", "auto", "status"]);

/**
 * `/tui [always|never|auto|status]` — runtime alt-screen mode toggle.
 *
 * Sets WOTANN_TUI_ALT_SCREEN in process.env so child processes
 * (re-launched daemon, sub-agents) inherit the setting. Mid-session
 * the current TUI's alt-screen state stays as it was at boot — restart
 * is required for the running TUI to switch modes.
 */
export const tuiHandler: SlashCommand = {
  id: "/tui",
  description: "Toggle alt-screen mode (always | never | auto | status)",
  category: "Terminal",
  handler: (ctx, arg) => {
    const sub = (arg.trim() || "status").toLowerCase();
    if (sub === "status") {
      const current = ctx.env[ALT_SCREEN_ENV] ?? "auto (default)";
      return {
        ok: true,
        message:
          `Alt-screen mode: ${current}\n` +
          `(Effective at next launch. Use /tui always|never|auto to override.)`,
      };
    }
    if (!VALID_TUI_ARGS.has(sub)) {
      return {
        ok: false,
        reason: `Unknown /tui argument "${sub}". Use one of: always, never, auto, status.`,
      };
    }
    // Mutate the live env so child processes (daemon, sub-agents)
    // inherit. ctx.setEnv writes through to process.env.
    ctx.setEnv(ALT_SCREEN_ENV, sub);
    return {
      ok: true,
      message:
        `Alt-screen mode set to "${sub}" for this session.\n` +
        `Restart WOTANN for the change to take effect on the alt-screen entry. ` +
        `For a persistent setting, run: /terminal-setup save`,
    };
  },
};

/**
 * `/terminal-setup [save]` — detect terminal kind + show / persist
 * the recommended profile.
 *
 * Without `save`, prints a profile summary + the config path the user
 * could write. With `save`, persists the profile to disk so subsequent
 * launches skip detection.
 */
export const terminalSetupHandler: SlashCommand = {
  id: "/terminal-setup",
  description: "Detect terminal + show or save (with `save`) recommended profile",
  category: "Terminal",
  handler: async (ctx, arg) => {
    try {
      // Lazy import — terminal-setup.ts pulls in detection helpers we
      // don't need at startup. Importing it on /terminal-setup keeps
      // the boot path fast.
      const {
        detectTerminalKind,
        recommendedProfile,
        persistProfile,
        renderProfileSummary,
        configPath,
      } = await import("../../terminal-setup.js");
      const kind = detectTerminalKind(ctx.env);
      const profile = recommendedProfile(kind, ctx.env);
      const summary = renderProfileSummary(profile);
      const verb = arg.trim().toLowerCase();
      if (verb === "save") {
        const path = persistProfile(profile);
        return { ok: true, message: `${summary}\n\nSaved profile to ${path}` };
      }
      return {
        ok: true,
        message:
          `${summary}\n\nTo persist: /terminal-setup save\n` + `Config path: ${configPath()}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `terminal-setup failed: ${msg}` };
    }
  },
};

/** All terminal-domain commands as a flat list (for tests + introspection). */
export const TERMINAL_COMMANDS: readonly SlashCommand[] = [tuiHandler, terminalSetupHandler];

/** Register all terminal commands on the supplied router. */
export function registerTerminalCommands(router: SlashRouter): void {
  for (const cmd of TERMINAL_COMMANDS) {
    router.register(cmd);
  }
}
