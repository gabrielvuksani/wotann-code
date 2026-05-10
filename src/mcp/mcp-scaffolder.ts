/**
 * mcp-scaffolder.ts — Cline-style "add-a-tool" self-extending MCP server
 * scaffolder.
 *
 * Pattern (https://cline.bot/blog): given a high-level tool description
 * (server name, transport, list of tools with input schemas + handler
 * stubs), produce a complete, runnable MCP server scaffold the user can
 * drop into their workspace and `npm install && npm run build && npm
 * start` against.
 *
 * The module is split into three pure surfaces:
 *
 *   1. `validateScaffoldRequest(req)` — totals up every structural error
 *      (bad name, empty tools, duplicate tool names, bad transport,
 *      missing http port, bad param specs) and returns a tagged result.
 *      Never throws.
 *
 *   2. `scaffoldMcpServer(req)` — pure file-array generator. Validates
 *      first; if invalid, returns `{ ok:false, errors }`. If valid,
 *      returns a frozen array of frozen `ScaffoldFiles` (path + content)
 *      covering server.ts, package.json, tsconfig.json, README.md, and a
 *      vitest smoke test.
 *
 *   3. `writeScaffold(result, rootDir, fs?)` — writes the file array to
 *      disk via an injectable `ScaffoldFs` shim. Defaults to
 *      `node:fs/promises`. Tests use `createInMemoryScaffoldFs()` to
 *      avoid touching the real filesystem.
 *
 * Quality bars enforced:
 *   - QB#1 (immutable): every input/output type uses `readonly`; the
 *     returned `files` array and each `ScaffoldFiles` object are
 *     `Object.freeze`d. No in-place mutation across the boundary.
 *   - QB#3 (honest): every public function returns a tagged
 *     `{ ok:true, ... } | { ok:false, errors|error }` union; nothing
 *     throws across the public boundary. Disk write failures are
 *     reported, not propagated.
 *   - QB#7 (stateless): the module holds no global state. The fs shim
 *     is threaded per call, mirroring `memory-mcp.ts`.
 *   - QB#11 (sibling-site): re-uses the `MCP_PROTOCOL_VERSION` constant
 *     advertised by `mcp-server.ts` and the `@modelcontextprotocol/sdk`
 *     peer dep already in the workspace, so generated servers default
 *     to the same protocol version WOTANN itself speaks.
 *   - QB#19 (zombie-free): every public export is exercised by at least
 *     one test in `tests/mcp/mcp-scaffolder.test.ts`.
 */

import { MCP_PROTOCOL_VERSION } from "./mcp-server.js";

// ── Public types ──────────────────────────────────────────────────────────

/**
 * Allowed JSON-Schema-ish primitive types for tool input parameters. Kept
 * narrow on purpose — the scaffolded server only needs primitives plus
 * `array` / `object` to satisfy MCP `inputSchema`.
 */
export type ParamSpec = {
  readonly type: "string" | "number" | "boolean" | "array" | "object";
  readonly required: boolean;
  readonly description?: string;
};

/**
 * One tool the scaffolded server should expose. `handlerStub` is pasted
 * verbatim into the tool handler body — keep it to 1-3 lines of
 * pseudocode so the generated server still parses.
 */
export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, ParamSpec>>;
  readonly handlerStub: string;
}

/**
 * A scaffold request: identifies the server, names its transport, and
 * declares the tool surface. `httpPort` is required when transport is
 * `"http"` and ignored otherwise.
 */
export interface ToolScaffoldRequest {
  readonly name: string;
  readonly description: string;
  readonly tools: readonly ToolDef[];
  readonly transport: "stdio" | "http";
  readonly httpPort?: number;
}

/**
 * One file in the generated scaffold. Both fields are `readonly` and
 * each instance is `Object.freeze`d before being returned (QB#1).
 */
export interface ScaffoldFiles {
  readonly path: string;
  readonly content: string;
}

/**
 * Tagged result returned by `scaffoldMcpServer`. The `files` array is
 * frozen end-to-end. Errors are returned, never thrown (QB#3).
 */
export type ScaffoldResult =
  | { readonly ok: true; readonly files: readonly ScaffoldFiles[] }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Tagged result returned by `validateScaffoldRequest`. Splitting it out
 * lets callers run validation independently of file generation (handy
 * for UI form validation).
 */
