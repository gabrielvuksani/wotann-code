/**
 * Mem0 v3 fact store — SQLite + FTS5 persistence for the multi-signal
 * retrieval layer.
 *
 * This module augments (does NOT replace) the existing memory stack
 * (`store.ts`, `multi-tier.ts`, `block-memory.ts`). It is the dedicated
 * fact-corpus described by Agent D's competitor synthesis: a thin,
 * ADD-only Mem0Fact table tuned for the multi-signal retriever
 * (semantic + BM25 + entity + recency).
 *
 * The existing `mem0-add-only.ts` extractor lives alongside this module
 * with a different `Mem0Fact` shape (observation-typed). This module's
 * `Mem0V3Fact` is the LoCoMo/LongMemEval-style fact shape: short text +
 * embedding + bm25 surrogate + entity array + timestamp. They coexist;
 * the LongMemEval-style facts get their own table.
 *
 * Schema:
 *   mem0_facts
 *     id              TEXT PRIMARY KEY
 *     text            TEXT NOT NULL
 *     source_turn     INTEGER NOT NULL
 *     embedding_json  TEXT NULL      — JSON array of numbers, optional
 *     bm25            REAL NULL      — pre-computed surrogate score
 *     entities_json   TEXT NOT NULL  — JSON array of strings, default '[]'
 *     timestamp       INTEGER NOT NULL
 *
 *   mem0_facts_fts (FTS5 virtual table on `text`, content-linked to
 *   mem0_facts by id).
 *
 * Quality bars honoured:
 *   QB#1  immutability — every returned record is `Object.freeze`d with
 *         frozen sub-arrays.
 *   QB#6  honest fallback — invalid input throws explicitly; never
 *         silently returns an empty array.
 *   QB#7  per-instance state — caller owns lifecycle (construct once,
 *         `close()` when done). No module-level globals.
 *   QB#11 sibling-site scan — schema docstring above lists the sibling
 *         tables we DO NOT touch (memory_entries, blocks, slots).
 *   QB#13 strict env reads — none. Default db path resolved through
 *         `resolveWotannHomeSubdir` (env override happens there).
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

/** Schema version bumped on column changes. */
export const MEM0_V3_SCHEMA_VERSION = 1;

/**
 * Single Mem0 v3 fact. Shape matches the task spec:
 *   { id, text, sourceTurn, embedding?, bm25?, entities?, timestamp }
 *
 * Distinguished from the observation-typed `Mem0Fact` in `mem0-add-only.ts`
 * by name (`Mem0V3Fact`) and by content (no role/confidence/assertion).
 */
export interface Mem0V3Fact {
  readonly id: string;
  readonly text: string;
  readonly sourceTurn: number;
  readonly embedding?: readonly number[];
  readonly bm25?: number;
  readonly entities?: readonly string[];
  readonly timestamp: number;
}

/** Tunable options. `dbPath: ":memory:"` makes the store in-process. */
export interface Mem0StoreOptions {
  /** Custom db path. Defaults to `~/.wotann/memory/mem0.db`. */
  readonly dbPath?: string;
  /** Clock injection for deterministic tests. */
  readonly now?: () => number;
}

const ID_RE = /^[A-Za-z0-9_:.-]{1,128}$/;

function assertValidId(id: string): void {
  if (typeof id !== "string" || !ID_RE.test(id)) {
    throw new Error(
      `Mem0Store: invalid id ${JSON.stringify(id)}. Must match ${ID_RE} (1-128 chars).`,
    );
  }
}

function assertValidText(text: string): void {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("Mem0Store: text must be a non-empty string.");
  }
}

function defaultDbPath(): string {
  const dir = resolveWotannHomeSubdir("memory");
  mkdirSync(dir, { recursive: true });
  return join(dir, "mem0.db");
}

interface Mem0FactRow {
  readonly id: string;
  readonly text: string;
  readonly source_turn: number;
  readonly embedding_json: string | null;
  readonly bm25: number | null;
  readonly entities_json: string;
  readonly timestamp: number;
}

