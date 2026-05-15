/**
 * Tests for the `wotann learning` CLI surface.
 *
 * The handler is pure (no side effects beyond reading the wotannDir),
 * so each subcommand is exercised against either an empty tmp dir
 * (honest empty-state) or one populated with a fixture SQLite + files
 * (covering schema discovery, truncation, sort order).
 *
 * We instantiate better-sqlite3 directly inside the test to seed
 * `memory_entries` and `decision_log` so the handler never depends on
 * the live KairosDaemon. This mirrors the read-only contract of the
 * production code (QB #11 scope-bounded).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { runLearningCommand } from "../../src/cli/commands/learning.js";

// Fixture helpers

/**
 * Build a minimal copy of the WOTANN schema that our handler reads:
 *   - memory_entries(id, layer, block_type, key, value, created_at)
 *   - decision_log(id, decision, rationale, alternatives, created_at)
 *
 * We intentionally do NOT replicate the full 40-column schema — the
 * handler must only touch the columns it asks for, so this fixture
 * also verifies that contract.
 */
function seedDb(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE memory_entries (
      id TEXT PRIMARY KEY,
      layer TEXT NOT NULL,
      block_type TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE decision_log (
      id TEXT PRIMARY KEY,
      decision TEXT NOT NULL,
      rationale TEXT NOT NULL,
      alternatives TEXT,
      constraints TEXT,
      stakeholders TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      session_id TEXT
    );
  `);
  return db;
}

function insertPattern(
  db: Database.Database,
  id: string,
  key: string,
  value: string,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO memory_entries (id, layer, block_type, key, value, created_at)
     VALUES (?, 'core_blocks', 'patterns', ?, ?, ?)`,
  ).run(id, key, value, createdAt);
}

function insertDecision(
  db: Database.Database,
  id: string,
  decision: string,
  rationale: string,
  alternatives: string | null,
  createdAt: string,
): void {
  db.prepare(
    `INSERT INTO decision_log
       (id, decision, rationale, alternatives, constraints, stakeholders, created_at, session_id)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, NULL)`,
  ).run(id, decision, rationale, alternatives, createdAt);
}

// Tests

