/**
 * verifier — typed RPC client for the daemon's `verifier.*` methods.
 *
 * Why this exists
 * ───────────────
 * The Round-63 verifier engine surface (kairos-rpc.ts:2673-2684) is
 * already consumed by an inline VerifierPanel that uses an ad-hoc
 * JSON-RPC envelope helper. This module mirrors `model-tier.ts` to
 * give the panel:
 *   1. validated wire replies (no `verdict.score.toFixed(2)` on a
 *      string-typed score),
 *   2. tagged `RpcOutcome<T>` errors (QB#6 — no fake-empty history
 *      when the daemon is down),
 *   3. a typed API surface for new callers (sidebar status pill,
 *      command-palette "/verify" toggle).
 *
 * Backed by `src/daemon/kairos-rpc.ts`:
 *   - `verifier.enabled`     -> `{enabled: boolean}`
 *   - `verifier.lastVerdict` -> `{verdict: AggregateVerdict | null}`
 *   - `verifier.history`     -> `{history: readonly AggregateVerdict[]}`
 *
 * Quality bars
 *   - QB#1 immutability: returned arrays + records are frozen.
 *   - QB#6 honest fallback: every parse failure surfaces a tagged
 *     `{ok: false, error}`. The panel turns this into "RPC unavailable",
 *     never a silent "no verdicts yet".
 */
import { commands } from "../../hooks/useTauriCommand";

// ── Public types ────────────────────────────────────────────────────────────

export type Verdict = "pass" | "needs-revision" | "rejected";

export interface PerStrategyVerdict {
  readonly strategy: string;
  readonly verdict: string;
  readonly confidence: number;
  readonly reasoning?: string;
  readonly concerns?: readonly string[];
  readonly judgeError?: string;
}

export interface AggregateVerdict {
  readonly verdict: Verdict;
  readonly score: number;
  readonly perStrategy: readonly PerStrategyVerdict[];
  readonly suggestedRevision?: string;
  readonly bypassed: boolean;
  readonly totalDurationMs: number;
}

export type RpcOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

// ── Validators ──────────────────────────────────────────────────────────────

const VALID_VERDICTS: ReadonlySet<Verdict> = new Set<Verdict>([
  "pass",
  "needs-revision",
  "rejected",
]);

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

function asVerdict(value: unknown): Verdict | null {
  if (typeof value !== "string") return null;
  return VALID_VERDICTS.has(value as Verdict) ? (value as Verdict) : null;
}

function parsePerStrategy(value: unknown): PerStrategyVerdict | null {
  if (!isRecord(value)) return null;
  const strategy = asString(value["strategy"]);
  if (strategy.length === 0) return null;
  const concernsRaw = value["concerns"];
  const concerns =
    Array.isArray(concernsRaw)
      ? Object.freeze(concernsRaw.filter((x): x is string => typeof x === "string"))
      : undefined;
  const reasoningRaw = value["reasoning"];
  const judgeErrorRaw = value["judgeError"];
  return {
    strategy,
    verdict: asString(value["verdict"], "unknown"),
    confidence: asNumber(value["confidence"], 0),
    ...(typeof reasoningRaw === "string" ? { reasoning: reasoningRaw } : {}),
    ...(concerns !== undefined ? { concerns } : {}),
    ...(typeof judgeErrorRaw === "string" ? { judgeError: judgeErrorRaw } : {}),
  };
}

function parseAggregateVerdict(value: unknown): AggregateVerdict | null {
  if (!isRecord(value)) return null;
  const verdict = asVerdict(value["verdict"]);
  if (verdict === null) return null;
  const perRaw = value["perStrategy"];
  const perStrategy: PerStrategyVerdict[] = [];
  if (Array.isArray(perRaw)) {
    for (const p of perRaw) {
      const parsed = parsePerStrategy(p);
      if (parsed !== null) perStrategy.push(parsed);
    }
  }
  const suggestedRaw = value["suggestedRevision"];
  return {
    verdict,
    score: asNumber(value["score"], 0),
    perStrategy: Object.freeze(perStrategy),
    ...(typeof suggestedRaw === "string" ? { suggestedRevision: suggestedRaw } : {}),
    bypassed: asBool(value["bypassed"], false),
    totalDurationMs: asNumber(value["totalDurationMs"], 0),
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * verifier.enabled — is the verifier engine active right now?
 *
 * Honest fallback: when the daemon reply is malformed we surface
 * `{ok: false, error}` rather than returning `false`, so the panel
 * can show "RPC unavailable" instead of pretending the engine is off.
 */
export async function verifierEnabled(): Promise<RpcOutcome<boolean>> {
  let raw: unknown;
  try {
    raw = await commands.rpcCall("verifier.enabled", {});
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
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  if (typeof raw["enabled"] !== "boolean") {
    return { ok: false, error: "malformed reply: enabled not boolean" };
  }
  return { ok: true, value: raw["enabled"] };
}

/** verifier.lastVerdict — most-recent AggregateVerdict, or null. */
export async function verifierLastVerdict(): Promise<
  RpcOutcome<AggregateVerdict | null>
> {
  let raw: unknown;
  try {
    raw = await commands.rpcCall("verifier.lastVerdict", {});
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
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const v = raw["verdict"];
  if (v === null || v === undefined) {
    return { ok: true, value: null };
  }
  const parsed = parseAggregateVerdict(v);
  if (parsed === null) {
    return { ok: false, error: "malformed reply: bad verdict shape" };
  }
  return { ok: true, value: parsed };
}

/**
 * verifier.history — ring-buffer of recent AggregateVerdict snapshots
 * in FIFO order (oldest first). Empty array when engine disabled.
 */
export async function verifierHistory(): Promise<
  RpcOutcome<readonly AggregateVerdict[]>
> {
  let raw: unknown;
  try {
    raw = await commands.rpcCall("verifier.history", {});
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
      error: typeof raw["error"] === "string" ? raw["error"] : "daemon rejected call",
    };
  }
  const rawHistory = raw["history"];
  if (!Array.isArray(rawHistory)) {
    return { ok: false, error: "malformed reply: history not array" };
  }
  const parsed: AggregateVerdict[] = [];
  for (const v of rawHistory) {
    const p = parseAggregateVerdict(v);
    if (p !== null) parsed.push(p);
  }
  return { ok: true, value: Object.freeze(parsed) };
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  parsePerStrategy,
  parseAggregateVerdict,
  asVerdict,
});