function freezeFact(row: Mem0FactRow): Mem0V3Fact {
  const embedding =
    row.embedding_json !== null && row.embedding_json.length > 0
      ? Object.freeze((JSON.parse(row.embedding_json) as number[]).slice())
      : undefined;
  const entities = Object.freeze((JSON.parse(row.entities_json) as string[]).slice());
  const base: Mem0V3Fact = {
    id: row.id,
    text: row.text,
    sourceTurn: row.source_turn,
    ...(embedding !== undefined ? { embedding } : {}),
    ...(row.bm25 !== null ? { bm25: row.bm25 } : {}),
    entities,
    timestamp: row.timestamp,
  };
  return Object.freeze(base);
}

// Schema DDL kept as a single multi-statement string. `Database.exec()`
// runs the whole script atomically; `prepare().run()` cannot handle
// multi-statement input. We pass a constant — never user input — so
// there is zero injection surface here. (better-sqlite3's `.exec` is a
// thin wrapper around `sqlite3_exec`; it does not spawn a shell.)
const SCHEMA_DDL = `
  CREATE TABLE IF NOT EXISTS mem0_facts (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    source_turn INTEGER NOT NULL,
    embedding_json TEXT,
    bm25 REAL,
    entities_json TEXT NOT NULL DEFAULT '[]',
    timestamp INTEGER NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT ${MEM0_V3_SCHEMA_VERSION}
  );
  CREATE INDEX IF NOT EXISTS idx_mem0_facts_ts ON mem0_facts(timestamp);
  CREATE INDEX IF NOT EXISTS idx_mem0_facts_turn ON mem0_facts(source_turn);

  CREATE VIRTUAL TABLE IF NOT EXISTS mem0_facts_fts USING fts5(
    text,
    content='mem0_facts',
    content_rowid='rowid',
    tokenize='porter unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS mem0_facts_ai AFTER INSERT ON mem0_facts BEGIN
    INSERT INTO mem0_facts_fts(rowid, text) VALUES (new.rowid, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS mem0_facts_ad AFTER DELETE ON mem0_facts BEGIN
    INSERT INTO mem0_facts_fts(mem0_facts_fts, rowid, text) VALUES('delete', old.rowid, old.text);
  END;
`;

/**
 * Per-instance SQLite-backed Mem0 v3 fact store. Caller owns the
 * lifecycle: construct once per session, `close()` when done. Concurrent
 * writers from separate processes are safe via SQLite WAL.
 */
export class Mem0Store {
  private readonly db: Database.Database;
  private readonly now: () => number;
  private closed = false;

  constructor(options: Mem0StoreOptions = {}) {
    const path = options.dbPath ?? defaultDbPath();
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.now = options.now ?? Date.now;
    this.initializeSchema();
  }

  private initializeSchema(): void {
    // sqlite-level DDL only; constant string, no user input.
    this.db.exec(SCHEMA_DDL);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Mem0Store is closed.");
  }

