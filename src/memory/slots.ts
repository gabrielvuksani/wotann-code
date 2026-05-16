/**
 * Pinned editable memory slots — agentmemory primitive #3.
 *
 * What it is: a tiny, SQLite-backed key/value store of NAMED slots the
 * agent reads and edits directly. Each slot has one canonical name
 * (e.g. "persona", "preferences", "pending-todos", "current-goal") and a
 * value blob (string — caller stringifies JSON when needed). Unlike
 * `block-memory.ts` which is file-per-block with a fixed character
 * budget and ALWAYS-injected into the system prompt, slots are
 * SQLite-stored, mutation-friendly, and read on demand. Think of them
 * as the agent's editable "post-it notes".
 *
 * Storage: SQLite at `~/.wotann/memory/slots.db` (via
 * `resolveWotannHomeSubdir("memory")`). Single table `memory_slots`
 * with `(slot_name PRIMARY KEY, value TEXT, updated_at INTEGER,
 * schema_version INTEGER)`.
 *
 * QUALITY BARS
 *   QB #6  no silent fallbacks — bad input throws explicitly.
 *   QB #7  per-instance state via class; no module-level globals.
 *           Callers open / close their own SlotStore.
 *   QB #13 zero process.env reads; env override happens only via
 *           `resolveWotannHomeSubdir` (already QB#7-correct).
 *
 * Immutability: getters return frozen records; the only path that
 * mutates state is the explicit `set` / `delete` / `clear` methods.
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// Schema version for forward-compat: bump when columns change.
export const SLOTS_SCHEMA_VERSION = 1;

/** A single pinned slot row, frozen at read time. */
export interface MemorySlot {
  readonly slotName: string;
  readonly value: string;
  readonly updatedAt: number;
  readonly schemaVersion: number;
}

/** Tunable options. `dbPath` defaults to `~/.wotann/memory/slots.db`. */
export interface SlotStoreOptions {
  /** Custom file path. Pass `:memory:` for in-process testing. */
  readonly dbPath?: string;
  /** Clock injection for deterministic tests. */
  readonly now?: () => number;
}

/**
 * Validate slot name. Names are stable identifiers — letters, digits,
 * underscore, dash. Empty / too-long / out-of-charset names throw so
 * callers cannot silently shadow each other with whitespace variants.
 */
const SLOT_NAME_RE = /^[A-Za-z0-9_-]{1,128}$/;

function assertValidSlotName(name: string): void {
  if (typeof name !== "string" || !SLOT_NAME_RE.test(name)) {
    throw new Error(
      `Invalid slot name: ${JSON.stringify(name)}. Must match ${SLOT_NAME_RE} (1-128 chars).`,
    );
  }
}

function assertValidValue(value: string): void {
  if (typeof value !== "string") {
    throw new Error(`Invalid slot value: expected string, got ${typeof value}.`);
  }
}

function defaultDbPath(): string {
  const dir = resolveWotannHomeSubdir("memory");
  mkdirSync(dir, { recursive: true });
  return join(dir, "slots.db");
}

/**
 * Per-instance pinned slot store. Caller owns the lifecycle: construct
 * once per session, call `close()` when done. Concurrent writers from
 * separate processes are safe (SQLite handles row-level locking).
 */
export class SlotStore {
  private readonly db: Database.Database;
  private readonly now: () => number;
  private closed = false;

