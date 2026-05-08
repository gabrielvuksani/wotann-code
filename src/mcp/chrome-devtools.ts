/**
 * Chrome DevTools MCP tools — wraps the existing read-only chrome-bridge
 * (CDP on localhost:9222) to expose the three high-leverage DevTools
 * features Anthropic ships in chrome-devtools-mcp:
 *
 *   - lighthouse_audit({ url })
 *   - perf_trace_record({ url, durationMs })
 *   - memory_snapshot({ url })
 *
 * Each tool returns the raw DevTools Protocol payload (or a normalized
 * subset) so downstream tools can parse it. We do NOT re-format
 * Lighthouse output here — the consumer decides whether to summarize.
 *
 * QUALITY BARS
 *   - QB#1 immutable value types: every public shape is `readonly`
 *   - QB#6 honest stubs: when the bridge is unreachable, every tool
 *     returns `{ ok: false, kind, error }`. We never return empty
 *     "success" with synthetic data.
 *   - QB#7 per-call state: each call accepts a fresh `bridge` arg.
 *     No shared module-level singletons. Tests inject a stub bridge.
 *   - QB#11 sibling-site scan: this is the ONLY MCP-side wrapper for
 *     these three CDP features. The discovery / health-probe modules
 *     are off-limits and untouched.
 *   - QB#13 env guard: zero `process.env` reads.
 *
 * SECURITY: this file performs no shell/spawn. Only HTTP/WS via the
 * already-vetted chrome-bridge.
 */

// ── Public types ─────────────────────────────────────────────────────────

export type DevtoolsToolKind =
  | "lighthouse_audit"
  | "perf_trace_record"
  | "perf_trace_insights"
  | "memory_snapshot"
  | "ax_tree_snapshot";

export interface DevtoolsSuccess {
  readonly ok: true;
  readonly kind: DevtoolsToolKind;
  readonly payload: unknown;
}

export interface DevtoolsFailure {
  readonly ok: false;
  readonly kind: DevtoolsToolKind;
  readonly error: string;
}

export type DevtoolsResult = DevtoolsSuccess | DevtoolsFailure;

export interface LighthouseAuditOptions {
  readonly url: string;
  readonly categories?: readonly string[];
}

export interface PerfTraceRecordOptions {
  readonly url: string;
  readonly durationMs: number;
}

export interface MemorySnapshotOptions {
  readonly url: string;
}

/**
 * The slice of ChromeBridge functionality these tools consume. Defined
 * structurally so tests can pass a stub without instantiating the real
 * bridge or talking to a browser.
 */
