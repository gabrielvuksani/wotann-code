/**
 * Round 51 false-claim wire — verify the Anthropic adapter routes
 * malformed `input_json_delta` accumulators through the SSE decoder's
 * shared JSON-repair sequence (`tryRepairJson`) before surfacing an
 * error chunk.
 *
 * Strategy: the adapter's recovery path lives at the
 * content_block_stop branch (anthropic-adapter.ts:399-426), where a
 * `tool_use` block tries to JSON.parse the accumulated `partialJson`.
 * We can't easily mock the @anthropic-ai/sdk client without invoking
 * real network code, so we prove the wire is in place by:
 *
 *   1. Importing `tryRepairJson` (the helper the adapter now calls).
 *   2. Asserting that the malformed JSON shapes the adapter would
 *      previously have rejected — trailing commas, unclosed strings,
 *      unbalanced brackets — now recover.
 *   3. Asserting the helper is named & exported the way the adapter
 *      imports it (catches accidental rename / dead-code regressions).
 *
 * Combined with the existing anthropic-stream-decoder.test.ts (which
 * tests the repair sequence end-to-end), and a static-import inspection
 * of the adapter (which proves it actually uses the helper), this is a
 * sufficient smoke test that the wire is alive.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { tryRepairJson } from "../../src/providers/anthropic-stream-decoder.js";

const here = dirname(fileURLToPath(import.meta.url));
const adapterPath = resolve(here, "..", "..", "src", "providers", "anthropic-adapter.ts");

describe("anthropic-adapter: JSON repair wire (Round 51)", () => {
  it("imports tryRepairJson from the SSE decoder", () => {
    const adapterSource = readFileSync(adapterPath, "utf-8");
    expect(adapterSource).toContain('import { tryRepairJson }');
    expect(adapterSource).toContain('"./anthropic-stream-decoder.js"');
  });

  it("invokes tryRepairJson inside the streaming JSON.parse fallback", () => {
    const adapterSource = readFileSync(adapterPath, "utf-8");
    // The fallback must call tryRepairJson on the same `state.partialJson`
    // that the initial JSON.parse failed to consume — this guards
    // against a paste-and-forget regression that wires the import
    // without actually using it.
    expect(adapterSource).toMatch(/tryRepairJson\(state\.partialJson\)/);
  });

  it("recovers a trailing comma in tool_use input JSON", () => {
    // Simulates what the adapter sees when content_block_stop fires
    // for a tool_use block whose accumulated partial_json was truncated
    // mid-write by an upstream proxy.
    const malformed = '{"path":"src/index.ts","contents":"hello",}';
    const result = tryRepairJson(malformed);
    expect(result.value).not.toBeNull();
    expect(result.value!["path"]).toBe("src/index.ts");
    expect(result.value!["contents"]).toBe("hello");
    expect(result.repaired).toContain("trailing-comma");
  });

  it("recovers an unclosed string in tool_use input JSON", () => {
    const malformed = '{"path":"src/index.ts","contents":"hello';
    const result = tryRepairJson(malformed);
    expect(result.value).not.toBeNull();
    expect(result.value!["path"]).toBe("src/index.ts");
    // The unclosed-string + bracket-balance combo recovers the value.
    expect(typeof result.value!["contents"]).toBe("string");
  });

  it("recovers unbalanced closing braces in nested tool_use input", () => {
    const malformed = '{"command":{"file":"x"';
    const result = tryRepairJson(malformed);
    expect(result.value).not.toBeNull();
    const cmd = result.value!["command"] as Record<string, unknown>;
    expect(cmd["file"]).toBe("x");
  });

  it("returns null for input that no repair can salvage", () => {
    const beyondRepair = "]not even close{";
    const result = tryRepairJson(beyondRepair);
    expect(result.value).toBeNull();
  });

  it("returns null for empty / non-string inputs (callable on degenerate payloads)", () => {
    expect(tryRepairJson("").value).toBeNull();
    expect(tryRepairJson(undefined as unknown as string).value).toBeNull();
    expect(tryRepairJson(null as unknown as string).value).toBeNull();
  });
});
