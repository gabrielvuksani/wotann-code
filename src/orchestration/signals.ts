/**
 * Inter-agent signals — agentmemory primitive #3 (orchestration half).
 *
 * What it is: a typed in-process pub/sub bus that parallel agents use
 * to coordinate without polling shared state. Agents `emit(signal,
 * payload)` and `subscribe(signal, handler)`; the bus invokes every
 * matching subscriber SYNCHRONOUSLY inside the emit call. (Node's
 * EventEmitter — which we wrap — has no microtask phase; subscribers
 * see the signal before `emit()` returns.)
 *
 * Signal kinds (deliberately small — extend by adding to `SignalKind`):
 *   - "task-claim"   — "I'm taking this work; do not duplicate"
 *   - "task-release" — "I'm releasing the work; up for grabs"
 *   - "broadcast"    — "FYI for anyone listening"
 *   - "request"      — "anyone reading? please reply"
 *   - "reply"        — "answer to a prior request"
 *
 * Implementation: thin wrapper over `node:events` EventEmitter. We keep
 * the WOTANN-shaped Signal envelope (`from`, `to?`, `ts`, `payload`)
 * around the raw emit so future daemon-coordinated transport (TCP /
 * Unix socket) can swap in without touching call sites.
 *
 * QUALITY BARS
 *   QB #6  unsubscribe is the caller's responsibility; we return a
 *           dispose function rather than offering best-effort GC.
 *   QB #7  per-instance state. `createSignalBus()` returns a fresh
 *           bus; module has zero globals.
 *   QB #13 zero process.env reads.
 *
 * Future hook (intentional non-wire today): a `SignalTransport`
 * interface (see bottom) describes how a daemon-spanning bus would
 * plug in — kept here as a comment-anchor only; no daemon wire today.
 *
 * HONEST STUB: cross-process delivery is OUT OF SCOPE for this port —
 * the daemon-coordinated bus will be a separate primitive. Today only
 * in-process delivery is supported, which matches WOTANN's current
 * single-process autonomous loop.
 */

import { EventEmitter } from "node:events";

/** Canonical signal kinds. */
export type SignalKind = "task-claim" | "task-release" | "broadcast" | "request" | "reply";

/** Agent identifier — opaque string. */
export type AgentId = string;

/** Envelope carried on every signal. */
export interface Signal<TPayload = unknown> {
  readonly kind: SignalKind;
  readonly from: AgentId;
  readonly to?: AgentId;
  readonly ts: number;
  readonly payload: TPayload;
}

/** Subscriber callback. Synchronous — heavy work should be deferred by caller. */
export type SignalHandler<TPayload = unknown> = (signal: Signal<TPayload>) => void;

/** Dispose function returned by `subscribe`. Idempotent. */
export type Dispose = () => void;

/** Options for an emit. */
export interface EmitOptions {
  /** Override the timestamp (tests). Defaults to `Date.now()`. */
  readonly ts?: number;
  /** Target agent id when known. */
  readonly to?: AgentId;
}

/** Bus options. */
export interface SignalBusOptions {
  /** Clock injection for deterministic tests. */
  readonly now?: () => number;
  /** Max number of subscribers per signal kind. Default: unlimited. */
  readonly maxSubscribersPerKind?: number;
}

/** Bus statistics, for observability. */
export interface SignalBusStats {
  readonly emitted: Readonly<Record<SignalKind, number>>;
  readonly subscribers: Readonly<Record<SignalKind, number>>;
  readonly totalEmitted: number;
}

/**
 * In-process signal bus. One bus per process (typically). Callers
 * subscribe before emitting; missed signals are NOT replayed — this is
 * intentional, replay belongs to a separate journaled-bus primitive.
 */
export class SignalBus {
  private readonly emitter = new EventEmitter();
  private readonly now: () => number;
  private readonly maxSubs?: number;
  private readonly emitCount: Record<SignalKind, number> = {
    "task-claim": 0,
    "task-release": 0,
    broadcast: 0,
    request: 0,
    reply: 0,
  };
  private closed = false;

