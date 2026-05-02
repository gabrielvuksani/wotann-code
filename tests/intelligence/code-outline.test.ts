import { describe, it, expect } from "vitest";

import { outlineCode, renderOutline } from "../../src/intelligence/code-outline.js";

describe("code-outline", () => {
  it("extracts TS functions and exports", () => {
    const src = [
      "export function foo() { return 1; }",
      "function bar(x: number) { return x; }",
      "export const baz = 2;",
    ].join("\n");
    const o = outlineCode(src, "ts");
    const fnNames = o.functions.map((f) => f.name);
    expect(fnNames).toContain("foo");
    expect(fnNames).toContain("bar");
    const expNames = o.exports.map((e) => e.name);
    expect(expNames).toContain("foo");
    expect(expNames).toContain("baz");
  });

  it("extracts TS classes and an abstract class", () => {
    const src = ["export class A {}", "abstract class B {}"].join("\n");
    const o = outlineCode(src, "ts");
    const names = o.classes.map((c) => c.name);
    expect(names).toContain("A");
    expect(names).toContain("B");
  });

  it("extracts Python def and class declarations", () => {
    const src = ["def hello(x):", "    return x", "class World:", "    pass"].join("\n");
    const o = outlineCode(src, "py");
    expect(o.functions.map((f) => f.name)).toContain("hello");
    expect(o.classes.map((c) => c.name)).toContain("World");
  });

  it("extracts Go funcs and types", () => {
    const src = ['package main', '', 'func Greet() string { return "hi" }', "type User struct {", "    Name string", "}"].join(
      "\n",
    );
    const o = outlineCode(src, "go");
    expect(o.functions.map((f) => f.name)).toContain("Greet");
    expect(o.classes.map((c) => c.name)).toContain("User");
    // Greet starts with capital — exported in Go.
    expect(o.exports.map((e) => e.name)).toContain("Greet");
  });

  it("reports treeSitterUsed=false (honest stub)", () => {
    const o = outlineCode("function f() {}", "ts");
    expect(o.treeSitterUsed).toBe(false);
  });

  it("returns 1-indexed line numbers", () => {
    const src = ["// header", "// header2", "function third() {}"].join("\n");
    const o = outlineCode(src, "ts");
    const fn = o.functions.find((f) => f.name === "third");
    expect(fn?.line).toBe(3);
  });

  it("renders a deterministic textual outline", () => {
    const src = "export function only() {}";
    const txt = renderOutline(outlineCode(src, "ts"));
    expect(txt).toContain("Outline (ts):");
    expect(txt).toContain("fn only");
    expect(txt).toContain("export only");
  });

  it("handles empty source without throwing", () => {
    const o = outlineCode("", "js");
    expect(o.functions.length).toBe(0);
    expect(o.classes.length).toBe(0);
    expect(o.exports.length).toBe(0);
  });
});
