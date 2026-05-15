/**
 * Tests for TTSR scope parsing and matching.
 *
 * Mirrors the contract of oh-my-pi's splitScopeTokens + TtsrManager
 * scope matching - in particular the comma-in-glob case
 * (`tool:write(*.{ts,tsx})`) must tokenize as ONE scope token, not
 * three.
 */
import { describe, it, expect } from "vitest";
import {
  extractFilePaths,
  isReachableScope,
  matchScope,
  parseScope,
  splitScopeTokens,
  type StreamContext,
} from "../../src/runtime-hooks/ttsr-scope.js";

describe("TTSR scope - splitScopeTokens", () => {
  it("splits a simple list", () => {
    expect(Array.from(splitScopeTokens("text, thinking, tool"))).toEqual([
      "text",
      "thinking",
      "tool",
    ]);
  });

  it("preserves commas inside { } braces (the comma-in-glob case)", () => {
    expect(
      Array.from(splitScopeTokens("tool:write(*.{ts,tsx}), text")),
    ).toEqual(["tool:write(*.{ts,tsx})", "text"]);
  });

  it("preserves commas inside [ ] character classes", () => {
    expect(Array.from(splitScopeTokens("tool:edit(*.[ch,h]), thinking"))).toEqual([
      "tool:edit(*.[ch,h])",
      "thinking",
    ]);
  });

  it("preserves commas inside ( ) parens", () => {
    expect(
      Array.from(splitScopeTokens("tool:write(a,b,c), text")),
    ).toEqual(["tool:write(a,b,c)", "text"]);
  });

  it("preserves commas inside double-quoted strings", () => {
    expect(Array.from(splitScopeTokens('text, "a,b,c"'))).toEqual([
      "text",
      '"a,b,c"',
    ]);
  });

  it("trims whitespace and drops empty tokens", () => {
    expect(Array.from(splitScopeTokens("  text  ,  ,  thinking  "))).toEqual([
      "text",
      "thinking",
    ]);
  });
});

describe("TTSR scope - parseScope", () => {
  it("returns unreachable on empty or whitespace", () => {
    expect(parseScope("").reachable).toBe(false);
    expect(parseScope("   ").reachable).toBe(false);
    expect(parseScope(null).reachable).toBe(false);
    expect(parseScope(undefined).reachable).toBe(false);
  });

  it("parses 'any' as the wildcard token", () => {
    const p = parseScope("any");
    expect(p.reachable).toBe(true);
    expect(p.tokens.length).toBe(1);
    expect(p.tokens[0]?.kind).toBe("any");
  });

  it("parses 'text' and 'thinking' as their own kinds", () => {
    expect(parseScope("text").tokens[0]?.kind).toBe("text");
    expect(parseScope("thinking").tokens[0]?.kind).toBe("thinking");
  });

  it("parses bare 'tool' as tool without name/glob", () => {
    const t = parseScope("tool").tokens[0];
    expect(t?.kind).toBe("tool");
    expect(t?.toolName).toBeUndefined();
    expect(t?.glob).toBeUndefined();
  });

  it("parses 'tool:edit' as the named tool", () => {
    const t = parseScope("tool:edit").tokens[0];
    expect(t?.kind).toBe("tool");
    expect(t?.toolName).toBe("edit");
    expect(t?.glob).toBeUndefined();
  });

  it("parses 'tool:edit(*.ts)' with glob", () => {
    const t = parseScope("tool:edit(*.ts)").tokens[0];
    expect(t?.kind).toBe("tool");
    expect(t?.toolName).toBe("edit");
    expect(t?.glob).toBe("*.ts");
  });

  it("parses 'tool:write(*.{ts,tsx})' as a single token with brace glob", () => {
    const parsed = parseScope("tool:write(*.{ts,tsx})");
    expect(parsed.tokens.length).toBe(1);
    expect(parsed.tokens[0]?.glob).toBe("*.{ts,tsx}");
  });

  it("parses a multi-token scope: 'text, tool:write(*.{ts,tsx})'", () => {
    const parsed = parseScope("text, tool:write(*.{ts,tsx})");
    expect(parsed.tokens.length).toBe(2);
    expect(parsed.tokens[0]?.kind).toBe("text");
    expect(parsed.tokens[1]?.kind).toBe("tool");
    expect(parsed.tokens[1]?.toolName).toBe("write");
    expect(parsed.tokens[1]?.glob).toBe("*.{ts,tsx}");
  });

  it("silently drops invalid tokens", () => {
    const parsed = parseScope("text, !!garbage??");
    expect(parsed.tokens.length).toBe(1);
    expect(parsed.tokens[0]?.kind).toBe("text");
  });

  it("normalizes tool names to lower-case", () => {
    const t = parseScope("tool:EDIT(*.ts)").tokens[0];
    expect(t?.toolName).toBe("edit");
  });
});

