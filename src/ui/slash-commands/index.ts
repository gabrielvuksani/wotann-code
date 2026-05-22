/**
 * Slash-Commands Router — TUI command dispatch system.
 *
 * Extracts the slash-command pattern from `App.tsx` (where it lives today
 * as an 82-arm `switch` statement spanning ~3600 LOC at App.tsx:1276-4900)
 * into a small, addressable, testable surface. This file does NOT replace
 * the existing switch — it adds an additive registry pattern that the
 * orchestrator can wire into App.tsx case-by-case in a later pass.
 *
 * ── Design ────────────────────────────────────────────────────────────────
 *  - A handler is `(ctx: SlashContext, arg: string) => Promise<HandlerResult>`.
 *  - Handlers are pure: they accept a context (injected dependencies) and
 *    a parsed argument string. No module-level globals (QB#7).
 *  - The router is a Map keyed by exact command (with slash). Aliases
 *    register the same handler under multiple keys.
 *  - Handlers return a `HandlerResult` describing what happened, NOT what
 *    to do next. The caller (App.tsx) is in charge of side effects on
 *    the React tree (sysMsg, picker mount, etc.) — but most handlers
 *    will simply hand back a `message` or a `mountOverlay` request.
 *  - Honest failures (QB#6): when a handler can't do its job (no runtime,
 *    no clipboard, no message to copy), it returns `{ ok: false, reason }`
 *    instead of silently succeeding.
 *
 * ── How App.tsx wires this in ─────────────────────────────────────────────
 *   const router = createSlashRouter();
 *   registerCodexParityCommands(router, () => ctx);
 *   // ... inside handleSlashCommand:
 *   const result = await router.dispatch(cmd, arg);
 *   if (result === null) { // fall through to legacy switch
 *     // ...legacy switch arms...
 *   }
 *   else if (!result.ok) { sysMsg(result.reason); }
 *   else if (result.message) { sysMsg(result.message); }
 *   else if (result.mountOverlay) { setOverlay(result.mountOverlay); }
 *
 * ── Quality bars ──────────────────────────────────────────────────────────
 *  - QB#6 honest fallback: handler returns explicit `ok: false, reason`
 *    rather than throwing or silently succeeding.
 *  - QB#7 per-session state: SlashContext is constructed at App mount
 *    time per session — no module-level state in this router.
 *  - QB#13 env guards: handlers that need env (e.g. `/fast`) receive
 *    it via the context object, never read `process.env` directly.
 */

import type React from "react";

// ── Public types ──────────────────────────────────────────────────────────

/**
 * Overlay request — handlers ask the App to mount a React component.
 * The App's overlay slot accepts `{ kind, props }` so we keep the
 * router framework-agnostic (no JSX imports here).
 */
export interface OverlayRequest {
  readonly kind: "keybindings-editor" | "help" | "onboarding-wizard" | "custom";
  /** Free-form props bag — the App knows which keys each overlay reads. */
  readonly props?: Readonly<Record<string, unknown>>;
  /** Optional custom render hook (used for ad-hoc overlays). */
  readonly render?: () => React.ReactNode;
}

/**
 * Result of dispatching a slash command. Three shapes:
 *   - `{ ok: true, message }` — show this system message
 *   - `{ ok: true, mountOverlay }` — mount this overlay
 *   - `{ ok: true }` — handled silently (no UI feedback needed)
 *   - `{ ok: false, reason }` — honest failure (QB#6): tell the user why
 */
export type HandlerResult =
  | { readonly ok: true; readonly message?: string; readonly mountOverlay?: OverlayRequest }
  | { readonly ok: false; readonly reason: string };

/**
 * Context passed to every handler. Holds the minimal set of side-effecting
 * primitives so handlers stay pure and testable.
 */
