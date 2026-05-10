/**
 * mcp-scaffolder.test.ts — tests for the Cline-style "add-a-tool" MCP
 * server scaffolder.
 *
 * Covers validation, pure file generation, transport branching, schema
 * shaping, immutability/freezing, and disk writes via the injected fs
 * shim. Every public export of `src/mcp/mcp-scaffolder.ts` is exercised
 * here so QB#19 (zombie-free) holds.
 */

import { describe, expect, it } from "vitest";
import {
  createInMemoryScaffoldFs,
  createNodeScaffoldFs,
  scaffoldMcpServer,
  validateScaffoldRequest,
  writeScaffold,
  type ScaffoldResult,
  type ToolScaffoldRequest,
} from "../../src/mcp/mcp-scaffolder.js";

// ── Fixtures ──────────────────────────────────────────────────────────────

function validRequest(over: Partial<ToolScaffoldRequest> = {}): ToolScaffoldRequest {
  return {
    name: "weather-mcp",
    description: "Fetch live weather forecasts.",
    transport: "stdio",
    tools: [
      {
        name: "get_forecast",
        description: "Return the 3-day forecast for a city.",
        inputSchema: {
          city: { type: "string", required: true, description: "City name" },
          units: { type: "string", required: false, description: "metric|imperial" },
        },
        handlerStub: 'return { content: [{ type: "text", text: "TODO: " + JSON.stringify(args) }] };',
      },
    ],
    ...over,
  };
}

function findFile(result: ScaffoldResult, path: string): string {
  if (!result.ok) throw new Error("expected ok scaffold");
  const f = result.files.find((x) => x.path === path);
  if (!f) throw new Error(`missing file ${path}; got ${result.files.map((x) => x.path).join(", ")}`);
  return f.content;
}

// ── validateScaffoldRequest ───────────────────────────────────────────────

describe("validateScaffoldRequest", () => {
  it("accepts a well-formed request", () => {
    const v = validateScaffoldRequest(validRequest());
    expect(v.ok).toBe(true);
  });

  it("rejects empty tools array", () => {
    const v = validateScaffoldRequest(validRequest({ tools: [] }));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /tools must be a non-empty array/.test(e))).toBe(true);
  });

  it("rejects bad server name", () => {
    const v = validateScaffoldRequest(validRequest({ name: "Bad_Name!" }));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /name must match/.test(e))).toBe(true);
  });

  it("rejects empty description", () => {
    const v = validateScaffoldRequest(validRequest({ description: "   " }));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /description must be a non-empty string/.test(e))).toBe(true);
  });

  it("rejects an unknown transport", () => {
    // deliberately bypass the type system to exercise the runtime guard
    const v = validateScaffoldRequest(
      validRequest({ transport: "websocket" as unknown as "stdio" }),
    );
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /transport must be/.test(e))).toBe(true);
  });

  it("requires httpPort when transport is http", () => {
    const v = validateScaffoldRequest(validRequest({ transport: "http" }));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /httpPort must be an integer/.test(e))).toBe(true);
  });

  it("rejects out-of-range httpPort", () => {
    const v = validateScaffoldRequest(validRequest({ transport: "http", httpPort: 70000 }));
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /httpPort must be an integer/.test(e))).toBe(true);
  });

  it("rejects duplicate tool names", () => {
    const dup = validRequest({
      tools: [
        {
          name: "do_thing",
          description: "first",
          inputSchema: {},
          handlerStub: "return { content: [] };",
        },
        {
          name: "do_thing",
          description: "second",
          inputSchema: {},
          handlerStub: "return { content: [] };",
        },
      ],
    });
    const v = validateScaffoldRequest(dup);
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /duplicates an earlier tool/.test(e))).toBe(true);
  });

  it("rejects bad tool name", () => {
    const v = validateScaffoldRequest(
      validRequest({
        tools: [
          {
            name: "bad name with spaces",
            description: "x",
            inputSchema: {},
            handlerStub: "return { content: [] };",
          },
        ],
      }),
    );
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /name must match/.test(e))).toBe(true);
  });

  it("rejects bad ParamSpec.type", () => {
    const v = validateScaffoldRequest(
      validRequest({
        tools: [
          {
            name: "ok_tool",
            description: "x",
            inputSchema: {
              foo: {
                type: "date" as unknown as "string",
                required: true,
              },
            },
            handlerStub: "return { content: [] };",
          },
        ],
      }),
    );
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors.some((e) => /type must be one of/.test(e))).toBe(true);
  });

  it("freezes the result", () => {
    const v = validateScaffoldRequest(validRequest({ tools: [] }));
    expect(Object.isFrozen(v)).toBe(true);
  });
});

