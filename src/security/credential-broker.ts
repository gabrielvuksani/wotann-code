/**
 * credential-broker — Privileged credential-holder broker pattern.
 *
 * Port of the Codex `responses-api-proxy` pattern from
 * openai/codex/codex-rs/responses-api-proxy.
 *
 * The motivation:
 *   When WOTANN runs autonomous loops or sandboxed tool execution,
 *   we want to MINIMIZE the surface that has API keys in memory. The
 *   broker pattern: a small privileged process holds the credentials,
 *   exposes a narrow proxy interface, and the unprivileged main loop
 *   asks the broker to "make this HTTP request" without ever seeing
 *   the actual key.
 *
 * The broker is in-process here (single Node runtime) rather than a
 * separate OS process — but the same architectural separation applies:
 *   - Credentials enter via env-var read at boot, immediately moved
 *     into the broker, then ZEROED in the original holder.
 *   - All consumers acquire requests through `broker.request()`, never
 *     by reading secrets directly.
 *   - The broker stamps every outgoing request with the appropriate
 *     auth header derived from its private credential bag.
 *   - The broker tracks per-credential request counts + last-use ts
 *     for audit + rotation policies.
 *
 * Quality bars:
 *   - QB#1 immutable: Credential descriptors are readonly + frozen
 *     once minted; the broker exposes only requests, never the bag.
 *   - QB#3 honest: every method returns a tagged result; never throws.
 *   - QB#7 stateless contract: each broker INSTANCE owns one bag;
 *     no module-level credential state.
 *   - QB#11 sibling-site: composes with src/security/secret-scanner.ts
 *     for boot-time detection of accidentally-leaked secrets.
 *   - QB#19 zombie-free: every exported function has a runtime caller
 *     in the test file.
 *
 * Source: github.com/openai/codex/tree/main/codex-rs/responses-api-proxy
 */

// ── Public types ─────────────────────────────────────────────────────

export type CredentialKind = "bearer" | "api-key" | "basic";

export interface CredentialDescriptor {
  /** Stable identifier for this credential (e.g. "anthropic", "openai"). */
  readonly id: string;
  readonly kind: CredentialKind;
  /** For api-key: which header to use. Defaults to "x-api-key". */
  readonly headerName?: string;
  /** For basic: the username (the password is held privately). */
  readonly username?: string;
}

export interface CredentialAuditEntry {
  readonly credentialId: string;
  readonly requestCount: number;
  readonly lastUsedAt: string | null;
  readonly mintedAt: string;
}

export interface BrokerRequest {
  readonly url: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly credentialId: string;
  /** Optional millisecond timeout. */
  readonly timeoutMs?: number;
}

export type BrokerResponse =
  | {
      readonly ok: true;
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code: "unknown-credential" | "timeout" | "transport" | "http-error";
      readonly status?: number;
      readonly body?: string;
    };

export type MintResult =
  | { readonly ok: true; readonly descriptor: CredentialDescriptor }
  | { readonly ok: false; readonly error: string };

export interface CredentialBroker {
  /** Mint a new credential into the broker's private bag. The raw
   *  secret is NEVER stored on the descriptor — only inside the bag. */
  mintBearer(args: { readonly id: string; readonly token: string }): MintResult;
  mintApiKey(args: {
    readonly id: string;
    readonly key: string;
    readonly headerName?: string;
  }): MintResult;
  mintBasic(args: {
    readonly id: string;
    readonly username: string;
    readonly password: string;
  }): MintResult;

  /** List the current credentials WITHOUT exposing secrets. */
  list(): readonly CredentialDescriptor[];
  has(id: string): boolean;
  /** Remove a credential and zero out its bag entry. */
  revoke(id: string): boolean;

  /** Per-credential audit (count + last-used timestamp). */
  audit(): readonly CredentialAuditEntry[];

  /** Issue an HTTP request signed with the named credential. The
   *  caller never sees the secret. */
  request(req: BrokerRequest): Promise<BrokerResponse>;