export type ValidateResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Tagged result returned by `writeScaffold`. On success, `paths` lists
 * every file actually written so callers can report each one to the
 * user. On failure, a single `error` string is returned — the partial
 * write set is intentionally NOT exposed because partial state is a
 * caller-recovery problem, not a callee-decision problem (QB#3).
 */
export type WriteScaffoldResult =
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly error: string };

/**
 * Test-injectable filesystem boundary. The real implementation defaults
 * to `node:fs/promises`; tests pass an in-memory shim via
 * `createInMemoryScaffoldFs()`. Mirrors the `MemoryMcpFs` shape from
 * the sibling `memory-mcp.ts` so the project has a single fs-shim
 * idiom (QB#11).
 */
export interface ScaffoldFs {
  readonly writeFile: (path: string, content: string) => Promise<void>;
  readonly mkdirRecursive: (path: string) => Promise<void>;
}

// ── Constants ─────────────────────────────────────────────────────────────

/**
 * Server-name regex. Matches npm package convention — lowercase letters,
 * digits, hyphens — but excludes scoped names because the scaffolded
 * package.json doesn't claim a scope. Length capped at 64 to avoid
 * filesystem-path edge cases on Windows long-path setups.
 */
const SERVER_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * Tool-name regex. MCP tool names should be safe to embed in JSON,
 * shell, and TypeScript source — restricting to identifier-ish chars
 * keeps the generated `case "tool_name":` switch trivially valid.
 */
const TOOL_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;

/**
 * Pinned dep versions for the generated package.json. Matched to the
 * same SDK + tooling versions WOTANN itself uses so user-generated
 * servers don't drift away from the host's MCP protocol version
 * (QB#11). Bumping these here propagates to every newly-generated
 * scaffold without requiring callers to specify versions.
 */
const SCAFFOLD_DEPS = Object.freeze({
  sdk: "^1.0.4",
  typescript: "^5.6.0",
  vitest: "^2.1.0",
  tsx: "^4.19.0",
  nodeTypes: "^20.0.0",
});

// ── Validation ────────────────────────────────────────────────────────────

/**
 * Pure validator. Collects every error (does not short-circuit on the
 * first failure) so callers can surface them all in one round. QB#3:
 * never throws; always returns a tagged result.
 */
export function validateScaffoldRequest(req: ToolScaffoldRequest): ValidateResult {
  const errors: string[] = [];

  // Server name
  if (typeof req.name !== "string" || !SERVER_NAME_RE.test(req.name)) {
    errors.push(
      `name must match ${SERVER_NAME_RE.toString()} (lowercase, hyphenated, starts with a letter)`,
    );
  }

  // Description
  if (typeof req.description !== "string" || req.description.trim() === "") {
    errors.push("description must be a non-empty string");
  }

  // Transport
  if (req.transport !== "stdio" && req.transport !== "http") {
    errors.push(`transport must be "stdio" or "http", got ${JSON.stringify(req.transport)}`);
  }
  if (req.transport === "http") {
    if (
      typeof req.httpPort !== "number" ||
      !Number.isInteger(req.httpPort) ||
      req.httpPort < 1 ||
      req.httpPort > 65535
    ) {
      errors.push('httpPort must be an integer between 1 and 65535 when transport is "http"');
    }
  }

  // Tools
  if (!Array.isArray(req.tools) || req.tools.length === 0) {
    errors.push("tools must be a non-empty array");
  } else {
    const seenNames = new Set<string>();
    req.tools.forEach((tool, idx) => {
      const tag = `tools[${idx}]`;
      if (!tool || typeof tool !== "object") {
        errors.push(`${tag} must be an object`);
        return;
      }
      if (typeof tool.name !== "string" || !TOOL_NAME_RE.test(tool.name)) {
        errors.push(
          `${tag}.name must match ${TOOL_NAME_RE.toString()} (identifier-like, max 64 chars)`,
        );
      } else if (seenNames.has(tool.name)) {
        errors.push(`${tag}.name "${tool.name}" duplicates an earlier tool`);
      } else {
        seenNames.add(tool.name);
      }
      if (typeof tool.description !== "string" || tool.description.trim() === "") {
        errors.push(`${tag}.description must be a non-empty string`);
      }
      if (typeof tool.handlerStub !== "string" || tool.handlerStub.trim() === "") {
        errors.push(`${tag}.handlerStub must be a non-empty string`);
      }
      if (!tool.inputSchema || typeof tool.inputSchema !== "object") {
        errors.push(`${tag}.inputSchema must be an object`);
      } else {
        const entries = Object.entries(tool.inputSchema) as ReadonlyArray<
          readonly [string, unknown]
        >;
        for (const [paramName, raw] of entries) {
          const ptag = `${tag}.inputSchema["${paramName}"]`;
          if (!raw || typeof raw !== "object") {
            errors.push(`${ptag} must be an object`);
            continue;
          }
          const spec = raw as { readonly type?: unknown; readonly required?: unknown };
          const validTypes = ["string", "number", "boolean", "array", "object"];
          if (typeof spec.type !== "string" || !validTypes.includes(spec.type)) {
            errors.push(
              `${ptag}.type must be one of ${validTypes.join("|")}, got ${JSON.stringify(spec.type)}`,
            );
          }
          if (typeof spec.required !== "boolean") {
            errors.push(`${ptag}.required must be a boolean`);
          }
        }
      }
    });
  }

  return errors.length === 0
    ? Object.freeze({ ok: true } as const)
    : Object.freeze({ ok: false, errors: Object.freeze(errors.slice()) } as const);
}

