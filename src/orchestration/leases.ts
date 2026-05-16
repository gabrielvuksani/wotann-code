/**
 * Resource leases — agentmemory primitive #3 (exclusive-ownership half).
 *
 * What it is: a TTL-based exclusive-lock registry. Agents `acquire` a
 * named resource and receive a token + expiry. While the lease is
 * valid, other acquirers are refused. The owner can `release` early
 * or `extend` the TTL. Expired leases are reaped on EVERY operation
 * so a crashed owner cannot indefinitely block the resource.
 *
 * Why not just a Mutex? Two reasons:
 *   1. Locks held by crashed agents must auto-release on TTL.
 *   2. Multiple consumer-types share one registry by namespacing the
 *      resource string ("write:plan.md", "model:claude-opus", ...).
 *
 * Token model: an opaque string returned to the acquirer. Anyone holding
 * the token can release or extend; loss of the token means waiting for
 * the TTL. We do NOT auto-transfer tokens — that ambiguity is the kind
 * of footgun that bites at 3am.
 *
 * QUALITY BARS
 *   QB #6  acquire() returns `null` (not throws) on contention — the
 *           happy-path consumer expects retry/back-off, not exceptions.
 *   QB #7  per-instance state (`new LeaseRegistry()`); no module
 *           globals. Tests own their registry.
 *   QB #13 zero process.env reads.
 *
 * Immutability: `LeaseHandle` results are frozen. Internal map mutates;
 * callers never see the raw map.
 */

import { randomUUID } from "node:crypto";

/** Opaque token returned on acquire. Required to release/extend. */
export type LeaseToken = string;

/** A live lease record visible to callers. Frozen. */
export interface LeaseHandle {
  readonly resource: string;
  readonly owner: string;
  readonly token: LeaseToken;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

/** Registry options. */
export interface LeaseRegistryOptions {
  /** Clock injection for deterministic tests. */
  readonly now?: () => number;
  /** Default TTL when acquire is called without one. Default: 30s. */
  readonly defaultTtlMs?: number;
  /** Max number of distinct resources tracked. Default: unlimited. */
  readonly maxResources?: number;
}

/** Live lease entry held internally — re-frozen before returning. */
interface InternalLease {
  resource: string;
  owner: string;
  token: LeaseToken;
  acquiredAt: number;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 30_000;

/**
 * Validate resource / owner strings. Empty or non-string inputs throw
 * — silent fallback to "" would silently coalesce unrelated leases.
 */
function assertNonEmpty(label: string, s: unknown): asserts s is string {
  if (typeof s !== "string" || s.length === 0) {
    throw new Error(`${label} must be a non-empty string; got ${JSON.stringify(s)}.`);
  }
}

function assertPositiveInt(label: string, n: unknown): asserts n is number {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    throw new Error(`${label} must be a positive integer ms; got ${JSON.stringify(n)}.`);
  }
}

function freezeHandle(lease: InternalLease): LeaseHandle {
  return Object.freeze({
    resource: lease.resource,
    owner: lease.owner,
    token: lease.token,
    acquiredAt: lease.acquiredAt,
    expiresAt: lease.expiresAt,
  });
}

/**
 * In-process lease registry. One registry per coordinator (typically
 * the autonomous-loop owner). Cross-process leases require a transport
 * (see signals.ts SignalTransport pattern); not wired today.
 *
 * HONEST STUB: cross-process / daemon-spanning leases are not part of
 * this primitive. Today only in-process exclusion is enforced, matching
 * WOTANN's current single-process autonomous loop. A separate primitive
 * will wrap this with daemon coordination later.
 */
export class LeaseRegistry {
  private readonly leases = new Map<string, InternalLease>();
  private readonly now: () => number;
  private readonly defaultTtlMs: number;
  private readonly maxResources?: number;
  private closed = false;

