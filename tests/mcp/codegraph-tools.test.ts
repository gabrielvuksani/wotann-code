import { describe, expect, it } from "vitest";

import { createWotannMcpAdapter } from "../../src/mcp/servers/wotann-tools.js";
import type { CodeGraph } from "../../src/intelligence/code-graph.js";

describe("WOTANN MCP codegraph tools", () => {
  const graph: CodeGraph = {
    nodes: [
      { id: "a.ts", name: "a.ts", kind: "module", path: "a.ts", line: 0 },
      { id: "b.ts", name: "b.ts", kind: "module", path: "b.ts", line: 0 },
    ],
    edges: [{ from: "a.ts", to: "b.ts", kind: "imports" }],
    stats: { files: 2, nodes: 2, edges: 1, builtAt: "now", builder: "grep" },
  };

  it("lists and calls codegraph tools from an injected graph", async () => {
    const adapter = createWotannMcpAdapter({ codeGraph: graph });
    expect(adapter.listTools().map((tool) => tool.name)).toContain(
      "mcp__wotann__codegraph_callers",
    );
    const result = await adapter.callTool("mcp__wotann__codegraph_callers", { query: "b.ts" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("a.ts");
  });

  it("fails honestly when no graph or projectPath is available", async () => {
    const adapter = createWotannMcpAdapter({});
    const result = await adapter.callTool("mcp__wotann__codegraph_explore", { query: "anything" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("codeGraph");
  });
});
