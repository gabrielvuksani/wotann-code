import { describe, it, expect } from "vitest";
import {
  compressShellOutput,
  withExtraRules,
  getBuiltInRules,
} from "../../src/tools/rtk-compressor.js";

describe("rtk-compressor — passthrough behavior", () => {
  it("passes through small generic output unchanged", () => {
    const result = compressShellOutput("echo hi", "hi\n");
    expect(result.compressed).toBe("hi\n");
    expect(result.ruleApplied).toBe("passthrough");
    expect(result.truncated).toBe(false);
    expect(result.ratio).toBe(1);
  });

  it("applies generic head+tail when output is large and no rule matches", () => {
    // Need >50KB to trip the threshold. 600 lines of ~100 bytes each ≈ 60KB.
    const lines = Array.from({ length: 600 }, (_, i) =>
      `line ${i}: ${"x".repeat(90)}`,
    );
    const big = lines.join("\n");
    const result = compressShellOutput("some-unknown-cmd", big);
    expect(result.ruleApplied).toBe("generic-head-tail");
    expect(result.truncated).toBe(true);
    expect(result.compressed).toContain("line 0");
    expect(result.compressed).toContain("line 599");
    expect(result.compressed).toContain("lines elided");
    expect(result.compressedBytes).toBeLessThan(result.originalBytes);
  });
});

describe("rtk-compressor — git status rule", () => {
  it("compresses git status output", () => {
    const lines = [
      "On branch main",
      "Your branch is up to date with 'origin/main'.",
      "",
      "Changes not staged for commit:",
      ...Array.from({ length: 150 }, (_, i) => ` M src/file${i}.ts`),
    ];
    const output = lines.join("\n");
    const result = compressShellOutput("git status", output);
    expect(result.ruleApplied).toBe("git-status");
    expect(result.truncated).toBe(true);
    expect(result.compressed).toContain("more changed files");
  });

  it("does not over-compress when only a few files are changed", () => {
    const output = "On branch main\n M src/a.ts\n M src/b.ts\n?? src/c.ts\n";
    const result = compressShellOutput("git status", output);
    expect(result.compressed).toContain("a.ts");
    expect(result.compressed).toContain("b.ts");
    expect(result.compressed).toContain("c.ts");
  });
});

describe("rtk-compressor — git log rule", () => {
  it("caps git log to 50 entries", () => {
    const entries = Array.from({ length: 100 }, (_, i) => `abc${i} fix(${i}): commit ${i}`);
    const result = compressShellOutput("git log --oneline", entries.join("\n"));
    expect(result.ruleApplied).toBe("git-log");
    expect(result.truncated).toBe(true);
    expect(result.compressed).toContain("more commits");
  });

  it("skips git log -p (which has its own structure)", () => {
    const fakePatchOutput =
      "commit abc\nAuthor: x\n\n    msg\n\ndiff --git a/x b/x\n+++\n" +
      "+ added\n".repeat(50);
    const result = compressShellOutput("git log -p", fakePatchOutput);
    // Should NOT match git-log rule (skipped by -p)
    expect(result.ruleApplied).not.toBe("git-log");
  });
});

describe("rtk-compressor — test runner rule", () => {
  it("keeps failure context, drops passing tests", () => {
    const lines = [
      "RUN v4.1.5",
      ...Array.from({ length: 50 }, (_, i) => ` ✓ test passing ${i}`),
      " ✘ FAIL src/foo.test.ts > assertion",
      "AssertionError: expected 1 to be 2",
      "  at line 42",
      "",
      "Test Files 1 failed | 1 passed (2)",
      "Tests 1 failed | 50 passed (51)",
    ];
    const result = compressShellOutput("npx vitest run", lines.join("\n"));
    expect(result.ruleApplied).toBe("test-runner");
    expect(result.truncated).toBe(true);
    expect(result.compressed).toContain("AssertionError");
    expect(result.compressed).toContain("1 failed");
  });
});

describe("rtk-compressor — extra rules", () => {
  it("custom rule takes precedence over built-ins", () => {
    const compressor = withExtraRules([
      {
        name: "custom-foo",
        matches: (cmd) => cmd.includes("foo"),
        compress: () => "FOO_COMPRESSED",
      },
    ]);
    const result = compressor("git status foo", "long\noutput\n");
    expect(result.ruleApplied).toBe("custom-foo");
    expect(result.compressed).toBe("FOO_COMPRESSED");
  });

  it("getBuiltInRules() exposes the rule names for telemetry", () => {
    const rules = getBuiltInRules();
    expect(rules.length).toBeGreaterThanOrEqual(5);
    const names = rules.map((r) => r.name);
    expect(names).toContain("git-status");
    expect(names).toContain("git-log");
    expect(names).toContain("test-runner");
  });
});