describe("wotann learning CLI handler", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-learning-cli-"));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  // Empty-state

  describe("empty workspace", () => {
    it("dreams returns honest empty-state when no .dreams/ dir exists", async () => {
      const r = await runLearningCommand({ action: "dreams", wotannDir: tmp });
      expect(r.success).toBe(true);
      expect(r.lines.join("\n").toLowerCase()).toContain("no dreams yet");
    });

    it("patterns returns honest empty-state when memory.db is missing", async () => {
      const r = await runLearningCommand({ action: "patterns", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n").toLowerCase();
      expect(out).toContain("no patterns yet");
      expect(out).toContain("memory.db not found");
    });

    it("decisions returns honest empty-state when memory.db is missing", async () => {
      const r = await runLearningCommand({ action: "decisions", wotannDir: tmp });
      expect(r.success).toBe(true);
      expect(r.lines.join("\n").toLowerCase()).toContain("no decisions yet");
    });

    it("lessons returns honest empty-state when LESSONS.md is missing", async () => {
      const r = await runLearningCommand({ action: "lessons", wotannDir: tmp });
      expect(r.success).toBe(true);
      expect(r.lines.join("\n").toLowerCase()).toContain("no lessons yet");
    });

    it("stats reports zero counts on a fresh workspace", async () => {
      const r = await runLearningCommand({ action: "stats", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/dreams:\s+0/);
      expect(out).toMatch(/patterns:\s+0/);
      expect(out).toMatch(/decisions:\s+0/);
      expect(out).toMatch(/lessons:\s+0/);
      expect(out).toMatch(/total:\s+0/);
    });
  });

  // Populated fixtures

  describe("populated workspace", () => {
    it("dreams lists JSON files from both .dreams/ and dreams/ dirs", async () => {
      // Daemon path
      mkdirSync(join(tmp, ".dreams"), { recursive: true });
      writeFileSync(
        join(tmp, ".dreams", "light-candidates.json"),
        JSON.stringify({ candidates: [], duplicatesRemoved: 0, totalProcessed: 0 }),
      );
      writeFileSync(
        join(tmp, ".dreams", "rem-signals.json"),
        JSON.stringify({ signals: [], domainCount: 0, themes: [] }),
      );
      // Runner path
      mkdirSync(join(tmp, "dreams"), { recursive: true });
      writeFileSync(join(tmp, "dreams", "extra.json"), JSON.stringify([1, 2, 3]));

      const r = await runLearningCommand({ action: "dreams", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toContain("light-candidates.json");
      expect(out).toContain("rem-signals.json");
      expect(out).toContain("extra.json");
      expect(out).toMatch(/Dreams \(3 of 3\)/);
    });

    it("patterns reads block_type='patterns' rows, sorted newest first", async () => {
      const db = seedDb(join(tmp, "memory.db"));
      insertPattern(db, "p1", "old-pattern", "older content", "2026-01-01T00:00:00Z");
      insertPattern(db, "p2", "new-pattern", "newer content", "2026-05-01T00:00:00Z");
      db.close();

      const r = await runLearningCommand({ action: "patterns", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/Patterns \(2\)/);
      expect(out).toContain("new-pattern");
      expect(out).toContain("old-pattern");
      // Sort assertion: newer key must appear before the older one.
      expect(out.indexOf("new-pattern")).toBeLessThan(out.indexOf("old-pattern"));
    });

    it("patterns truncates long values to ~120 chars", async () => {
      const db = seedDb(join(tmp, "memory.db"));
      const longValue = "x".repeat(500);
      insertPattern(db, "p1", "long-key", longValue, "2026-05-14T12:00:00Z");
      db.close();

      const r = await runLearningCommand({ action: "patterns", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      // The full 500-char value must NOT appear; the truncation marker MUST.
      expect(out).not.toContain(longValue);
      expect(out).toContain("…");
    });

    it("decisions reads decision_log rows, sorted newest first", async () => {
      const db = seedDb(join(tmp, "memory.db"));
      insertDecision(
        db,
        "d1",
        "Pick Sonnet over Haiku",
        "Quality bar #1 — no vendor-biased fallbacks",
        "Haiku; Opus",
        "2026-04-01T00:00:00Z",
      );
      insertDecision(
        db,
        "d2",
        "Ship TUI from Phase 0",
        "Norse aesthetic baked in early",
        null,
        "2026-05-10T00:00:00Z",
      );
      db.close();

      const r = await runLearningCommand({ action: "decisions", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/Decisions \(2\)/);
      expect(out).toContain("Ship TUI from Phase 0");
      expect(out).toContain("Pick Sonnet over Haiku");
      expect(out.indexOf("Ship TUI from Phase 0")).toBeLessThan(
        out.indexOf("Pick Sonnet over Haiku"),
      );
      expect(out).toContain("Haiku; Opus");
    });

    it("lessons parses LESSONS.md `## Gotcha:` blocks newest-first", async () => {
      const lessonsMd = [
        "# LESSONS — Gotchas Learned from Sessions",
        "",
        "## Gotcha: Never assume simulator",
        "**Severity:** high",
        "**Source:** dream-pipeline",
        "**Date:** 2026-04-15",
        "",
        "## Gotcha: Verify full chain before claiming fix",
        "**Severity:** medium",
        "**Source:** lessons-file",
        "**Date:** 2026-05-01",
        "",
      ].join("\n");
      writeFileSync(join(tmp, "LESSONS.md"), lessonsMd);

      const r = await runLearningCommand({ action: "lessons", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/Lessons \(2 of 2\)/);
      expect(out).toContain("Verify full chain");
      expect(out).toContain("Never assume simulator");
      expect(out.indexOf("2026-05-01")).toBeLessThan(out.indexOf("2026-04-15"));
      expect(out).toContain("[high]");
      expect(out).toContain("[medium]");
    });

    it("stats counts every category across SQLite and disk", async () => {
      const db = seedDb(join(tmp, "memory.db"));
      insertPattern(db, "p1", "k1", "v1", "2026-05-01T00:00:00Z");
      insertPattern(db, "p2", "k2", "v2", "2026-05-02T00:00:00Z");
      insertDecision(db, "d1", "Decision A", "Because.", null, "2026-05-03T00:00:00Z");
      db.close();

      mkdirSync(join(tmp, ".dreams"), { recursive: true });
      writeFileSync(join(tmp, ".dreams", "a.json"), "{}");
      mkdirSync(join(tmp, "dreams"), { recursive: true });
      writeFileSync(join(tmp, "dreams", "b.json"), "[]");

      writeFileSync(
        join(tmp, "LESSONS.md"),
        "# LESSONS\n\n## Gotcha: one\n**Date:** 2026-05-01\n\n## Gotcha: two\n**Date:** 2026-05-02\n",
      );

      const r = await runLearningCommand({ action: "stats", wotannDir: tmp });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/dreams:\s+2/);
      expect(out).toMatch(/patterns:\s+2/);
      expect(out).toMatch(/decisions:\s+1/);
      expect(out).toMatch(/lessons:\s+2/);
      expect(out).toMatch(/total:\s+7/);
    });
  });

  // Edge cases

  describe("edge cases", () => {
    it("invalid subcommand returns success=false with a descriptive error", async () => {
      const r = await runLearningCommand({
        action: "bogus" as unknown as "dreams",
        wotannDir: tmp,
      });
      expect(r.success).toBe(false);
      expect(r.error ?? "").toMatch(/unknown action/i);
    });

    it("patterns survives a memory.db that lacks the expected schema", async () => {
      const db = new Database(join(tmp, "memory.db"));
      db.exec("CREATE TABLE unrelated (x INTEGER);");
      db.close();

      const r = await runLearningCommand({ action: "patterns", wotannDir: tmp });
      expect(r.success).toBe(true);
      expect(r.lines.join("\n").toLowerCase()).toContain("no patterns yet");
    });

    it("limit option caps the number of rows returned", async () => {
      const db = seedDb(join(tmp, "memory.db"));
      for (let i = 0; i < 10; i++) {
        insertPattern(db, `p${i}`, `k${i}`, `v${i}`, `2026-05-${10 + i}T00:00:00Z`);
      }
      db.close();

      const r = await runLearningCommand({
        action: "patterns",
        wotannDir: tmp,
        limit: 3,
      });
      expect(r.success).toBe(true);
      const out = r.lines.join("\n");
      expect(out).toMatch(/Patterns \(3\)/);
      // Newest three: k9 (2026-05-19), k8 (2026-05-18), k7 (2026-05-17).
      expect(out).toContain("k9");
      expect(out).toContain("k8");
      expect(out).toContain("k7");
      // Oldest (k0 at 2026-05-10) must NOT appear.
      expect(out).not.toContain("k0\n");
      expect(out).not.toContain("2026-05-10T00:00:00Z");
    });

    it("lessons honest-empties when LESSONS.md exists but has no Gotcha blocks", async () => {
      writeFileSync(join(tmp, "LESSONS.md"), "# LESSONS\n\nNo gotchas yet.\n");
      const r = await runLearningCommand({ action: "lessons", wotannDir: tmp });
      expect(r.success).toBe(true);
      expect(r.lines.join("\n").toLowerCase()).toContain("no lessons yet");
    });
  });
});
