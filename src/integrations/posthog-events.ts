/**
 * PostHog telemetry integration (read-only, no PII).
 *
 * When `POSTHOG_API_KEY` is set, anonymous user events are emitted
 * via the public capture endpoint. When the key is unset, every
 * call is an HONEST NO-OP — `enabled() === false` and `capture()`
 * returns `{ ok:false, reason:"not-configured" }`.
 *
 * NO PII: distinctId is a deterministic SHA-256 hex of the machine
 * fingerprint provided by the caller (or a process-stable UUID if
 * none is supplied). No user emails, names, prompts, or content
 * ever leave this module — the property allowlist below enforces
 * it at runtime.
 *
 * The supported events are exactly:
 *   - agent.started
 *   - agent.completed
 *   - tool.used
 *
 * Adding new events is a deliberate code change, not a runtime
 * configuration toggle, so PII regressions are caught at review.
 */

import { createHash, randomUUID } from "node:crypto";

// Public types

export type PostHogEventName = "agent.started" | "agent.completed" | "tool.used";

export interface PostHogProperties {
  readonly model?: string;
  readonly provider?: string;
  readonly tool?: string;
  readonly success?: boolean;
  readonly durationMs?: number;
  readonly tokensIn?: number;
  readonly tokensOut?: number;
  readonly errorKind?: string;
}

export type CaptureResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: CaptureFailReason };

export type CaptureFailReason =
  | "not-configured"
  | "transport-error"
  | "rejected-by-server"
  | "property-disallowed";

export interface PostHogConfig {
  readonly apiKey?: string;
  readonly host?: string;
  readonly machineId?: string;
  readonly fetcher?: (url: string, init: RequestInit) => Promise<Response>;
}

const DEFAULT_HOST = "https://us.i.posthog.com";

// Allowlist — properties NOT listed here are stripped before send.
const ALLOWED_PROPS = new Set<keyof PostHogProperties>([
  "model",
  "provider",
  "tool",
  "success",
  "durationMs",
  "tokensIn",
  "tokensOut",
  "errorKind",
]);

// Implementation

export class PostHogClient {
  private readonly apiKey: string;
  private readonly host: string;
  private readonly distinctId: string;
  private readonly fetcher: NonNullable<PostHogConfig["fetcher"]>;

  constructor(config: PostHogConfig = {}) {
    this.apiKey = config.apiKey ?? process.env["POSTHOG_API_KEY"] ?? "";
    this.host = config.host ?? process.env["POSTHOG_HOST"] ?? DEFAULT_HOST;
    this.distinctId = anonymizeId(config.machineId ?? randomUUID());
    this.fetcher = config.fetcher ?? ((url, init) => fetch(url, init));
  }

  /** True only when an API key is set. */
  enabled(): boolean {
    return this.apiKey.length > 0;
  }

  /**
   * Emit an event. Honest no-op when `enabled() === false`. PII
   * properties are silently stripped (not sent to PostHog) and
   * the result is `property-disallowed` if every property was
   * stripped — that way a caller wiring a typo is told.
   */
  async capture(
    event: PostHogEventName,
    properties: PostHogProperties = {},
  ): Promise<CaptureResult> {
    if (!this.enabled()) return { ok: false, reason: "not-configured" };

    const sanitized = sanitize(properties);
    const inputCount = Object.keys(properties).length;
    if (inputCount > 0 && Object.keys(sanitized).length === 0) {
      return { ok: false, reason: "property-disallowed" };
    }

    const body = {
      api_key: this.apiKey,
      event,
      distinct_id: this.distinctId,
      properties: sanitized,
      timestamp: new Date().toISOString(),
    };

    try {
      const res = await this.fetcher(`${this.host}/i/v0/e/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return res.ok ? { ok: true } : { ok: false, reason: "rejected-by-server" };
    } catch {
      return { ok: false, reason: "transport-error" };
    }
  }

  /** Anonymous distinctId currently in use — useful for tests. */
  getDistinctId(): string {
    return this.distinctId;
  }
}

/**
 * Lazy singleton — the harness can call `getPostHogClient()` from
 * anywhere without paying the construction cost when the key is
 * unset (the no-op client is still cheap, but a single instance
 * avoids re-hashing the machineId per call).
 */
let _client: PostHogClient | null = null;
export function getPostHogClient(config?: PostHogConfig): PostHogClient {
  if (_client === null) _client = new PostHogClient(config);
  return _client;
}

/** Test seam — reset the lazy singleton between tests. */
export function _resetPostHogClientForTest(): void {
  _client = null;
}

// Helpers

function anonymizeId(seed: string): string {
  return createHash("sha256").update(`wotann-anon:${seed}`).digest("hex").slice(0, 24);
}

function sanitize(properties: PostHogProperties): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(properties) as Array<keyof PostHogProperties>) {
    if (!ALLOWED_PROPS.has(key)) continue;
    const v = properties[key];
    if (v === undefined) continue;
    out[key] = v;
  }
  return Object.freeze(out);
}

/** Surface the allowlist for tests / docs. */
export function getAllowedProperties(): readonly string[] {
  return Object.freeze([...ALLOWED_PROPS]);
}
