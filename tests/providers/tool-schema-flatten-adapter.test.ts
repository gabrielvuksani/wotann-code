/**
 * Tests for the tool-schema-flatten adapter — the bridge between
 * flattenTool and the existing provider serializers (toAnthropicTools
 * / toOpenAITools).
 */

import { describe, it, expect } from "vitest";
import {
  maybeFlattenToolsForModel,
  flattenToolsUnconditionally,
  shouldFlattenForTier,
} from "../../src/providers/tool-schema-flatten-adapter.js";
import { toAnthropicTools, toOpenAITools } from "../../src/providers/tool-serializer.js";
import type { ToolSchema } from "../../src/providers/types.js";

const NESTED_TOOL: ToolSchema = {
  name: "search",
  description: "Search the codebase",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "object",
        description: "the search envelope",
        properties: {
          filter: { type: "string", description: "filter expression" },
          opts: { type: "object", description: "extra options" },
        },
      },
      limit: { type: "number", description: "max results" },
    },
    required: ["query"],
  },
};

const ENUM_TOOL: ToolSchema = {
  name: "scan",
  description: "Scan a directory",
  inputSchema: {
    type: "object",
    properties: {
      mode: {
        type: "string",
        description: "scan mode",
        enum: ["recursive", "shallow"],
      },
      path: { type: "string", description: "root path" },
    },
    required: ["path"],
  },
};

describe("shouldFlattenForTier", () => {
  it("returns true for tiny + small", () => {
    expect(shouldFlattenForTier("tiny")).toBe(true);
    expect(shouldFlattenForTier("small")).toBe(true);
  });

  it("returns false for medium / large / unknown", () => {
    expect(shouldFlattenForTier("medium")).toBe(false);
    expect(shouldFlattenForTier("large")).toBe(false);
    expect(shouldFlattenForTier("unknown")).toBe(false);
  });
});

describe("maybeFlattenToolsForModel — happy path", () => {
  it("passes tools through unchanged for a large model", () => {
    const input: readonly ToolSchema[] = [NESTED_TOOL];
    const out = maybeFlattenToolsForModel(input, "claude-opus-4-7");
    // Identity preservation: the big-model happy path returns the same
    // array reference (no allocation) and preserves per-tool identity.
    expect(out).toBe(input);
    expect(out[0]).toBe(NESTED_TOOL);
  });

  it("flattens tools for a small (7B) model", () => {
    const out = maybeFlattenToolsForModel([NESTED_TOOL], "qwen2.5-coder:7b");
    expect(out).toHaveLength(1);
    const tool = out[0]!;
    const props = (tool.inputSchema["properties"] ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    // Nested query.filter is now described inline on a flat `query`
    // field with a "subkeys: filter, opts" hint.
    expect(props["query"]).toBeDefined();
    expect(String(props["query"]?.["description"] ?? "")).toMatch(/subkeys: filter, opts/);
  });

  it("preserves enum on a flattened tool", () => {
    const out = maybeFlattenToolsForModel([ENUM_TOOL], "gemma-2b");
    const tool = out[0]!;
    const props = tool.inputSchema["properties"] as Record<string, Record<string, unknown>>;
    expect(props["mode"]?.["enum"]).toEqual(["recursive", "shallow"]);
  });

  it("preserves required array on a flattened tool", () => {
    const out = maybeFlattenToolsForModel([NESTED_TOOL], "gemma-2b");
    const tool = out[0]!;
    expect(tool.inputSchema["required"]).toEqual(["query"]);
  });
});

describe("maybeFlattenToolsForModel — empty + undefined", () => {
  it("returns empty input verbatim", () => {
    const empty: readonly ToolSchema[] = [];
    expect(maybeFlattenToolsForModel(empty, "gemma-2b")).toBe(empty);
  });

  it("returns input verbatim when modelId is undefined", () => {
    const out = maybeFlattenToolsForModel([NESTED_TOOL], undefined);
    expect(out[0]).toBe(NESTED_TOOL);
  });

  it("returns input verbatim for unknown-tier model", () => {
    const out = maybeFlattenToolsForModel([NESTED_TOOL], "custom-finetune-2026");
    expect(out[0]).toBe(NESTED_TOOL);
  });
});

describe("flattenToolsUnconditionally", () => {
  it("flattens regardless of model id", () => {
    const out = flattenToolsUnconditionally([NESTED_TOOL]);
    expect(out).toHaveLength(1);
    const props = out[0]!.inputSchema["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(String(props["query"]?.["description"] ?? "")).toMatch(/subkeys: filter, opts/);
  });
});

describe("flattened schema round-trips through existing serializers", () => {
  it("toAnthropicTools accepts the flattened shape without throwing", () => {
    const flat = maybeFlattenToolsForModel([NESTED_TOOL], "qwen2.5-coder:7b");
    expect(() => toAnthropicTools(flat)).not.toThrow();
    const serialized = toAnthropicTools(flat);
    expect(serialized[0]?.name).toBe("search");
  });

  it("toOpenAITools accepts the flattened shape without throwing", () => {
    const flat = maybeFlattenToolsForModel([NESTED_TOOL], "qwen2.5-coder:7b");
    expect(() => toOpenAITools(flat)).not.toThrow();
    const serialized = toOpenAITools(flat);
    expect(serialized[0]?.function.name).toBe("search");
  });
});

describe("immutability", () => {
  it("does not mutate the input tools", () => {
    const before = JSON.parse(JSON.stringify(NESTED_TOOL));
    maybeFlattenToolsForModel([NESTED_TOOL], "gemma-2b");
    expect(NESTED_TOOL).toEqual(before);
  });
});