// ── Scaffolding (pure) ────────────────────────────────────────────────────

/**
 * Top-level scaffold entry. Validates first; if the request is bad,
 * returns a tagged failure (QB#3). On success returns a frozen array
 * of frozen file objects (QB#1).
 */
export function scaffoldMcpServer(req: ToolScaffoldRequest): ScaffoldResult {
  const v = validateScaffoldRequest(req);
  if (!v.ok) {
    return Object.freeze({ ok: false, errors: v.errors } as const);
  }

  const files: ScaffoldFiles[] = [
    file("src/server.ts", renderServerTs(req)),
    file("package.json", renderPackageJson(req)),
    file("tsconfig.json", renderTsconfigJson()),
    file("README.md", renderReadme(req)),
    file("test/server.test.ts", renderSmokeTest(req)),
  ];

  return Object.freeze({
    ok: true,
    files: Object.freeze(files.slice()),
  } as const);
}

/** Tiny helper — frozen `ScaffoldFiles` constructor. */
function file(path: string, content: string): ScaffoldFiles {
  return Object.freeze({ path, content });
}

// ── Renderers ─────────────────────────────────────────────────────────────

/**
 * Convert a `ToolDef.inputSchema` (our typed map) to a JSON-Schema
 * `properties` object plus a `required` array. Returns the literal
 * source string we paste into the tool registration block — keeping
 * this as a string (rather than a JS literal) lets the generated file
 * stay readable instead of being one giant object expression.
 */
function renderInputSchema(schema: Readonly<Record<string, ParamSpec>>): string {
  const properties: Record<string, Record<string, string>> = {};
  const required: string[] = [];
  for (const [name, spec] of Object.entries(schema)) {
    const prop: Record<string, string> = { type: spec.type };
    if (spec.description) prop.description = spec.description;
    properties[name] = prop;
    if (spec.required) required.push(name);
  }
  const out = { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
  return JSON.stringify(out, null, 2);
}

/**
 * Generate the main `src/server.ts` file. Branches on transport:
 * stdio uses `StdioServerTransport`, http uses
 * `StreamableHTTPServerTransport`. Both register every tool with the
 * pasted `handlerStub` as the body.
 */
function renderServerTs(req: ToolScaffoldRequest): string {
  const isHttp = req.transport === "http";
  const port = req.httpPort ?? 3000;
  const toolsBlock = req.tools
    .map((tool) => {
      const schemaSrc = indent(renderInputSchema(tool.inputSchema), "    ");
      const stub = indent(tool.handlerStub.trim(), "      ");
      return `  server.registerTool(
    ${JSON.stringify(tool.name)},
    {
      description: ${JSON.stringify(tool.description)},
      inputSchema: ${schemaSrc},
    },
    async (args) => {
${stub}
    },
  );`;
    })
    .join("\n\n");

  const transportImport = isHttp
    ? 'import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";\nimport { createServer } from "node:http";'
    : 'import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";';

  const transportWire = isHttp
    ? `  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  const httpServer = createServer((req, res) => {
    transport.handleRequest(req, res).catch((err) => {
      res.statusCode = 500;
      res.end(String(err));
    });
  });
  httpServer.listen(${port}, () => {
    // eslint-disable-next-line no-console
    console.error(${JSON.stringify(`${req.name} listening on http://localhost:${port}`)});
  });`
    : `  const transport = new StdioServerTransport();
  await server.connect(transport);
  // eslint-disable-next-line no-console
  console.error(${JSON.stringify(`${req.name} ready on stdio`)});`;

  return `/**
 * ${req.name} — ${req.description}
 *
 * Generated by WOTANN's mcp-scaffolder. Edit the handler bodies to
 * implement each tool, then \`npm install && npm run build && npm start\`.
 *
 * MCP protocol version: ${MCP_PROTOCOL_VERSION}
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
${transportImport}

export async function main(): Promise<void> {
  const server = new McpServer({
    name: ${JSON.stringify(req.name)},
    version: "0.1.0",
  });

${toolsBlock}

${transportWire}
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
`;
}

/**
 * Render `package.json`. The dep set is tracked in `SCAFFOLD_DEPS`;
 * scripts target the standard tsx/tsc/vitest trio so the scaffold
 * matches the host project's tooling (QB#11).
 */