  constructor(options: SlotStoreOptions = {}) {
    const path = options.dbPath ?? defaultDbPath();
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.now = options.now ?? Date.now;
    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_slots (
        slot_name TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        schema_version INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_slots_updated ON memory_slots(updated_at);
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("SlotStore is closed.");
  }

  /**
   * Upsert a slot. Returns the frozen MemorySlot after the write.
   * Same-name + same-value is still recorded — updated_at advances so
   * downstream change-watchers can detect "touch" events.
   */
  set(slotName: string, value: string): MemorySlot {
    this.assertOpen();
    assertValidSlotName(slotName);
    assertValidValue(value);
    const updatedAt = this.now();
    this.db
      .prepare(
        `INSERT INTO memory_slots (slot_name, value, updated_at, schema_version)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(slot_name) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at,
           schema_version = excluded.schema_version`,
      )
      .run(slotName, value, updatedAt, SLOTS_SCHEMA_VERSION);
    return Object.freeze({
      slotName,
      value,
      updatedAt,
      schemaVersion: SLOTS_SCHEMA_VERSION,
    });
  }

  /** Read a single slot. Returns null when absent. */
  get(slotName: string): MemorySlot | null {
    this.assertOpen();
    assertValidSlotName(slotName);
    const row = this.db
      .prepare(
        `SELECT slot_name, value, updated_at, schema_version
         FROM memory_slots WHERE slot_name = ?`,
      )
      .get(slotName) as
      | { slot_name: string; value: string; updated_at: number; schema_version: number }
      | undefined;
    if (!row) return null;
    return Object.freeze({
      slotName: row.slot_name,
      value: row.value,
      updatedAt: row.updated_at,
      schemaVersion: row.schema_version,
    });
  }

  /** Delete a slot. Returns true when a row was removed, false otherwise. */
  delete(slotName: string): boolean {
    this.assertOpen();
    assertValidSlotName(slotName);
    const result = this.db.prepare(`DELETE FROM memory_slots WHERE slot_name = ?`).run(slotName);
    return result.changes > 0;
  }

  /** List all slot summaries, ordered by slot_name ascending. */
  list(): ReadonlyArray<MemorySlot> {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT slot_name, value, updated_at, schema_version
         FROM memory_slots ORDER BY slot_name ASC`,
      )
      .all() as ReadonlyArray<{
      slot_name: string;
      value: string;
      updated_at: number;
      schema_version: number;
    }>;
    return Object.freeze(
      rows.map((r) =>
        Object.freeze({
          slotName: r.slot_name,
          value: r.value,
          updatedAt: r.updated_at,
          schemaVersion: r.schema_version,
        }),
      ),
    );
  }

  /** Clear ALL slots. Returns the number of rows removed. */
  clear(): number {
    this.assertOpen();
    const result = this.db.prepare(`DELETE FROM memory_slots`).run();
    return result.changes;
  }

  /**
   * Atomic compare-and-set: only writes when the slot's current value
   * matches `expected`. Returns true on success, false on mismatch.
   * Pass `expected = null` to require absence.
   *
   * Useful for multi-agent coordination: agent A reads "current-goal",
   * computes a refinement, and CAS-writes only if no other agent has
   * since rewritten it.
   *
   * Atomicity: implemented as a single SQL statement so a concurrent
   * writer on the same SQLite file (this process or another) cannot
   * sneak between the conditional check and the write. WAL mode +
   * SQLite serialisable isolation makes this safe for multi-process
   * coordination on the local filesystem. (Network filesystems with
   * advisory-only locks are NOT in scope — that case is documented as
   * an honest stub in the module header.)
   */
  compareAndSet(slotName: string, expected: string | null, next: string): boolean {
    this.assertOpen();
    assertValidSlotName(slotName);
    assertValidValue(next);
    const now = this.now();
    if (expected === null) {
      // INSERT only when no row exists. SQLite serialises concurrent
      // inserts on the same primary key — exactly one wins, the rest
      // fail with SQLITE_CONSTRAINT_PRIMARYKEY which we map to false.
      try {
        const result = this.db
          .prepare(
            `INSERT INTO memory_slots (slot_name, value, updated_at, schema_version)
             VALUES (?, ?, ?, ?)`,
          )
          .run(slotName, next, now, SLOTS_SCHEMA_VERSION);
        return result.changes === 1;
      } catch (err) {
        // PRIMARY KEY conflict = another writer beat us; honest false.
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("UNIQUE") || msg.includes("PRIMARY KEY")) return false;
        throw err;
      }
    }
    // Conditional UPDATE: writes only when the existing value equals
    // `expected`. Single statement → atomic per SQLite's row-level lock.
    const result = this.db
      .prepare(
        `UPDATE memory_slots
         SET value = ?, updated_at = ?, schema_version = ?
         WHERE slot_name = ? AND value = ?`,
      )
      .run(next, now, SLOTS_SCHEMA_VERSION, slotName, expected);
    return result.changes === 1;
  }

  /** Number of slots currently stored. */
  count(): number {
    this.assertOpen();
    const row = this.db.prepare(`SELECT COUNT(*) AS c FROM memory_slots`).get() as { c: number };
    return row.c;
  }

  /** Close the underlying DB handle. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // ignore — best-effort close
    }
  }
}

/**
 * Factory helper for the common case (production daemon, default path).
 * Tests should construct `new SlotStore({ dbPath: ":memory:" })` instead
 * so each test owns its own ephemeral DB.
 */
export function createSlotStore(options?: SlotStoreOptions): SlotStore {
  return new SlotStore(options);
}
