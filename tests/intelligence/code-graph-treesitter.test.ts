/**
 * Tests for the tree-sitter path of code-graph.
 *
 * Tree-sitter is NOT in WOTANN's dependency set, so these tests use a
 * minimal in-test TreeSitterShim that satisfies the public interface.
 * That keeps the test suite hermetic — it exercises every branch of
 * the AST walker without requiring the native bindings.
 *
 * Real-binding integration: the dep-skip branch is covered by the
 * auto-detect test, which runs against the real dynamic-import path
 * and is `skipIf` the package resolves. Enable on a real toolchain via:
 *   npm install --save-optional tree-sitter tree-sitter-javascript tree-sitter-typescript
 *
 * Coverage (≥4 cases):
 *  1. function_declaration → function CodeNode (basic function).
 *  2. lexical_declaration + arrow_function → function CodeNode (arrow const).
 *  3. class_declaration + method_definition → class + method CodeNodes.
 *  4. Auto-detect skip behaviour when tree-sitter is not installed.
 *  5. Bad parse on one file does not abort the build (honest fallback).
 *  6. import_statement → imports edge.
 *  7. Output schema matches buildWithGrep (CodeGraph shape parity).
 *  8. Explicit `null` parser preserves QB#6 honest-stub behaviour.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildWithTreeSitter,
  buildWithGrep,
  __resetTreeSitterCacheForTests,
  type TreeSitterShim,
  type TreeSitterNode,
} from "../../src/intelligence/code-graph.js";

let tempDir: string;
let prevHome: string | undefined;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-codegraph-ts-"));
  prevHome = process.env.WOTANN_HOME;
  process.env.WOTANN_HOME = tempDir;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.WOTANN_HOME;
  else process.env.WOTANN_HOME = prevHome;
  rmSync(tempDir, { recursive: true, force: true });
});

// ── In-test mini-AST helpers ─────────────────────────────────
//
// We construct synthetic AST nodes that match the shape the walker
// expects (TreeSitterNode interface). This lets us drive the walker
// deterministically without booting the native parser.

interface MutableNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  children: MutableNode[];
}

function n(type: string, text: string, row: number, children: MutableNode[] = []): MutableNode {
  return { type, text, startPosition: { row, column: 0 }, children };
}

/** Build a TreeSitterShim that returns a precomputed root node for every parse. */
function fixedShim(rootBuilder: (source: string) => MutableNode): TreeSitterShim {
  return {
    languageName: "test-fixed",
    parse(source: string) {
      return { rootNode: rootBuilder(source) as unknown as TreeSitterNode };
    },
  };
}

/** Shim that throws on parse — used to test honest-fallback behaviour. */
function throwingShim(): TreeSitterShim {
  return {
    languageName: "test-throwing",
    parse() {
      throw new Error("synthetic parse failure");
    },
  };
}

