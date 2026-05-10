/**
 * integration-manifest — Cross-protocol integration manifest registry.
 *
 * Inspired by Composio (https://composio.dev) — one declarative
 * manifest format that describes ANY external tool integration so it
 * can be wired into MCP servers, ACP agents, CLI commands, and
 * recipe-runtime tool steps without per-protocol boilerplate.
 *
 * Today, adding a new integration requires per-connector glue (in
 * src/connectors/) AND per-protocol glue. This pattern gets unwieldy.
 *
 * The manifest approach: ONE typed declaration registers an
 * integration's actions, auth requirements, and transport. The runtime
 * derives the per-protocol bindings (MCP tool defs, ACP agent
 * descriptors, CLI command registrations).
 *
 * This module is the DATA + REGISTRY layer.
 *
 * Quality bars:
 *   - QB#1 immutable: every manifest field readonly + frozen
 *   - QB#3 honest: validation returns tagged result; never throws
 *   - QB#7 stateless: registry instance can be threaded
 *   - QB#11 sibling-site: composes existing connectors
 */

// ── Public types ─────────────────────────────────────────────────────

export type TransportKind = "http" | "mcp" | "acp" | "stdio" | "cli";
export type AuthKind = "none" | "api-key" | "oauth" | "basic" | "bearer";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface HttpTransport {
  readonly kind: "http";
  readonly baseUrl: string;
  readonly defaultHeaders?: Readonly<Record<string, string>>;
}

export interface McpTransport {
  readonly kind: "mcp";
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
}

export interface AcpTransport {
  readonly kind: "acp";
  readonly command: string;
  readonly args?: readonly string[];
}

export interface StdioTransport {
  readonly kind: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
}

export interface CliTransport {
  readonly kind: "cli";
  readonly bin: string;
  readonly cwd?: string;
}

export type Transport = HttpTransport | McpTransport | AcpTransport | StdioTransport | CliTransport;

export interface AuthSpec {
  readonly kind: AuthKind;
  readonly provider?: string;
  readonly scopes?: readonly string[];
  readonly headerName?: string;
  readonly envVar?: string;
}

export type ParamType = "string" | "number" | "boolean" | "object" | "array";

export interface ParamSpec {
  readonly type: ParamType;
  readonly required: boolean;
  readonly description?: string;
  readonly enum?: readonly string[];
}

export interface ActionSpec {
  readonly id: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, ParamSpec>>;
  readonly method?: HttpMethod;
  readonly pathTemplate?: string;
  readonly queryParams?: readonly string[];
  readonly invocationHint?: string;
  readonly outputDescription?: string;
}

export interface WebhookSpec {
  readonly event: string;
  readonly description: string;
  readonly filter?: string;
}

export interface IntegrationManifest {
  readonly name: string;
  readonly version: 1;
  readonly displayName: string;
  readonly description: string;
  readonly transport: Transport;
  readonly auth: AuthSpec;
  readonly actions: readonly ActionSpec[];
  readonly webhooks?: readonly WebhookSpec[];
  readonly homepage?: string;
  readonly tags?: readonly string[];
}

// ── Validation ───────────────────────────────────────────────────────

export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] };

const NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const ACTION_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export function validateManifest(m: unknown): ValidationResult {
  const errors: string[] = [];
  if (!m || typeof m !== "object") {
    return { ok: false, errors: ["manifest must be an object"] };
  }
  const obj = m as Partial<IntegrationManifest>;

  if (typeof obj.name !== "string" || !NAME_PATTERN.test(obj.name)) {
    errors.push(`name must match ${NAME_PATTERN.source}`);
  }
  if (obj.version !== 1) errors.push("version must be 1");
  if (typeof obj.displayName !== "string" || obj.displayName.length === 0) {
    errors.push("displayName required");
  }
  if (typeof obj.description !== "string") errors.push("description required");

  if (!obj.transport || typeof obj.transport !== "object") {
    errors.push("transport required");
  } else {
    const tk = (obj.transport as { kind?: unknown }).kind;
    if (tk !== "http" && tk !== "mcp" && tk !== "acp" && tk !== "stdio" && tk !== "cli") {
      errors.push(`transport.kind must be http|mcp|acp|stdio|cli; got ${String(tk)}`);
    }
    if (tk === "http") {
      const t = obj.transport as HttpTransport;
      if (typeof t.baseUrl !== "string" || !/^https?:\/\//.test(t.baseUrl)) {
        errors.push("http.baseUrl must be http(s)://...");
      }
    }
    if (tk === "cli") {
      const t = obj.transport as CliTransport;
      if (typeof t.bin !== "string" || t.bin.length === 0) {
        errors.push("cli.bin required");
      }
    }
  }

  if (!obj.auth || typeof obj.auth !== "object") {
    errors.push("auth required");
  } else {
    const ak = (obj.auth as { kind?: unknown }).kind;
    if (ak !== "none" && ak !== "api-key" && ak !== "oauth" && ak !== "basic" && ak !== "bearer") {
      errors.push(`auth.kind invalid: ${String(ak)}`);
    }
  }

  if (!Array.isArray(obj.actions) || obj.actions.length === 0) {
    errors.push("actions must be a non-empty array");
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < obj.actions.length; i += 1) {
      const a = obj.actions[i] as Partial<ActionSpec>;
      const idLabel = a?.id ?? `[${i}]`;
      if (typeof a?.id !== "string" || !ACTION_ID_PATTERN.test(a.id)) {
        errors.push(`actions[${i}].id must match ${ACTION_ID_PATTERN.source}`);
      } else if (seenIds.has(a.id)) {
        errors.push(`duplicate action id: ${a.id}`);
      } else {
        seenIds.add(a.id);
      }
      if (typeof a?.description !== "string") errors.push(`${idLabel}.description required`);
      if (!a?.inputSchema || typeof a.inputSchema !== "object") {
        errors.push(`${idLabel}.inputSchema required`);
      }
      if (
        obj.transport &&
        (obj.transport as Transport).kind === "http" &&
        typeof a?.pathTemplate !== "string"
      ) {
        errors.push(`${idLabel}.pathTemplate required for http transport`);
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors: Object.freeze(errors) };
}

// ── Action invocation helpers ────────────────────────────────────────

export function renderPath(
  template: string,
  input: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
  const re = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
  const placeholders = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    placeholders.add(m[1] as string);
  }
  let out = template;
  for (const p of placeholders) {
    if (!(p in input) || input[p] === undefined || input[p] === null) {
      return { ok: false, error: `missing required path param: ${p}` };
    }
    out = out.split(`{${p}}`).join(encodeURIComponent(String(input[p])));
  }
  return { ok: true, path: out };
}

