/**
 * Tests for the tool-format flattener (ForgeCode +5-15pp on tool-bench
 * for small models).
 *
 * Coverage:
 *   - One level of nesting flattens to dot-notation subkey hint
 *   - Enum values surface inline
 *   - Required flag round-trips
 *   - Field order across an entire catalogue is stable (byte-identical
 *     JSON for the same input — prompt-cache friendly)
 *   - Unrecognised schemas pass through gracefully (no fabrication)
 *   - Deep nesting beyond maxDepth passes through untouched
 *   - Immutability: input tool definitions are NEVER mutated
 */

import { describe, it, expect } from "vitest";
import {
  flattenTool,
  flattenToolCatalogue,
  flattenedCatalogueToJson,
  type FlattenableTool,
} from "../../src/providers/tool-format-flattener.js";

const SEARCH_TOOL: FlattenableTool = {
  name: "search",
  description: "Search the codebase for a pattern",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "object",
        description: "The query envelope",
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

const ENUM_TOOL: FlattenableTool = {
  name: "scan",
  description: "Scan a directory",
  inputSchema: {
    type: "object",
    properties: {
      mode: {
        type: "string",
        description: "scan mode",
        enum: ["recursive", "shallow", "git-only"],
      },
      path: { type: "string", description: "root path" },
    },
    required: ["path"],
  },
};

describe("flattenTool — nesting collapse", () => {
  it("replaces one nested object level with a subkeys hint", () => {
    const out = flattenTool(SEARCH_TOOL);
    const queryParam = out.parameters["query"]!;
    expect(queryParam.type).toBe("object");
    expect(queryParam.subkeys).toBe("filter, opts");
    expect(queryParam.required).toBe(true);
  });

  it("emits scalar params verbatim", () => {
    const out = flattenTool(SEARCH_TOOL);
    expect(out.parameters["limit"]!.type).toBe("number");
    expect(out.parameters["limit"]!.required).toBe(false);
  });
});

describe("flattenTool — enums surfaced inline", () => {
  it("surfaces enum values on the flattened parameter", () => {
    const out = flattenTool(ENUM_TOOL);
    expect(out.parameters["mode"]!.type).toBe("string");
    expect(out.parameters["mode"]!.enumValues).toEqual(["recursive", "shallow", "git-only"]);
  });

  it("respects required flag", () => {
    const out = flattenTool(ENUM_TOOL);
    expect(out.parameters["path"]!.required).toBe(true);
    expect(out.parameters["mode"]!.required).toBe(false);
  });
});

describe("flattenTool — fallbacks for malformed schemas", () => {
  it("returns empty parameters when schema has no properties block", () => {
    const out = flattenTool({
      name: "noop",
      description: "no params",
      inputSchema: { type: "object" },
    });
    expect(out.parameters).toEqual({});
  });

  it("returns empty parameters on a totally empty schema", () => {
    const out = flattenTool({
      name: "raw",
      description: "weird tool",
      inputSchema: {},
    });
    expect(out.parameters).toEqual({});
  });

  it("infers 'any' for under-specified field types", () => {
    const out = flattenTool({
      name: "opaque",
      description: "wat",
      inputSchema: { properties: { thing: { description: "untyped" } } },
    });
    expect(out.parameters["thing"]!.type).toBe("any");
  });

  it("maps integer type to number (JSON-schema covers both)", () => {
    const out = flattenTool({
      name: "count",
      description: "counts",
      inputSchema: { properties: { n: { type: "integer", description: "count" } } },
    });
    expect(out.parameters["n"]!.type).toBe("number");
  });
});

describe("flattenTool — depth cap", () => {
  it("respects maxDepth=2 default (nested object → subkeys)", () => {
    const out = flattenTool(SEARCH_TOOL);
    expect(out.parameters["query"]!.subkeys).toBe("filter, opts");
  });

  it("with maxDepth=0, the top-level nested object collapses to subkeys-empty", () => {
    // depth=0 means no flattening — the object passes through with
    // its type but no subkeys hint.
    const out = flattenTool(SEARCH_TOOL, { maxDepth: 0 });
    expect(out.parameters["query"]!.type).toBe("object");
    expect(out.parameters["query"]!.subkeys).toBeUndefined();
  });
});

describe("flattenTool — immutability", () => {
  it("does not mutate the input tool", () => {
    const before = JSON.parse(JSON.stringify(SEARCH_TOOL));
    flattenTool(SEARCH_TOOL);
    expect(SEARCH_TOOL).toEqual(before);
  });
});

describe("flattenToolCatalogue + flattenedCatalogueToJson", () => {
  it("produces byte-identical JSON for byte-identical input (cache-friendly)", () => {
    const a = flattenToolCatalogue([SEARCH_TOOL, ENUM_TOOL]);
    const b = flattenToolCatalogue([SEARCH_TOOL, ENUM_TOOL]);
    expect(flattenedCatalogueToJson(a)).toBe(flattenedCatalogueToJson(b));
  });

  it("sorts parameter keys alphabetically (stable order)", () => {
    const json = flattenedCatalogueToJson(flattenToolCatalogue([SEARCH_TOOL]));
    // "limit" before "query" alphabetically
    const limitIdx = json.indexOf('"limit"');
    const queryIdx = json.indexOf('"query"');
    expect(limitIdx).toBeGreaterThan(-1);
    expect(queryIdx).toBeGreaterThan(-1);
    expect(limitIdx).toBeLessThan(queryIdx);
  });

  it("freezes the returned catalogue", () => {
    const cat = flattenToolCatalogue([SEARCH_TOOL]);
    expect(Object.isFrozen(cat)).toBe(true);
  });

  it("preserves catalogue order (relevance-sorted by caller)", () => {
    const cat = flattenToolCatalogue([ENUM_TOOL, SEARCH_TOOL]);
    expect(cat[0]!.name).toBe("scan");
    expect(cat[1]!.name).toBe("search");
  });
});

describe("flattenedCatalogueToJson — field order policy", () => {
  it("uses the default field order: name, description, parameters", () => {
    const json = flattenedCatalogueToJson(flattenToolCatalogue([SEARCH_TOOL]));
    const nameIdx = json.indexOf('"name"');
    const descIdx = json.indexOf('"description"');
    const paramsIdx = json.indexOf('"parameters"');
    expect(nameIdx).toBeLessThan(descIdx);
    expect(descIdx).toBeLessThan(paramsIdx);
  });

  it("respects a caller-supplied field order", () => {
    const json = flattenedCatalogueToJson(flattenToolCatalogue([SEARCH_TOOL]), {
      fieldOrder: ["description", "name", "parameters"],
    });
    const nameIdx = json.indexOf('"name"');
    const descIdx = json.indexOf('"description"');
    expect(descIdx).toBeLessThan(nameIdx);
  });
});
