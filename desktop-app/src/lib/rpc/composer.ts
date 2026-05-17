/**
 * composer — typed RPC client for the daemon's `composer.*` methods.
 *
 * Why this exists
 * ───────────────
 * `desktop-app/src/components/composer/MultiFileComposer.tsx` already
 * uses `invoke("composer.plan")` / `invoke("composer_apply")` directly,
 * but the wire shape is untyped and the error path falls into a
 * generic `setState({kind:"error", message})` blob. This module is
 * the typed, validated seam — mirrors `model-tier.ts` so the new
 * `ComposerPanel.tsx` can present structured plan/apply outcomes.
 *
 * Backed by `src/daemon/kairos-rpc.ts`:
 *   - `composer.plan`  (line 6060): dry-run, returns unified-diff
 *     preview per edit. Shape: `{ok, plan: ComposerPlanEntry[], total}`.
 *   - `composer.apply` (line 5253): performs writes, returns
 *     `{ok, applied, failures, total}`.
 *
 * Quality bars
 *   - QB#1 immutability: every returned record is readonly + frozen.
 *   - QB#6 honest fallback: malformed wire replies surface a tagged
 *     `{ok: false, error}` rather than collapsing to an empty plan.
 */
import { commands } from "../../hooks/useTauriCommand";

// ── Public types ────────────────────────────────────────────────────────────

/** One file's edit request sent to the daemon. */
export interface ComposerEdit {
  readonly path: string;
  readonly newContent: string;
  readonly acceptedHunkIds?: readonly string[];
}

/** One file's dry-run diff entry returned by `composer.plan`. */
export interface ComposerPlanEntry {
  readonly path: string;
  readonly resolved: string;
  readonly inWorkspace: boolean;
  readonly isNew: boolean;
  readonly previewBytes: number;
  readonly oldBytes: number;
  readonly diff: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface ComposerPlanResult {
  readonly plan: readonly ComposerPlanEntry[];
  readonly total: number;
}

/** One file's failure record returned by `composer.apply`. */
export interface ComposerApplyFailure {
  readonly path: string;
  readonly error: string;
}

export interface ComposerApplyResult {
  readonly applied: number;
  readonly failures: readonly ComposerApplyFailure[];
  readonly total: number;
}

export type RpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// ── Validators ──────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback: string = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback: number = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBool(value: unknown, fallback: boolean = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parsePlanEntry(value: unknown): ComposerPlanEntry | null {
  if (!isRecord(value)) return null;
  const path = asString(value["path"]);
  if (path.length === 0) return null;
  return {
    path,
    resolved: asString(value["resolved"], path),
    inWorkspace: asBool(value["inWorkspace"], false),
    isNew: asBool(value["isNew"], false),
    previewBytes: asNumber(value["previewBytes"], 0),
    oldBytes: asNumber(value["oldBytes"], 0),
    diff: asString(value["diff"], ""),
    additions: asNumber(value["additions"], 0),
    deletions: asNumber(value["deletions"], 0),
  };
}

function parseApplyFailure(value: unknown): ComposerApplyFailure | null {
  if (!isRecord(value)) return null;
  return {
    path: asString(value["path"], "<unknown>"),
    error: asString(value["error"], "unspecified failure"),
  };
}

function validateEdits(edits: readonly ComposerEdit[]): string | null {
  if (!Array.isArray(edits)) return "edits array required";
  if (edits.length === 0) return "edits array must not be empty";
  for (const e of edits) {
    if (!e || typeof e !== "object") return "edit must be an object";
    if (typeof e.path !== "string" || e.path.length === 0) {
      return "edit.path required";
    }
    if (typeof e.newContent !== "string") {
      return "edit.newContent must be a string";
    }
  }
  return null;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * composer.plan — dry-run a batch of multi-file edits.
 *
 * Returns a per-edit diff entry the UI can render before the user
 * confirms. Errors surface as `{ok: false, error}` per QB#6.
 */
export async function composerPlan(
  edits: readonly ComposerEdit[],
): Promise<RpcOutcome<ComposerPlanResult>> {
  const validationError = validateEdits(edits);
  if (validationError !== null) {
    return { ok: false, error: validationError };
  }
  const planRequest = edits.map((e) => ({
    path: e.path,
    newContent: e.newContent,
  }));
  let raw: unknown;
  try {
    raw = await commands.rpcCall("composer.plan", { edits: planRequest });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected plan",
    };
  }
  const rawPlan = raw["plan"];
  if (!Array.isArray(rawPlan)) {
    return { ok: false, error: "malformed reply: plan not array" };
  }
  const plan: ComposerPlanEntry[] = [];
  for (const entry of rawPlan) {
    const p = parsePlanEntry(entry);
    if (p !== null) plan.push(p);
  }
  const total = asNumber(raw["total"], plan.length);
  return {
    ok: true,
    value: Object.freeze({ plan: Object.freeze(plan), total }),
  };
}

/**
 * composer.apply — apply a batch of multi-file edits.
 *
 * Returns per-edit success/failure counts. The daemon enforces that
 * resolved paths live inside the active workspace (see kairos-rpc.ts:5267)
 * so an attacker can't redirect writes via `composer.apply`.
 */
export async function composerApply(
  edits: readonly ComposerEdit[],
): Promise<RpcOutcome<ComposerApplyResult>> {
  const validationError = validateEdits(edits);
  if (validationError !== null) {
    return { ok: false, error: validationError };
  }
  const applyRequest = edits.map((e) => ({
    path: e.path,
    newContent: e.newContent,
    ...(e.acceptedHunkIds !== undefined
      ? { acceptedHunkIds: [...e.acceptedHunkIds] }
      : {}),
  }));
  let raw: unknown;
  try {
    raw = await commands.rpcCall("composer.apply", { edits: applyRequest });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "malformed reply: not an object" };
  }
  if (raw["ok"] === false && (raw["applied"] === undefined || raw["applied"] === 0)) {
    return {
      ok: false,
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected apply",
    };
  }
  const applied = asNumber(raw["applied"], 0);
  const rawFailures = raw["failures"];
  const failures: ComposerApplyFailure[] = [];
  if (Array.isArray(rawFailures)) {
    for (const f of rawFailures) {
      const p = parseApplyFailure(f);
      if (p !== null) failures.push(p);
    }
  }
  const total = asNumber(raw["total"], applied + failures.length);
  return {
    ok: true,
    value: Object.freeze({
      applied,
      failures: Object.freeze(failures),
      total,
    }),
  };
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  parsePlanEntry,
  parseApplyFailure,
  validateEdits,
});