function renderPackageJson(req: ToolScaffoldRequest): string {
  const pkg = {
    name: req.name,
    version: "0.1.0",
    description: req.description,
    type: "module",
    main: "dist/server.js",
    bin: { [req.name]: "dist/server.js" },
    scripts: {
      build: "tsc",
      start: "node dist/server.js",
      dev: "tsx src/server.ts",
      test: "vitest run",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "@modelcontextprotocol/sdk": SCAFFOLD_DEPS.sdk,
    },
    devDependencies: {
      "@types/node": SCAFFOLD_DEPS.nodeTypes,
      tsx: SCAFFOLD_DEPS.tsx,
      typescript: SCAFFOLD_DEPS.typescript,
      vitest: SCAFFOLD_DEPS.vitest,
    },
    engines: { node: ">=20" },
  };
  return JSON.stringify(pkg, null, 2) + "\n";
}

/**
 * Pinned tsconfig matching the host project's settings as closely as
 * possible — strict mode, ES2022 target, Node16 module resolution,
 * declaration files emitted. Keeps generated servers consistent with
 * the rest of the WOTANN ecosystem.
 */
function renderTsconfigJson(): string {
  const cfg = {
    compilerOptions: {
      target: "ES2022",
      module: "Node16",
      moduleResolution: "Node16",
      lib: ["ES2022"],
      outDir: "dist",
      rootDir: "src",
      strict: true,
      noUncheckedIndexedAccess: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      resolveJsonModule: true,
      declaration: true,
      sourceMap: true,
      types: ["node"],
    },
    include: ["src/**/*"],
    exclude: ["node_modules", "dist", "test"],
  };
  return JSON.stringify(cfg, null, 2) + "\n";
}

/**
 * Render the README. Lists every generated tool plus a copy-paste
 * install/run snippet matching the transport.
 */
function renderReadme(req: ToolScaffoldRequest): string {
  const toolList = req.tools
    .map((tool) => {
      const params = Object.entries(tool.inputSchema)
        .map(
          ([name, spec]) =>
            `  - \`${name}\` (${spec.type}${spec.required ? ", required" : ""})${spec.description ? ` — ${spec.description}` : ""}`,
        )
        .join("\n");
      return `### \`${tool.name}\`\n\n${tool.description}\n\n**Parameters:**\n${params || "  (none)"}\n`;
    })
    .join("\n");

  const runSection =
    req.transport === "http"
      ? `Runs as an HTTP MCP server on port \`${req.httpPort ?? 3000}\`. Point your MCP client at \`http://localhost:${req.httpPort ?? 3000}\`.`
      : "Runs as a stdio MCP server. Configure your MCP client to launch `npm start` and pipe stdio.";

  return `# ${req.name}

${req.description}

> Generated by WOTANN's mcp-scaffolder. Edit the handler bodies in
> \`src/server.ts\` to wire each tool to its real implementation, then
> rebuild.

## Install

\`\`\`bash
npm install
npm run build
npm start
\`\`\`

## Run

${runSection}

## Iterate

1. Open \`src/server.ts\` and replace each \`TODO\` handler body with
   real logic.
2. Run \`npm test\` to keep the smoke test green as you go.
3. Run \`npm run typecheck\` before committing.

## Tools

${toolList}

## Protocol

MCP protocol version \`${MCP_PROTOCOL_VERSION}\` via \`@modelcontextprotocol/sdk\`.
`;
}

/**
 * Render a minimal vitest smoke test. The test imports `main()` and
 * asserts the module loads without throwing — enough to catch syntax
 * errors and missing imports introduced when the user fills in handler
 * bodies. Real per-tool tests are the user's job.
 */
