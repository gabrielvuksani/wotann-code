/**
 * Channel observer — Notion-AI-style long-running channel subscription
 * primitive.
 *
 * A `ChannelObserver` watches a channel for messages matching a pattern
 * and, when a match arrives, invokes a registered action. This module
 * provides:
 *   - typed `ChannelObserver` shape
 *   - `createObserverRegistry()`: in-memory pure registration store
 *   - `dispatchMessage(registry, channelId, message)`: synchronously
 *     dispatch to all matching observers
 *
 * The long-poll watcher loop is OUT of scope — owned by the channel
 * adapter layer (e.g., Slack's events API) which calls `dispatchMessage`
 * when an inbound event arrives. This split keeps the dispatcher pure
 * and testable.
 *
 * Honest stub policy: `dispatchMessage` for an unregistered `channelId`
 * returns `{ok:true, matched:0}` — not an error. Empty registries are
 * a normal state.
 *
 * Quality bars:
 *   QB #6 — `register` returns structured result envelopes.
 *   QB #7 — `createObserverRegistry()` returns a fresh closure per call.
 *   QB #13 — pure / no env reads.
 */

// ── Types ──────────────────────────────────────────────────

/**
 * The action a matching observer should run. Pure intent — the registry
 * does not perform network calls; `action` is invoked with the match
 * context and may produce side effects in the caller's domain.
 */
export type ChannelObserverAction = (ctx: ChannelObserverMatchContext) => void;

export interface ChannelObserverMatchContext {
  readonly channelId: string;
  readonly observerId: string;
  readonly message: ChannelInboundMessage;
  readonly matchedSubstring: string;
}

export interface ChannelInboundMessage {
  readonly text: string;
  readonly senderId?: string;
  readonly ts?: number;
}

export interface ChannelObserver {
  readonly observerId: string;
  readonly channelId: string;
  /**
   * If `string`, watcher does a substring match against `message.text`.
   * If `RegExp`, watcher matches via the regex's `test`/`exec` methods.
   */
  readonly watchPattern: string | RegExp;
  readonly action: ChannelObserverAction;
}

export interface RegisterObserverInput {
  readonly observerId: string;
  readonly channelId: string;
  readonly watchPattern: string | RegExp;
  readonly action: ChannelObserverAction;
}

export type RegisterResult =
  | { readonly ok: true; readonly observer: ChannelObserver }
  | { readonly ok: false; readonly error: "duplicate-observer-id" };

export interface DispatchResult {
  readonly ok: true;
  readonly matched: number;
  readonly observerIds: readonly string[];
}

export interface ObserverRegistry {
  readonly register: (input: RegisterObserverInput) => RegisterResult;
  readonly unregister: (observerId: string) => boolean;
  readonly list: (channelId?: string) => readonly ChannelObserver[];
  readonly dispatch: (channelId: string, message: ChannelInboundMessage) => DispatchResult;
}

// ── Helpers (pure) ─────────────────────────────────────────

function matchPattern(pattern: string | RegExp, text: string): string | null {
  if (typeof pattern === "string") {
    return text.includes(pattern) ? pattern : null;
  }
  // Build a fresh non-global regex copy so `lastIndex` cannot leak
  // across dispatches when the caller passed in a global regex.
  const fresh = new RegExp(pattern.source, pattern.flags.replace(/g/g, ""));
  const result = fresh.exec(text);
  return result ? result[0] : null;
}

// ── Factory ────────────────────────────────────────────────

/**
 * Build a fresh observer registry. State lives in the closure — multiple
 * registries do not share data, allowing per-session or per-workspace
 * isolation.
 */
export function createObserverRegistry(): ObserverRegistry {
  const observers = new Map<string, ChannelObserver>();

  function register(input: RegisterObserverInput): RegisterResult {
    if (observers.has(input.observerId)) {
      return { ok: false, error: "duplicate-observer-id" };
    }
    const observer: ChannelObserver = {
      observerId: input.observerId,
      channelId: input.channelId,
      watchPattern: input.watchPattern,
      action: input.action,
    };
    observers.set(observer.observerId, observer);
    return { ok: true, observer };
  }

  function unregister(observerId: string): boolean {
    return observers.delete(observerId);
  }

  function list(channelId?: string): readonly ChannelObserver[] {
    const out: ChannelObserver[] = [];
    for (const obs of observers.values()) {
      if (channelId !== undefined && obs.channelId !== channelId) continue;
      out.push(obs);
    }
    out.sort((a, b) => (a.observerId < b.observerId ? -1 : 1));
    return out;
  }

  function dispatch(channelId: string, message: ChannelInboundMessage): DispatchResult {
    const matchedIds: string[] = [];
    for (const obs of observers.values()) {
      if (obs.channelId !== channelId) continue;
      const matched = matchPattern(obs.watchPattern, message.text);
      if (matched === null) continue;
      try {
        obs.action({
          channelId,
          observerId: obs.observerId,
          message,
          matchedSubstring: matched,
        });
      } catch {
        // Honest no-op: a single observer's failure cannot abort
        // dispatch to siblings. Caller layer surfaces errors via its
        // own logging. We deliberately swallow here so callers don't
        // need to wrap every action in try/catch.
      }
      matchedIds.push(obs.observerId);
    }
    return { ok: true, matched: matchedIds.length, observerIds: matchedIds };
  }

  return { register, unregister, list, dispatch };
}

/**
 * Convenience helper that wraps `dispatch` for callers that don't keep
 * a registry handle around — e.g., the channel adapter just received a
 * message and wants a one-shot dispatch with a curated list of observers.
 *
 * Honest no-op: empty observer list returns `{ok:true, matched:0}`.
 */
export function dispatchToObservers(
  observers: readonly ChannelObserver[],
  channelId: string,
  message: ChannelInboundMessage,
): DispatchResult {
  const matchedIds: string[] = [];
  for (const obs of observers) {
    if (obs.channelId !== channelId) continue;
    const matched = matchPattern(obs.watchPattern, message.text);
    if (matched === null) continue;
    try {
      obs.action({
        channelId,
        observerId: obs.observerId,
        message,
        matchedSubstring: matched,
      });
    } catch {
      // see comment in `dispatch` above
    }
    matchedIds.push(obs.observerId);
  }
  return { ok: true, matched: matchedIds.length, observerIds: matchedIds };
}