// ── scaffoldMcpServer (pure) ──────────────────────────────────────────────

describe("scaffoldMcpServer", () => {
  it("generates all 5 files for a valid request", () => {
    const r = scaffoldMcpServer(validRequest());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const paths = r.files.map((f) => f.path).sort();
    expect(paths).toEqual([
      "README.md",
      "package.json",
      "src/server.ts",
      "test/server.test.ts",
      "tsconfig.json",
    ]);
  });

  it("returns ok:false on validation failure (never throws)", () => {
    const r = scaffoldMcpServer(validRequest({ tools: [] }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("server.ts contains a registerTool block per ToolDef", () => {
    const req = validRequest({
      tools: [
        {
          name: "alpha",
          description: "first",
          inputSchema: { x: { type: "string", required: true } },
          handlerStub: 'return { content: [{ type: "text", text: "alpha" }] };',
        },
        {
          name: "beta",
          description: "second",
          inputSchema: { y: { type: "number", required: false } },
          handlerStub: 'return { content: [{ type: "text", text: "beta" }] };',
        },
      ],
    });
    const r = scaffoldMcpServer(req);
    const server = findFile(r, "src/server.ts");
    expect(server).toContain('"alpha"');
    expect(server).toContain('"beta"');
    expect((server.match(/server\.registerTool\(/g) ?? []).length).toBe(2);
    // handler stubs are pasted verbatim
    expect(server).toContain('text: "alpha"');
    expect(server).toContain('text: "beta"');
  });

  it("package.json has correct name and dependencies", () => {
    const r = scaffoldMcpServer(validRequest({ name: "test-srv" }));
    const pkg = JSON.parse(findFile(r, "package.json")) as Record<string, unknown>;
    expect(pkg.name).toBe("test-srv");
    expect(pkg.type).toBe("module");
    const deps = pkg.dependencies as Record<string, string>;
    expect(deps["@modelcontextprotocol/sdk"]).toBeDefined();
    const dev = pkg.devDependencies as Record<string, string>;
    expect(dev.typescript).toBeDefined();
    expect(dev.vitest).toBeDefined();
    const scripts = pkg.scripts as Record<string, string>;
    expect(scripts.build).toBe("tsc");
    expect(scripts.test).toBe("vitest run");
  });

  it("stdio vs http transports produce different server.ts content", () => {
    const stdio = scaffoldMcpServer(validRequest({ transport: "stdio" }));
    const http = scaffoldMcpServer(
      validRequest({ transport: "http", httpPort: 4321 }),
    );
    const stdioSrc = findFile(stdio, "src/server.ts");
    const httpSrc = findFile(http, "src/server.ts");
    expect(stdioSrc).toContain("StdioServerTransport");
    expect(stdioSrc).not.toContain("StreamableHTTPServerTransport");
    expect(httpSrc).toContain("StreamableHTTPServerTransport");
    expect(httpSrc).toContain("4321");
    expect(httpSrc).not.toContain("StdioServerTransport");
  });

  it("transforms ParamSpec map into JSONSchema with required[]", () => {
    const r = scaffoldMcpServer(
      validRequest({
        tools: [
          {
            name: "search",
            description: "do search",
            inputSchema: {
              query: { type: "string", required: true, description: "query" },
              limit: { type: "number", required: false },
            },
            handlerStub: "return { content: [] };",
          },
        ],
      }),
    );
    const src = findFile(r, "src/server.ts");
    // pull the schema literal back out — it's pretty-printed JSON.
    expect(src).toMatch(/"type": "object"/);
    expect(src).toMatch(/"properties"/);
    expect(src).toMatch(/"query"/);
    expect(src).toMatch(/"required"/);
    // `query` is required but `limit` is not, so required should contain
    // exactly `["query"]`.
    const requiredMatch = src.match(/"required":\s*\[\s*"query"\s*\]/);
    expect(requiredMatch).not.toBeNull();
  });

  it("README lists every tool with parameter table", () => {
    const r = scaffoldMcpServer(validRequest());
    const readme = findFile(r, "README.md");
    expect(readme).toContain("# weather-mcp");
    expect(readme).toContain("`get_forecast`");
    expect(readme).toContain("`city`");
    expect(readme).toContain("`units`");
  });

  it("README mentions http port for http transport", () => {
    const r = scaffoldMcpServer(
      validRequest({ transport: "http", httpPort: 8765 }),
    );
    const readme = findFile(r, "README.md");
    expect(readme).toContain("HTTP MCP server");
    expect(readme).toContain("8765");
  });

  it("smoke test references every declared tool name", () => {
    const r = scaffoldMcpServer(
      validRequest({
        tools: [
          {
            name: "alpha",
            description: "a",
            inputSchema: {},
            handlerStub: "return { content: [] };",
          },
          {
            name: "beta",
            description: "b",
            inputSchema: {},
            handlerStub: "return { content: [] };",
          },
        ],
      }),
    );
    const test = findFile(r, "test/server.test.ts");
    expect(test).toContain('"alpha"');
    expect(test).toContain('"beta"');
    expect(test).toContain("expect(declared.length).toBe(2)");
  });

  it("freezes the files array and each file (QB#1)", () => {
    const r = scaffoldMcpServer(validRequest());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.files)).toBe(true);
    for (const f of r.files) {
      expect(Object.isFrozen(f)).toBe(true);
    }
  });
});

// ── createInMemoryScaffoldFs / writeScaffold ──────────────────────────────

describe("writeScaffold (in-memory fs)", () => {
  it("writes every generated file via the injected fs shim", async () => {
    const result = scaffoldMcpServer(validRequest());
    const fs = createInMemoryScaffoldFs();
    const w = await writeScaffold(result, "/tmp/scaffold-out", fs);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    expect(w.paths.length).toBe(5);
    // every path should appear under the in-memory store
    for (const p of w.paths) {
      expect(fs.files.has(p)).toBe(true);
      expect((fs.files.get(p) ?? "").length).toBeGreaterThan(0);
    }
  });

  it("paths are all rooted at rootDir", async () => {
    const result = scaffoldMcpServer(validRequest());
    const fs = createInMemoryScaffoldFs();
    const w = await writeScaffold(result, "/some/root", fs);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    for (const p of w.paths) {
      expect(p.startsWith("/some/root/")).toBe(true);
    }
    // verify the well-known files are present
    expect(w.paths).toContain("/some/root/src/server.ts");
    expect(w.paths).toContain("/some/root/package.json");
    expect(w.paths).toContain("/some/root/test/server.test.ts");
  });

  it("forwards a failed scaffold result without writing", async () => {
    const bad = scaffoldMcpServer(validRequest({ tools: [] }));
    const fs = createInMemoryScaffoldFs();
    const w = await writeScaffold(bad, "/tmp/x", fs);
    expect(w.ok).toBe(false);
    if (w.ok) return;
    expect(w.error).toMatch(/scaffold failed validation/);
    expect(fs.files.size).toBe(0);
  });

  it("rejects empty rootDir", async () => {
    const result = scaffoldMcpServer(validRequest());
    const fs = createInMemoryScaffoldFs();
    const w = await writeScaffold(result, "   ", fs);
    expect(w.ok).toBe(false);
    if (w.ok) return;
    expect(w.error).toMatch(/rootDir must be a non-empty string/);
  });

  it("reports underlying fs errors as a tagged error (no throw)", async () => {
    const result = scaffoldMcpServer(validRequest());
    const failingFs = {
      async writeFile() {
        throw new Error("ENOSPC: no space left");
      },
      async mkdirRecursive() {
        // no-op
      },
    };
    const w = await writeScaffold(result, "/tmp/x", failingFs);
    expect(w.ok).toBe(false);
    if (w.ok) return;
    expect(w.error).toMatch(/ENOSPC/);
  });

  it("createNodeScaffoldFs returns a usable shim shape", async () => {
    const fs = await createNodeScaffoldFs();
    expect(typeof fs.writeFile).toBe("function");
    expect(typeof fs.mkdirRecursive).toBe("function");
  });
});