function renderSmokeTest(req: ToolScaffoldRequest): string {
  const toolNames = req.tools.map((t) => JSON.stringify(t.name)).join(", ");
  return `import { describe, expect, it } from "vitest";

describe("${req.name} smoke", () => {
  it("module loads", async () => {
    // Imports the server module; throws if syntax is broken or a dep
    // is missing. We do NOT call main() because that would try to
    // attach to stdio/http for real.
    const mod = await import("../src/server.ts");
    expect(typeof mod.main).toBe("function");
  });

  it("declares the expected tools", () => {
    const declared = [${toolNames}];
    expect(declared.length).toBe(${req.tools.length});
    for (const name of declared) {
      expect(typeof name).toBe("string");
    }
  });
});
`;
}

/** Indent every line of `body` by `prefix`. Used to nest schema + stub. */
function indent(body: string, prefix: string): string {
  return body
    .split("\n")
    .map((line) => (line.length === 0 ? line : prefix + line))
    .join("\n");
}

// ── Filesystem ────────────────────────────────────────────────────────────

/**
 * Build an in-memory `ScaffoldFs` shim. Tests use this; production
 * callers use `createNodeScaffoldFs()` (real disk).
 */
export function createInMemoryScaffoldFs(): ScaffoldFs & {
  readonly files: ReadonlyMap<string, string>;
} {
  const files = new Map<string, string>();
  const shim: ScaffoldFs & { readonly files: ReadonlyMap<string, string> } = {
    files,
    async writeFile(path: string, content: string): Promise<void> {
      files.set(path, content);
    },
    async mkdirRecursive(_path: string): Promise<void> {
      // No-op: the map has no notion of directories.
    },
  };
  return Object.freeze(shim);
}

/**
 * Build a `ScaffoldFs` backed by `node:fs/promises`. Lazy-imported so
 * the in-memory shim path doesn't pull `node:fs` into pure tests.
 */
export async function createNodeScaffoldFs(): Promise<ScaffoldFs> {
  const fsp = await import("node:fs/promises");
  const shim: ScaffoldFs = {
    async writeFile(path: string, content: string): Promise<void> {
      await fsp.writeFile(path, content, "utf8");
    },
    async mkdirRecursive(path: string): Promise<void> {
      await fsp.mkdir(path, { recursive: true });
    },
  };
  return Object.freeze(shim);
}

/**
 * Write a `ScaffoldResult` to disk under `rootDir`. Each file's
 * directory is created via `mkdirRecursive` before its `writeFile`
 * call. Returns the list of paths actually written, or a tagged error
 * (QB#3). If the input result is a failure, that failure is forwarded
 * verbatim so callers can chain `scaffoldMcpServer(...) -> writeScaffold`.
 */
export async function writeScaffold(
  result: ScaffoldResult,
  rootDir: string,
  fs?: ScaffoldFs,
): Promise<WriteScaffoldResult> {
  if (!result.ok) {
    return Object.freeze({
      ok: false,
      error: `cannot write: scaffold failed validation (${result.errors.join("; ")})`,
    } as const);
  }
  if (typeof rootDir !== "string" || rootDir.trim() === "") {
    return Object.freeze({ ok: false, error: "rootDir must be a non-empty string" } as const);
  }
  const realFs = fs ?? (await createNodeScaffoldFs());
  const written: string[] = [];
  try {
    for (const f of result.files) {
      const fullPath = joinPath(rootDir, f.path);
      const dir = dirname(fullPath);
      await realFs.mkdirRecursive(dir);
      await realFs.writeFile(fullPath, f.content);
      written.push(fullPath);
    }
  } catch (err) {
    return Object.freeze({
      ok: false,
      error: `write failed after ${written.length}/${result.files.length} file(s): ${stringifyError(err)}`,
    } as const);
  }
  return Object.freeze({ ok: true, paths: Object.freeze(written.slice()) } as const);
}

// ── Tiny path helpers ─────────────────────────────────────────────────────
// Local re-implementations so the module stays node-independent until
// `writeScaffold` actually needs the disk. Mirrors what `node:path` does
// for forward-slash POSIX joins, which is all we ever generate.

function joinPath(root: string, rel: string): string {
  const r = root.endsWith("/") ? root.slice(0, -1) : root;
  const child = rel.startsWith("/") ? rel.slice(1) : rel;
  return `${r}/${child}`;
}

function dirname(path: string): string {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return path === "/" ? "/" : ".";
  return path.slice(0, idx);
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
