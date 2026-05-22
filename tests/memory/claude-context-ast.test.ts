import { describe, expect, it } from "vitest";

import {
  chunkClaudeContextAst,
  indexClaudeContextAst,
  type ClaudeContextAstVectorStore,
} from "../../src/memory/claude-context-ast.js";
import type { TreeSitterNode, TreeSitterShim } from "../../src/intelligence/code-graph.js";

interface MutableNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  children: MutableNode[];
}

function n(type: string, text: string, row: number, children: MutableNode[] = []): MutableNode {
  return { type, text, startPosition: { row, column: 0 }, children };
}

function fixedShim(root: MutableNode): TreeSitterShim {
  return {
    languageName: "test",
    parse() {
      return { rootNode: root as unknown as TreeSitterNode };
    },
  };
}

describe("claude-context AST chunking", () => {
  it("chunks tree-sitter semantic boundaries", async () => {
    const source = [
      "export function alpha() {",
      "  return 1;",
      "}",
      "export class Beta {",
      "  run() { return alpha(); }",
      "}",
    ].join("\n");
    const parser = fixedShim(
      n("program", source, 0, [
        n("function_declaration", "export function alpha() {\n  return 1;\n}", 0, [
          n("identifier", "alpha", 0),
        ]),
        n("class_declaration", "export class Beta {\n  run() { return alpha(); }\n}", 3, [
          n("identifier", "Beta", 3),
          n("method_definition", "run() { return alpha(); }", 4, [
            n("property_identifier", "run", 4),
          ]),
        ]),
      ]),
    );

    const result = await chunkClaudeContextAst("src/example.ts", source, { parser });
    expect(result.stats.mode).toBe("tree-sitter");
    expect(result.diagnostics).toEqual([]);
    expect(result.chunks.map((chunk) => chunk.symbol)).toEqual(["alpha", "Beta", "run"]);
    expect(result.chunks.map((chunk) => chunk.kind)).toEqual(["function", "class", "method"]);
    expect(result.chunks[0]?.startLine).toBe(1);
    expect(result.chunks[1]?.startLine).toBe(4);
  });

  it("uses lexical fallback across Python, Go, and Rust when no parser is supplied", async () => {
    const python = await chunkClaudeContextAst("agent.py", "class Cat:\n    pass\n\ndef feed(cat):\n    return cat\n");
    const go = await chunkClaudeContextAst("main.go", "type Server struct{}\nfunc Run() {}\n");
    const rust = await chunkClaudeContextAst("lib.rs", "pub struct Store;\npub fn open() {}\n");

    expect(python.stats.mode).toBe("lexical-fallback");
    expect(python.chunks.map((chunk) => chunk.symbol)).toEqual(["Cat", "feed"]);
    expect(go.chunks.map((chunk) => chunk.symbol)).toEqual(["Server", "Run"]);
    expect(rust.chunks.map((chunk) => chunk.symbol)).toEqual(["Store", "open"]);
    expect(python.diagnostics[0]?.code).toBe("parser-missing");
  });

  it("embeds chunks and stores vectors by stable chunk id", async () => {
    const written: { id: string; vector: readonly number[] }[] = [];
    const vectorStore: ClaudeContextAstVectorStore = {
      upsert(id, vector) {
        written.push({ id, vector });
      },
    };

    const result = await indexClaudeContextAst("src/index.ts", "export function boot() {}\n", {
      embed: async (texts) => texts.map((text) => [text.length, 1]),
      vectorStore,
    });

    expect(result.stats.embedded).toBe(1);
    expect(result.stats.stored).toBe(1);
    expect(result.chunks[0]?.embedding).toEqual([26, 1]);
    expect(written).toEqual([{ id: result.chunks[0]?.id, vector: [26, 1] }]);
  });

  it("splits large semantic chunks with bounded overlap", async () => {
    const lines = Array.from({ length: 9 }, (_, index) => `line${index + 1}`);
    const result = await chunkClaudeContextAst("plain.txt", lines.join("\n"), {
      maxChunkLines: 4,
      overlapLines: 1,
      minChunkChars: 1,
    });

    expect(result.chunks).toHaveLength(3);
    expect(result.chunks.map((chunk) => [chunk.startLine, chunk.endLine])).toEqual([
      [1, 4],
      [4, 7],
      [7, 9],
    ]);
  });

  it("throws on invalid embedding output instead of storing corrupt vectors", async () => {
    await expect(
      indexClaudeContextAst("src/bad.ts", "export function bad() {}\n", {
        embed: async () => [[1, Number.NaN]],
        vectorStore: { upsert() {} },
      }),
    ).rejects.toThrow(/non-finite/);
  });
});