describe("TTSR scope - matchScope basics", () => {
  const ctxText: StreamContext = { kind: "text" };
  const ctxThink: StreamContext = { kind: "thinking" };
  const ctxToolEditTs: StreamContext = {
    kind: "tool",
    toolName: "edit",
    toolInput: { path: "src/foo.ts" },
  };
  const ctxToolWriteMd: StreamContext = {
    kind: "tool",
    toolName: "write",
    toolInput: { path: "README.md" },
  };

  it("unreachable scope never matches", () => {
    expect(matchScope("", ctxText)).toBe(false);
  });

  it("'any' matches every kind", () => {
    expect(matchScope("any", ctxText)).toBe(true);
    expect(matchScope("any", ctxThink)).toBe(true);
    expect(matchScope("any", ctxToolEditTs)).toBe(true);
  });

  it("'text' matches text but not thinking", () => {
    expect(matchScope("text", ctxText)).toBe(true);
    expect(matchScope("text", ctxThink)).toBe(false);
    expect(matchScope("text", ctxToolEditTs)).toBe(false);
  });

  it("'thinking' matches thinking but not text", () => {
    expect(matchScope("thinking", ctxThink)).toBe(true);
    expect(matchScope("thinking", ctxText)).toBe(false);
  });

  it("bare 'tool' matches any tool but not text/thinking", () => {
    expect(matchScope("tool", ctxToolEditTs)).toBe(true);
    expect(matchScope("tool", ctxToolWriteMd)).toBe(true);
    expect(matchScope("tool", ctxText)).toBe(false);
    expect(matchScope("tool", ctxThink)).toBe(false);
  });

  it("'tool:edit' matches edit but not write", () => {
    expect(matchScope("tool:edit", ctxToolEditTs)).toBe(true);
    expect(matchScope("tool:edit", ctxToolWriteMd)).toBe(false);
  });

  it("'tool:edit(*.ts)' matches edit on .ts but not write on .md", () => {
    expect(matchScope("tool:edit(*.ts)", ctxToolEditTs)).toBe(true);
    expect(matchScope("tool:edit(*.ts)", ctxToolWriteMd)).toBe(false);
  });

  it("multi-token scope unions matches", () => {
    expect(matchScope("text, thinking", ctxText)).toBe(true);
    expect(matchScope("text, thinking", ctxThink)).toBe(true);
    expect(matchScope("text, thinking", ctxToolEditTs)).toBe(false);
  });
});

describe("TTSR scope - glob matching", () => {
  it("matches *.{ts,tsx} against both extensions", () => {
    const ctxTs: StreamContext = {
      kind: "tool",
      toolName: "write",
      toolInput: { path: "src/a.ts" },
    };
    const ctxTsx: StreamContext = {
      kind: "tool",
      toolName: "write",
      toolInput: { path: "src/a.tsx" },
    };
    const ctxJs: StreamContext = {
      kind: "tool",
      toolName: "write",
      toolInput: { path: "src/a.js" },
    };
    expect(matchScope("tool:write(*.{ts,tsx})", ctxTs)).toBe(true);
    expect(matchScope("tool:write(*.{ts,tsx})", ctxTsx)).toBe(true);
    expect(matchScope("tool:write(*.{ts,tsx})", ctxJs)).toBe(false);
  });

  it("matches ** across path segments", () => {
    const ctx: StreamContext = {
      kind: "tool",
      toolName: "edit",
      toolInput: { path: "src/deep/nested/foo.ts" },
    };
    expect(matchScope("tool:edit(**/*.ts)", ctx)).toBe(true);
    expect(matchScope("tool:edit(**/*.md)", ctx)).toBe(false);
  });

  it("matches against a bare basename via the basename fallback", () => {
    const ctx: StreamContext = {
      kind: "tool",
      toolName: "edit",
      toolInput: { path: "src/foo.ts" },
    };
    expect(matchScope("tool:edit(foo.ts)", ctx)).toBe(true);
  });

  it("does not match when paths array is empty", () => {
    const ctx: StreamContext = { kind: "tool", toolName: "edit" };
    expect(matchScope("tool:edit(*.ts)", ctx)).toBe(false);
  });

  it("normalizes backslashes to forward slashes", () => {
    const ctx: StreamContext = {
      kind: "tool",
      toolName: "edit",
      toolInput: { path: "src\\foo.ts" },
    };
    expect(matchScope("tool:edit(*.ts)", ctx)).toBe(true);
  });
});

describe("TTSR scope - extractFilePaths shapes", () => {
  it("reads { path }", () => {
    expect(
      extractFilePaths({
        kind: "tool",
        toolName: "edit",
        toolInput: { path: "a.ts" },
      }),
    ).toEqual(["a.ts"]);
  });

  it("reads { file_path }", () => {
    expect(
      extractFilePaths({
        kind: "tool",
        toolName: "edit",
        toolInput: { file_path: "a.ts" },
      }),
    ).toEqual(["a.ts"]);
  });

  it("reads { paths: [...] }", () => {
    expect(
      extractFilePaths({
        kind: "tool",
        toolName: "edit",
        toolInput: { paths: ["a.ts", "b.ts"] },
      }),
    ).toEqual(["a.ts", "b.ts"]);
  });

  it("reads { files: [{ path }] }", () => {
    expect(
      extractFilePaths({
        kind: "tool",
        toolName: "edit",
        toolInput: { files: [{ path: "a.ts" }, "b.ts"] },
      }),
    ).toEqual(["a.ts", "b.ts"]);
  });

  it("prefers pre-extracted ctx.filePaths over toolInput", () => {
    expect(
      extractFilePaths({
        kind: "tool",
        toolName: "edit",
        toolInput: { path: "ignored.ts" },
        filePaths: ["preset.ts"],
      }),
    ).toEqual(["preset.ts"]);
  });

  it("returns empty array when no input is given", () => {
    expect(extractFilePaths({ kind: "tool", toolName: "edit" })).toEqual([]);
  });
});

describe("TTSR scope - isReachableScope", () => {
  it("returns false for empty input", () => {
    expect(isReachableScope("")).toBe(false);
    expect(isReachableScope(null)).toBe(false);
  });

  it("returns true for any single valid token", () => {
    expect(isReachableScope("text")).toBe(true);
    expect(isReachableScope("tool:edit(*.ts)")).toBe(true);
  });

  it("returns false when every token is malformed", () => {
    expect(isReachableScope("!!!, ???")).toBe(false);
  });
});
