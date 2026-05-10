/**
 * memory-mcp.test.ts — tests for the Codex-pattern memory MCP surface.
 *
 * Covers list (filter+limit), read (missing id), write (idempotency),
 * delete (existing+missing), malformed JSONL tolerance, empty file
 * initialization, and `buildMcpToolDefs()` schema.
 *
 * Every public export of `src/mcp/memory-mcp.ts` is exercised here so
 * QB#19 (zombie-free) holds — the test file is the runtime caller of
 * record for each tool function.
 */

import { describe, expect, it } from "vitest";
import {
  buildMcpToolDefs,
  createMemoryMcpFs,
  memoryDelete,
  memoryList,
  memoryRead,
  memoryWrite,
  type MemoryMcpFs,
} from "../../src/mcp/memory-mcp.js";

// ── Test helpers ──────────────────────────────────────────────────────────

const TEST_PATH = "/tmp/wotann-test/memory-mcp.jsonl";

function jsonl(...records: readonly Record<string, unknown>[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

function fsWith(content: string | undefined): MemoryMcpFs {
  return content === undefined
    ? createMemoryMcpFs()
    : createMemoryMcpFs({ [TEST_PATH]: content });
}

const fixedNow = () => "2026-05-10T00:00:00.000Z";

// ── memoryList ────────────────────────────────────────────────────────────

describe("memoryList", () => {
  it("returns all entries from a populated store", async () => {
    const fs = fsWith(
      jsonl(
        { id: "a", ts: "2026-05-10T00:00:00Z", content: "alpha" },
        { id: "b", ts: "2026-05-10T00:01:00Z", content: "bravo" },
        { id: "c", ts: "2026-05-10T00:02:00Z", content: "charlie" },
      ),
    );
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(r.malformed).toEqual([]);
  });

  it("filters by case-insensitive substring across id and content", async () => {
    const fs = fsWith(
      jsonl(
        { id: "alpha", ts: "t", content: "first" },
        { id: "beta", ts: "t", content: "ALPHAbet soup" },
        { id: "gamma", ts: "t", content: "third" },
      ),
    );
    const r = await memoryList({ fs, path: TEST_PATH, filter: "alpha" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.map((e) => e.id)).toEqual(["alpha", "beta"]);
  });

  it("respects limit", async () => {
    const fs = fsWith(
      jsonl(
        { id: "1", ts: "t", content: "one" },
        { id: "2", ts: "t", content: "two" },
        { id: "3", ts: "t", content: "three" },
      ),
    );
    const r = await memoryList({ fs, path: TEST_PATH, limit: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.map((e) => e.id)).toEqual(["1", "2"]);
  });

  it("limit=0 returns no entries", async () => {
    const fs = fsWith(jsonl({ id: "x", ts: "t", content: "x" }));
    const r = await memoryList({ fs, path: TEST_PATH, limit: 0 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toEqual([]);
  });

  it("returns empty entries on missing file (empty file initialization)", async () => {
    const fs = fsWith(undefined);
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toEqual([]);
    expect(r.malformed).toEqual([]);
  });

  it("returns empty entries on empty file content", async () => {
    const fs = fsWith("");
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toEqual([]);
    expect(r.malformed).toEqual([]);
  });

  it("skips malformed JSONL lines and reports them", async () => {
    const raw =
      JSON.stringify({ id: "a", ts: "t", content: "ok" }) +
      "\n" +
      "not-json{" +
      "\n" +
      JSON.stringify({ id: "b", ts: "t", content: "ok2" }) +
      "\n" +
      JSON.stringify({ ts: "t", content: "no-id" }) +
      "\n" +
      JSON.stringify({ id: "c", ts: "t" /* missing content key is allowed only as null tombstone */ }) +
      "\n" +
      JSON.stringify({ id: "d", ts: "t", content: "ok3", tags: [1, 2] }) +
      "\n";
    const fs = fsWith(raw);
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // a + b survive; c has invalid content (undefined != string|null);
    // d has invalid tags. Lines 2, 4, 5, 6 are malformed.
    expect(r.entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(r.malformed.map((m) => m.line).sort()).toEqual([2, 4, 5, 6]);
  });

  it("applies last-write-wins for duplicate ids and strips tombstones", async () => {
    const fs = fsWith(
      jsonl(
        { id: "x", ts: "t1", content: "v1" },
        { id: "y", ts: "t1", content: "y1" },
        { id: "x", ts: "t2", content: "v2" },
        { id: "y", ts: "t2", content: null },
      ),
    );
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ id: "x", content: "v2" });
  });

  it("preserves tags in the returned entry", async () => {
    const fs = fsWith(
      jsonl({ id: "tagged", ts: "t", content: "c", tags: ["alpha", "beta"] }),
    );
    const r = await memoryList({ fs, path: TEST_PATH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries[0]?.tags).toEqual(["alpha", "beta"]);
  });
});

// ── memoryRead ────────────────────────────────────────────────────────────

describe("memoryRead", () => {
  it("returns the entry by id", async () => {
    const fs = fsWith(
      jsonl(
        { id: "a", ts: "t", content: "alpha" },
        { id: "b", ts: "t", content: "bravo" },
      ),
    );
    const r = await memoryRead({ fs, path: TEST_PATH, id: "b" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entry).toMatchObject({ id: "b", content: "bravo" });
  });

  it("returns notFound for missing id", async () => {
    const fs = fsWith(jsonl({ id: "a", ts: "t", content: "alpha" }));
    const r = await memoryRead({ fs, path: TEST_PATH, id: "missing" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.notFound).toBe(true);
    expect(r.error).toContain("missing");
  });

  it("returns notFound for tombstoned id", async () => {
    const fs = fsWith(
      jsonl(
        { id: "a", ts: "t1", content: "alpha" },
        { id: "a", ts: "t2", content: null },
      ),
    );
    const r = await memoryRead({ fs, path: TEST_PATH, id: "a" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.notFound).toBe(true);
  });

  it("rejects empty id", async () => {
    const fs = fsWith(undefined);
    const r = await memoryRead({ fs, path: TEST_PATH, id: "" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("required");
  });
});

// ── memoryWrite ───────────────────────────────────────────────────────────

describe("memoryWrite", () => {
  it("appends a new entry", async () => {
    const fs = fsWith(undefined);
    const r = await memoryWrite({
      fs,
      path: TEST_PATH,
      id: "a",
      content: "alpha",
      now: fixedNow,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.replaced).toBe(false);
    expect(r.entry).toMatchObject({ id: "a", content: "alpha", ts: fixedNow() });

    const list = await memoryList({ fs, path: TEST_PATH });
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.entries.map((e) => e.id)).toEqual(["a"]);
  });

  it("is idempotent on id — second write replaces content", async () => {
    const fs = fsWith(undefined);
    await memoryWrite({ fs, path: TEST_PATH, id: "k", content: "v1", now: fixedNow });
    const second = await memoryWrite({
      fs,
      path: TEST_PATH,
      id: "k",
      content: "v2",
      now: fixedNow,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.replaced).toBe(true);

    const read = await memoryRead({ fs, path: TEST_PATH, id: "k" });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.entry.content).toBe("v2");

    // List should de-dupe to a single live entry.
    const list = await memoryList({ fs, path: TEST_PATH });
    if (!list.ok) throw new Error("list failed");
    expect(list.entries).toHaveLength(1);
  });

  it("persists tags when supplied", async () => {
    const fs = fsWith(undefined);
    await memoryWrite({
      fs,
      path: TEST_PATH,
      id: "t",
      content: "x",
      tags: ["one", "two"],
      now: fixedNow,
    });
    const read = await memoryRead({ fs, path: TEST_PATH, id: "t" });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.entry.tags).toEqual(["one", "two"]);
  });

  it("rejects empty id", async () => {
    const fs = fsWith(undefined);
    const r = await memoryWrite({ fs, path: TEST_PATH, id: "", content: "x" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("required");
  });

  it("rejects non-string content", async () => {
    const fs = fsWith(undefined);
    const r = await memoryWrite({
      fs,
      path: TEST_PATH,
      id: "k",
      // Force-cast to exercise the runtime guard (QB#3 — never throws across boundary).
      content: 123 as unknown as string,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("string");
  });
});

// ── memoryDelete ──────────────────────────────────────────────────────────

describe("memoryDelete", () => {
  it("deletes an existing entry", async () => {
    const fs = fsWith(undefined);
    await memoryWrite({ fs, path: TEST_PATH, id: "doomed", content: "x", now: fixedNow });
    const del = await memoryDelete({ fs, path: TEST_PATH, id: "doomed", now: fixedNow });
    expect(del.ok).toBe(true);
    if (!del.ok) return;
    expect(del.deleted).toBe(true);

    const read = await memoryRead({ fs, path: TEST_PATH, id: "doomed" });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.notFound).toBe(true);
  });

  it("returns deleted=false for missing id (idempotent)", async () => {
    const fs = fsWith(jsonl({ id: "other", ts: "t", content: "c" }));
    const del = await memoryDelete({ fs, path: TEST_PATH, id: "ghost", now: fixedNow });
    expect(del.ok).toBe(true);
    if (!del.ok) return;
    expect(del.deleted).toBe(false);
  });

  it("rejects empty id", async () => {
    const fs = fsWith(undefined);
    const r = await memoryDelete({ fs, path: TEST_PATH, id: "" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("required");
  });

  it("re-deleting an already-deleted id returns deleted=false", async () => {
    const fs = fsWith(undefined);
    await memoryWrite({ fs, path: TEST_PATH, id: "x", content: "v", now: fixedNow });
    await memoryDelete({ fs, path: TEST_PATH, id: "x", now: fixedNow });
    const second = await memoryDelete({ fs, path: TEST_PATH, id: "x", now: fixedNow });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.deleted).toBe(false);
  });
});

// ── createMemoryMcpFs ─────────────────────────────────────────────────────

describe("createMemoryMcpFs", () => {
  it("supports read after write", async () => {
    const fs = createMemoryMcpFs();
    await fs.writeFile("/p", "hello");
    expect(await fs.readFile("/p")).toBe("hello");
  });

  it("supports append", async () => {
    const fs = createMemoryMcpFs({ "/p": "a" });
    await fs.appendFile("/p", "b");
    expect(await fs.readFile("/p")).toBe("ab");
  });

  it("returns null for missing files", async () => {
    const fs = createMemoryMcpFs();
    expect(await fs.readFile("/nope")).toBeNull();
  });

  it("mkdirRecursive is a no-op", async () => {
    const fs = createMemoryMcpFs();
    await expect(fs.mkdirRecursive("/anything")).resolves.toBeUndefined();
  });
});

// ── buildMcpToolDefs ──────────────────────────────────────────────────────

describe("buildMcpToolDefs", () => {
  it("returns exactly 4 tools with the canonical names", () => {
    const defs = buildMcpToolDefs();
    expect(defs).toHaveLength(4);
    expect(defs.map((d) => d.name).sort()).toEqual([
      "memory.delete",
      "memory.list",
      "memory.read",
      "memory.write",
    ]);
  });

  it("each tool has a non-empty description", () => {
    for (const d of buildMcpToolDefs()) {
      expect(d.description.length).toBeGreaterThan(0);
    }
  });

  it("memory.list schema has filter + limit, no required fields", () => {
    const def = buildMcpToolDefs().find((d) => d.name === "memory.list");
    expect(def).toBeDefined();
    if (!def) return;
    expect(Object.keys(def.inputSchema.properties).sort()).toEqual(["filter", "limit"]);
    expect(def.inputSchema.required).toBeUndefined();
  });

  it("memory.read schema requires id", () => {
    const def = buildMcpToolDefs().find((d) => d.name === "memory.read");
    expect(def?.inputSchema.required).toEqual(["id"]);
  });

  it("memory.write schema requires id + content, allows optional tags", () => {
    const def = buildMcpToolDefs().find((d) => d.name === "memory.write");
    expect(def?.inputSchema.required).toEqual(["id", "content"]);
    expect(Object.keys(def?.inputSchema.properties ?? {}).sort()).toEqual([
      "content",
      "id",
      "tags",
    ]);
  });

  it("memory.delete schema requires id", () => {
    const def = buildMcpToolDefs().find((d) => d.name === "memory.delete");
    expect(def?.inputSchema.required).toEqual(["id"]);
  });

  it("all tools forbid additional properties", () => {
    for (const d of buildMcpToolDefs()) {
      expect(d.inputSchema.additionalProperties).toBe(false);
    }
  });
});

// ── End-to-end round trip ─────────────────────────────────────────────────

describe("end-to-end round trip", () => {
  it("write -> list -> read -> delete -> list", async () => {
    const fs = fsWith(undefined);

    await memoryWrite({ fs, path: TEST_PATH, id: "1", content: "one", now: fixedNow });
    await memoryWrite({ fs, path: TEST_PATH, id: "2", content: "two", now: fixedNow });
    await memoryWrite({ fs, path: TEST_PATH, id: "3", content: "three", now: fixedNow });

    const listed = await memoryList({ fs, path: TEST_PATH });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries).toHaveLength(3);

    const read = await memoryRead({ fs, path: TEST_PATH, id: "2" });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.entry.content).toBe("two");

    const del = await memoryDelete({ fs, path: TEST_PATH, id: "2", now: fixedNow });
    expect(del.ok).toBe(true);

    const after = await memoryList({ fs, path: TEST_PATH });
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.entries.map((e) => e.id)).toEqual(["1", "3"]);
  });
});
