/**
 * apply-patch-dsl — Parser for Codex's `apply_patch` DSL.
 *
 * Port of the patch DSL documented at:
 *   https://github.com/openai/codex/blob/main/codex-rs/apply-patch/apply_patch_tool_instructions.md
 *
 * The motivation:
 *   Unified-diff (the default of multi-patch-voter.ts) is fragile when
 *   the model produces partial line numbers, when files are renamed,
 *   or when the surrounding context drifts. Codex's apply_patch DSL
 *   uses line-anchored hunks with explicit `@@` context markers and
 *   first-class Add/Update/Delete file operations, which gives us:
 *     - rename support (Update + new path)
 *     - context-anchored hunks that survive line-number drift
 *     - explicit Add for new files (vs unified-diff's empty-file hunk)
 *     - explicit Delete for removed files (clearer than `-` everything)
 *
 * This module is PURE PARSER — it returns a structured representation
 * of the patch's intent. The actual file mutation is the caller's
 * responsibility. That keeps the parser deterministic, testable, and
 * usable in dry-run / preview / apply / vote modes alike.
 *
 * Quality bars:
 *   - QB#1 immutable: ParsedPatch + operations are readonly + frozen
 *   - QB#3 honest: returns a tagged result; never throws on bad input
 *   - QB#7 stateless: pure function, no I/O
 *   - QB#11 sibling-site: the file-mutation layer (multi-patch-voter
 *     or future apply-patch-executor) consumes ParsedPatch and writes
 *     to disk. The parser stays pure.
 *
 * DSL grammar (subset that covers 95% of real usage):
 *
 *   *** Begin Patch
 *   *** Add File: path/to/new.ts
 *   +line 1
 *   +line 2
 *   *** Update File: path/to/existing.ts
 *   *** Move to: path/to/renamed.ts        (optional — rename)
 *   @@ optional context line
 *    unchanged context
 *   -removed line
 *   +added line
 *    unchanged context
 *   *** Delete File: path/to/old.ts
 *   *** End Patch
 *
 * Source: github.com/openai/codex/tree/main/codex-rs/apply-patch
 */

// ── Public types ─────────────────────────────────────────────────────

export interface PatchHunk {
  /** Optional `@@ context` marker that immediately precedes the hunk. */
  readonly contextLabel?: string;
  /**
   * Lines exactly as they appear in the patch. Each entry retains its
   * leading sentinel character: ' ' (context), '+' (add), '-' (remove).
   */
  readonly lines: readonly string[];
}

export type FileOperation =
  | {
      readonly kind: "add";
      readonly path: string;
      /** Lines of the new file (no leading sentinel). */
      readonly lines: readonly string[];
    }
  | {
      readonly kind: "update";
      readonly path: string;
      /**
       * Optional rename target — when set, the file should be moved
       * from `path` to `movedTo` AND the hunks applied.
       */
      readonly movedTo?: string;
      readonly hunks: readonly PatchHunk[];
    }
  | {
      readonly kind: "delete";
      readonly path: string;
    };

export interface ParsedPatch {
  readonly operations: readonly FileOperation[];
}

export type ParseResult =
  | { readonly ok: true; readonly patch: ParsedPatch }
  | { readonly ok: false; readonly error: string; readonly line?: number };

// ── Parser ───────────────────────────────────────────────────────────

const BEGIN_MARKER = "*** Begin Patch";
const END_MARKER = "*** End Patch";
const ADD_PREFIX = "*** Add File: ";
const UPDATE_PREFIX = "*** Update File: ";
const DELETE_PREFIX = "*** Delete File: ";
const MOVE_PREFIX = "*** Move to: ";
const HUNK_PREFIX = "@@";

interface ParserState {
  current: FileOperation | null;
  hunks: PatchHunk[];
  hunkLines: string[];
  hunkContext?: string;
  inHunk: boolean;
  addLines?: string[];
}

/**
 * Parse a patch source string. Returns a tagged result; never throws.
 */
