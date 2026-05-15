/**
 * Sticky-Rotation Wire — integration layer between {@link StickyRotation}
 * and {@link CredentialPool}.
 *
 * WHY A WIRE INSTEAD OF DIRECT EMBEDDING?
 * The integration option we picked is Option B (wrap, not replace). The
 * existing `getCredential()` switch on `rotationStrategy` keeps every
 * pre-wire behaviour intact — sticky-rotation is consulted ONLY when:
 *   1. The feature gate `WOTANN_STICKY_ROTATION=1` is set, OR
 *   2. The caller supplied a sticky config on the pool.
 *
 * When the sticky layer "votes to stay" (returns a current credential),
 * the pool returns that credential without consulting its strategy. When
 * sticky-rotation votes to advance (returns `null` from {@link consult}),
 * the pool falls through to the original strategy switch. This means:
 *
 *  - Existing tests, existing behaviours: unchanged.
 *  - With the gate ON: hot conversations reuse the same credential for
 *    `stickyLimit` calls so Anthropic's prompt cache keeps warming up
 *    the same prefix — up to 10x cache savings on the cached portion.
 *  - Auth/rate-limit errors call {@link forceRotate} so we don't burn
 *    the sticky budget on a credential we already know is unusable.
 *
 * NO TOKEN VALUES ever flow through this wire. We rotate credential IDs
 * (opaque handles); the pool dereferences id -> AccountCredential when
 * the caller is ready. This preserves the Quality Bar #6 security rule.
 *
 * NOT a singleton. One instance per `CredentialPool` per provider. The
 * caller (CredentialPool) owns the lifecycle so test isolation is
 * straightforward — every fresh `CredentialPool` builds its own wire.
 */

import { StickyRotation } from "./sticky-rotation.js";
import type { ProviderName } from "../core/types.js";

/**
 * Resolve the sticky-rotation feature gate from the environment.
 *
 * Truthy values: "1", "true" (case-insensitive). Anything else is OFF.
 * The lookup happens at call-time, NOT at module load, so tests can
 * mutate `process.env.WOTANN_STICKY_ROTATION` between cases without
 * needing module reload tricks.
 */
export function isStickyRotationEnabled(): boolean {
  const raw = process.env["WOTANN_STICKY_ROTATION"];
  if (raw === undefined) return false;
  const normalised = raw.toLowerCase();
  return normalised === "1" || normalised === "true";
}

/**
 * Resolve the sticky-rotation debug gate. When ON, the wire emits debug
 * lines to stderr via `process.stderr.write` (the existing provider
 * diagnostic channel — see codex-adapter.ts:339).
 */
export function isStickyRotationDebugEnabled(): boolean {
  const raw = process.env["WOTANN_STICKY_ROTATION_DEBUG"];
  if (raw === undefined) return false;
  const normalised = raw.toLowerCase();
  return normalised === "1" || normalised === "true";
}

export interface StickyWireConfig {
  /** Override the default sticky limit (10). Same semantics as StickyRotation. */
  readonly stickyLimit?: number;
  /**
   * Force the wire ON even if the env gate is OFF. Used by callers that
   * want sticky behaviour unconditionally (e.g. integration tests).
   */
  readonly forceEnabled?: boolean;
}

/**
 * Result of {@link StickyRotationWire.consult}.
 *
 * - `kind: "stay"`  — sticky-rotation votes to reuse the current id;
 *                     the pool should return that id's credential.
 * - `kind: "advance"` — sticky-rotation has exhausted its budget OR no
 *                       active rotation exists yet for the provider;
 *                       the pool should defer to its strategy switch.
 * - `kind: "no-id"`  — the resolved id is no longer in the pool (it was
 *                      removed / blacklisted); the pool should advance.
 */
export type StickyConsultation =
  | { readonly kind: "stay"; readonly credentialId: string; readonly usesRemaining: number }
  | { readonly kind: "advance" }
  | { readonly kind: "no-id" };

/**
 * Per-provider sticky-rotation state. Built lazily — we only create a
 * StickyRotation for a provider when the wire is actively consulted for
 * it. Keeps the memory footprint zero for providers that never opt-in.
 */
export class StickyRotationWire {
  private readonly rotators: Map<ProviderName, StickyRotation> = new Map();
  private readonly config: StickyWireConfig;

  constructor(config?: StickyWireConfig) {
    this.config = config ?? {};
  }

  /**
   * Is the sticky layer active for THIS call? Combines the env gate and
   * the `forceEnabled` config override. Evaluated per-call so tests can
   * flip the gate between cases.
   */
  isActive(): boolean {
    return this.config.forceEnabled === true || isStickyRotationEnabled();
  }

