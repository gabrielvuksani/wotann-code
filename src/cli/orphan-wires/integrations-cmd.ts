/**
 * `wotann ow integrations <verb>` — integration manifest CLI surface.
 *
 * Wires the integration-manifest.ts library to a discoverable user
 * surface so manifests can be loaded, listed, validated, derived to
 * MCP tools / CLI commands, and invoked end-to-end.
 *
 * Verbs:
 *   wotann ow integrations validate <manifest-file.json>
 *     Parse + validate a manifest. Exit 0 if valid, 1 otherwise.
 *
 *   wotann ow integrations list [--registry <file>]
 *     List all manifests in the named registry file (or built-in
 *     example if --registry omitted).
 *
 *   wotann ow integrations actions <integration-name> [--registry <file>]
 *     List actions for one integration. Includes input schema +
 *     HTTP method + path template.
 *
 *   wotann ow integrations derive-mcp <integration-name> [--registry <file>]
 *     Emit the MCP tool descriptors derived from the manifest. JSON.
 *
 *   wotann ow integrations derive-cli <integration-name> [--registry <file>]
 *     Emit the CLI command bindings derived from the manifest. Text.
 *
 *   wotann ow integrations example
 *     Print the bundled GitHub example manifest as JSON.
 *
 *   wotann ow integrations invoke <integration> <action> [--input <json>]
 *                              [--registry <file>] [--credential <id>]
 *                              [--broker-token-env <ENV>]
 *     Invoke an action through the credential-broker. The broker
 *     mints a bearer credential from the named env var (default
 *     based on manifest auth.envVar) and signs the request.
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  EXAMPLE_GITHUB_MANIFEST,
  createIntegrationRegistry,
  deriveCliCommands,
  deriveMcpTools,
  renderPath,
  validateActionInput,
  validateManifest as validateIntegrationManifest,
  type IntegrationManifest,
  type IntegrationRegistry,
} from "../../integrations/integration-manifest.js";
import {
  createCredentialBroker,
  mintFromEnv,
  type CredentialBroker,
  type CredentialKind,
} from "../../security/credential-broker.js";

// ── Helpers ──────────────────────────────────────────────────────────

async function loadRegistry(
  registryPath?: string,
): Promise<{ ok: true; registry: IntegrationRegistry } | { ok: false; error: string }> {
  const reg = createIntegrationRegistry();
  if (!registryPath) {
    reg.register(EXAMPLE_GITHUB_MANIFEST);
    return { ok: true, registry: reg };
  }
  let raw: string;
  try {
    raw = await fs.readFile(registryPath, "utf8");
  } catch (err) {
    return { ok: false, error: `cannot read ${registryPath}: ${(err as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `parse: ${(err as Error).message}` };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "registry file must be a JSON array of manifests" };
  }
  for (const m of parsed) {
    const r = reg.register(m as IntegrationManifest);
    if (!r.ok) {
      return {
        ok: false,
        error: `manifest ${(m as { name?: string }).name ?? "?"} invalid: ${r.errors.join("; ")}`,
      };
    }
  }
  return { ok: true, registry: reg };
}

function exitWith(code: number): never {
  process.exit(code);
}

// ── Verb handlers ────────────────────────────────────────────────────

async function runValidate(file: string): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    process.stderr.write(`Cannot read ${file}: ${(err as Error).message}\n`);
    exitWith(2);
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`JSON parse error: ${(err as Error).message}\n`);
    exitWith(1);
  }
  const v = validateIntegrationManifest(manifest);
  if (!v.ok) {
    process.stderr.write(`INVALID:\n  - ${v.errors.join("\n  - ")}\n`);
    exitWith(1);
  }
  process.stdout.write(`VALID: ${(manifest as IntegrationManifest).name}\n`);
  exitWith(0);
}

async function runList(opts: {
  readonly registry?: string;
  readonly json?: boolean;
}): Promise<void> {
  const r = await loadRegistry(opts.registry);
  if (!r.ok) {
    process.stderr.write(`${r.error}\n`);
    exitWith(2);
  }
  const list = r.registry.list();
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
    exitWith(0);
  }
  process.stdout.write(`Integrations (${list.length}):\n`);
  for (const m of list) {
    process.stdout.write(`  ${m.name.padEnd(20)} ${m.displayName} — ${m.actions.length} actions\n`);
  }
  exitWith(0);
}

async function runActions(name: string, opts: { readonly registry?: string }): Promise<void> {
  const r = await loadRegistry(opts.registry);
  if (!r.ok) {
    process.stderr.write(`${r.error}\n`);
    exitWith(2);
  }
  const m = r.registry.get(name);
  if (!m) {
    process.stderr.write(`integration "${name}" not found\n`);
    exitWith(1);
  }
  process.stdout.write(`Actions for ${m.name} (${m.actions.length}):\n`);
  for (const a of m.actions) {
    process.stdout.write(`  ${a.id.padEnd(24)} ${a.method ?? "—"} ${a.pathTemplate ?? ""}\n`);
    process.stdout.write(`     ${a.description}\n`);
    for (const [pname, spec] of Object.entries(a.inputSchema)) {
      process.stdout.write(`     - ${pname}: ${spec.type}${spec.required ? " *" : ""}\n`);
    }
  }
  exitWith(0);
}

async function runDeriveMcp(name: string, opts: { readonly registry?: string }): Promise<void> {
  const r = await loadRegistry(opts.registry);
  if (!r.ok) {
    process.stderr.write(`${r.error}\n`);
    exitWith(2);
  }
  const m = r.registry.get(name);
  if (!m) {
    process.stderr.write(`integration "${name}" not found\n`);
    exitWith(1);
  }
  const tools = deriveMcpTools(m);
  process.stdout.write(`${JSON.stringify(tools, null, 2)}\n`);
  exitWith(0);
}

async function runDeriveCli(name: string, opts: { readonly registry?: string }): Promise<void> {
  const r = await loadRegistry(opts.registry);
  if (!r.ok) {
    process.stderr.write(`${r.error}\n`);
    exitWith(2);
  }
  const m = r.registry.get(name);
  if (!m) {
    process.stderr.write(`integration "${name}" not found\n`);
    exitWith(1);
  }
  const cmds = deriveCliCommands(m);
  for (const c of cmds) {
    process.stdout.write(`${c.verb}\n  ${c.description}\n`);
    for (const o of c.options) {
      process.stdout.write(`    ${o.flag}${o.required ? " (required)" : ""}\n`);
    }
  }
  exitWith(0);
}

function runExample(): void {
  process.stdout.write(`${JSON.stringify(EXAMPLE_GITHUB_MANIFEST, null, 2)}\n`);
  exitWith(0);
}

interface InvokeOpts {
  readonly input?: string;
  readonly registry?: string;
  readonly credential?: string;
  readonly brokerTokenEnv?: string;
  readonly json?: boolean;
}

async function runInvoke(integration: string, action: string, opts: InvokeOpts): Promise<void> {
  const r = await loadRegistry(opts.registry);
  if (!r.ok) {
    process.stderr.write(`${r.error}\n`);
    exitWith(2);
  }
  const m = r.registry.get(integration);
  if (!m) {
    process.stderr.write(`integration "${integration}" not found\n`);
    exitWith(1);
  }
  if (m.transport.kind !== "http") {
    process.stderr.write(`invoke is HTTP-only; manifest uses transport.kind=${m.transport.kind}\n`);
    exitWith(1);
  }
  const actionSpec = m.actions.find((a) => a.id === action);
  if (!actionSpec) {
    process.stderr.write(`action "${action}" not found on integration "${integration}"\n`);
    exitWith(1);
  }
  let input: Record<string, unknown> = {};
  if (opts.input) {
    try {
      input = JSON.parse(opts.input) as Record<string, unknown>;
    } catch (err) {
      process.stderr.write(`--input JSON parse error: ${(err as Error).message}\n`);
      exitWith(2);
    }
  }
  const validation = validateActionInput(actionSpec, input);
  if (!validation.ok) {
    process.stderr.write(`input invalid:\n  - ${validation.errors.join("\n  - ")}\n`);
    exitWith(1);
  }
  if (!actionSpec.pathTemplate) {
    process.stderr.write(`action has no pathTemplate\n`);
    exitWith(1);
  }
  const path = renderPath(actionSpec.pathTemplate, input);
  if (!path.ok) {
    process.stderr.write(`path render: ${path.error}\n`);
    exitWith(1);
  }

  const broker: CredentialBroker = createCredentialBroker();
  const credentialId = opts.credential ?? `${integration}-default`;
  const envVar = opts.brokerTokenEnv ?? m.auth.envVar ?? "WOTANN_TOKEN";
  const kind: CredentialKind = m.auth.kind === "api-key" ? "api-key" : "bearer";
  const minted = mintFromEnv({
    broker,
    id: credentialId,
    envVar,
    kind,
    ...(m.auth.headerName ? { headerName: m.auth.headerName } : {}),
  });
  if (!minted.ok) {
    process.stderr.write(`credential mint failed: ${minted.error}\n`);
    exitWith(1);
  }

  const url = `${(m.transport as { baseUrl: string }).baseUrl}${path.path}`;
  const queryParams = actionSpec.queryParams ?? [];
  const qs: string[] = [];
  for (const q of queryParams) {
    const v = input[q];
    if (v !== undefined && v !== null) {
      qs.push(`${encodeURIComponent(q)}=${encodeURIComponent(String(v))}`);
    }
  }
  const fullUrl = qs.length > 0 ? `${url}?${qs.join("&")}` : url;

  const bodyParams: Record<string, unknown> = {};
  if (actionSpec.method && actionSpec.method !== "GET") {
    for (const [name] of Object.entries(actionSpec.inputSchema)) {
      if (queryParams.includes(name)) continue;
      if (actionSpec.pathTemplate && actionSpec.pathTemplate.includes(`{${name}}`)) {
        continue;
      }
      if (input[name] !== undefined) bodyParams[name] = input[name];
    }
  }

  const result = await broker.request({
    url: fullUrl,
    method: actionSpec.method ?? "GET",
    credentialId,
    ...(Object.keys(bodyParams).length > 0
      ? {
          body: JSON.stringify(bodyParams),
          headers: { "content-type": "application/json" },
        }
      : {}),
  });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    process.stdout.write(`${result.status}\n${result.body}\n`);
  } else {
    process.stderr.write(`${result.code}: ${result.error}\n`);
  }
  exitWith(result.ok ? 0 : 1);
}

// ── Registration ─────────────────────────────────────────────────────

export function registerIntegrationsWire(parent: Command): void {
  const cmd = parent
    .command("integrations")
    .description("Composio-style integration manifest registry");

  cmd
    .command("validate <file>")
    .description("Validate a manifest JSON file")
    .action(async (file: string) => {
      await runValidate(file);
    });

  cmd
    .command("list")
    .description("List integrations in the registry")
    .option("--registry <file>", "Registry JSON file (default: bundled GitHub example)")
    .option("--json", "Emit as JSON", false)
    .action(async (opts: { registry?: string; json?: boolean }) => {
      await runList(opts);
    });

  cmd
    .command("actions <name>")
    .description("List actions for one integration")
    .option("--registry <file>")
    .action(async (name: string, opts: { registry?: string }) => {
      await runActions(name, opts);
    });

  cmd
    .command("derive-mcp <name>")
    .description("Derive MCP tool descriptors from a manifest")
    .option("--registry <file>")
    .action(async (name: string, opts: { registry?: string }) => {
      await runDeriveMcp(name, opts);
    });

  cmd
    .command("derive-cli <name>")
    .description("Derive CLI verbs + options from a manifest")
    .option("--registry <file>")
    .action(async (name: string, opts: { registry?: string }) => {
      await runDeriveCli(name, opts);
    });

  cmd
    .command("example")
    .description("Print the bundled GitHub example manifest")
    .action(() => runExample());

  cmd
    .command("invoke <integration> <action>")
    .description("Invoke an action via the credential broker")
    .option("--input <json>", "Input JSON")
    .option("--registry <file>")
    .option("--credential <id>")
    .option("--broker-token-env <ENV>", "Env var holding the bearer token")
    .option("--json")
    .action(async (integration: string, action: string, opts: InvokeOpts) => {
      try {
        await runInvoke(integration, action, opts);
      } catch (err) {
        process.stderr.write(`invoke failed: ${(err as Error).message}\n`);
        exitWith(1);
      }
    });
}
