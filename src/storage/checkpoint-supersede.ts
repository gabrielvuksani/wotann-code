/**
 * checkpoint-supersede — rollback restore supersedes newer checkpoints (deer-flow 17447fc).
 *
 * Background: bytedance/deer-flow shipped a runtime fix where restoring an
 * older checkpoint creates a fresh snapshot at the HEAD position, even if
 * newer checkpoints exist. Without this, "rollback to yesterday" silently
 * dropped today's checkpoints from the visible HEAD lineage and caused the
 * "checkpoint X disappeared" class of UX bugs.
 *
 * Design:
 *   - Pure data transformation. Caller owns the checkpoint store.
 *   - Immutable: returns a NEW array. Original `checkpoints` is untouched.
 *   - The restored snapshot gets a fresh id supplied by the caller (so
 *     idempotency / collision handling stays out of this module).
 *   - The "supersede" semantics: after supersede, the new snapshot is the
 *     HEAD; all checkpoints that previously existed remain in the array
 *     for audit/undo, but their `headPointer` is false.
 *
 * Ported from: bytedance/deer-flow commit 17447fc (runtime/rollback).
 */

// ── Public types ─────────────────────────────────────────

export interface Checkpoint {
  /** Stable id. Caller-assigned; this module never invents one. */
  readonly id: string;
  /** Wall-clock ms when the checkpoint was created. */
  readonly createdAt: number;
  /**
   * If this checkpoint was the result of a restore, the id of the
   * checkpoint it was restored from. Otherwise undefined.
   */
  readonly restoredFromId?: string;
  /**
   * Whether this checkpoint is currently HEAD. Exactly one entry should
   * be HEAD at any time — `supersedeCheckpoint` enforces that.
   */
  readonly headPointer: boolean;
  /** Opaque payload — caller decides the shape. */
  readonly payload: unknown;
}

export interface SupersedeOptions {
  /**
   * The "now" timestamp for the new HEAD checkpoint. Defaults to
   * `Date.now()` only if not supplied. Tests should pass this for
   * determinism.
   */
  readonly now?: number;
}

export interface SupersedeResult {
  /** Updated checkpoint array with the new HEAD. */
  readonly checkpoints: readonly Checkpoint[];
  /** The new HEAD checkpoint (also present in `checkpoints`). */
  readonly newHead: Checkpoint;
}

export class CheckpointNotFoundError extends Error {
  constructor(restoreId: string) {
    super(`checkpoint id not found: ${restoreId}`);
    this.name = "CheckpointNotFoundError";
  }
}

export class CheckpointIdCollisionError extends Error {
  constructor(newId: string) {
    super(`new checkpoint id collides with existing id: ${newId}`);
    this.name = "CheckpointIdCollisionError";
  }
}

// ── Pure algorithm ───────────────────────────────────────

/**
 * Supersede the current HEAD by creating a new checkpoint that copies
 * the payload of `restoreId` but takes a fresh `newId` and headPointer.
 *
 *   - All existing checkpoints have `headPointer` cleared.
 *   - The new HEAD is appended.
 *   - The original `checkpoints` array is unchanged.
 */
export function supersedeCheckpoint(
  checkpoints: readonly Checkpoint[],
  restoreId: string,
  newId: string,
  opts: SupersedeOptions = {},
): SupersedeResult {
  if (typeof restoreId !== "string" || restoreId.length === 0) {
    throw new CheckpointNotFoundError(String(restoreId));
  }
  if (typeof newId !== "string" || newId.length === 0) {
    throw new CheckpointIdCollisionError(String(newId));
  }
  const source = checkpoints.find((c) => c.id === restoreId);
  if (!source) throw new CheckpointNotFoundError(restoreId);
  if (checkpoints.some((c) => c.id === newId)) {
    throw new CheckpointIdCollisionError(newId);
  }

  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const newHead: Checkpoint = {
    id: newId,
    createdAt: now,
    restoredFromId: restoreId,
    headPointer: true,
    payload: source.payload,
  };

  const updated: Checkpoint[] = checkpoints.map((c) =>
    c.headPointer ? { ...c, headPointer: false } : c,
  );
  updated.push(newHead);

  return { checkpoints: updated, newHead };
}

/**
 * Find the current HEAD. Returns undefined when no entry has
 * `headPointer === true`.
 */
export function currentHead(checkpoints: readonly Checkpoint[]): Checkpoint | undefined {
  return checkpoints.find((c) => c.headPointer);
}

/**
 * Verify the invariant "exactly one HEAD" — useful as an assertion in
 * callers that want belt-and-suspenders safety.
 */
export function isSingleHead(checkpoints: readonly Checkpoint[]): boolean {
  let count = 0;
  for (const c of checkpoints) if (c.headPointer) count += 1;
  return count === 1;
}