  /**
   * Consult the sticky rotator for a provider.
   *
   * The caller passes the currently-available credential IDs (already
   * filtered for blacklist / rate-limit / billing) in their preferred
   * order. The wire makes one of three decisions:
   *
   *   1. Sticky is inactive       -> returns `advance` (caller's strategy wins)
   *   2. No active rotator yet    -> builds one from `candidateIds` and returns `advance`
   *   3. Active rotator exists    -> {@link StickyRotation.next} returns an id;
   *                                  if id is still in `candidateIds`, vote `stay`;
   *                                  otherwise vote `no-id` (caller should advance)
   *
   * IMPORTANT: This method calls `next()` on the rotator (i.e. it
   * consumes a use). Callers that want to inspect without consuming
   * should use {@link peek} instead.
   */
  consult(provider: ProviderName, candidateIds: readonly string[]): StickyConsultation {
    if (!this.isActive()) return { kind: "advance" };
    if (candidateIds.length === 0) return { kind: "advance" };

    let rotator = this.rotators.get(provider);
    if (!rotator) {
      // First consult for this provider — build a fresh rotator from
      // the current candidates. We don't consume a use on the build
      // call (return `advance` so the caller's strategy chooses the
      // first credential normally) because the rotator's natural
      // contract is "call next() to get a credential". Mixing build +
      // consume would cause the first credential to skip rotation
      // accounting entirely.
      rotator = new StickyRotation({
        items: candidateIds,
        stickyLimit: this.config.stickyLimit,
        rotationKey: `cred-pool:${provider}`,
      });
      this.rotators.set(provider, rotator);
      const id = rotator.next();
      // Trace the build path so operators can confirm sticky kicked in.
      this.debug(
        `built rotator for provider=${provider} items=${candidateIds.length} initial=${id}`,
      );
      // The initial id IS valid (it came from candidateIds) — vote stay.
      // If it isn't in candidateIds (shouldn't happen because we built
      // from candidateIds), fall through to no-id.
      if (candidateIds.includes(id)) {
        const stats = rotator.stats();
        return { kind: "stay", credentialId: id, usesRemaining: stats.usesRemaining };
      }
      return { kind: "no-id" };
    }

    const id = rotator.next();
    if (!candidateIds.includes(id)) {
      // The id we'd reuse is no longer healthy (blacklisted / rate-limited
      // / removed). Tell the caller to advance via their strategy.
      this.debug(`id ${id} not in candidates (provider=${provider}); advancing`);
      return { kind: "no-id" };
    }
    const stats = rotator.stats();
    this.debug(`reused ${id} for provider=${provider} (uses remaining: ${stats.usesRemaining})`);
    return { kind: "stay", credentialId: id, usesRemaining: stats.usesRemaining };
  }

  /**
   * Manually force the rotator for a provider to advance. Intended for
   * auth-error / 429 / 503 hits where the current credential is known
   * bad — we don't want to keep burning the sticky budget on it.
   *
   * No-op if there is no rotator for this provider yet.
   */
  forceRotate(provider: ProviderName): void {
    const rotator = this.rotators.get(provider);
    if (!rotator) return;
    rotator.forceRotate();
    this.debug(`forceRotate fired for provider=${provider}`);
  }

  /**
   * Snapshot diagnostic info for a provider — used by tests / status UI.
   * Returns `null` when no rotator has been built for the provider.
   */
  stats(provider: ProviderName): ReturnType<StickyRotation["stats"]> | null {
    const rotator = this.rotators.get(provider);
    return rotator ? rotator.stats() : null;
  }

  /**
   * Drop the rotator for a provider (e.g. when the credentials list
   * changes underneath the wire and we want to rebuild fresh on next
   * consult). Quality Bar #19 — explicit reset rather than a dead
   * zombie instance.
   */
  reset(provider?: ProviderName): void {
    if (provider) {
      this.rotators.delete(provider);
    } else {
      this.rotators.clear();
    }
  }

  private debug(line: string): void {
    if (!isStickyRotationDebugEnabled()) return;
    // Match the existing provider debug pattern (codex-adapter.ts:339):
    // write to stderr so it never pollutes stdout / chat. Prefix is
    // grep-friendly: `WOTANN_STICKY_ROTATION_DEBUG=1 wotann 2>diag.log`
    // then `grep '\[sticky\]' diag.log`.
    process.stderr.write(`[sticky] ${line}\n`);
  }
}
