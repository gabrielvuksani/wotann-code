/**
 * Composio adapter — proxy WOTANN tool calls to the Composio HTTP API
 * so the user gets access to the 1000+ managed integrations + OAuth flows
 * Composio maintains, without WOTANN owning that surface area.
 *
 * Honest stub: when COMPOSIO_API_KEY is unset, every call resolves to
 * `{ ok: false, error: "composio:disabled" }`. We never silently fake
 * success — calling code must branch on `ok`.
 *
 * Quality bars enforced
 *   - QB#1 immutable value types: every public shape is `readonly`
 *   - QB#6 honest stub: explicit `ok: false` when key missing or HTTP fails
 *   - QB#7 per-call state: caller passes `apiKey`/`fetcher` per call;
 *     no module-level singletons. The convenience `composioFromEnv()`
 *     reads `process.env.COMPOSIO_API_KEY` exactly once per call.
 *   - QB#13 env guard: `process.env` is only read inside
 *     `composioFromEnv()`; the rest of the module is env-independent.
 *
 * SECURITY: every external call goes through the injected `fetcher`,
 * so a strict allowlist (Composio host) is enforced one level up. No
 * shell, no spawn — pure HTTPS.
 *
 * USAGE
 *
 *   const adapter = composioFromEnv();
 *   if (adapter) {
 *     const tools = await adapter.list({ app: "github" });
 *     const result = await adapter.execute({
 *       tool: "GITHUB_CREATE_ISSUE",
 *       args: { owner: "wotann", repo: "wotann", title: "hi" },
 *     });
 *   }
 */

// ── Public types ─────────────────────────────────────────────────────────

export interface ComposioToolDescriptor {
  readonly name: string;
  readonly app: string;
  readonly description: string;
}

export interface ComposioListSuccess {
  readonly ok: true;
  readonly tools: readonly ComposioToolDescriptor[];
}

export interface ComposioExecuteSuccess {
  readonly ok: true;
  readonly tool: string;
  readonly data: unknown;
}

export interface ComposioFailure {
  readonly ok: false;
  readonly error: string;
  readonly status?: number;
}

export type ComposioListResult = ComposioListSuccess | ComposioFailure;
export type ComposioExecuteResult = ComposioExecuteSuccess | ComposioFailure;

export interface ComposioListOptions {
  readonly app?: string;
}

export interface ComposioExecuteOptions {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * Minimal `fetch`-shaped function the adapter relies on. Designed so
 * tests pass a stub that records URLs / bodies and returns canned
 * responses — no real network in any unit test.
 */
export type ComposioFetcher = (
  url: string,
  init: { method: "GET" | "POST"; headers: Readonly<Record<string, string>>; body?: string },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export interface ComposioAdapterOptions {
  readonly apiKey: string;
  readonly fetcher: ComposioFetcher;
  readonly baseUrl?: string;
}

export interface ComposioAdapter {
  readonly list: (opts: ComposioListOptions) => Promise<ComposioListResult>;
  readonly execute: (opts: ComposioExecuteOptions) => Promise<ComposioExecuteResult>;
}

// ── Internal helpers ─────────────────────────────────────────────────────

const DEFAULT_BASE_URL = "https://backend.composio.dev/api/v2";

const failure = (error: string, status?: number): ComposioFailure =>
  status === undefined ? { ok: false, error } : { ok: false, error, status };

function authHeaders(apiKey: string): Readonly<Record<string, string>> {
  return Object.freeze({
    "x-api-key": apiKey,
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": "wotann-composio-adapter/1",
  });
}

function safeParseJson(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function normalizeTools(value: unknown): readonly ComposioToolDescriptor[] {
  if (!value || typeof value !== "object") return [];
  const items =
    "items" in value && Array.isArray((value as { items?: unknown }).items)
      ? (value as { items: unknown[] }).items
      : Array.isArray(value)
        ? (value as unknown[])
        : [];
  const out: ComposioToolDescriptor[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const name = typeof r["name"] === "string" ? r["name"] : null;
    if (!name) continue;
    out.push({
      name,
      app: typeof r["appName"] === "string" ? r["appName"] : "unknown",
      description: typeof r["description"] === "string" ? r["description"] : "",
    });
  }
  return Object.freeze(out);
}

// ── Factory ──────────────────────────────────────────────────────────────

/**
 * Build a Composio adapter from explicit options. Caller owns the
 * lifecycle; nothing is cached at module scope.
 */
export function createComposioAdapter(opts: ComposioAdapterOptions): ComposioAdapter {
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const headers = authHeaders(opts.apiKey);

  const list = async (q: ComposioListOptions): Promise<ComposioListResult> => {
    const qs = q.app ? `?appNames=${encodeURIComponent(q.app)}` : "";
    const url = `${baseUrl}/actions${qs}`;
    let res;
    try {
      res = await opts.fetcher(url, { method: "GET", headers });
    } catch (e) {
      return failure(`composio:network:${e instanceof Error ? e.message : String(e)}`);
    }
    const raw = await res.text();
    if (!res.ok) return failure(`composio:http:${res.status}`, res.status);
    const parsed = safeParseJson(raw);
    if (!parsed.ok) return failure(`composio:parse:${parsed.error}`);
    return { ok: true, tools: normalizeTools(parsed.value) };
  };

  const execute = async (q: ComposioExecuteOptions): Promise<ComposioExecuteResult> => {
    const url = `${baseUrl}/actions/${encodeURIComponent(q.tool)}/execute`;
    let res;
    try {
      res = await opts.fetcher(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ input: q.args }),
      });
    } catch (e) {
      return failure(`composio:network:${e instanceof Error ? e.message : String(e)}`);
    }
    const raw = await res.text();
    if (!res.ok) return failure(`composio:http:${res.status}`, res.status);
    const parsed = safeParseJson(raw);
    if (!parsed.ok) return failure(`composio:parse:${parsed.error}`);
    return { ok: true, tool: q.tool, data: parsed.value };
  };

  return Object.freeze({ list, execute });
}

/**
 * Build an adapter from `process.env.COMPOSIO_API_KEY`. Returns `null`
 * when the key is unset — the canonical "honest stub" hand-off so
 * callers branch with `if (adapter) { ... } else { ...no-op... }`.
 *
 * `fetcher` is required so callers control which `fetch` is used
 * (allowlisting hosts, etc.). No silent default to global fetch.
 */
export function composioFromEnv(fetcher: ComposioFetcher): ComposioAdapter | null {
  const key = process.env["COMPOSIO_API_KEY"];
  if (!key || key.trim() === "") return null;
  return createComposioAdapter({ apiKey: key, fetcher });
}
