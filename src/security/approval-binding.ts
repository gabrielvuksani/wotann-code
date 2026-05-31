import { timingSafeEqual } from "node:crypto";
import { computeBoundaryHmac } from "./prompt-injection-quarantine.js";

/**
 * Exact-bytes approval binding (corpus F4; defeats the OpenClaw CVE-2026-29607
 * "approval persisted at the wrapper level, not the inner command" class and
 * the TOCTOU race). Bind the canonicalized action's HMAC at approval time;
 * re-pin at execution and abort on drift, replay (single-use nonce), or expiry.
 */

export interface CanonicalAction {
  readonly tool: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export interface ApprovalBinding {
  readonly bindingId: string;
  readonly actionHash: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

export type VerifyResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * Deterministic canonical form of an action. The CALLER must pre-resolve shell
 * expansion / env-substitution / path resolution BEFORE binding, so the bound
 * bytes ARE exactly what will execute (the literate wrapper is not what runs).
 */
export function canonicalizeAction(action: CanonicalAction): string {
  return JSON.stringify({ tool: action.tool.trim(), args: action.args, cwd: action.cwd });
}

export interface ApprovalBinderOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/**
 * Stateful service: the consumed-nonce set lives inside the instance (QB#7
 * per-call state, not module-global). Inject `now` for deterministic tests.
 */
export class ApprovalBinder {
  private readonly secret: Buffer | string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly consumed = new Set<string>();
  private counter = 0;

  constructor(secret: Buffer | string, opts: ApprovalBinderOptions = {}) {
    this.secret = secret;
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.now = opts.now ?? (() => Date.now());
  }

  bind(action: CanonicalAction, nonce?: string): ApprovalBinding {
    const actionHash = computeBoundaryHmac(canonicalizeAction(action), this.secret);
    const id = ++this.counter;
    return {
      bindingId: `bind-${id}`,
      actionHash,
      nonce: nonce ?? `n-${this.now()}-${id}`,
      expiresAt: this.now() + this.ttlMs,
    };
  }

  /**
   * Re-pin at execution: recompute the HMAC from the action that is ABOUT to
   * run and reject on drift, expiry, or replay. Consumes the nonce on success.
   * Order matters: replay > expiry > drift (cheapest, most-specific first).
   */
  verify(binding: ApprovalBinding, action: CanonicalAction): VerifyResult {
    if (this.consumed.has(binding.nonce)) {
      return { ok: false, reason: "replay: nonce already consumed" };
    }
    if (this.now() > binding.expiresAt) {
      return { ok: false, reason: "expired: approval window elapsed" };
    }
    const recomputed = computeBoundaryHmac(canonicalizeAction(action), this.secret);
    const a = Buffer.from(recomputed, "utf-8");
    const b = Buffer.from(binding.actionHash, "utf-8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { ok: false, reason: "hash drift: action changed since approval" };
    }
    this.consumed.add(binding.nonce);
    return { ok: true };
  }
}
