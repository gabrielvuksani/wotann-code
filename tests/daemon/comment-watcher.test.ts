import { describe, it, expect } from "vitest";

import { extractMarkers } from "../../src/daemon/comment-watcher.js";

describe("comment-watcher", () => {
  it("returns an empty array for a file with no markers", () => {
    const out = extractMarkers("function foo() { return 1; }\n// regular comment\n");
    expect(out).toEqual([]);
  });

  it("finds slash-style markers", () => {
    const src = [
      "function foo() {",
      "  // AI: rename this to bar",
      "  return 1;",
      "}",
    ].join("\n");
    const markers = extractMarkers(src);
    expect(markers.length).toBe(1);
    const first = markers[0];
    expect(first?.marker).toBe("slash");
    expect(first?.line).toBe(2);
    expect(first?.instruction).toBe("rename this to bar");
  });

  it("finds hash-style markers and rejects shebangs", () => {
    const src = ['#!/usr/bin/env python', '# AI: add a docstring', 'def f():', '    pass'].join(
      "\n",
    );
    const markers = extractMarkers(src);
    expect(markers.length).toBe(1);
    expect(markers[0]?.marker).toBe("hash");
    expect(markers[0]?.line).toBe(2);
    expect(markers[0]?.instruction).toBe("add a docstring");
  });

  it("finds HTML-style markers", () => {
    const src = ["<div>", "<!-- AI: convert to a flexbox layout -->", "</div>"].join("\n");
    const markers = extractMarkers(src);
    expect(markers.length).toBe(1);
    expect(markers[0]?.marker).toBe("html");
    expect(markers[0]?.instruction).toBe("convert to a flexbox layout");
  });

  it("preserves order across mixed markers", () => {
    const src = [
      "// AI: first",
      "<!-- AI: second -->",
      "# AI: third",
    ].join("\n");
    const markers = extractMarkers(src);
    expect(markers.length).toBe(3);
    expect(markers.map((m) => m.instruction)).toEqual(["first", "second", "third"]);
    expect(markers.map((m) => m.line)).toEqual([1, 2, 3]);
  });

  it("is case-insensitive for the AI: token", () => {
    const src = ["// ai: lowercase", "// Ai: title-case"].join("\n");
    const markers = extractMarkers(src);
    expect(markers.length).toBe(2);
    expect(markers[0]?.instruction).toBe("lowercase");
    expect(markers[1]?.instruction).toBe("title-case");
  });

  it("rejects bare 'ai' inside identifiers (no marker)", () => {
    const src = "const trainData = aiTrain();";
    expect(extractMarkers(src)).toEqual([]);
  });

  it("returns a frozen array", () => {
    const out = extractMarkers("// AI: x");
    expect(Object.isFrozen(out)).toBe(true);
  });
});
