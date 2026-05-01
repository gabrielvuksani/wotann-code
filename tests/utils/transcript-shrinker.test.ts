import { describe, expect, it } from "vitest";
import { shrinkTranscript, compactToolArgs } from "../../src/utils/transcript-shrinker.js";

describe("shrinkTranscript (port: generic-agent _clean_content)", () => {
  it("returns empty string for empty input", () => {
    expect(shrinkTranscript("")).toBe("");
    expect(shrinkTranscript(null as unknown as string)).toBe("");
  });

  it("preserves short code blocks (≤6 non-empty body lines)", () => {
    const text = "```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```";
    const out = shrinkTranscript(text);
    expect(out).toContain("const a = 1;");
    expect(out).toContain("const c = 3;");
    expect(out).not.toContain("(");
  });

  it("shrinks long code blocks to first 5 lines + `... (N lines)`", () => {
    const body = Array.from({ length: 12 }, (_, i) => `line${i + 1}`).join("\n");
    const text = `\`\`\`ts\n${body}\n\`\`\``;
    const out = shrinkTranscript(text);
    expect(out).toContain("line1");
    expect(out).toContain("line5");
    expect(out).not.toContain("line6");
    expect(out).toContain("... (12 lines)");
  });

  it("ignores blank body lines when counting against the 6-line cutoff", () => {
    const body = ["a", "", "b", "", "c", "", "d"].join("\n");
    const text = `\`\`\`\n${body}\n\`\`\``;
    const out = shrinkTranscript(text);
    expect(out).not.toContain("(");
    expect(out).toContain("a");
    expect(out).toContain("d");
  });

  it("strips <file_content> wrappers entirely", () => {
    const out = shrinkTranscript("before<file_content>secret data</file_content>after");
    expect(out).toBe("beforeafter");
  });

  it("strips <tool_use> and <tool_call> wrappers", () => {
    expect(shrinkTranscript("a<tool_use>x</tool_use>b")).toBe("ab");
    expect(shrinkTranscript("a<tool_call>y</tool_call>b")).toBe("ab");
  });

  it("collapses 3+ consecutive newlines to 2", () => {
    const out = shrinkTranscript("foo\n\n\n\nbar");
    expect(out).toBe("foo\n\nbar");
  });

  it("is idempotent on already-shrunk text", () => {
    const body = Array.from({ length: 10 }, (_, i) => `l${i}`).join("\n");
    const once = shrinkTranscript(`\`\`\`\n${body}\n\`\`\``);
    expect(shrinkTranscript(once)).toBe(once);
  });
});

describe("compactToolArgs (port: generic-agent _compact_tool_args)", () => {
  it("drops _index from arg list", () => {
    const out = compactToolArgs("Read", { _index: 5, file_path: "/tmp/x" });
    expect(out).not.toContain("_index");
  });

  it("keeps only basename for path-like keys", () => {
    const out = compactToolArgs("Read", { file_path: "/very/long/path/to/file.ts" });
    expect(out).toContain("file.ts");
    expect(out).not.toContain("/very/long/path");
  });

  it("returns first 60 chars of key_info for update_working_checkpoint", () => {
    const long = "A".repeat(200);
    const out = compactToolArgs("update_working_checkpoint", { key_info: long });
    expect(out.endsWith("...")).toBe(true);
    expect(out.length).toBe(63); // 60 + "..."
  });

  it("returns key_info as-is when ≤60 chars", () => {
    const out = compactToolArgs("update_working_checkpoint", { key_info: "short" });
    expect(out).toBe("short");
  });

  it("formats ask_user with bulleted candidates", () => {
    const out = compactToolArgs("ask_user", {
      question: "Pick one",
      candidates: ["A", "B", "C"],
    });
    expect(out).toContain("Pick one");
    expect(out).toContain("- A");
    expect(out).toContain("- C");
  });

  it("returns ask_user question alone when no candidates", () => {
    const out = compactToolArgs("ask_user", { question: "Yes?" });
    expect(out).toBe("Yes?");
  });

  it("falls back to JSON-stringify with 120-char truncation", () => {
    const big = { v: "x".repeat(500) };
    const out = compactToolArgs("UnknownTool", big);
    expect(out.endsWith("...")).toBe(true);
    expect(out.length).toBe(123);
  });

  it("handles backslash paths (Windows)", () => {
    const out = compactToolArgs("Read", { file_path: "C:\\Users\\me\\file.ts" });
    expect(out).toContain("file.ts");
    expect(out).not.toContain("C:");
  });
});