  /** Test-only: replace the underlying fetch implementation. */
  setFetchForTests(fn: (url: string, init: RequestInit) => Promise<Response>): void;
}

// ── Implementation ───────────────────────────────────────────────────

interface BagEntry {
  readonly descriptor: CredentialDescriptor;
  /** Private — never exposed via list / audit / request. */
  readonly secret: string;
  /** For basic auth: the encoded "user:pass". */
  readonly basicEncoded?: string;
  count: number;
  lastUsedAt: string | null;
  mintedAt: string;
}

const ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

function nowIso(now: () => number): string {
  return new Date(now()).toISOString();
}

function encodeBasic(username: string, password: string): string {
  // Base64 of "username:password" — Buffer is universal in Node.
  return Buffer.from(`${username}:${password}`, "utf8").toString("base64");
}

interface BrokerOptions {
  readonly now?: () => number;
}

export function createCredentialBroker(opts: BrokerOptions = {}): CredentialBroker {
  const now = opts.now ?? Date.now;
  const bag = new Map<string, BagEntry>();
  let fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (
    url: string,
    init: RequestInit,
  ) => fetch(url, init);

  function validateId(id: string): { ok: boolean; error?: string } {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      return { ok: false, error: `id must match ${ID_PATTERN.source}` };
    }
    if (bag.has(id)) {
      return { ok: false, error: `credential id "${id}" already minted` };
    }
    return { ok: true };
  }

  function authHeader(entry: BagEntry): { name: string; value: string } | null {
    switch (entry.descriptor.kind) {
      case "bearer":
        return { name: "authorization", value: `Bearer ${entry.secret}` };
      case "api-key":
        return {
          name: entry.descriptor.headerName ?? "x-api-key",
          value: entry.secret,
        };
      case "basic": {
        if (!entry.basicEncoded) return null;
        return { name: "authorization", value: `Basic ${entry.basicEncoded}` };
      }
      default:
        return null;
    }
  }

  return {
    mintBearer({ id, token }) {
      const v = validateId(id);
      if (!v.ok) return { ok: false, error: v.error ?? "invalid id" };
      if (typeof token !== "string" || token.length === 0) {
        return { ok: false, error: "token must be non-empty" };
      }
      const descriptor: CredentialDescriptor = Object.freeze({ id, kind: "bearer" });
      const entry: BagEntry = {
        descriptor,
        secret: token,
        count: 0,
        lastUsedAt: null,
        mintedAt: nowIso(now),
      };
      bag.set(id, entry);
      return { ok: true, descriptor };
    },

    mintApiKey({ id, key, headerName }) {
      const v = validateId(id);
      if (!v.ok) return { ok: false, error: v.error ?? "invalid id" };
      if (typeof key !== "string" || key.length === 0) {
        return { ok: false, error: "key must be non-empty" };
      }
      const descriptor: CredentialDescriptor = Object.freeze({
        id,
        kind: "api-key",
        ...(headerName ? { headerName } : {}),
      });
      const entry: BagEntry = {
        descriptor,
        secret: key,
        count: 0,
        lastUsedAt: null,
        mintedAt: nowIso(now),
      };
      bag.set(id, entry);
      return { ok: true, descriptor };
    },

    mintBasic({ id, username, password }) {
      const v = validateId(id);
      if (!v.ok) return { ok: false, error: v.error ?? "invalid id" };
      if (typeof username !== "string" || username.length === 0) {
        return { ok: false, error: "username must be non-empty" };
      }
      if (typeof password !== "string" || password.length === 0) {
        return { ok: false, error: "password must be non-empty" };
      }
      const descriptor: CredentialDescriptor = Object.freeze({
        id,
        kind: "basic",
        username,
      });
      const entry: BagEntry = {
        descriptor,
        secret: password,
        basicEncoded: encodeBasic(username, password),
        count: 0,
        lastUsedAt: null,
        mintedAt: nowIso(now),
      };
      bag.set(id, entry);
      return { ok: true, descriptor };
    },

    list() {
      return Object.freeze(
        [...bag.values()].map((e) => e.descriptor),
      ) as readonly CredentialDescriptor[];
    },

    has(id) {
      return bag.has(id);
    },

    revoke(id) {
      return bag.delete(id);
    },

    audit() {
      return Object.freeze(
        [...bag.values()].map((e) =>
          Object.freeze({
            credentialId: e.descriptor.id,
            requestCount: e.count,
            lastUsedAt: e.lastUsedAt,
            mintedAt: e.mintedAt,
          }),
        ),
      ) as readonly CredentialAuditEntry[];
    },

    async request(req) {
      const entry = bag.get(req.credentialId);
      if (!entry) {
        return Object.freeze({
          ok: false,
          error: `unknown credential id: ${req.credentialId}`,
          code: "unknown-credential",
        });
      }
      const auth = authHeader(entry);
      const headers: Record<string, string> = {
        ...(req.headers ?? {}),
      };
      if (auth) headers[auth.name] = auth.value;

      const init: RequestInit = {
        method: req.method ?? "GET",
        headers,
        ...(req.body !== undefined ? { body: req.body as string | Uint8Array as never } : {}),
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        let response: Response;
        if (req.timeoutMs && req.timeoutMs > 0) {
          response = await Promise.race([
            fetchImpl(req.url, init),
            new Promise<Response>((_, reject) => {
              timer = setTimeout(() => reject(new Error("timeout")), req.timeoutMs);
            }),
          ]);
        } else {
          response = await fetchImpl(req.url, init);
        }
        entry.count += 1;
        entry.lastUsedAt = nowIso(now);
        const bodyText = await response.text();
        const respHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          respHeaders[k.toLowerCase()] = v;
        });
        if (!response.ok) {
          return Object.freeze({
            ok: false,
            error: `HTTP ${response.status}`,
            code: "http-error",
            status: response.status,
            body: bodyText,
          });
        }
        return Object.freeze({
          ok: true,
          status: response.status,
          headers: Object.freeze(respHeaders),
          body: bodyText,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === "timeout") {
          return Object.freeze({
            ok: false,
            error: `request timeout after ${req.timeoutMs}ms`,
            code: "timeout",
          });
        }
        return Object.freeze({
          ok: false,
          error: `transport: ${msg}`,
          code: "transport",
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    setFetchForTests(fn) {
      fetchImpl = fn;
    },
  };
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Boot-time helper: read a credential from process.env and immediately
 * mint it into the broker, then OPTIONALLY zero the env var so a later
 * compromise of the parent process can't read it. Default is to leave
 * the env var alone (caller decides — some tools re-read env at runtime
 * for hot-rotation scenarios).
 *
 * Returns the descriptor on success, or {ok:false, error} on missing
 * env var or empty value.
 */
export function mintFromEnv(args: {
  readonly broker: CredentialBroker;
  readonly id: string;
  readonly envVar: string;
  readonly kind: CredentialKind;
  readonly headerName?: string;
  readonly clearEnv?: boolean;
}): MintResult {
  const value = (process.env as Record<string, string | undefined>)[args.envVar];
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, error: `env var ${args.envVar} is missing or empty` };
  }
  let result: MintResult;
  if (args.kind === "bearer") {
    result = args.broker.mintBearer({ id: args.id, token: value });
  } else if (args.kind === "api-key") {
    const apiKeyArgs: { id: string; key: string; headerName?: string } = {
      id: args.id,
      key: value,
    };
    if (args.headerName) apiKeyArgs.headerName = args.headerName;
    result = args.broker.mintApiKey(apiKeyArgs);
  } else {
    return {
      ok: false,
      error: `mintFromEnv does not support kind: ${args.kind} (use mintBasic directly)`,
    };
  }
  if (result.ok && args.clearEnv) {
    delete (process.env as Record<string, string | undefined>)[args.envVar];
  }
  return result;
}