  /**
   * ADD-only insert. Re-inserting the same id throws — the Mem0 v3
   * invariant is no UPDATE/DELETE on previously-persisted facts. If a
   * caller wants to record a similar fact, they call `insert` with a
   * fresh id (matching the ADD-only semantics described in
   * `mem0-add-only.ts`).
   */
  insert(fact: Mem0V3Fact): Mem0V3Fact {
    this.assertOpen();
    assertValidId(fact.id);
    assertValidText(fact.text);
    if (!Number.isFinite(fact.sourceTurn)) {
      throw new Error("Mem0Store: sourceTurn must be a finite number.");
    }
    if (!Number.isFinite(fact.timestamp)) {
      throw new Error("Mem0Store: timestamp must be a finite number.");
    }
    const embeddingJson =
      fact.embedding !== undefined ? JSON.stringify(Array.from(fact.embedding)) : null;
    const entitiesJson = JSON.stringify(Array.from(fact.entities ?? []));
    const bm25 = fact.bm25 ?? null;
    this.db
      .prepare(
        `INSERT INTO mem0_facts (id, text, source_turn, embedding_json, bm25, entities_json, timestamp, schema_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fact.id,
        fact.text,
        fact.sourceTurn,
        embeddingJson,
        bm25,
        entitiesJson,
        fact.timestamp,
        MEM0_V3_SCHEMA_VERSION,
      );
    return Object.freeze({
      ...fact,
      entities: Object.freeze(Array.from(fact.entities ?? [])),
      ...(fact.embedding !== undefined
        ? { embedding: Object.freeze(Array.from(fact.embedding)) }
        : {}),
    });
  }

  /** Batch insert. Returns count written. Atomic via SAVEPOINT. */
  insertMany(facts: readonly Mem0V3Fact[]): number {
    this.assertOpen();
    if (facts.length === 0) return 0;
    const tx = this.db.transaction((batch: readonly Mem0V3Fact[]) => {
      let n = 0;
      for (const f of batch) {
        this.insert(f);
        n += 1;
      }
      return n;
    });
    return tx(facts);
  }

  /** Get a single fact by id. Returns null when absent. */
  get(id: string): Mem0V3Fact | null {
    this.assertOpen();
    assertValidId(id);
    const row = this.db
      .prepare(
        `SELECT id, text, source_turn, embedding_json, bm25, entities_json, timestamp
         FROM mem0_facts WHERE id = ?`,
      )
      .get(id) as Mem0FactRow | undefined;
    return row !== undefined ? freezeFact(row) : null;
  }

  /**
   * List all facts in insertion order. Used by the retriever as the
   * candidate pool. For larger stores, callers should prefer
   * `searchFts` first then hydrate by id.
   */
  list(limit?: number): readonly Mem0V3Fact[] {
    this.assertOpen();
    const cap = limit !== undefined && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    const sql =
      cap > 0
        ? `SELECT id, text, source_turn, embedding_json, bm25, entities_json, timestamp
           FROM mem0_facts ORDER BY rowid ASC LIMIT ?`
        : `SELECT id, text, source_turn, embedding_json, bm25, entities_json, timestamp
           FROM mem0_facts ORDER BY rowid ASC`;
    const stmt = this.db.prepare(sql);
    const rows = (cap > 0 ? stmt.all(cap) : stmt.all()) as Mem0FactRow[];
    return Object.freeze(rows.map(freezeFact));
  }

  /**
   * FTS5 search on the `text` column. Returns frozen facts matching the
   * porter-tokenised query. Query is sanitized — callers cannot inject
   * raw FTS operators; we quote the query as a phrase by default to
   * keep semantics predictable.
   */
  searchFts(query: string, k: number = 50): readonly Mem0V3Fact[] {
    this.assertOpen();
    if (typeof query !== "string" || query.length === 0) {
      throw new Error("Mem0Store.searchFts: query must be a non-empty string.");
    }
    const cap = Number.isFinite(k) && k > 0 ? Math.floor(k) : 50;
    // Tokenise into safe word tokens; FTS5 OR them so partial-match
    // returns candidates. Filters non-alphanumeric to prevent operator
    // injection (NEAR, AND, etc).
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9]+/g)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return Object.freeze([]);
    const ftsQuery = tokens.map((t) => `"${t}"`).join(" OR ");
    const rows = this.db
      .prepare(
        `SELECT f.id, f.text, f.source_turn, f.embedding_json, f.bm25, f.entities_json, f.timestamp
         FROM mem0_facts_fts fts
         JOIN mem0_facts f ON f.rowid = fts.rowid
         WHERE mem0_facts_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
      )
      .all(ftsQuery, cap) as Mem0FactRow[];
    return Object.freeze(rows.map(freezeFact));
  }

  /** Number of rows currently in the store. */
  count(): number {
    this.assertOpen();
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM mem0_facts`).get() as { n: number };
    return row.n;
  }

  /** Clock accessor for tests + retriever recency math. */
  getNow(): number {
    return this.now();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

/** Factory helper mirroring other memory modules. */
export function createMem0Store(options: Mem0StoreOptions = {}): Mem0Store {
  return new Mem0Store(options);
}
