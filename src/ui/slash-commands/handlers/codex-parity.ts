/**
 * Codex-parity slash handlers — `/copy`, `/diff`, `/keymap`, `/fork`,
 * `/rename`, `/fast`, `/goal`, `/review`.
 *
 * Each handler is ~30 LOC. They live here (not in App.tsx) so we can
 * test them in isolation and so the App.tsx switch arm can stay a
 * thin one-liner that hands off to the router. See sibling `index.ts`
 * for the router/context contract.
 *
 * ── Quality bars ──────────────────────────────────────────────────────────
 *  - QB#6 honest fallback: each handler returns `{ ok: false, reason }`
 *    when a precondition isn't met (no message, no diff, no runtime).
 *    No silent successes, no fake results.
 *  - QB#7 per-session state: handlers read state via `ctx` (passed at
 *    dispatch time) — no module-level caches.
 *  - QB#13 env guard: `/fast` reads `ctx.env` and writes via
 *    `ctx.setEnv` — never touches `process.env` directly.
 *
 * ── Runtime-backed bridges ────────────────────────────────────────────────
 *  - `/diff` shells out to `git diff` directly (no inert overlay request)
 *    and surfaces the actual patch text or a concrete git error.
 *  - `/review` dispatches to `ctx.invokeReviewer` and acknowledges; the
 *    actual code-reviewer agent runs in App.tsx — this handler is the
 *    command-layer bridge, not the reviewer itself.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { SlashCommand, SlashRouter } from "../index.js";

const execFileAsync = promisify(execFile);
const MAX_DIFF_LINES = 240;

function truncateByLines(text: string, maxLines: number): string {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  const rendered = lines.slice(0, maxLines).join("\n");
  const remaining = lines.length - maxLines;
  return `${rendered}\n\n… truncated ${remaining} more lines (${Buffer.byteLength(text, "utf-8")} bytes total).`;
}

// ── /copy — copy last assistant message via OSC 52 ─────────────────────────

/**
 * Build the OSC 52 escape sequence that asks the terminal emulator to
 * push the payload into the system clipboard. Works over SSH, in tmux,
 * across iTerm2 / Alacritty / Kitty / Hyper / WezTerm. Falls back to
 * an honest failure if `btoa` is unavailable (older Node), but Node
 * 16+ has it built-in.
 */
export function buildOsc52(payload: string): string {
  // OSC 52 spec: ESC ] 52 ; c ; <base64> BEL
  const b64 = Buffer.from(payload, "utf-8").toString("base64");
  return `\x1b]52;c;${b64}\x07`;
}

const copyHandler: SlashCommand = {
  id: "/copy",
  description: "Copy last assistant message to clipboard (OSC 52)",
  category: "Session",
  handler: (ctx) => {
    const msg = ctx.getLastAssistantMessage();
    if (msg === undefined || msg.length === 0) {
      return { ok: false, reason: "Nothing to copy: no assistant message in this session yet." };
    }
    try {
      process.stdout.write(buildOsc52(msg));
      return { ok: true, message: `Copied ${msg.length} chars to clipboard (OSC 52).` };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `OSC 52 write failed: ${reason}` };
    }
  },
};

// ── /diff — show diff of last edited file ─────────────────────────────────

const diffHandler: SlashCommand = {
  id: "/diff",
  description: "Show git diff for a path, last edit, or whole workspace",
  category: "Tools",
  handler: async (ctx, arg) => {
    const requested = arg.trim();
    const file = requested.length > 0 ? requested : ctx.getLastEditedFile();
    const cwd = ctx.getWorkingDirectory?.() ?? process.cwd();
    const args =
      file !== undefined && file.length > 0
        ? ["--no-pager", "diff", "--", file]
        : ["--no-pager", "diff", "--"];

    try {
      const { stdout, stderr } = await execFileAsync("git", args, {
        cwd,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      });
      const body = stdout.trimEnd();
      if (body.length === 0) {
        return {
          ok: true,
          message:
            file !== undefined && file.length > 0
              ? `No git diff for ${file}.`
              : "No git diff in this workspace.",
        };
      }
      const warning = stderr.trim().length > 0 ? `\n\nstderr:\n${stderr.trimEnd()}` : "";
      return {
        ok: true,
        message: truncateByLines(`${body}${warning}`, MAX_DIFF_LINES),
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        reason: `git diff failed in ${cwd}: ${reason}`,
      };
    }
  },
};

// ── /keymap — open KeybindingsEditor overlay ──────────────────────────────

