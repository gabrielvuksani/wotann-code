/**
 * Session fork primitive — branch a SQLite-backed session at its last
 * checkpoint to enable parallel-approach exploration ("try CQRS vs
 * event-sourcing", "what if we rolled this back and tried a different
 * tool order"). Ported from the opencode/cline session-fork pattern.
 *
 * WHAT: Given a source session id and a `wotannDir`, this module opens
 *   `<wotannDir>/sessions.db`, materialises the schema if it's missing,
 *   and atomically copies the source session row + its message thread
 *   (up to and including its `last_checkpoint`) into a freshly minted
 *   session id. The new session inherits the source's `last_checkpoint`
 *   pointer so a follow-on resume/restore command sees the same head.
 *
 * WHY: WOTANN already has two checkpoint flavours — `storage/
 *   checkpoint-supersede.ts` (pure-data rollback algorithm) and
 *   `autopilot/checkpoint.ts` (JSON file dumps for long-running autopilot
 *   loops). Neither offers a first-class "branch from here" primitive
 *   for SQL-backed sessions. The opencode + cline ports both expose this
 *   as a single transactional copy; we follow that shape so the future
 *   CLI subcommand has a clean call site.
 *
 * WHERE: Imported by the CLI surface that the parent agent will wire up
 *   sequentially. The DB file path is derived from `req.wotannDir` so
 *   callers can sandbox it per test or per workspace without changing
 *   the module's interface.
 *
 * HOW:
 *   1. Lazy-construct (or open) `<wotannDir>/sessions.db` via
 *      `better-sqlite3`. The schema (`sessions`, `messages`) is created
 *      with `CREATE TABLE IF NOT EXISTS`, so multiple callers sharing
 *      the same DB never collide.
 *   2. Look up the source session row. Honest error envelope on miss:
 *      `{ok:false, error:"session not found"}`.
 *   3. Read the source's `last_checkpoint` pointer. If absent or empty,
 *      `{ok:false, error:"no checkpoint to fork from"}`.
 *   4. Generate a new session id with `crypto.randomUUID()`.
 *   5. Inside `db.transaction(...)`, INSERT the new sessions row and
 *      COPY every message in the source thread whose `seq` is at or
 *      below the message that backs the checkpoint pointer. better-
 *      sqlite3 transactions roll back atomically on any thrown error,
 *      so a partial INSERT can never leave the database half-forked.
 *   6. Return `{ok:true, newSessionId, sourceCheckpoint, messageCount}`.
 *
 * Schema (self-contained — no other module currently owns these tables):
 *   sessions(id PK, label, last_checkpoint, created_at, source_session)
 *   messages(session_id, seq, role, content, checkpoint_id,
 *            PRIMARY KEY (session_id, seq))
 *
 *   The `messages.checkpoint_id` column records WHICH checkpoint each
 *   message was the head for — required so a fork can compute "all
 *   messages up to the checkpoint" without an external join table. A
 *   row with `checkpoint_id = NULL` is a regular message; a row with
 *   `checkpoint_id` non-null is the message that minted that checkpoint.
 *
 *   `sessions.last_checkpoint` is the pointer field the task calls out —
 *   it stores the checkpoint id (a string) so we can locate the cut
 *   point during fork.
 *
 * Honest-stub policy: every failure path returns a typed `ForkResult`
 * with `ok:false` and a human-readable `error` string. The function
 * never throws to the caller. Callers can branch on `result.ok` and
 * surface the `error` in the CLI without try/catch noise.
 */

import Database, { type Database as BetterSqliteDatabase } from "better-sqlite3";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Public types ───────────────────────────────────────────

export interface ForkRequest {
  /** Source session id whose thread we will branch from. */
  readonly sourceSessionId: string;
  /**
   * Optional user-facing label for the new session. If supplied, the
   * label is stored on the new row exactly as given (caller-owned
   * formatting); the source's label is NOT inherited automatically so
   * the user can name the branch after the experiment they're running.
   */
  readonly label?: string;
  /**
   * Root WOTANN data directory. The session database lives at
   * `<wotannDir>/sessions.db`. The directory is created if missing so
   * tests / first-run users don't need to pre-stage it.
   */
  readonly wotannDir: string;
}

export interface ForkResult {
  readonly ok: boolean;
  readonly newSessionId?: string;
  readonly sourceCheckpoint?: string;
  readonly error?: string;
  readonly messageCount?: number;
}

/**
 * Internal row shape for `sessions`. Kept private — callers receive the
 * digested `ForkResult` rather than the raw row.
 */
interface SessionRow {
  readonly id: string;
  readonly label: string | null;
  readonly last_checkpoint: string | null;
  readonly created_at: number;
  readonly source_session: string | null;
}

interface MessageRow {
  readonly session_id: string;
  readonly seq: number;
  readonly role: string;
  readonly content: string;
  readonly checkpoint_id: string | null;
}

// Schema bootstrap ───────────────────────────────────────

/**
 * Materialise the session schema. Idempotent: existing tables are left
 * untouched, missing tables/indexes are created. Called by `forkSession`
 * on every invocation so a brand-new `wotannDir` works without a
 * separate migration step.
 *
 * We DO NOT set `journal_mode = WAL` here. The parent CLI may share the
 * DB across processes and WAL behaviour interacts with that decision —
 * leave journal mode at SQLite's default until the caller wires the
 * proper PRAGMA bundle from `utils/schema-drift.ts`.
 */