export interface ChromeDevtoolsBridge {
  readonly isAvailable: () => Promise<boolean>;
  readonly getStatus: () => string;
  /**
   * Send a raw CDP method/params pair against a target. Returns the raw
   * DevTools Protocol response payload; throws on transport failure.
   */
  readonly sendCdp: (
    targetUrl: string,
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
}

// ── Internal helpers ─────────────────────────────────────────────────────

function fail(kind: DevtoolsToolKind, error: string): DevtoolsFailure {
  return { ok: false, kind, error };
}

async function ensureAvailable(
  bridge: ChromeDevtoolsBridge,
  kind: DevtoolsToolKind,
): Promise<DevtoolsFailure | null> {
  try {
    const ok = await bridge.isAvailable();
    if (!ok) return fail(kind, "chrome-bridge:unavailable");
    return null;
  } catch (e) {
    return fail(kind, `chrome-bridge:probe-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

function validateUrl(raw: string, kind: DevtoolsToolKind): DevtoolsFailure | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return fail(kind, `invalid-url:protocol:${u.protocol}`);
    }
    return null;
  } catch {
    return fail(kind, "invalid-url:parse");
  }
}

// ── Tools ────────────────────────────────────────────────────────────────

/**
 * Lighthouse audit. Mirrors `chrome-devtools-mcp:lighthouse_audit`.
 *
 * Calls `Audit.run` with the requested categories (defaulting to the
 * standard 5: performance, accessibility, best-practices, seo, pwa).
 */
export async function lighthouseAudit(
  bridge: ChromeDevtoolsBridge,
  opts: LighthouseAuditOptions,
): Promise<DevtoolsResult> {
  const kind: DevtoolsToolKind = "lighthouse_audit";
  const urlError = validateUrl(opts.url, kind);
  if (urlError) return urlError;
  const availError = await ensureAvailable(bridge, kind);
  if (availError) return availError;

  const categories = opts.categories ?? [
    "performance",
    "accessibility",
    "best-practices",
    "seo",
    "pwa",
  ];

  try {
    const payload = await bridge.sendCdp(opts.url, "Audits.run", {
      categories,
    });
    return { ok: true, kind, payload };
  } catch (e) {
    return fail(kind, `cdp-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Performance trace recorder. Mirrors `performance_start_trace` +
 * `performance_stop_trace` from chrome-devtools-mcp, sleeping for
 * `durationMs` between them to capture a window of execution.
 *
 * Returns the raw DevTools Protocol trace events.
 */
export async function perfTraceRecord(
  bridge: ChromeDevtoolsBridge,
  opts: PerfTraceRecordOptions,
): Promise<DevtoolsResult> {
  const kind: DevtoolsToolKind = "perf_trace_record";
  const urlError = validateUrl(opts.url, kind);
  if (urlError) return urlError;
  if (!Number.isFinite(opts.durationMs) || opts.durationMs <= 0) {
    return fail(kind, "invalid-duration");
  }
  if (opts.durationMs > 60_000) {
    return fail(kind, "duration-too-long:max-60000ms");
  }
  const availError = await ensureAvailable(bridge, kind);
  if (availError) return availError;

  try {
    await bridge.sendCdp(opts.url, "Tracing.start", {
      categories: "devtools.timeline,disabled-by-default-devtools.timeline",
    });
    await new Promise<void>((resolve) => setTimeout(resolve, opts.durationMs));
    const payload = await bridge.sendCdp(opts.url, "Tracing.end", {});
    return { ok: true, kind, payload };
  } catch (e) {
    return fail(kind, `cdp-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Heap memory snapshot. Mirrors `take_memory_snapshot` — calls
 * `HeapProfiler.takeHeapSnapshot` and returns the raw payload.
 */
export async function memorySnapshot(
  bridge: ChromeDevtoolsBridge,
  opts: MemorySnapshotOptions,
): Promise<DevtoolsResult> {
  const kind: DevtoolsToolKind = "memory_snapshot";
  const urlError = validateUrl(opts.url, kind);
  if (urlError) return urlError;
  const availError = await ensureAvailable(bridge, kind);
  if (availError) return availError;

  try {
    const payload = await bridge.sendCdp(opts.url, "HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
    });
    return { ok: true, kind, payload };
  } catch (e) {
    return fail(kind, `cdp-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── Accessibility-tree snapshot (refs) ───────────────────────────────────

export interface AxTreeSnapshotOptions {
  readonly url: string;
  /** Optional max nodes to include in the simplified `nodes` view. */
  readonly maxNodes?: number;
}

export interface AxNodeRef {
  /** Stable identifier — `nodeId` from CDP's Accessibility.getFullAXTree. */
  readonly ref: string;
  readonly role: string | null;
  readonly name: string | null;
  readonly value: string | null;
  readonly childRefs: readonly string[];
}

/**
 * Accessibility-tree snapshot. Mirrors chrome-devtools-mcp's
 * `take_snapshot`: returns a list of per-element refs that downstream
 * tools (click/fill) can use as stable identifiers.
 *
 * The simplified `nodes` view is bounded so very large pages don't
 * blow the LLM context window. Set `maxNodes` to override (default 200).
 */
export async function axTreeSnapshot(
  bridge: ChromeDevtoolsBridge,
  opts: AxTreeSnapshotOptions,
): Promise<DevtoolsResult> {
  const kind: DevtoolsToolKind = "ax_tree_snapshot";
  const urlError = validateUrl(opts.url, kind);
  if (urlError) return urlError;
  const availError = await ensureAvailable(bridge, kind);
  if (availError) return availError;

  const maxNodes = typeof opts.maxNodes === "number" && opts.maxNodes > 0 ? opts.maxNodes : 200;

  try {
    const raw = await bridge.sendCdp(opts.url, "Accessibility.getFullAXTree", {});
    const nodes = parseAxTree(raw, maxNodes);
    return {
      ok: true,
      kind,
      payload: { nodes, total: nodes.length, raw },
    };
  } catch (e) {
    return fail(kind, `cdp-error:${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Parse a CDP `Accessibility.getFullAXTree` response into a flat list
 * of {ref, role, name, value, childRefs} entries. Exposed for tests
 * and for callers that want to apply their own filters.
 */
export function parseAxTree(raw: unknown, maxNodes: number): readonly AxNodeRef[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  const cdpNodes = Array.isArray(obj["nodes"]) ? (obj["nodes"] as unknown[]) : [];
  const out: AxNodeRef[] = [];
  for (const node of cdpNodes) {
    if (out.length >= maxNodes) break;
    if (!node || typeof node !== "object") continue;
    const n = node as Record<string, unknown>;
    const nodeId = typeof n["nodeId"] === "string" ? n["nodeId"] : null;
    if (!nodeId) continue;
    out.push({
      ref: nodeId,
      role: extractAxValue(n["role"]),
      name: extractAxValue(n["name"]),
      value: extractAxValue(n["value"]),
      childRefs: Array.isArray(n["childIds"])
        ? (n["childIds"] as unknown[]).filter((c): c is string => typeof c === "string")
        : [],
    });
  }
  return Object.freeze(out);
}

/**
 * AX nodes wrap their values in `{ type, value }`. Pull the inner
 * string when present; null otherwise.
 */
function extractAxValue(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "value" in v) {
    const inner = (v as Record<string, unknown>)["value"];
    if (typeof inner === "string") return inner;
    if (typeof inner === "number" || typeof inner === "boolean") return String(inner);
  }
  return null;
}

/**
 * Lookup a node by accessible name + (optional) role from a snapshot.
 * Case-insensitive substring match on name, exact role match. Returns
 * the first matching node or null.
 */
export function findAxNode(
  nodes: readonly AxNodeRef[],
  name: string,
  role?: string,
): AxNodeRef | null {
  const target = name.trim().toLowerCase();
  for (const n of nodes) {
    if (role && n.role !== role) continue;
    if (!n.name) continue;
    if (n.name.toLowerCase().includes(target)) return n;
  }
  return null;
}

// ── Performance-trace insights ───────────────────────────────────────────

export interface PerfTraceInsights {
  /** Largest Contentful Paint, ms since trace start. Null when no LCP recorded. */
  readonly largestContentfulPaint: number | null;
  /** First Contentful Paint, ms since trace start. */
  readonly firstContentfulPaint: number | null;
  /** Cumulative Layout Shift score (lower is better). */
  readonly cumulativeLayoutShift: number;
  /** Total Blocking Time, ms — sum of long-task durations exceeding 50 ms. */
  readonly totalBlockingTime: number;
  /** Number of long tasks (>50 ms) observed in the trace. */
  readonly longTaskCount: number;
}

interface RawTraceEvent {
  readonly name?: string;
  readonly cat?: string;
  readonly ts?: number;
  readonly dur?: number;
  readonly args?: Record<string, unknown>;
}

/**
 * Extract Core Web Vitals + long-task counters from a `Tracing.end`
 * payload. Mirrors chrome-devtools-mcp's `performance_analyze_insight`.
 *
 * The CDP payload typically arrives as either an array of trace events
 * or an object with a `traceEvents` field; we handle both shapes.
 */
export function perfTraceInsights(rawTrace: unknown): PerfTraceInsights {
  const events = collectTraceEvents(rawTrace);
  const traceStartTs = events.reduce(
    (lo, e) => (typeof e.ts === "number" ? Math.min(lo, e.ts) : lo),
    Number.POSITIVE_INFINITY,
  );
  const referenceTs = Number.isFinite(traceStartTs) ? traceStartTs : 0;

  let lcpUs: number | null = null;
  let fcpUs: number | null = null;
  let cls = 0;
  let tbtMs = 0;
  let longTaskCount = 0;

  for (const e of events) {
    const ts = typeof e.ts === "number" ? e.ts - referenceTs : null;

    if (e.name === "largestContentfulPaint::Candidate" && ts !== null) {
      lcpUs = lcpUs === null ? ts : Math.max(lcpUs, ts); // last candidate wins; max is safe
    }
    if (e.name === "firstContentfulPaint" && ts !== null) {
      fcpUs = fcpUs === null ? ts : Math.min(fcpUs, ts);
    }
    if (e.name === "LayoutShift" || e.name === "Layout::Shift") {
      const score = readNumberField(e.args, "data.score") ?? readNumberField(e.args, "score");
      if (typeof score === "number") cls += score;
    }
    if (e.name === "RunTask" || e.cat === "longtask") {
      const durMs = typeof e.dur === "number" ? e.dur / 1000 : 0;
      if (durMs > 50) {
        tbtMs += durMs - 50;
        longTaskCount++;
      }
    }
  }

  return {
    largestContentfulPaint: lcpUs === null ? null : lcpUs / 1000,
    firstContentfulPaint: fcpUs === null ? null : fcpUs / 1000,
    cumulativeLayoutShift: cls,
    totalBlockingTime: tbtMs,
    longTaskCount,
  };
}

function collectTraceEvents(raw: unknown): readonly RawTraceEvent[] {
  if (Array.isArray(raw)) return raw as RawTraceEvent[];
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj["traceEvents"])) return obj["traceEvents"] as RawTraceEvent[];
    if (Array.isArray(obj["events"])) return obj["events"] as RawTraceEvent[];
  }
  return [];
}

function readNumberField(
  args: Record<string, unknown> | undefined,
  dottedPath: string,
): number | null {
  if (!args) return null;
  const parts = dottedPath.split(".");
  let cur: unknown = args;
  for (const p of parts) {
    if (!cur || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[p];
  }
  return typeof cur === "number" ? cur : null;
}

/**
 * Convenience: fetch a fresh trace and extract insights in one call.
 * Wraps perfTraceRecord + perfTraceInsights so the caller only needs
 * a single result.
 */
export async function perfTraceWithInsights(
  bridge: ChromeDevtoolsBridge,
  opts: PerfTraceRecordOptions,
): Promise<DevtoolsResult> {
  const recorded = await perfTraceRecord(bridge, opts);
  if (!recorded.ok) return recorded;
  const insights = perfTraceInsights(recorded.payload);
  return {
    ok: true,
    kind: "perf_trace_insights",
    payload: { insights, raw: recorded.payload },
  };
}

/**
 * Enumerator of the tool kinds this module exposes. Useful for
 * registering all of them with the MCP tool-loader in a single spread.
 */
export const allDevtoolsToolKinds: readonly DevtoolsToolKind[] = Object.freeze([
  "lighthouse_audit",
  "perf_trace_record",
  "perf_trace_insights",
  "memory_snapshot",
  "ax_tree_snapshot",
]);