  constructor(options: LeaseRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
    this.maxResources = options.maxResources;
    if (options.defaultTtlMs !== undefined) {
      assertPositiveInt("defaultTtlMs", options.defaultTtlMs);
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("LeaseRegistry is closed.");
  }

  /**
   * Reap any lease whose expiry has passed. Called by every public
   * operation so the registry self-cleans on access — no background
   * timer (avoids holding the event loop open).
   */
  private reapExpired(nowMs: number): void {
    for (const [resource, lease] of this.leases) {
      if (lease.expiresAt <= nowMs) {
        this.leases.delete(resource);
      }
    }
  }

  /**
   * Try to acquire exclusive ownership of `resource` for `owner` with
   * a TTL of `ttlMs`. Returns a frozen handle on success, `null` if
   * the resource is currently held by another owner. If the same
   * owner re-acquires, we issue a NEW token and refresh expiry — this
   * matches the "owner-reentrant" pattern most agents expect.
   */
  acquire(resource: string, owner: string, ttlMs?: number): LeaseHandle | null {
    this.assertOpen();
    assertNonEmpty("resource", resource);
    assertNonEmpty("owner", owner);
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    assertPositiveInt("ttlMs", effectiveTtl);
    const nowMs = this.now();
    this.reapExpired(nowMs);
    const existing = this.leases.get(resource);
    if (existing && existing.owner !== owner) {
      return null;
    }
    if (!existing && this.maxResources !== undefined && this.leases.size >= this.maxResources) {
      throw new Error(`LeaseRegistry full (${this.maxResources}). Reap or raise maxResources.`);
    }
    const lease: InternalLease = {
      resource,
      owner,
      token: randomUUID(),
      acquiredAt: nowMs,
      expiresAt: nowMs + effectiveTtl,
    };
    this.leases.set(resource, lease);
    return freezeHandle(lease);
  }

  /**
   * Release a lease. Returns true on success, false if the resource
   * isn't held, the token doesn't match, or the lease already expired.
   */
  release(resource: string, token: LeaseToken): boolean {
    this.assertOpen();
    assertNonEmpty("resource", resource);
    assertNonEmpty("token", token);
    const nowMs = this.now();
    this.reapExpired(nowMs);
    const existing = this.leases.get(resource);
    if (!existing || existing.token !== token) return false;
    this.leases.delete(resource);
    return true;
  }

  /**
   * Extend an active lease's TTL. Returns the updated handle on
   * success, `null` if the lease is missing, expired, or owned by a
   * different token. The new expiry is computed from NOW, not the old
   * expiry, so callers don't accumulate clock drift.
   */
  extend(resource: string, token: LeaseToken, ttlMs: number): LeaseHandle | null {
    this.assertOpen();
    assertNonEmpty("resource", resource);
    assertNonEmpty("token", token);
    assertPositiveInt("ttlMs", ttlMs);
    const nowMs = this.now();
    this.reapExpired(nowMs);
    const existing = this.leases.get(resource);
    if (!existing || existing.token !== token) return null;
    existing.expiresAt = nowMs + ttlMs;
    return freezeHandle(existing);
  }

  /** Inspect a lease without taking action. Returns null if missing/expired. */
  inspect(resource: string): LeaseHandle | null {
    this.assertOpen();
    assertNonEmpty("resource", resource);
    const nowMs = this.now();
    this.reapExpired(nowMs);
    const existing = this.leases.get(resource);
    if (!existing) return null;
    return freezeHandle(existing);
  }

  /** Snapshot all live leases. */
  list(): ReadonlyArray<LeaseHandle> {
    this.assertOpen();
    const nowMs = this.now();
    this.reapExpired(nowMs);
    return Object.freeze(
      Array.from(this.leases.values())
        .map(freezeHandle)
        .sort((a, b) => a.resource.localeCompare(b.resource)),
    );
  }

  /** Number of live leases. */
  size(): number {
    this.assertOpen();
    this.reapExpired(this.now());
    return this.leases.size;
  }

  /** Drop everything and refuse further work. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.leases.clear();
  }
}

/** Convenience factory. */
export function createLeaseRegistry(options?: LeaseRegistryOptions): LeaseRegistry {
  return new LeaseRegistry(options);
}
