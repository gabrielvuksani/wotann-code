/**
 * LSPEditorPanel.test.tsx — unit tests for the Desktop LSP editor
 * surface (LSPEditorPanel + lib/rpc/lsp).
 *
 * Following the desktop-app convention (ModelTierBadgeDesktop.test.tsx)
 * — vitest with `environment: "node"` and no JSDOM, so we exercise
 * the pure helpers and the RPC client logic directly. The component
 * tree is not rendered.
 *
 * Coverage matrix (≥10 tests):
 *   - cursorPosition: empty text, single line, multiline, clamp
 *   - identifierAt: ASCII id, edge offsets, no-id, underscore + digit
 *   - formatHover / formatCompletionStatus: every branch
 *   - lspSymbols: empty name guard, happy path, daemon ok:false,
 *     malformed reply
 *   - lspHover: missing uri, negative line/character, happy path,
 *     null reply -> null value, string reply, ok:false reply
 *   - lspCompletion: notes preserved, items honored, ok:false
 *   - lspDefinition: null daemon reply -> ok:true,value:null,
 *     missing uri reject, malformed
 *   - parseSymbol nested location, parseHoverInfo string variants,
 *     parseDefinition rejects missing uri.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the Tauri command bridge BEFORE importing the RPC client.
const { rpcCallMock } = vi.hoisted(() => ({ rpcCallMock: vi.fn() }));
vi.mock("../hooks/useTauriCommand", () => ({
  commands: {
    rpcCall: rpcCallMock,
  },
}));

import {
  __internal__ as rpcInternals,
  lspCompletion,
  lspDefinition,
  lspHover,
  lspSymbols,
} from "../lib/rpc/lsp";
import {
  __internal__ as panelInternals,
  cursorPosition,
  formatCompletionStatus,
  formatHover,
  identifierAt,
} from "../components/lsp/LSPEditorPanel";

beforeEach(() => rpcCallMock.mockReset());
afterEach(() => rpcCallMock.mockReset());

// ── Pure helpers ─────────────────────────────────────────────────

describe("cursorPosition", () => {
  it("returns 0/0 for empty text", () => {
    expect(cursorPosition("", 0)).toEqual({ line: 0, character: 0 });
  });

  it("counts characters on a single line", () => {
    expect(cursorPosition("hello", 3)).toEqual({ line: 0, character: 3 });
  });

  it("counts lines and resets character on newlines", () => {
    expect(cursorPosition("ab\ncd\nef", 5)).toEqual({ line: 1, character: 2 });
  });

  it("clamps offsets past the end to text length", () => {
    expect(cursorPosition("ab", 99)).toEqual({ line: 0, character: 2 });
  });

  it("clamps negative offsets to zero", () => {
    expect(cursorPosition("ab\ncd", -3)).toEqual({ line: 0, character: 0 });
  });
});

describe("identifierAt", () => {
  it("returns null when offset is outside the buffer", () => {
    expect(identifierAt("foo", -1)).toBeNull();
    expect(identifierAt("foo", 99)).toBeNull();
  });

  it("returns null when no identifier under cursor", () => {
    expect(identifierAt(" .. ", 1)).toBeNull();
  });

  it("extracts a plain ASCII identifier", () => {
    const out = identifierAt("foo bar", 5);
    expect(out).not.toBeNull();
    expect(out!.identifier).toBe("bar");
    expect(out!.start).toBe(4);
    expect(out!.end).toBe(7);
  });

  it("includes underscores and digits in identifier chars", () => {
    const out = identifierAt("snake_case_42", 6);
    expect(out!.identifier).toBe("snake_case_42");
  });

  it("works at the very first position", () => {
    const out = identifierAt("name", 0);
    expect(out!.identifier).toBe("name");
  });
});

describe("formatHover", () => {
  it("returns 'No hover info' when info is null", () => {
    expect(formatHover(null)).toBe("No hover info");
  });

  it("joins kind, typeText, contents in order", () => {
    expect(
      formatHover({
        kind: "variable",
        typeText: "string",
        contents: "Local variable",
      }),
    ).toBe("[variable]\nstring\nLocal variable");
  });

  it("returns '(empty hover)' when all fields blank", () => {
    expect(formatHover({ contents: "" })).toBe("(empty hover)");
  });
});

describe("formatCompletionStatus", () => {
  it("singular form for one item", () => {
    expect(
      formatCompletionStatus({
        items: [{ label: "x", kind: "value" }],
        notes: "",
      }),
    ).toBe("1 completion");
  });

  it("plural form for multiple items", () => {
    expect(
      formatCompletionStatus({
        items: [
          { label: "x", kind: "value" },
          { label: "y", kind: "value" },
        ],
        notes: "",
      }),
    ).toBe("2 completions");
  });

  it("surfaces notes when items is empty", () => {
    expect(
      formatCompletionStatus({
        items: [],
        notes: "completion not wired yet",
      }),
    ).toBe("0 completions — completion not wired yet");
  });

  it("falls back to bare '0 completions' when no notes", () => {
    expect(formatCompletionStatus({ items: [], notes: "" })).toBe(
      "0 completions",
    );
  });
});

// ── RPC: lspSymbols ─────────────────────────────────────────────

describe("lspSymbols RPC client", () => {
  it("rejects empty name without calling rpc", async () => {
    const r = await lspSymbols("");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("name required");
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("parses symbols from a flat reply", async () => {
    rpcCallMock.mockResolvedValueOnce({
      symbols: [
        { name: "foo", kind: "function", uri: "src/a.ts", line: 12, character: 4 },
        { name: "bar", kind: "class", uri: "src/b.ts", line: 0, character: 0 },
      ],
      count: 2,
    });
    const r = await lspSymbols("foo");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.length).toBe(2);
      expect(r.value[0]!.name).toBe("foo");
    }
    expect(rpcCallMock).toHaveBeenCalledWith("lsp.symbols", { name: "foo" });
  });

  it("parses symbols from a nested location shape", async () => {
    rpcCallMock.mockResolvedValueOnce({
      symbols: [
        {
          name: "baz",
          kind: "function",
          location: {
            uri: "src/c.ts",
            range: { start: { line: 7, character: 2 } },
          },
        },
      ],
    });
    const r = await lspSymbols("baz");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value[0]!.uri).toBe("src/c.ts");
      expect(r.value[0]!.line).toBe(7);
      expect(r.value[0]!.character).toBe(2);
    }
  });

  it("returns honest error when daemon reports ok:false", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "engine down" });
    const r = await lspSymbols("x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("engine down");
  });

  it("returns malformed error when symbols is not an array", async () => {
    rpcCallMock.mockResolvedValueOnce({ symbols: "not-array" });
    const r = await lspSymbols("x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("symbols not array");
  });

  it("propagates thrown errors as honest error chips", async () => {
    rpcCallMock.mockRejectedValueOnce(new Error("network down"));
    const r = await lspSymbols("x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("network down");
  });

  it("returns a frozen array of symbols (QB#1)", async () => {
    rpcCallMock.mockResolvedValueOnce({
      symbols: [{ name: "f", kind: "fn", uri: "u", line: 0, character: 0 }],
    });
    const r = await lspSymbols("f");
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.isFrozen(r.value)).toBe(true);
  });
});

// ── RPC: lspHover ───────────────────────────────────────────────

describe("lspHover RPC client", () => {
  it("rejects missing uri", async () => {
    const r = await lspHover("", 0, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("uri required");
  });

  it("rejects negative line", async () => {
    const r = await lspHover("u", -1, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("line");
  });

  it("returns parsed info for a structured reply", async () => {
    rpcCallMock.mockResolvedValueOnce({
      info: { contents: "Local variable", kind: "variable", typeText: "string" },
    });
    const r = await lspHover("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok && r.value !== null) {
      expect(r.value.contents).toBe("Local variable");
      expect(r.value.kind).toBe("variable");
    }
  });

  it("treats a null daemon reply as ok with null value (no info)", async () => {
    rpcCallMock.mockResolvedValueOnce(null);
    const r = await lspHover("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBeNull();
  });

  it("surfaces ok:false errors honestly", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "no runtime" });
    const r = await lspHover("u", 0, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("no runtime");
  });
});

// ── RPC: lspCompletion ──────────────────────────────────────────

describe("lspCompletion RPC client", () => {
  it("preserves the honest-stub notes when items is empty", async () => {
    rpcCallMock.mockResolvedValueOnce({
      items: [],
      notes: "completion not wired yet",
    });
    const r = await lspCompletion("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items).toEqual([]);
      expect(r.value.notes).toBe("completion not wired yet");
    }
  });

  it("parses items when present", async () => {
    rpcCallMock.mockResolvedValueOnce({
      items: [
        { label: "fooBar", kind: "method" },
        { label: "fooBaz", kind: "method", detail: "(x: number)" },
      ],
      notes: "",
    });
    const r = await lspCompletion("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.items.length).toBe(2);
      expect(r.value.items[1]!.detail).toBe("(x: number)");
    }
  });

  it("surfaces ok:false from daemon", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "completion off" });
    const r = await lspCompletion("u", 0, 0);
    expect(r.ok).toBe(false);
  });
});

// ── RPC: lspDefinition ──────────────────────────────────────────

describe("lspDefinition RPC client", () => {
  it("returns ok:true / value:null when daemon returns null", async () => {
    rpcCallMock.mockResolvedValueOnce(null);
    const r = await lspDefinition("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBeNull();
  });

  it("parses a definition location reply", async () => {
    rpcCallMock.mockResolvedValueOnce({
      uri: "src/x.ts",
      line: 3,
      column: 1,
    });
    const r = await lspDefinition("u", 0, 0);
    expect(r.ok).toBe(true);
    if (r.ok && r.value !== null) {
      expect(r.value.uri).toBe("src/x.ts");
      expect(r.value.line).toBe(3);
      expect(r.value.column).toBe(1);
    }
  });

  it("rejects reply missing uri", async () => {
    rpcCallMock.mockResolvedValueOnce({ line: 1, column: 1 });
    const r = await lspDefinition("u", 0, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("missing uri");
  });
});

// ── Internal validators ─────────────────────────────────────────

describe("rpc internal validators", () => {
  it("parseSymbol rejects records without name", () => {
    expect(rpcInternals.parseSymbol({ kind: "fn", uri: "u" })).toBeNull();
  });

  it("parseHoverInfo accepts a string shorthand", () => {
    const out = rpcInternals.parseHoverInfo("just-a-string");
    expect(out).not.toBeNull();
    expect(out!.contents).toBe("just-a-string");
  });

  it("parseDefinition rejects records without uri", () => {
    expect(rpcInternals.parseDefinition({ line: 1, column: 1 })).toBeNull();
  });

  it("parseCompletionItem rejects records without label", () => {
    expect(
      rpcInternals.parseCompletionItem({ kind: "value" }),
    ).toBeNull();
  });
});

// ── Panel-level visual contracts ───────────────────────────────

describe("LSPEditorPanel visual contracts", () => {
  it("EMPTY_RESULTS is frozen (QB#1)", () => {
    expect(Object.isFrozen(panelInternals.EMPTY_RESULTS)).toBe(true);
  });

  it("hover debounce constant is positive (QB sanity check)", () => {
    expect(panelInternals.HOVER_DEBOUNCE_MS).toBeGreaterThan(0);
  });

  it("isErrorChip narrows on {kind:'error'}", () => {
    expect(panelInternals.isErrorChip({ kind: "error", message: "x" })).toBe(true);
    expect(panelInternals.isErrorChip({ kind: "ok" })).toBe(false);
    expect(panelInternals.isErrorChip(null)).toBe(false);
    expect(panelInternals.isErrorChip([])).toBe(false);
  });
});
