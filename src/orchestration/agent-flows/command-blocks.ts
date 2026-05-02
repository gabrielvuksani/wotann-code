/**
 * command-blocks — Warp-terminal-style block-based command history.
 *
 * Pattern source: warpdotdev/warp. A "block" pairs one command with
 * its output and lifecycle status, so the UI can render the run as a
 * scrollable timeline that can be filtered, replayed, or exported.
 *
 * This module is the pure data layer. It does NOT execute commands —
 * the caller drives lifecycle via append, attachOutput, finalize.
 * That separation lets the daemon, the desktop replayer, and unit
 * tests share the same data structure.
 *
 * Quality bars:
 *   #6 honest stubs (no silent success).
 *   #7 zero module-level state (callers own the array).
 *   #13 zero process.env reads.
 *   #19 immutable updates only.
 */

/** Lifecycle state of a single command block. */
export type CommandBlockStatus =
  | "pending" // queued, not started
  | "running" // exec started
  | "succeeded" // exit 0 (or success-equivalent for non-shell commands)
  | "failed" // exit non-zero or exception
  | "cancelled"; // user-aborted

/**
 * One command block. The id is caller-supplied (UUID, monotonic int,
 * etc.) so the data layer stays deterministic. Output is appended
 * incrementally via attachOutput while status === "running".
 */
export interface CommandBlock {
  readonly id: string;
  readonly command: string;
  readonly output: string;
  readonly status: CommandBlockStatus;
  /** ISO-8601 timestamp of when the block was created. */
  readonly timestamp: string;
  /** Optional exit code — present once status is succeeded/failed. */
  readonly exitCode?: number;
}

/**
 * Create a fresh block in pending state. timestamp must be supplied so
 * the caller (not module-global) controls the clock — keeps tests
 * deterministic and respects QB#7.
 */
export function createBlock(id: string, command: string, timestamp: string): CommandBlock {
  if (id.length === 0) throw new Error("command-blocks: id required");
  return {
    id,
    command,
    output: "",
    status: "pending",
    timestamp,
  };
}

/**
 * Transition pending → running. Returns a new block; the input block
 * is not mutated. Throws if called on a non-pending block.
 */
export function startBlock(block: CommandBlock): CommandBlock {
  if (block.status !== "pending") {
    throw new Error(`command-blocks: cannot start block in status ${block.status}`);
  }
  return { ...block, status: "running" };
}

/**
 * Append output chunk while running. Returns new block. Allowed only
 * while status is "running"; other states throw.
 */
export function attachOutput(block: CommandBlock, chunk: string): CommandBlock {
  if (block.status !== "running") {
    throw new Error(`command-blocks: cannot append to block in status ${block.status}`);
  }
  return { ...block, output: block.output + chunk };
}

/**
 * Terminal transition. Caller supplies the resulting status (which
 * MUST be one of succeeded/failed/cancelled) and optional exit code.
 */
export function finalizeBlock(
  block: CommandBlock,
  status: "succeeded" | "failed" | "cancelled",
  exitCode?: number,
): CommandBlock {
  if (block.status !== "running" && block.status !== "pending") {
    throw new Error(`command-blocks: already finalized (status=${block.status})`);
  }
  return exitCode === undefined ? { ...block, status } : { ...block, status, exitCode };
}

/**
 * Replay-friendly serialization: produces a stable JSON-string
 * representation suitable for storage or cross-process transport.
 * Stable key order keeps diffs readable.
 */
export function serializeBlock(block: CommandBlock): string {
  const ordered: Record<string, unknown> = {
    id: block.id,
    timestamp: block.timestamp,
    command: block.command,
    status: block.status,
    output: block.output,
  };
  if (block.exitCode !== undefined) ordered["exitCode"] = block.exitCode;
  return JSON.stringify(ordered);
}

/**
 * Filter helper. Returns blocks whose status matches `status`. Empty
 * input yields empty output (no allocation surprises).
 */
export function blocksByStatus(
  blocks: readonly CommandBlock[],
  status: CommandBlockStatus,
): readonly CommandBlock[] {
  const out: CommandBlock[] = [];
  for (const b of blocks) {
    if (b.status === status) out.push(b);
  }
  return out;
}