describe("code-graph buildWithTreeSitter (in-test shim)", () => {
  it("extracts a basic function declaration", async () => {
    const root = join(tempDir, "fn-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "function alpha() {}\n");

    const shim = fixedShim(() =>
      n("program", "", 0, [
        n("function_declaration", "function alpha() {}", 0, [
          n("identifier", "alpha", 0),
        ]),
      ]),
    );
    const result = await buildWithTreeSitter(root, shim);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.graph.nodes.map((node) => node.name);
    expect(names).toContain("alpha");
    const alpha = result.graph.nodes.find((node) => node.name === "alpha");
    expect(alpha?.kind).toBe("function");
    expect(alpha?.line).toBe(1);
    expect(result.graph.stats.builder).toBe("tree-sitter");
  });

  it("extracts arrow function assigned to const", async () => {
    const root = join(tempDir, "arrow-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "const beta = () => 42;\n");

    const shim = fixedShim(() =>
      n("program", "", 0, [
        n("lexical_declaration", "const beta = () => 42;", 0, [
          n("variable_declarator", "beta = () => 42", 0, [
            n("identifier", "beta", 0),
            n("arrow_function", "() => 42", 0),
          ]),
        ]),
      ]),
    );
    const result = await buildWithTreeSitter(root, shim);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const beta = result.graph.nodes.find((node) => node.name === "beta");
    expect(beta).toBeDefined();
    expect(beta?.kind).toBe("function");
  });

  it("extracts a class with methods", async () => {
    const root = join(tempDir, "class-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "class Cat {\n  meow() {}\n}\n");

    const shim = fixedShim(() =>
      n("program", "", 0, [
        n("class_declaration", "class Cat { meow() {} }", 0, [
          n("identifier", "Cat", 0),
          n("class_body", "{ meow() {} }", 0, [
            n("method_definition", "meow() {}", 1, [
              n("property_identifier", "meow", 1),
            ]),
          ]),
        ]),
      ]),
    );
    const result = await buildWithTreeSitter(root, shim);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const cat = result.graph.nodes.find((node) => node.name === "Cat");
    const meow = result.graph.nodes.find((node) => node.name === "meow");
    expect(cat?.kind).toBe("class");
    expect(meow?.kind).toBe("function");
    expect(meow?.line).toBe(2);
  });

  it("extracts import edges", async () => {
    const root = join(tempDir, "imp-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), 'import { x } from "./helper";\n');

    const shim = fixedShim(() =>
      n("program", "", 0, [
        n("import_statement", 'import { x } from "./helper"', 0, [
          n("string", '"./helper"', 0, [n("string_fragment", "./helper", 0)]),
        ]),
      ]),
    );
    const result = await buildWithTreeSitter(root, shim);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const importEdges = result.graph.edges.filter((e) => e.kind === "imports");
    expect(importEdges.find((e) => e.to === "./helper")).toBeDefined();
  });

  it("matches buildWithGrep CodeGraph shape (schema parity)", async () => {
    const root = join(tempDir, "schema-repo");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "function only() {}\n");

    const shim = fixedShim(() =>
      n("program", "", 0, [
        n("function_declaration", "function only() {}", 0, [
          n("identifier", "only", 0),
        ]),
      ]),
    );
    const tsResult = await buildWithTreeSitter(root, shim);
    const grepResult = buildWithGrep(root);
    expect(tsResult.ok).toBe(true);
    expect(grepResult.ok).toBe(true);
    if (!tsResult.ok || !grepResult.ok) return;

    // Both graphs expose the same top-level keys.
    expect(Object.keys(tsResult.graph).sort()).toEqual(Object.keys(grepResult.graph).sort());
    expect(Object.keys(tsResult.graph.stats).sort()).toEqual(
      Object.keys(grepResult.graph.stats).sort(),
    );
    // Both emit the module node + the function node.
    expect(tsResult.graph.nodes.map((node) => node.name).sort()).toEqual(
      grepResult.graph.nodes.map((node) => node.name).sort(),
    );
    expect(tsResult.graph.stats.builder).toBe("tree-sitter");
    expect(grepResult.graph.stats.builder).toBe("grep");
  });

  it("survives a per-file parse throw (honest fallback)", async () => {
    const root = join(tempDir, "throw-repo");
    mkdirSync(root);
    writeFileSync(join(root, "bad.ts"), "function alpha() {}");
    writeFileSync(join(root, "good.ts"), "function beta() {}");

    let calls = 0;
    const shim: TreeSitterShim = {
      languageName: "test-mixed",
      parse(source: string) {
        calls++;
        // Throw on the FIRST call only; succeed on subsequent calls.
        if (calls === 1) throw new Error("simulated bad parse");
        return {
          rootNode: n("program", source, 0, [
            n("function_declaration", "function beta() {}", 0, [
              n("identifier", "beta", 0),
            ]),
          ]) as unknown as TreeSitterNode,
        };
      },
    };
    const result = await buildWithTreeSitter(root, shim);
    // Build still succeeds — the bad file is logged and skipped.
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.graph.nodes.map((node) => node.name);
    // The throwing parse contributed no symbol nodes, but the module
    // node still landed. `beta` from the working file must be present.
    expect(names).toContain("beta");
    expect(calls).toBe(2);
  });

  it("returns honest stub when explicit null parser is supplied", async () => {
    const result = await buildWithTreeSitter("/tmp/anywhere", null);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("not supplied");
  });

  it("returns honest failure on missing rootDir", async () => {
    const shim = fixedShim(() => n("program", "", 0, []));
    const result = await buildWithTreeSitter(join(tempDir, "no-such-dir"), shim);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("does not exist");
  });

  it("throwing shim does not abort the build (single-file case)", async () => {
    const root = join(tempDir, "single-throw");
    mkdirSync(root);
    writeFileSync(join(root, "a.ts"), "function whatever() {}");
    const result = await buildWithTreeSitter(root, throwingShim());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Module node is emitted before parse is attempted; symbol nodes are not.
    const symbolNodes = result.graph.nodes.filter((node) => node.kind !== "module");
    expect(symbolNodes.length).toBe(0);
    expect(result.graph.stats.files).toBe(1);
  });
});

// ── Auto-detect (dynamic import) path ─────────────────────────
//
// This block exercises the dynamic-import branch. When tree-sitter is
// not installed (the default in this repo), the build must return
// `tree-sitter-not-installed` rather than crashing. When tree-sitter
// IS installed, the build must succeed and emit nodes.

async function isTreeSitterAvailable(): Promise<boolean> {
  try {
    await import("tree-sitter");
    return true;
  } catch {
    return false;
  }
}

const treeSitterAvailable = await isTreeSitterAvailable();

describe("code-graph buildWithTreeSitter (auto-detect)", () => {
  it.skipIf(treeSitterAvailable)(
    "returns tree-sitter-not-installed when the package is missing",
    async () => {
      __resetTreeSitterCacheForTests();
      const root = join(tempDir, "auto-repo");
      mkdirSync(root);
      writeFileSync(join(root, "a.ts"), "function alpha() {}\n");
      const result = await buildWithTreeSitter(root);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBe("tree-sitter-not-installed");
      expect(result.hint).toContain("npm install --save-optional tree-sitter");
    },
  );

  it.skipIf(!treeSitterAvailable)(
    "auto-detects tree-sitter and parses TS files",
    async () => {
      __resetTreeSitterCacheForTests();
      const root = join(tempDir, "auto-real-repo");
      mkdirSync(root);
      writeFileSync(
        join(root, "a.ts"),
        ["export function alpha() {}", "export class Beta {}"].join("\n"),
      );
      const result = await buildWithTreeSitter(root);
      // Either succeed (tree-sitter installed AND TS grammar present)
      // or fail honestly (tree-sitter installed but TS grammar absent).
      if (!result.ok) {
        expect(result.error).toMatch(/tree-sitter|no parseable/);
        return;
      }
      expect(result.graph.stats.builder).toBe("tree-sitter");
    },
  );
});