  constructor(options: SignalBusOptions = {}) {
    this.now = options.now ?? Date.now;
    this.maxSubs = options.maxSubscribersPerKind;
    // Node's default 10-listener warning is wrong for a bus designed for
    // many subscribers; raise to unlimited and enforce via maxSubs above.
    this.emitter.setMaxListeners(0);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("SignalBus is closed.");
  }

  /**
   * Emit a signal to all matching subscribers. Returns the envelope
   * that was dispatched (useful for logging / chained tests). Throws
   * if `from` is empty — anonymous emits make multi-agent debugging
   * impossible.
   */
  emit<TPayload>(
    kind: SignalKind,
    from: AgentId,
    payload: TPayload,
    options: EmitOptions = {},
  ): Signal<TPayload> {
    this.assertOpen();
    if (typeof from !== "string" || from.length === 0) {
      throw new Error(`Invalid 'from' agent id: ${JSON.stringify(from)}.`);
    }
    const envelope: Signal<TPayload> = Object.freeze({
      kind,
      from,
      ts: options.ts ?? this.now(),
      payload,
      ...(options.to !== undefined ? { to: options.to } : {}),
    });
    this.emitCount[kind] += 1;
    this.emitter.emit(kind, envelope);
    return envelope;
  }

  /**
   * Subscribe to a signal kind. Returns a dispose function — call it
   * to unsubscribe. Subscribers fire in registration order.
   */
  subscribe<TPayload = unknown>(kind: SignalKind, handler: SignalHandler<TPayload>): Dispose {
    this.assertOpen();
    if (this.maxSubs !== undefined && this.emitter.listenerCount(kind) >= this.maxSubs) {
      throw new Error(
        `Too many subscribers for signal '${kind}' (limit ${this.maxSubs}). Refusing to add.`,
      );
    }
    const wrapped = (sig: Signal<TPayload>): void => handler(sig);
    this.emitter.on(kind, wrapped);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.emitter.off(kind, wrapped);
    };
  }

  /**
   * Subscribe to a single emit, then auto-unsubscribe. Useful for
   * one-shot reply waiters paired with `kind: "request"` -> "reply".
   */
  once<TPayload = unknown>(kind: SignalKind, handler: SignalHandler<TPayload>): Dispose {
    this.assertOpen();
    let disposed = false;
    const wrapped = (sig: Signal<TPayload>): void => {
      if (disposed) return;
      disposed = true;
      handler(sig);
    };
    this.emitter.once(kind, wrapped);
    return () => {
      if (disposed) return;
      disposed = true;
      this.emitter.off(kind, wrapped);
    };
  }

  /** Current subscriber count for a kind. */
  subscriberCount(kind: SignalKind): number {
    this.assertOpen();
    return this.emitter.listenerCount(kind);
  }

  /** Snapshot of bus stats — frozen. */
  stats(): SignalBusStats {
    this.assertOpen();
    const subs = {
      "task-claim": this.emitter.listenerCount("task-claim"),
      "task-release": this.emitter.listenerCount("task-release"),
      broadcast: this.emitter.listenerCount("broadcast"),
      request: this.emitter.listenerCount("request"),
      reply: this.emitter.listenerCount("reply"),
    } as const;
    const totalEmitted =
      this.emitCount["task-claim"] +
      this.emitCount["task-release"] +
      this.emitCount.broadcast +
      this.emitCount.request +
      this.emitCount.reply;
    return Object.freeze({
      emitted: Object.freeze({ ...this.emitCount }),
      subscribers: Object.freeze({ ...subs }),
      totalEmitted,
    });
  }

  /** Remove all subscribers and refuse further work. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emitter.removeAllListeners();
  }
}

/**
 * Future daemon-spanning transport. Implementations would wrap the bus
 * and forward emits over IPC. Not wired today — see HONEST STUB note
 * at top of file.
 */
export interface SignalTransport {
  /** Forward an outgoing signal. Implementations decide delivery semantics. */
  send(signal: Signal<unknown>): Promise<void> | void;
  /** Register a delivery sink for incoming signals from the transport. */
  onReceive(handler: (signal: Signal<unknown>) => void): Dispose;
}

/** Convenience factory — most call sites just want a fresh bus. */
export function createSignalBus(options?: SignalBusOptions): SignalBus {
  return new SignalBus(options);
}