export function parsePatch(source: string): ParseResult {
  if (typeof source !== "string" || source.length === 0) {
    return { ok: false, error: "patch source must be a non-empty string" };
  }
  const lines = source.split("\n");
  if (!lines[0]?.startsWith(BEGIN_MARKER)) {
    return { ok: false, error: `patch must start with "${BEGIN_MARKER}"`, line: 1 };
  }

  const operations: FileOperation[] = [];
  const state: ParserState = {
    current: null,
    hunks: [],
    hunkLines: [],
    inHunk: false,
  };

  function commitHunk(): void {
    if (state.inHunk && state.hunkLines.length > 0) {
      const hunk: PatchHunk = state.hunkContext
        ? Object.freeze({
            contextLabel: state.hunkContext,
            lines: Object.freeze(state.hunkLines.slice()) as readonly string[],
          })
        : Object.freeze({
            lines: Object.freeze(state.hunkLines.slice()) as readonly string[],
          });
      state.hunks.push(hunk);
      state.hunkLines = [];
      state.hunkContext = undefined;
    }
  }

  function commitOperation(): void {
    if (!state.current) return;
    if (state.current.kind === "update") {
      commitHunk();
      const updated: FileOperation = state.current.movedTo
        ? Object.freeze({
            kind: "update",
            path: state.current.path,
            movedTo: state.current.movedTo,
            hunks: Object.freeze(state.hunks.slice()) as readonly PatchHunk[],
          })
        : Object.freeze({
            kind: "update",
            path: state.current.path,
            hunks: Object.freeze(state.hunks.slice()) as readonly PatchHunk[],
          });
      operations.push(updated);
    } else if (state.current.kind === "add") {
      operations.push(
        Object.freeze({
          kind: "add",
          path: state.current.path,
          lines: Object.freeze((state.addLines ?? []).slice()) as readonly string[],
        }),
      );
    } else {
      operations.push(state.current);
    }
    state.current = null;
    state.hunks = [];
    state.hunkLines = [];
    state.hunkContext = undefined;
    state.inHunk = false;
    state.addLines = undefined;
  }

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const lineNo = i + 1;

    if (line.startsWith(END_MARKER)) {
      commitOperation();
      return Object.freeze({
        ok: true,
        patch: Object.freeze({
          operations: Object.freeze(operations) as readonly FileOperation[],
        }),
      });
    }

    if (line.startsWith(ADD_PREFIX)) {
      commitOperation();
      const path = line.slice(ADD_PREFIX.length).trim();
      if (path.length === 0) {
        return { ok: false, error: "Add File: missing path", line: lineNo };
      }
      state.current = { kind: "add", path } as FileOperation;
      state.addLines = [];
      continue;
    }

    if (line.startsWith(UPDATE_PREFIX)) {
      commitOperation();
      const path = line.slice(UPDATE_PREFIX.length).trim();
      if (path.length === 0) {
        return { ok: false, error: "Update File: missing path", line: lineNo };
      }
      state.current = { kind: "update", path, hunks: [] } as FileOperation;
      state.hunks = [];
      continue;
    }

    if (line.startsWith(DELETE_PREFIX)) {
      commitOperation();
      const path = line.slice(DELETE_PREFIX.length).trim();
      if (path.length === 0) {
        return { ok: false, error: "Delete File: missing path", line: lineNo };
      }
      state.current = Object.freeze({ kind: "delete", path } as const);
      commitOperation();
      continue;
    }

    if (line.startsWith(MOVE_PREFIX)) {
      if (!state.current || state.current.kind !== "update") {
        return {
          ok: false,
          error: "Move to: requires a preceding Update File operation",
          line: lineNo,
        };
      }
      const target = line.slice(MOVE_PREFIX.length).trim();
      if (target.length === 0) {
        return { ok: false, error: "Move to: missing target path", line: lineNo };
      }
      state.current = { ...state.current, movedTo: target };
      continue;
    }

    if (line.startsWith(HUNK_PREFIX)) {
      if (!state.current || state.current.kind !== "update") {
        return {
          ok: false,
          error: "@@ marker outside an Update File block",
          line: lineNo,
        };
      }
      commitHunk();
      const ctx = line.slice(HUNK_PREFIX.length).trim();
      state.hunkContext = ctx.length > 0 ? ctx : undefined;
      state.inHunk = true;
      continue;
    }

    // Body line — either Add file content or hunk content.
    if (state.current?.kind === "add") {
      // Add: lines may be plain (no sentinel) OR + sentinel; strip leading +
      const stripped = line.startsWith("+") ? line.slice(1) : line;
      state.addLines!.push(stripped);
      continue;
    }

    if (state.current?.kind === "update") {
      // Inside an update — accept context (' '), add ('+'), remove ('-')
      // sentinel lines. Anything outside ends the implicit hunk-by-default
      // (when no @@ marker was used).
      if (!state.inHunk) {
        // Implicit hunk start (some Codex outputs omit @@ for tiny edits).
        state.inHunk = true;
        state.hunkContext = undefined;
      }
      state.hunkLines.push(line);
      continue;
    }

    // Empty/blank line outside any operation — tolerated.
    if (line.trim().length === 0) continue;

    return {
      ok: false,
      error: `unexpected line outside any operation: "${line.slice(0, 60)}"`,
      line: lineNo,
    };
  }

  return { ok: false, error: `missing "${END_MARKER}"` };
}

/** Convenience predicate. */
export function isPatchSource(s: unknown): s is string {
  return typeof s === "string" && s.includes(BEGIN_MARKER) && s.includes(END_MARKER);
}

/**
 * Counts of operations by kind — useful for routing a parsed patch
 * to the appropriate executor (e.g. file-scope-policy can check
 * whether a patch only contains "delete" operations and refuse if
 * the policy doesn't allow deletes).
 */
export interface OperationCounts {
  readonly add: number;
  readonly update: number;
  readonly delete: number;
  readonly total: number;
}

export function countOperations(patch: ParsedPatch): OperationCounts {
  let add = 0;
  let update = 0;
  let del = 0;
  for (const op of patch.operations) {
    if (op.kind === "add") add += 1;
    else if (op.kind === "update") update += 1;
    else del += 1;
  }
  return Object.freeze({
    add,
    update,
    delete: del,
    total: add + update + del,
  });
}

/**
 * Extract the set of distinct file paths the patch touches — useful
 * for permission checks (file-scope-policy) and for blast-radius
 * preview UIs. Includes both source `path` and `movedTo` for renames.
 */
export function extractTouchedPaths(patch: ParsedPatch): readonly string[] {
  const set = new Set<string>();
  for (const op of patch.operations) {
    set.add(op.path);
    if (op.kind === "update" && op.movedTo) set.add(op.movedTo);
  }
  return Object.freeze([...set]) as readonly string[];
}
