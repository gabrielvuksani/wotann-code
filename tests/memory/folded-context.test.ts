import { describe, it, expect } from "vitest";
import {
  extractSignatures,
  foldFile,
  renderFoldedFile,
  foldFiles,
} from "../../src/memory/folded-context.js";

describe("extractSignatures — TypeScript", () => {
  it("captures function, class, interface, type aliases", () => {
    const source = [
      "import { foo } from 'bar';",
      "",
      "export function add(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
      "export class Counter {",
      "  count = 0;",
      "  increment() { this.count++; }",
      "}",
      "",
      "export interface Point {",
      "  x: number;",
      "  y: number;",
      "}",
      "",
      "export type Vec = readonly number[];",
      "",
      "export const named = async (): Promise<void> => {",
      "  return;",
      "};",
    ].join("\n");
    const sigs = extractSignatures(source, ".ts");
    expect(sigs.length).toBeGreaterThanOrEqual(5);
    const joined = sigs.join("\n");
    expect(joined).toContain("function add");
    expect(joined).toContain("class Counter");
    expect(joined).toContain("interface Point");
    expect(joined).toContain("type Vec");
    expect(joined).toContain("named");
  });

  it("does NOT capture function bodies, only signatures", () => {
    const source = [
      "export function add(a: number, b: number): number {",
      "  const result = a + b;",
      "  return result;",
      "}",
    ].join("\n");
    const sigs = extractSignatures(source, ".ts");
    // First line matches the pattern; body lines don't.
    expect(sigs.length).toBe(1);
    expect(sigs[0]).toContain("function add");
    expect(sigs[0]).not.toContain("const result");
  });
});

describe("extractSignatures — Swift", () => {
  it("captures func, class, struct, protocol, actor", () => {
    const source = [
      "import SwiftUI",
      "",
      "public func greet(name: String) -> String {",
      '  return "Hello, \\(name)"',
      "}",
      "",
      "final class ViewModel: ObservableObject {",
      "  @Published var count = 0",
      "}",
      "",
      "struct Point {",
      "  let x: Double",
      "  let y: Double",
      "}",
      "",
      "protocol Identifiable { var id: String { get } }",
      "",
      "actor Counter { var value = 0 }",
    ].join("\n");
    const sigs = extractSignatures(source, ".swift");
    expect(sigs.length).toBeGreaterThanOrEqual(5);
    const joined = sigs.join("\n");
    expect(joined).toContain("func greet");
    expect(joined).toContain("class ViewModel");
    expect(joined).toContain("struct Point");
    expect(joined).toContain("protocol Identifiable");
    expect(joined).toContain("actor Counter");
  });
});

describe("extractSignatures — Rust", () => {
  it("captures fn, struct, enum, trait, impl", () => {
    const source = [
      "use std::collections::HashMap;",
      "",
      "pub fn add(a: i32, b: i32) -> i32 { a + b }",
      "",
      "pub struct Point { x: f64, y: f64 }",
      "",
      "pub enum Color { Red, Green, Blue }",
      "",
      "pub trait Identifiable {",
      "  fn id(&self) -> String;",
      "}",
      "",
      "impl Point {",
      "  pub fn new() -> Self { Self { x: 0.0, y: 0.0 } }",
      "}",
    ].join("\n");
    const sigs = extractSignatures(source, ".rs");
    expect(sigs.length).toBeGreaterThanOrEqual(5);
    const joined = sigs.join("\n");
    expect(joined).toContain("pub fn add");
    expect(joined).toContain("struct Point");
    expect(joined).toContain("enum Color");
    expect(joined).toContain("trait Identifiable");
    expect(joined).toContain("impl Point");
  });
});

describe("extractSignatures — Python", () => {
  it("captures def and class", () => {
    const source = [
      "import os",
      "",
      "def greet(name):",
      '    return f"Hello, {name}"',
      "",
      "class Counter:",
      "    def __init__(self):",
      "        self.count = 0",
      "",
      "async def fetch_data(url):",
      "    pass",
    ].join("\n");
    const sigs = extractSignatures(source, ".py");
    expect(sigs.length).toBeGreaterThanOrEqual(3);
    const joined = sigs.join("\n");
    expect(joined).toContain("def greet");
    expect(joined).toContain("class Counter");
    expect(joined).toContain("def fetch_data");
  });
});

describe("foldFile", () => {
  it("respects maxCharsPerFile budget", () => {
    const source = Array.from({ length: 50 }, (_, i) => `function f${i}() {}`).join("\n");
    const result = foldFile("test.ts", source, { maxCharsPerFile: 200 });
    expect(result.signatures.length).toBeLessThan(50);
    expect(result.truncated).toBe(true);
    expect(result.chars).toBeLessThanOrEqual(200);
  });

  it("returns empty for unknown extension (degrades to no-op)", () => {
    const result = foldFile("test.xyz", "function f() {}", {});
    expect(result.signatures.length).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it("emits line numbers in signatures", () => {
    const source = ["", "", "function third() {}"].join("\n");
    const result = foldFile("test.ts", source);
    // The function is on line 3, with 4-char-padded line prefix.
    expect(result.signatures[0]).toContain("3:");
    expect(result.signatures[0]).toContain("third");
  });
});

describe("renderFoldedFile", () => {
  it("emits a system-reminder block", () => {
    const result = foldFile("src/foo.ts", "function bar() {}");
    const rendered = renderFoldedFile(result);
    expect(rendered).toContain("<system-reminder>");
    expect(rendered).toContain("</system-reminder>");
    expect(rendered).toContain("src/foo.ts");
    expect(rendered).toContain("bar");
  });

  it("flags truncation in the rendered output", () => {
    const source = Array.from({ length: 50 }, (_, i) => `function f${i}() {}`).join("\n");
    const result = foldFile("test.ts", source, { maxCharsPerFile: 200 });
    const rendered = renderFoldedFile(result);
    expect(rendered).toContain("[truncated by char budget");
  });

  it("returns empty string for files with no signatures", () => {
    const result = foldFile("test.ts", "// just a comment\n");
    const rendered = renderFoldedFile(result);
    expect(rendered).toBe("");
  });
});

describe("foldFiles (multi-file)", () => {
  it("respects maxTotalChars across files", () => {
    const files = Array.from({ length: 20 }, (_, i) => ({
      path: `file${i}.ts`,
      source: `function f${i}() {}\nfunction g${i}() {}`,
    }));
    const out = foldFiles(files, { maxCharsPerFile: 1000, maxTotalChars: 500 });
    expect(out.results.length).toBeLessThan(20);
    expect(out.skippedCount).toBeGreaterThan(0);
    expect(out.rendered.length).toBeLessThanOrEqual(550); // small overhead
  });

  it("concatenates renders with newlines", () => {
    const out = foldFiles(
      [
        { path: "a.ts", source: "function a() {}" },
        { path: "b.ts", source: "function b() {}" },
      ],
      {},
    );
    expect(out.rendered).toContain("a.ts");
    expect(out.rendered).toContain("b.ts");
    expect(out.results.length).toBe(2);
  });

  it("skips files with no signatures (no empty system-reminder blocks)", () => {
    const out = foldFiles(
      [
        { path: "comment.ts", source: "// just a comment\n" },
        { path: "real.ts", source: "function real() {}" },
      ],
      {},
    );
    // Only one block — for the real file.
    expect(out.results.length).toBe(1);
    expect(out.results[0]?.path).toBe("real.ts");
  });
});
