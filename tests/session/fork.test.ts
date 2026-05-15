/**
 * Tests for `src/session/fork.ts` — the session-fork primitive.
 *
 * Covers the six required scenarios:
 *   1. happy path        — fork a fixture session, verify new row + messages
 *   2. atomicity         — fork into a read-only DB file fails cleanly
 *   3. not-found         — missing source session
 *   4. no-checkpoint     — source without any checkpoint
 *   5. label preserved   — when `label` is supplied
 *   6. message-count     — count matches messages up to checkpoint
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, platform } from "node:os";
import Database from "better-sqlite3";
import { forkSession, type ForkRequest } from "../../src/session/fork.js";

const SCHEMA_SQL = `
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
`;

function seedFixture(
  wotannDir: string,
  opts: {
    readonly sessionId: string;
    readonly checkpointId: string | null;
    readonly messages: ReadonlyArray<{
      readonly seq: number;
      readonly role: string;
      readonly content: string;
      readonly isCheckpoint?: boolean;
    }>;
    readonly label?: string;
  },
): void {
  const dbPath = join(wotannDir, "sessions.db");
  const db = new Database(dbPath);
  try {
    const runSchema = db.exec.bind(db);
    runSchema(SCHEMA_SQL);
    db.prepare(
      "INSERT INTO sessions (id, label, last_checkpoint, created_at, source_session) VALUES (?, ?, ?, ?, ?)",
    ).run(opts.sessionId, opts.label ?? null, opts.checkpointId, Date.now(), null);

    const insertMsg = db.prepare(
      "INSERT INTO messages (session_id, seq, role, content, checkpoint_id) VALUES (?, ?, ?, ?, ?)",
    );
    for (const m of opts.messages) {
      insertMsg.run(
        opts.sessionId,
        m.seq,
        m.role,
        m.content,
        m.isCheckpoint ? opts.checkpointId : null,
      );
    }
  } finally {
    db.close();
  }
}

function readSession(
  wotannDir: string,
  sessionId: string,
): {
  readonly id: string;
  readonly label: string | null;
  readonly last_checkpoint: string | null;
  readonly source_session: string | null;
} | null {
  const db = new Database(join(wotannDir, "sessions.db"));
  try {
    const row = db
      .prepare(
        "SELECT id, label, last_checkpoint, source_session FROM sessions WHERE id = ?",
      )
      .get(sessionId) as
      | {
          readonly id: string;
          readonly label: string | null;
          readonly last_checkpoint: string | null;
          readonly source_session: string | null;
        }
      | undefined;
    return row ?? null;
  } finally {
    db.close();
  }
}

function readMessages(
  wotannDir: string,
  sessionId: string,
): ReadonlyArray<{
  readonly seq: number;
  readonly role: string;
  readonly content: string;
  readonly checkpoint_id: string | null;
}> {
  const db = new Database(join(wotannDir, "sessions.db"));
  try {
    return db
      .prepare(
        "SELECT seq, role, content, checkpoint_id FROM messages WHERE session_id = ? ORDER BY seq ASC",
      )
      .all(sessionId) as ReadonlyArray<{
      readonly seq: number;
      readonly role: string;
      readonly content: string;
      readonly checkpoint_id: string | null;
    }>;
  } finally {
    db.close();
  }
}

describe("forkSession", () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "wotann-fork-test-"));
  });

  afterEach(() => {
    try {
      chmodSync(join(workDir, "sessions.db"), 0o644);
    } catch {
      /* file may not exist */
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  it("happy path: forks a fixture session and copies its messages", async () => {
    seedFixture(workDir, {
      sessionId: "src-001",
      checkpointId: "ckpt-A",
      messages: [
        { seq: 0, role: "user", content: "hi" },
        { seq: 1, role: "assistant", content: "hello" },
        { seq: 2, role: "user", content: "checkpoint here", isCheckpoint: true },
      ],
    });

    const req: ForkRequest = {
      sourceSessionId: "src-001",
      wotannDir: workDir,
    };
    const result = await forkSession(req);

    expect(result.ok).toBe(true);
    expect(result.newSessionId).toBeDefined();
    expect(result.sourceCheckpoint).toBe("ckpt-A");
    expect(result.messageCount).toBe(3);

    const newRow = readSession(workDir, result.newSessionId!);
    expect(newRow).not.toBeNull();
    expect(newRow!.last_checkpoint).toBe("ckpt-A");
    expect(newRow!.source_session).toBe("src-001");

    const copied = readMessages(workDir, result.newSessionId!);
    expect(copied).toHaveLength(3);
    expect(copied[0]).toMatchObject({ seq: 0, role: "user", content: "hi" });
    expect(copied[2]).toMatchObject({
      seq: 2,
      role: "user",
      content: "checkpoint here",
      checkpoint_id: "ckpt-A",
    });
  });

  it("atomicity: forking into a read-only DB file returns a clean error", async () => {
    if (platform() === "win32") {
      return;
    }
    seedFixture(workDir, {
      sessionId: "src-002",
      checkpointId: "ckpt-B",
      messages: [{ seq: 0, role: "user", content: "msg", isCheckpoint: true }],
    });
    chmodSync(join(workDir, "sessions.db"), 0o444);

    const result = await forkSession({
      sourceSessionId: "src-002",
      wotannDir: workDir,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).toMatch(/fork failed|readonly|read-only/i);
  });

  it("not-found: missing source session returns a typed error envelope", async () => {
    const result = await forkSession({
      sourceSessionId: "does-not-exist",
      wotannDir: workDir,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("session not found");
    expect(result.newSessionId).toBeUndefined();
  });

  it("no-checkpoint: source without any checkpoint returns a typed error", async () => {
    seedFixture(workDir, {
      sessionId: "src-003",
      checkpointId: null,
      messages: [{ seq: 0, role: "user", content: "no checkpoint here" }],
    });

    const result = await forkSession({
      sourceSessionId: "src-003",
      wotannDir: workDir,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("no checkpoint to fork from");
    expect(result.newSessionId).toBeUndefined();
  });

  it("label is preserved when provided", async () => {
    seedFixture(workDir, {
      sessionId: "src-004",
      checkpointId: "ckpt-D",
      label: "original-label",
      messages: [{ seq: 0, role: "user", content: "head", isCheckpoint: true }],
    });

    const result = await forkSession({
      sourceSessionId: "src-004",
      wotannDir: workDir,
      label: "try-CQRS",
    });

    expect(result.ok).toBe(true);
    const newRow = readSession(workDir, result.newSessionId!);
    expect(newRow!.label).toBe("try-CQRS");
  });

  it("message-count matches the source thread up to the checkpoint", async () => {
    seedFixture(workDir, {
      sessionId: "src-005",
      checkpointId: "ckpt-E",
      messages: [
        { seq: 0, role: "user", content: "a" },
        { seq: 1, role: "assistant", content: "b" },
        { seq: 2, role: "user", content: "c", isCheckpoint: true },
        { seq: 3, role: "assistant", content: "d (after checkpoint)" },
        { seq: 4, role: "user", content: "e (after checkpoint)" },
      ],
    });

    const result = await forkSession({
      sourceSessionId: "src-005",
      wotannDir: workDir,
    });

    expect(result.ok).toBe(true);
    expect(result.messageCount).toBe(3);

    const copied = readMessages(workDir, result.newSessionId!);
    expect(copied).toHaveLength(3);
    expect(copied.map((m) => m.content)).toEqual(["a", "b", "c"]);
  });

  it("falls back to source label when no label override is supplied", async () => {
    seedFixture(workDir, {
      sessionId: "src-006",
      checkpointId: "ckpt-F",
      label: "inherited-label",
      messages: [{ seq: 0, role: "user", content: "head", isCheckpoint: true }],
    });

    const result = await forkSession({
      sourceSessionId: "src-006",
      wotannDir: workDir,
    });

    expect(result.ok).toBe(true);
    const newRow = readSession(workDir, result.newSessionId!);
    expect(newRow!.label).toBe("inherited-label");
  });
});
