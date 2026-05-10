import { describe, expect, it } from "vitest";
import {
  countOperations,
  extractTouchedPaths,
  isPatchSource,
  parsePatch,
} from "../../src/intelligence/apply-patch-dsl.js";

describe("parsePatch — happy paths", () => {
  it("parses a single Add File operation", () => {
    const src = `*** Begin Patch
*** Add File: src/new.ts
+line one
+line two
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.patch.operations).toHaveLength(1);
      const op = r.patch.operations[0]!;
      expect(op.kind).toBe("add");
      if (op.kind === "add") {
        expect(op.path).toBe("src/new.ts");
        expect(op.lines).toEqual(["line one", "line two"]);
      }
    }
  });

  it("parses a single Delete File operation", () => {
    const src = `*** Begin Patch
*** Delete File: src/old.ts
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.patch.operations[0]?.kind).toBe("delete");
      expect(r.patch.operations[0]?.path).toBe("src/old.ts");
    }
  });

  it("parses an Update File with a single hunk", () => {
    const src = `*** Begin Patch
*** Update File: src/main.ts
@@ function foo
 unchanged
-old
+new
 still unchanged
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const op = r.patch.operations[0]!;
      expect(op.kind).toBe("update");
      if (op.kind === "update") {
        expect(op.hunks).toHaveLength(1);
        expect(op.hunks[0]?.contextLabel).toBe("function foo");
        expect(op.hunks[0]?.lines).toEqual([" unchanged", "-old", "+new", " still unchanged"]);
      }
    }
  });

  it("parses an Update with rename via Move to:", () => {
    const src = `*** Begin Patch
*** Update File: src/old.ts
*** Move to: src/new.ts
@@
-keep me
+renamed to a new file
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const op = r.patch.operations[0]!;
      expect(op.kind).toBe("update");
      if (op.kind === "update") {
        expect(op.path).toBe("src/old.ts");
        expect(op.movedTo).toBe("src/new.ts");
      }
    }
  });

  it("parses multi-operation patch", () => {
    const src = `*** Begin Patch
*** Add File: src/a.ts
+a
*** Update File: src/b.ts
@@
-old
+new
*** Delete File: src/c.ts
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.patch.operations).toHaveLength(3);
      expect(r.patch.operations.map((o) => o.kind)).toEqual(["add", "update", "delete"]);
    }
  });

  it("parses Update with multiple hunks via @@ markers", () => {
    const src = `*** Begin Patch
*** Update File: src/main.ts
@@ first hunk
-old1
+new1
@@ second hunk
-old2
+new2
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok && r.patch.operations[0]?.kind === "update") {
      expect(r.patch.operations[0].hunks).toHaveLength(2);
      expect(r.patch.operations[0].hunks[0]?.contextLabel).toBe("first hunk");
      expect(r.patch.operations[0].hunks[1]?.contextLabel).toBe("second hunk");
    }
  });

  it("parses Update without @@ marker (implicit hunk)", () => {
    const src = `*** Begin Patch
*** Update File: src/main.ts
-old
+new
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(true);
    if (r.ok && r.patch.operations[0]?.kind === "update") {
      expect(r.patch.operations[0].hunks).toHaveLength(1);
    }
  });

  it("strips leading + from Add File body lines", () => {
    const src = `*** Begin Patch
*** Add File: src/x.ts
+const x = 1;
+const y = 2;
*** End Patch`;
    const r = parsePatch(src);
    if (r.ok && r.patch.operations[0]?.kind === "add") {
      expect(r.patch.operations[0].lines).toEqual(["const x = 1;", "const y = 2;"]);
    }
  });
});

describe("parsePatch — failure modes", () => {
  it("rejects empty input", () => {
    expect(parsePatch("").ok).toBe(false);
  });

  it("rejects non-string input", () => {
    const r = parsePatch(undefined as unknown as string);
    expect(r.ok).toBe(false);
  });

  it("rejects missing Begin Patch", () => {
    const r = parsePatch("*** Update File: x\n*** End Patch");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Begin Patch/);
  });

  it("rejects missing End Patch", () => {
    const src = `*** Begin Patch
*** Add File: x.ts
+y`;
    const r = parsePatch(src);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/End Patch/);
  });

  it("rejects @@ outside an Update block", () => {
    const src = `*** Begin Patch
@@ stray
-foo
*** End Patch`;
    const r = parsePatch(src);
    expect(r.ok).toBe(false);
  });

  it("rejects Move to: without preceding Update", () => {
    const src = `*** Begin Patch
*** Move to: x.ts
*** End Patch`;
    expect(parsePatch(src).ok).toBe(false);
  });

  it("rejects empty path", () => {
    expect(parsePatch("*** Begin Patch\n*** Add File: \n*** End Patch").ok).toBe(false);
  });
});

describe("isPatchSource", () => {
  it("returns true for valid patch shape", () => {
    expect(isPatchSource("*** Begin Patch\n*** End Patch")).toBe(true);
  });

  it("returns false for unrelated input", () => {
    expect(isPatchSource("hello world")).toBe(false);
  });

  it("returns false for non-strings", () => {
    expect(isPatchSource(42)).toBe(false);
  });
});

describe("countOperations + extractTouchedPaths", () => {
  it("counts operations by kind", () => {
    const src = `*** Begin Patch
*** Add File: a.ts
+x
*** Add File: b.ts
+y
*** Update File: c.ts
@@
-o
+n
*** Delete File: d.ts
*** End Patch`;
    const r = parsePatch(src);
    if (r.ok) {
      const c = countOperations(r.patch);
      expect(c).toEqual({ add: 2, update: 1, delete: 1, total: 4 });
    }
  });

  it("extracts unique touched paths including movedTo", () => {
    const src = `*** Begin Patch
*** Add File: a.ts
+x
*** Update File: b.ts
*** Move to: b-renamed.ts
@@
-o
+n
*** Delete File: c.ts
*** End Patch`;
    const r = parsePatch(src);
    if (r.ok) {
      const paths = extractTouchedPaths(r.patch);
      expect(new Set(paths)).toEqual(new Set(["a.ts", "b.ts", "b-renamed.ts", "c.ts"]));
    }
  });
});
