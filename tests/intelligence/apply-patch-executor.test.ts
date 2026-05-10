import { describe, expect, it } from "vitest";
import {
  applyHunks,
  createMemoryFs,
  executePatch,
  previewPatch,
  resolveSafePath,
} from "../../src/intelligence/apply-patch-executor.js";
import { READ_ONLY_POLICY, TESTS_ONLY_POLICY } from "../../src/agents/file-scope-policy.js";

const ROOT = "/work";

describe("resolveSafePath", () => {
  it("rejects absolute paths", () => {
    expect(resolveSafePath(ROOT, "/etc/passwd").ok).toBe(false);
  });
  it("rejects path-traversal via ..", () => {
    expect(resolveSafePath(ROOT, "../escape.txt").ok).toBe(false);
  });
  it("accepts plain relative paths", () => {
    const r = resolveSafePath(ROOT, "src/foo.ts");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.absolute).toBe("/work/src/foo.ts");
  });
  it("rejects Windows absolute paths", () => {
    expect(resolveSafePath(ROOT, "C:\\Users\\x").ok).toBe(false);
  });
});

describe("applyHunks", () => {
  it("applies a simple replacement", () => {
    const r = applyHunks("a\nb\nc\n", [
      {
        lines: [" a", "-b", "+B", " c"],
      },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.content).toBe("a\nB\nc\n");
  });

  it("applies multiple hunks sequentially", () => {
    const r = applyHunks("a\nb\nc\nd\n", [
      { lines: [" a", "-b", "+B"] },
      { lines: [" c", "-d", "+D"] },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.content).toBe("a\nB\nc\nD\n");
  });

  it("returns error when context cannot be located", () => {
    const r = applyHunks("a\nb\n", [{ lines: [" x", "-y", "+Z"] }]);
    expect(r.ok).toBe(false);
  });

  it("supports add-only hunk (no remove lines)", () => {
    const r = applyHunks("a\nc\n", [{ lines: [" a", "+B", " c"] }]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.content).toBe("a\nB\nc\n");
  });
});

describe("executePatch — Add operations", () => {
  it("creates a new file in dry-run without writing", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: src/new.ts
+const x = 1;
+const y = 2;
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: true,
      fs,
    });
    expect(r.status).toBe("ok");
    if (r.status === "ok") {
      expect(r.dryRun).toBe(true);
      expect(r.operations[0]?.status).toBe("applied");
      expect(r.operations[0]?.reason).toBe("would-add");
    }
    expect(Object.keys(fs.snapshot())).toHaveLength(0);
  });

  it("writes the new file when dryRun:false", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: src/new.ts
+const x = 1;
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    expect(r.status).toBe("ok");
    expect(fs.snapshot()["/work/src/new.ts"]).toBe("const x = 1;");
  });

  it("refuses to overwrite an existing file via Add", async () => {
    const fs = createMemoryFs({ "/work/src/exists.ts": "old" });
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: src/exists.ts
+new content
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    if (r.status === "ok") {
      expect(r.operations[0]?.status).toBe("failed");
      expect(r.operations[0]?.reason).toMatch(/already exists/);
    }
  });
});

describe("executePatch — Update operations", () => {
  it("applies hunks to an existing file", async () => {
    const fs = createMemoryFs({ "/work/src/main.ts": "a\nb\nc\n" });
    const r = await executePatch({
      source: `*** Begin Patch
*** Update File: src/main.ts
@@
 a
-b
+B
 c
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    if (r.status === "ok") {
      expect(r.operations[0]?.status).toBe("applied");
    }
    expect(fs.snapshot()["/work/src/main.ts"]).toBe("a\nB\nc\n");
  });

  it("supports rename via Move to:", async () => {
    const fs = createMemoryFs({ "/work/old.ts": "x\n" });
    const r = await executePatch({
      source: `*** Begin Patch
*** Update File: old.ts
*** Move to: new.ts
@@
-x
+X
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    expect(r.status).toBe("ok");
    expect(fs.snapshot()["/work/old.ts"]).toBeUndefined();
    expect(fs.snapshot()["/work/new.ts"]).toBe("X\n");
  });

  it("returns failed when update source missing", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Update File: missing.ts
@@
-x
+y
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    if (r.status === "ok") {
      expect(r.operations[0]?.status).toBe("failed");
      expect(r.operations[0]?.reason).toMatch(/not found/);
    }
  });
});

describe("executePatch — Delete operations", () => {
  it("removes an existing file", async () => {
    const fs = createMemoryFs({ "/work/old.ts": "x" });
    const r = await executePatch({
      source: `*** Begin Patch
*** Delete File: old.ts
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    expect(r.status).toBe("ok");
    expect(fs.snapshot()["/work/old.ts"]).toBeUndefined();
  });

  it("skips delete when target does not exist", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Delete File: never-existed.ts
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    if (r.status === "ok") {
      expect(r.operations[0]?.status).toBe("skipped");
    }
  });
});

describe("executePatch — policy gate", () => {
  it("rejects the whole patch when any path violates policy", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: src/main.ts
+x
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      scopePolicy: TESTS_ONLY_POLICY,
      fs,
    });
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason).toMatch(/policy/);
  });

  it("rejects everything under READ_ONLY_POLICY", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: tests/x.ts
+x
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      scopePolicy: READ_ONLY_POLICY,
      fs,
    });
    expect(r.status).toBe("rejected");
  });

  it("permits patches that match the policy", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: tests/foo.test.ts
+test
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      scopePolicy: TESTS_ONLY_POLICY,
      fs,
    });
    expect(r.status).toBe("ok");
  });
});

describe("executePatch — path safety", () => {
  it("rejects path-traversal attempts in operations", async () => {
    const fs = createMemoryFs();
    const r = await executePatch({
      source: `*** Begin Patch
*** Add File: ../escape.txt
+evil
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      fs,
    });
    if (r.status === "ok") {
      expect(r.operations[0]?.status).toBe("failed");
      expect(r.operations[0]?.reason).toMatch(/escapes workspace/);
    }
  });
});

describe("executePatch — audit log", () => {
  it("appends one JSONL entry per operation", async () => {
    const fs = createMemoryFs();
    await executePatch({
      source: `*** Begin Patch
*** Add File: a.ts
+a
*** Add File: b.ts
+b
*** End Patch`,
      workspaceRoot: ROOT,
      dryRun: false,
      auditLogPath: "/work/.wotann/audit.jsonl",
      fs,
    });
    const log = fs.snapshot()["/work/.wotann/audit.jsonl"] ?? "";
    const lines = log.trim().split("\n");
    expect(lines).toHaveLength(2);
    const entry = JSON.parse(lines[0]!);
    expect(entry.kind).toBe("add");
    expect(entry.status).toBe("applied");
  });
});

describe("previewPatch", () => {
  it("is equivalent to dryRun:true", async () => {
    const r = await previewPatch(
      `*** Begin Patch
*** Add File: x.ts
+y
*** End Patch`,
      ROOT,
    );
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.dryRun).toBe(true);
    // (not using injected fs here so the default would touch disk;
    // confirming the API shape only)
  });
});

describe("executePatch — parser failure surfaces cleanly", () => {
  it("rejects malformed source with parse error", async () => {
    const r = await executePatch({
      source: "not a patch",
      workspaceRoot: ROOT,
      dryRun: true,
    });
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason).toMatch(/parse:/);
  });
});
