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

export type DevtoolsToolKind = "lighthouse_audit" | "perf_trace_record" | "memory_snapshot";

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

/**
 * Enumerator of the tool kinds this module exposes. Useful for
 * registering all three with the MCP tool-loader in a single spread.
 */
export const allDevtoolsToolKinds: readonly DevtoolsToolKind[] = Object.freeze([
  "lighthouse_audit",
  "perf_trace_record",
  "memory_snapshot",
]);