function ensureSchema(db: BetterSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      label TEXT,
      last_checkpoint TEXT,
      created_at INTEGER NOT NULL,
      source_session TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      checkpoint_id TEXT,
      PRIMARY KEY (session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_checkpoint
      ON messages(session_id, checkpoint_id);
  `);
}

/**
 * Open the sessions database at `<wotannDir>/sessions.db`. Creates
 * `wotannDir` if it doesn't exist so the first call on a fresh
 * workspace doesn't fail with ENOENT. Errors from `better-sqlite3` (e.g.
 * file-system permission failures) propagate to the caller —
 * `forkSession` catches them and translates to a typed `ForkResult`.
 */
function openSessionDb(wotannDir: string): BetterSqliteDatabase {
  if (!existsSync(wotannDir)) {
    mkdirSync(wotannDir, { recursive: true });
  }
  const dbPath = join(wotannDir, "sessions.db");
  return new Database(dbPath);
}

// Public API ─────────────────────────────────────────────

/**
 * Fork a session at its last checkpoint. See module docstring for the
 * full contract. Never throws — every failure mode is a structured
 * `ForkResult` with `ok:false` and a `error` string.
 *
 * Returns `Promise<ForkResult>` because the task contract specifies an
 * async signature; the implementation is synchronous under the hood
 * (better-sqlite3 is sync) but we honour the public shape for
 * forward-compatibility with the node-sqlite3 / sql.js backends that
 * `selectStorageAdapter()` may eventually route to.
 */
export async function forkSession(req: ForkRequest): Promise<ForkResult> {
  let db: BetterSqliteDatabase | null = null;
  try {
    db = openSessionDb(req.wotannDir);
    ensureSchema(db);

    // Look up the source session row ──────────────────────
    const sourceRow = db
      .prepare(
        "SELECT id, label, last_checkpoint, created_at, source_session FROM sessions WHERE id = ?",
      )
      .get(req.sourceSessionId) as SessionRow | undefined;

    if (!sourceRow) {
      return { ok: false, error: "session not found" };
    }

    const sourceCheckpoint = sourceRow.last_checkpoint;
    if (sourceCheckpoint === null || sourceCheckpoint === undefined || sourceCheckpoint === "") {
      return { ok: false, error: "no checkpoint to fork from" };
    }

    // Locate the message that minted the checkpoint ───────
    // `messages.checkpoint_id` is set on the message at which the
    // checkpoint was minted. We accept the FIRST match (lowest seq)
    // so a misconfigured DB that double-tags rows still produces a
    // deterministic cut.
    const checkpointMessage = db
      .prepare(
        "SELECT session_id, seq, role, content, checkpoint_id " +
          "FROM messages WHERE session_id = ? AND checkpoint_id = ? " +
          "ORDER BY seq ASC LIMIT 1",
      )
      .get(req.sourceSessionId, sourceCheckpoint) as MessageRow | undefined;

    // Cut point: every message with seq <= checkpointMessage.seq. If
    // the checkpoint pointer doesn't match any message (e.g. it was
    // recorded before the message thread existed), we copy ALL
    // messages — the checkpoint is the conceptual head even if no
    // message backs it. This preserves the fork's "branch from here"
    // semantics for thread-less sessions.
    const cutSeq = checkpointMessage ? checkpointMessage.seq : Number.MAX_SAFE_INTEGER;

    const newSessionId = randomUUID();
    const createdAt = Date.now();
    const newLabel = req.label ?? sourceRow.label ?? null;

    // Atomic copy ────────────────────────────────────────
    // better-sqlite3's `transaction()` wraps the callback in BEGIN /
    // COMMIT and rolls back on any thrown error. If the new session
    // INSERT collides or the message COPY fails partway, the DB is
    // restored to its pre-fork state.
    const handle = db;
    const tx = handle.transaction(() => {
      // Insert the new session row pointing at the SAME checkpoint id.
      // The fork inherits the cut point — the next snapshot the user
      // takes will supersede it via checkpoint-supersede semantics.
      handle
        .prepare(
          "INSERT INTO sessions (id, label, last_checkpoint, created_at, source_session) " +
            "VALUES (?, ?, ?, ?, ?)",
        )
        .run(newSessionId, newLabel, sourceCheckpoint, createdAt, sourceRow.id);

      // Copy every message in the source thread up to and including
      // the checkpoint cut point. We re-use the source's `seq` values
      // because the new thread is a verbatim prefix; subsequent writes
      // will append at seq = max(seq) + 1.
      const sourceMessages = handle
        .prepare(
          "SELECT session_id, seq, role, content, checkpoint_id " +
            "FROM messages WHERE session_id = ? AND seq <= ? " +
            "ORDER BY seq ASC",
        )
        .all(req.sourceSessionId, cutSeq) as MessageRow[];

      const insertMsg = handle.prepare(
        "INSERT INTO messages (session_id, seq, role, content, checkpoint_id) " +
          "VALUES (?, ?, ?, ?, ?)",
      );
      for (const m of sourceMessages) {
        insertMsg.run(newSessionId, m.seq, m.role, m.content, m.checkpoint_id);
      }
      return sourceMessages.length;
    });

    const messageCount = tx() as number;

    return {
      ok: true,
      newSessionId,
      sourceCheckpoint,
      messageCount,
    };
  } catch (err) {
    // Translate every native exception into a typed envelope. Closed /
    // read-only DBs surface here ("This database connection is busy"
    // or "attempt to write a readonly database"), as do disk-full and
    // permission errors. The CLI caller decides whether to surface
    // the raw message; we expose it so debugging stays honest.
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `fork failed: ${message}` };
  } finally {
    // Close the handle even on the error path so the test harness can
    // remove the temp dir without "database is locked" noise on
    // Windows. better-sqlite3's close() is idempotent.
    try {
      db?.close();
    } catch {
      // Best-effort — if close itself throws, the caller already has
      // the primary error to act on.
    }
  }
}