export function validateActionInput(
  action: ActionSpec,
  input: Readonly<Record<string, unknown>>,
): ValidationResult {
  const errors: string[] = [];
  for (const [name, spec] of Object.entries(action.inputSchema)) {
    const v = input[name];
    if (v === undefined || v === null) {
      if (spec.required) errors.push(`${name}: required`);
      continue;
    }
    const t = spec.type;
    const matches =
      (t === "string" && typeof v === "string") ||
      (t === "number" && typeof v === "number" && Number.isFinite(v)) ||
      (t === "boolean" && typeof v === "boolean") ||
      (t === "object" && typeof v === "object" && !Array.isArray(v)) ||
      (t === "array" && Array.isArray(v));
    if (!matches) errors.push(`${name}: expected ${t}`);
    if (spec.enum && typeof v === "string" && !spec.enum.includes(v)) {
      errors.push(`${name}: must be one of [${spec.enum.join(", ")}]`);
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors: Object.freeze(errors) };
}

// ── Per-protocol bindings ────────────────────────────────────────────

export interface McpToolBinding {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export function deriveMcpTools(manifest: IntegrationManifest): readonly McpToolBinding[] {
  return Object.freeze(
    manifest.actions.map((a) => {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [name, spec] of Object.entries(a.inputSchema)) {
        const propType = spec.type === "array" ? "array" : spec.type;
        properties[name] = spec.description
          ? { type: propType, description: spec.description }
          : { type: propType };
        if (spec.required) required.push(name);
      }
      return Object.freeze({
        name: `${manifest.name}.${a.id}`,
        description: a.description,
        inputSchema: Object.freeze({
          type: "object",
          properties: Object.freeze(properties),
          required: Object.freeze(required) as readonly string[],
        }),
      });
    }),
  ) as readonly McpToolBinding[];
}

export interface CliCommandBinding {
  readonly verb: string;
  readonly description: string;
  readonly options: readonly {
    readonly flag: string;
    readonly required: boolean;
    readonly description?: string;
  }[];
}

export function deriveCliCommands(manifest: IntegrationManifest): readonly CliCommandBinding[] {
  return Object.freeze(
    manifest.actions.map((a) => {
      const options = Object.entries(a.inputSchema).map(([name, spec]) => ({
        flag: `--${name} <value>`,
        required: spec.required,
        ...(spec.description ? { description: spec.description } : {}),
      }));
      return Object.freeze({
        verb: a.id.replace(/_/g, "-"),
        description: a.description,
        options: Object.freeze(options) as readonly CliCommandBinding["options"][number][],
      });
    }),
  ) as readonly CliCommandBinding[];
}

// ── Registry ─────────────────────────────────────────────────────────

export interface IntegrationRegistry {
  register(manifest: IntegrationManifest): ValidationResult;
  unregister(name: string): boolean;
  get(name: string): IntegrationManifest | null;
  list(): readonly IntegrationManifest[];
  byTag(tag: string): readonly IntegrationManifest[];
  allActions(): readonly { readonly integration: string; readonly action: ActionSpec }[];
}

export function createIntegrationRegistry(): IntegrationRegistry {
  const store = new Map<string, IntegrationManifest>();

  return {
    register(manifest) {
      const v = validateManifest(manifest);
      if (!v.ok) return v;
      store.set(manifest.name, Object.freeze({ ...manifest }));
      return { ok: true };
    },
    unregister(name) {
      return store.delete(name);
    },
    get(name) {
      return store.get(name) ?? null;
    },
    list() {
      return Object.freeze([...store.values()]) as readonly IntegrationManifest[];
    },
    byTag(tag) {
      return Object.freeze(
        [...store.values()].filter((m) => m.tags?.includes(tag)),
      ) as readonly IntegrationManifest[];
    },
    allActions() {
      const out: { integration: string; action: ActionSpec }[] = [];
      for (const m of store.values()) {
        for (const a of m.actions) {
          out.push({ integration: m.name, action: a });
        }
      }
      return Object.freeze(out) as readonly {
        readonly integration: string;
        readonly action: ActionSpec;
      }[];
    },
  };
}

// ── Built-in example: GitHub manifest (for testing + reference) ──────

export const EXAMPLE_GITHUB_MANIFEST: IntegrationManifest = Object.freeze({
  name: "github",
  version: 1,
  displayName: "GitHub",
  description: "GitHub Issues, Pull Requests, and Releases via REST v3",
  transport: Object.freeze({
    kind: "http",
    baseUrl: "https://api.github.com",
    defaultHeaders: Object.freeze({
      "x-github-api-version": "2022-11-28",
      accept: "application/vnd.github+json",
    }),
  }),
  auth: Object.freeze({
    kind: "bearer",
    envVar: "GITHUB_TOKEN",
  }),
  actions: Object.freeze([
    Object.freeze({
      id: "list_issues",
      description: "List issues in a repository",
      inputSchema: Object.freeze({
        owner: { type: "string", required: true } as ParamSpec,
        repo: { type: "string", required: true } as ParamSpec,
        state: {
          type: "string",
          required: false,
          enum: ["open", "closed", "all"],
        } as ParamSpec,
      }),
      method: "GET" as HttpMethod,
      pathTemplate: "/repos/{owner}/{repo}/issues",
      queryParams: Object.freeze(["state"]) as readonly string[],
    }),
    Object.freeze({
      id: "create_issue",
      description: "Open a new issue in a repository",
      inputSchema: Object.freeze({
        owner: { type: "string", required: true } as ParamSpec,
        repo: { type: "string", required: true } as ParamSpec,
        title: { type: "string", required: true } as ParamSpec,
        body: { type: "string", required: false } as ParamSpec,
      }),
      method: "POST" as HttpMethod,
      pathTemplate: "/repos/{owner}/{repo}/issues",
    }),
  ]) as readonly ActionSpec[],
  webhooks: Object.freeze([
    Object.freeze({ event: "pull_request.opened", description: "PR opened" }),
    Object.freeze({ event: "issues.closed", description: "Issue closed" }),
  ]) as readonly WebhookSpec[],
  tags: Object.freeze(["dev", "github", "issues", "prs"]) as readonly string[],
});
