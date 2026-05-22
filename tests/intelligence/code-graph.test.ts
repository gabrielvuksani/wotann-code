/**
 * Tests for code-graph (GitNexus port).
 *
 * Coverage:
 *  1. buildWithGrep extracts JS function declarations.
 *  2. buildWithGrep extracts Python class declarations.
 *  3. buildWithGrep extracts import edges.
 *  4. buildWithGrep skips node_modules.
 *  5. saveCodeGraph + loadCodeGraph round-trip.
 *  6. buildWithTreeSitter without parser returns honest failure.
 *  7. buildWithGrep on missing root returns honest failure.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildWithGrep,
  codegraphCallers,
  codegraphCallees,
  codegraphExplore,
  codegraphImpact,
  buildWithTreeSitter,
  saveCodeGraph,
  loadCodeGraph,
  saveCodeGraphSqlite,
  loadCodeGraphSqlite,
  type CodeGraph,
} from "../../src/intelligence/code-graph.js";

let tempDir: string;
let prevHome: string | undefined;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-codegraph-"));
  prevHome = process.env.WOTANN_HOME;
  process.env.WOTANN_HOME = tempDir;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.WOTANN_HOME;
  else process.env.WOTANN_HOME = prevHome;
  rmSync(tempDir, { recursive: true, force: true });
});

describe("code-graph buildWithGrep", () => {
  it("extracts JS/TS function and class declarations", () => {
    const root = join(tempDir, "repo");
    mkdirSync(root);
    writeFileSync(
      join(root, "a.ts"),
      [
        "export function alpha() {}",
        "export class Beta {}",
        "export const gamma = (x: number) => x + 1;",
        "interface Delta {}",
      ].join("\n"),
    );
    const result = buildWithGrep(root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.graph.nodes.map((n) => n.name).sort();
    expect(names).toContain("alpha");
    expect(names).toContain("Beta");
    expect(names).toContain("gamma");
    expect(names).toContain("Delta");
  });

  it("extracts Python class and function declarations", () => {
    const root = join(tempDir, "py-repo");
    mkdirSync(root);
    writeFileSync(
      join(root, "x.py"),
      ["class Cat:", "    pass", "", "def feed(c):", "    pass"].join("\n"),
    );
    const result = buildWithGrep(root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.graph.nodes.map((n) => n.name);
    expect(names).toContain("Cat");
    expect(names).toContain("feed");
  });

  it("extracts import edges (TS/Py)", () => {
    const root = join(tempDir, "imp-repo");
    mkdirSync(root);
    writeFileSync(
      join(root, "main.ts"),
      ['import { foo } from "./helper";', "export const x = foo;"].join("\n"),
    );
    writeFileSync(
      join(root, "main.py"),
      ["from helper import foo", "x = foo()"].join("\n"),
    );
    const result = buildWithGrep(root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const importEdges = result.graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges.length).toBeGreaterThanOrEqual(2);
    expect(importEdges.find((e) => e.to === "./helper")).toBeDefined();
    expect(importEdges.find((e) => e.to === "helper")).toBeDefined();
  });

  it("skips node_modules and .git", () => {
    const root = join(tempDir, "skip-repo");
    mkdirSync(root);
    mkdirSync(join(root, "node_modules"));
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "node_modules", "ignored.ts"), "function nope() {}");
    writeFileSync(join(root, ".git", "alsoignored.ts"), "function alsonope() {}");
    writeFileSync(join(root, "kept.ts"), "function kept() {}");
    const result = buildWithGrep(root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.graph.nodes.map((n) => n.name);
    expect(names).toContain("kept");
    expect(names).not.toContain("nope");
    expect(names).not.toContain("alsonope");
  });

  it("returns honest failure on missing rootDir", () => {
    const result = buildWithGrep(join(tempDir, "does-not-exist"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("does not exist");
  });
});

describe("code-graph persistence", () => {
  it("saveCodeGraph + loadCodeGraph round-trip via WOTANN_HOME", async () => {
    const root = join(tempDir, "persist-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "export function only() {}");
    const built = buildWithGrep(root);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const path = await saveCodeGraph(built.graph);
    expect(path).toContain("code-graph.json");
    const loaded: CodeGraph | null = loadCodeGraph();
    expect(loaded).not.toBeNull();
    expect(loaded?.stats.builder).toBe("grep");
    expect(loaded?.nodes.find((n) => n.name === "only")).toBeDefined();
  });

  it("loadCodeGraph returns null when file missing", () => {
    const out = loadCodeGraph(join(tempDir, "no-such-file.json"));
    expect(out).toBeNull();
  });

  it("saveCodeGraphSqlite + loadCodeGraphSqlite round-trip nodes and edges", () => {
    const graph: CodeGraph = {
      nodes: [
        { id: "a.ts", name: "a.ts", kind: "module", path: "a.ts", line: 0 },
        { id: "b.ts", name: "b.ts", kind: "module", path: "b.ts", line: 0 },
      ],
      edges: [{ from: "a.ts", to: "b.ts", kind: "imports" }],
      stats: { files: 2, nodes: 2, edges: 1, builtAt: "now", builder: "grep" },
    };
    const path = saveCodeGraphSqlite(graph, join(tempDir, "codegraph.sqlite"));
    const loaded = loadCodeGraphSqlite(path);
    expect(loaded?.nodes).toHaveLength(2);
    expect(loaded?.edges).toEqual(graph.edges);
  });
});

describe("code-graph query helpers", () => {
  it("returns callers, callees, impact, and explore results", () => {
    const graph: CodeGraph = {
      nodes: [
        { id: "a.ts", name: "a.ts", kind: "module", path: "a.ts", line: 0 },
        { id: "b.ts", name: "b.ts", kind: "module", path: "b.ts", line: 0 },
        { id: "c.ts", name: "c.ts", kind: "module", path: "c.ts", line: 0 },
      ],
      edges: [
        { from: "a.ts", to: "b.ts", kind: "imports" },
        { from: "c.ts", to: "a.ts", kind: "imports" },
      ],
      stats: { files: 3, nodes: 3, edges: 2, builtAt: "now", builder: "grep" },
    };
    expect(codegraphCallers(graph, "b.ts").map((r) => r.node.id)).toEqual(["a.ts"]);
    expect(codegraphCallees(graph, "a.ts").map((r) => r.node.id)).toEqual(["b.ts"]);
    expect(codegraphImpact(graph, "b.ts").map((r) => r.node.id)).toEqual(["a.ts", "c.ts"]);
    expect(codegraphExplore(graph, "a").map((r) => r.node.id)).toEqual(["a.ts"]);
  });
});

describe("code-graph buildWithTreeSitter (honest stub)", () => {
  it("returns ok:false with hint when null parser explicitly supplied", async () => {
    const result = await buildWithTreeSitter("/tmp/anything", null);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("not supplied");
    expect(result.hint).toContain("buildWithGrep");
  });
});