const keymapHandler: SlashCommand = {
  id: "/keymap",
  description: "Open keybindings editor (rebind any shortcut)",
  category: "Config",
  handler: () => ({ ok: true, mountOverlay: { kind: "keybindings-editor" } }),
};

// ── /fork — duplicate current session ─────────────────────────────────────

const forkHandler: SlashCommand = {
  id: "/fork",
  description: "Duplicate the current session under a new id",
  category: "Session",
  handler: (ctx) => {
    if (ctx.sessionId === undefined) {
      return { ok: false, reason: "No active session to fork." };
    }
    const newId = ctx.forkSession();
    if (newId === undefined) {
      return { ok: false, reason: "Fork failed: runtime did not return a new session id." };
    }
    return {
      ok: true,
      message: `Forked session ${ctx.sessionId.slice(0, 8)} → ${newId.slice(0, 8)}.`,
    };
  },
};

// ── /rename — rename current session ──────────────────────────────────────

const renameHandler: SlashCommand = {
  id: "/rename",
  description: "Rename the current session",
  category: "Session",
  handler: (ctx, arg) => {
    const newName = arg.trim();
    if (newName.length === 0) {
      return { ok: false, reason: "Usage: /rename <new-name>" };
    }
    if (ctx.sessionId === undefined) {
      return { ok: false, reason: "No active session to rename." };
    }
    const ok = ctx.renameSession(newName);
    if (!ok) {
      return { ok: false, reason: "Rename failed (runtime declined the update)." };
    }
    return { ok: true, message: `Session renamed to "${newName}".` };
  },
};

// ── /fast — toggle fast/quiet mode (env var WOTANN_FAST_MODE) ─────────────

export const FAST_MODE_ENV = "WOTANN_FAST_MODE";

const fastHandler: SlashCommand = {
  id: "/fast",
  description: "Toggle fast/quiet mode (suppress non-essential output)",
  category: "Config",
  handler: (ctx, arg) => {
    const current = ctx.env[FAST_MODE_ENV];
    const isOn = current === "1" || current === "true" || current === "on";
    const explicit = arg.trim().toLowerCase();
    let next: boolean;
    if (explicit === "on" || explicit === "1") next = true;
    else if (explicit === "off" || explicit === "0") next = false;
    else next = !isOn;
    ctx.setEnv(FAST_MODE_ENV, next ? "1" : undefined);
    return { ok: true, message: `Fast mode ${next ? "ON" : "OFF"}.` };
  },
};

// ── /goal — set a session-long goal ──────────────────────────────────────

const goalHandler: SlashCommand = {
  id: "/goal",
  description: "Set or clear a session-long goal (prepended to context)",
  category: "Session",
  handler: (ctx, arg) => {
    const trimmed = arg.trim();
    if (trimmed.length === 0) {
      const current = ctx.getGoal();
      if (current === undefined) {
        return {
          ok: true,
          message: "No goal set. Use `/goal <description>` to set one, or `/goal clear` to clear.",
        };
      }
      return { ok: true, message: `Current goal: ${current}` };
    }
    if (trimmed.toLowerCase() === "clear" || trimmed.toLowerCase() === "off") {
      ctx.setGoal(undefined);
      return { ok: true, message: "Session goal cleared." };
    }
    ctx.setGoal(trimmed);
    return { ok: true, message: `Goal set: ${trimmed}` };
  },
};

// ── /review — invoke code-reviewer agent on last diff ────────────────────

const reviewHandler: SlashCommand = {
  id: "/review",
  description: "Invoke code-reviewer agent on the last diff/edit",
  category: "Tools",
  handler: async (ctx) => {
    const file = ctx.getLastEditedFile();
    if (file === undefined) {
      return { ok: false, reason: "No diff to review: no file has been edited this session." };
    }
    try {
      // Pass the file path as the "diff" payload — the reviewer reads
      // the working-tree diff itself. App.tsx wires this to the agent
      // runtime.
      await ctx.invokeReviewer(file);
      return { ok: true, message: `Code-reviewer dispatched against ${file}.` };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `Reviewer dispatch failed: ${reason}` };
    }
  },
};

// ── Public surface ────────────────────────────────────────────────────────

/** All codex-parity commands as a flat list (for tests + introspection). */
export const CODEX_PARITY_COMMANDS: readonly SlashCommand[] = [
  copyHandler,
  diffHandler,
  keymapHandler,
  forkHandler,
  renameHandler,
  fastHandler,
  goalHandler,
  reviewHandler,
];

/** Register all codex-parity commands on the supplied router. */
export function registerCodexParityCommands(router: SlashRouter): void {
  for (const cmd of CODEX_PARITY_COMMANDS) {
    router.register(cmd);
  }
}
