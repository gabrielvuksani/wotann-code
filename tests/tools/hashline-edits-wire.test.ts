/**
 * Round 63 wire-test: hashline-edits.ts orphan rescue.
 *
 * The orphan was a 745-LOC text-format parser + applier (third Edit-tool
 * variant alongside hashline-edit.ts and hash-anchored-edit.ts) that the
 * runtime's prompt-injection catalog (src/prompt/modules/tools.ts L41-44)
 * already ADVERTISED to the model, but no public-API consumer could reach.
 *
 * This test verifies the wire — that the public `wotann/lib` barrel
 * actually exposes the parser, applier, schema, and types. Smoke-tests
 * the canonical happy path (parse + apply) and a clear error path
 * (content_mismatch surfaces structured diff). Does NOT duplicate the
 * 30-test deep-coverage suite in hashline-edits.test.ts — that exercises
 * the underlying module via direct path import; this exercises the
 * lib.ts barrel (WOTANN quality bar #14: a wire is only real when
 * verified through the channel external callers actually use).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

// Import via the public `lib.ts` barrel — this is the import path
// external consumers (eval harnesses, custom tool registries, peer
// model-side patch appliers) will use after `npm install wotann` +
// `from "wotann/lib"`. If this import fails, the wire is broken.
import {
  parseHashlines,
  applyHashlineEdits,
  HASHLINE_EDITS_TOOL_SCHEMA,
  type HashlineEdit,
  type HashlineLocator,
  type HashlineApplyOutcome,
  type HashlineBatchResult,
  type HashlineParseError,
  type HashlineParseResult,
} from "../../src/lib.js";

// ── Fixtures ──────────────────────────────────────────────

let scratch: string;

beforeEach(() => {
  scratch = join(tmpdir(), `wotann-hashline-wire-${randomUUID()}`);
  mkdirSync(scratch, { recursive: true });
});

afterEach(() => {
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

function mkFile(relPath: string, content: string): string {
  const full = join(scratch, relPath);
  writeFileSync(full, content, "utf-8");
  return full;
}

function read(relPath: string): string {
  return readFileSync(join(scratch, relPath), "utf-8");
}

// ── Smoke: every public symbol is reachable through lib.ts ───

describe("hashline-edits wire (lib.ts barrel)", () => {
  it("exports parseHashlines as a callable function", () => {
    expect(typeof parseHashlines).toBe("function");
  });

  it("exports applyHashlineEdits as a callable function", () => {
    expect(typeof applyHashlineEdits).toBe("function");
  });

  it("exports HASHLINE_EDITS_TOOL_SCHEMA as a tool definition object", () => {
    expect(HASHLINE_EDITS_TOOL_SCHEMA).toBeDefined();
    expect(HASHLINE_EDITS_TOOL_SCHEMA.name).toBe("hashline_edits");
    expect(typeof HASHLINE_EDITS_TOOL_SCHEMA.description).toBe("string");
    expect(HASHLINE_EDITS_TOOL_SCHEMA.inputSchema).toBeDefined();
    expect(HASHLINE_EDITS_TOOL_SCHEMA.inputSchema.type).toBe("object");
  });

  it("exposes types reachable for downstream consumers", () => {
    // Type-only checks: if these don't compile, the wire is broken.
    // Run-time assertion is on a constructed instance of each type.
    const locator: HashlineLocator = { kind: "line", start: 1, end: 1 };
    expect(locator.kind).toBe("line");

    const edit: HashlineEdit = {
      path: "x",
      locator: { kind: "prepend" },
      minusLines: [],
      plusLines: ["+ ok"],
    };
    expect(edit.path).toBe("x");

    // Outcome / batch-result shapes (success cases)
    const outcomeOk: HashlineApplyOutcome = {
      ok: true,
      path: "x",
      bytesWritten: 0,
    };
    expect(outcomeOk.ok).toBe(true);

    const batchOk: HashlineBatchResult = { ok: true, outcomes: [] };
    expect(batchOk.ok).toBe(true);

    const parseErr: HashlineParseError = {
      lineNumber: 1,
      message: "test",
      raw: "raw",
    };
    expect(parseErr.lineNumber).toBe(1);

    const parseRes: HashlineParseResult = { ok: true, edits: [] };
    expect(parseRes.ok).toBe(true);
  });
});

// ── Happy path (parse → apply round-trip via the wire) ───────

describe("hashline-edits wire — parse → apply happy path", () => {
  it("parses a single-line edit block and applies it surgically", () => {
    mkFile("foo.ts", ["line1", "line2", "line3"].join("\n"));

    const text = ["# foo.ts:2", "- line2", "+ line2-NEW"].join("\n");

    const parsed = parseHashlines(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("parse should have succeeded");
    expect(parsed.edits).toHaveLength(1);

    const applied = applyHashlineEdits(parsed.edits, scratch);
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error("apply should have succeeded");
    expect(applied.outcomes).toHaveLength(1);
    expect(read("foo.ts")).toBe(["line1", "line2-NEW", "line3"].join("\n"));
  });

  it("parses an append (:end) block and applies via the wire", () => {
    mkFile("log.txt", "line1\nline2");

    const text = ["# log.txt:end", "+ line3"].join("\n");

    const parsed = parseHashlines(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("parse should have succeeded");

    const applied = applyHashlineEdits(parsed.edits, scratch);
    expect(applied.ok).toBe(true);
    expect(read("log.txt")).toBe("line1\nline2\nline3");
  });
});

// ── Error path: wire surfaces structured failure verdicts ────

describe("hashline-edits wire — clear-error contract", () => {
  it("content_mismatch returns a structured failure with expected/actual diff", () => {
    mkFile("foo.ts", ["line1", "ACTUAL", "line3"].join("\n"));

    const edits: readonly HashlineEdit[] = [
      {
        path: "foo.ts",
        locator: { kind: "line", start: 2, end: 2 },
        minusLines: ["STALE"],
        plusLines: ["NEW"],
      },
    ];

    const result = applyHashlineEdits(edits, scratch);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected apply to fail");
    expect(result.rolledBack).toBe(true);
    expect(result.failure.ok).toBe(false);
    if (result.failure.ok) throw new Error("unreachable");
    expect(result.failure.reason).toBe("content_mismatch");
    // Structured diff is the contract that lets the model retry —
    // this is what makes hashline-edits usable for weak models.
    expect(result.failure.expected).toEqual(["STALE"]);
    expect(result.failure.actual).toEqual(["ACTUAL"]);

    // Atomic guarantee: file is not modified on failure.
    expect(read("foo.ts")).toBe(["line1", "ACTUAL", "line3"].join("\n"));
  });

  it("path_escape blocks workspace traversal at the wire surface", () => {
    const edits: readonly HashlineEdit[] = [
      {
        path: "../../../../../../etc/passwd",
        locator: { kind: "prepend" },
        minusLines: [],
        plusLines: ["evil"],
      },
    ];

    const result = applyHashlineEdits(edits, scratch);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected apply to fail");
    expect(result.failure.ok).toBe(false);
    if (result.failure.ok) throw new Error("unreachable");
    expect(result.failure.reason).toBe("path_escape");
  });

  it("malformed parser input produces structured errors with line numbers", () => {
    const text = ["# bad:malformed:locator", "- x", "+ y"].join("\n");
    const result = parseHashlines(text);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected parse to fail");
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0]!.lineNumber).toBe(1);
    expect(typeof result.errors[0]!.message).toBe("string");
    expect(result.errors[0]!.message.length).toBeGreaterThan(0);
  });
});

// ── Schema-as-tool-definition contract ─────────────────────

describe("HASHLINE_EDITS_TOOL_SCHEMA wire — model-facing tool contract", () => {
  it("schema is structurally compatible with ToolDefinition (name/description/inputSchema)", () => {
    // The runtime registers tools by spreading {name, description, inputSchema}
    // — same shape as `HASH_ANCHORED_EDIT_TOOL_SCHEMA` (see runtime.ts L2917).
    // If hashline-edits is ever wired as a 3rd Edit variant via the
    // tool-substitution dispatch, it will use this exact shape.
    expect(HASHLINE_EDITS_TOOL_SCHEMA).toMatchObject({
      name: expect.any(String),
      description: expect.any(String),
      inputSchema: expect.objectContaining({
        type: "object",
        required: expect.arrayContaining(["text"]),
      }),
    });
  });

  it("schema description includes worked grammar examples (model-friendly)", () => {
    // Per oh-my-pi's empirical benchmark, mid-tier models benefit from
    // worked examples in the schema description (Grok Code Fast 1
    // achieved 10x edit success vs free-form). The wire must preserve
    // those examples.
    const desc = HASHLINE_EDITS_TOOL_SCHEMA.description;
    expect(desc).toContain("# src/foo.ts:42");
    expect(desc).toMatch(/:end/);
    expect(desc).toContain("- ");
    expect(desc).toContain("+ ");
  });
});