export interface SlashContext {
  /** Append a system message to the chat transcript. */
  readonly sysMsg: (content: string) => void;
  /** Stable workspace directory for commands that touch project files. */
  readonly getWorkingDirectory?: () => string;
  /** Current session id (used by /fork, /rename). May be undefined when no runtime is loaded. */
  readonly sessionId: string | undefined;
  /** Get the last assistant message content. Used by /copy, /review. */
  readonly getLastAssistantMessage: () => string | undefined;
  /** Get the current chat transcript for export/import commands. */
  readonly getTranscriptMessages?: () => readonly TranscriptMessage[];
  /** Read the current composer draft, if the host exposes it. */
  readonly getDraft?: () => string;
  /** Replace the current composer draft, if the host exposes it. */
  readonly setDraft?: (draft: string) => void;
  /** Get the path of the last edited file. Used by /diff. */
  readonly getLastEditedFile: () => string | undefined;
  /** Env source (testable). Handlers read flags through this, never process.env directly (QB#13). */
  readonly env: NodeJS.ProcessEnv;
  /** Mutate the env (used by /fast). Returns the new value. */
  readonly setEnv: (key: string, value: string | undefined) => void;
  /** Set a session-long goal (prepended to context). */
  readonly setGoal: (goal: string | undefined) => void;
  /** Read the current session-long goal. */
  readonly getGoal: () => string | undefined;
  /** Rename the current session. Returns true on success. */
  readonly renameSession: (newName: string) => boolean;
  /** Duplicate / fork the current session id. Returns the new session id, or undefined on failure. */
  readonly forkSession: () => string | undefined;
  /** Invoke the code-reviewer agent against a diff. Returns a promise that resolves when dispatched. */
  readonly invokeReviewer: (diff: string) => Promise<void>;
  /** Temporarily hand the TTY to an editor for a generated file. */
  readonly openFileInEditor?: (filePath: string) => EditorOpenResult;
  /** Read the current human-readable session title, if the host exposes one. */
  readonly getSessionTitle?: () => string | undefined;
  /** Replace the current human-readable session title, if the host exposes one. */
  readonly setSessionTitle?: (title: string) => void;
}

export interface TranscriptMessage {
  readonly role: string;
  readonly content: string;
  readonly toolName?: string;
}

export type EditorOpenResult =
  | { readonly ok: true; readonly editor: string }
  | { readonly ok: false; readonly reason: string };

/** Handler signature. */
export type SlashHandler = (
  ctx: SlashContext,
  arg: string,
) => Promise<HandlerResult> | HandlerResult;

/**
 * Slash command registration record. Aliases share a single handler.
 */
export interface SlashCommand {
  /** Canonical id including the leading slash, e.g. `/copy`. */
  readonly id: string;
  /** Optional aliases (also with leading slash). */
  readonly aliases?: readonly string[];
  /** One-line summary shown in /help. */
  readonly description: string;
  /** Display category — used by HelpOverlay's tab list. */
  readonly category:
    | "Session"
    | "Config"
    | "Intelligence"
    | "Tools"
    | "Execution"
    | "Channels"
    | "Diagnostics"
    | "Terminal"
    | "Privacy"
    | "Misc";
  readonly handler: SlashHandler;
}

// ── Router ────────────────────────────────────────────────────────────────

/** Plain interface for the router so tests can stub it. */
export interface SlashRouter {
  register(cmd: SlashCommand): void;
  unregister(id: string): boolean;
  list(): readonly SlashCommand[];
  /** Lookup by exact command (including leading slash). Honors aliases. */
  resolve(cmd: string): SlashCommand | undefined;
  /**
   * Dispatch a command. Returns the handler's result, or `null` when no
   * handler is registered for `cmd` (so the caller can fall through to
   * the legacy switch in App.tsx).
   */
  dispatch(cmd: string, arg: string, ctx: SlashContext): Promise<HandlerResult | null>;
}

class SlashRouterImpl implements SlashRouter {
  /** id → command. Canonical entries only. */
  private readonly byId: Map<string, SlashCommand> = new Map();
  /** alias → canonical id. */
  private readonly aliasIndex: Map<string, string> = new Map();

  register(cmd: SlashCommand): void {
    if (!cmd.id.startsWith("/")) {
      throw new Error(`Slash command id must start with '/': got ${cmd.id}`);
    }
    this.byId.set(cmd.id, cmd);
    if (cmd.aliases) {
      for (const alias of cmd.aliases) {
        if (!alias.startsWith("/")) {
          throw new Error(`Alias for ${cmd.id} must start with '/': got ${alias}`);
        }
        this.aliasIndex.set(alias, cmd.id);
      }
    }
  }

  unregister(id: string): boolean {
    const cmd = this.byId.get(id);
    if (!cmd) return false;
    this.byId.delete(id);
    if (cmd.aliases) {
      for (const alias of cmd.aliases) {
        this.aliasIndex.delete(alias);
      }
    }
    return true;
  }

  list(): readonly SlashCommand[] {
    return [...this.byId.values()];
  }

  resolve(cmd: string): SlashCommand | undefined {
    const direct = this.byId.get(cmd);
    if (direct) return direct;
    const canonical = this.aliasIndex.get(cmd);
    if (canonical !== undefined) return this.byId.get(canonical);
    return undefined;
  }

  async dispatch(cmd: string, arg: string, ctx: SlashContext): Promise<HandlerResult | null> {
    const command = this.resolve(cmd);
    if (!command) return null;
    try {
      return await command.handler(ctx, arg);
    } catch (err) {
      // Handler exceptions surface as honest failures, never as crashes.
      const reason = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `${cmd} failed: ${reason}` };
    }
  }
}

/** Construct an empty router. App.tsx makes one per mount (QB#7). */
export function createSlashRouter(): SlashRouter {
  return new SlashRouterImpl();
}
