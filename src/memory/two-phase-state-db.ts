import { dirname } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import Database from "better-sqlite3";

export interface PhaseTwoLease {
  readonly owner: string;
  readonly leaseExpiresAt: number;
}

export interface PhaseTwoState {
  readonly watermark: number;
  readonly lease: PhaseTwoLease | null;
}

interface PhaseTwoStateRow {
  readonly watermark: number;
  readonly lease_owner: string | null;
  readonly lease_expires_at: number | null;
}

/**
 * SQLite state DB for Codex-style two-phase memory consolidation.
 *
 * The stage/memory payloads can live in any MemoryStore implementation; this
 * DB owns the cross-process coordination state: a phase-2 lease and a durable
 * watermark. Lease claiming is atomic so two daemon/scheduler workers cannot
 * consolidate the same staged facts concurrently.
 */
export class TwoPhaseMemoryStateDb {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS memory_phase2_state (
          id TEXT PRIMARY KEY CHECK (id = 'singleton'),
          watermark INTEGER NOT NULL,
          lease_owner TEXT,
          lease_expires_at INTEGER
        )`,
      )
      .run();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO memory_phase2_state
          (id, watermark, lease_owner, lease_expires_at)
         VALUES ('singleton', 0, NULL, NULL)`,
      )
      .run();
  }

  getState(now: number = Date.now()): PhaseTwoState {
    const row = this.row();
    const lease =
      row.lease_owner && row.lease_expires_at && row.lease_expires_at > now
        ? { owner: row.lease_owner, leaseExpiresAt: row.lease_expires_at }
        : null;
    return { watermark: row.watermark, lease };
  }

  claimLease(owner: string, ttlMs: number, now: number = Date.now()): PhaseTwoLease | null {
    if (!owner) throw new Error("TwoPhaseMemoryStateDb.claimLease owner is required");
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error("TwoPhaseMemoryStateDb.claimLease ttlMs must be > 0");
    }
    const expiresAt = now + ttlMs;
    const result = this.db
      .prepare(
        `UPDATE memory_phase2_state
         SET lease_owner = ?, lease_expires_at = ?
         WHERE id = 'singleton'
           AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
      )
      .run(owner, expiresAt, now);
    if (result.changes !== 1) return null;
    return { owner, leaseExpiresAt: expiresAt };
  }

  releaseLease(owner: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE memory_phase2_state
         SET lease_owner = NULL, lease_expires_at = NULL
         WHERE id = 'singleton' AND lease_owner = ?`,
      )
      .run(owner);
    return result.changes === 1;
  }

  updateWatermark(owner: string, watermark: number): void {
    if (!Number.isInteger(watermark) || watermark < 0) {
      throw new Error("TwoPhaseMemoryStateDb.updateWatermark watermark must be >= 0");
    }
    const result = this.db
      .prepare(
        `UPDATE memory_phase2_state
         SET watermark = MAX(watermark, ?)
         WHERE id = 'singleton' AND lease_owner = ?`,
      )
      .run(watermark, owner);
    if (result.changes !== 1) {
      throw new Error(`TwoPhaseMemoryStateDb.updateWatermark requires active lease for ${owner}`);
    }
  }

  close(): void {
    this.db.close();
  }

  private row(): PhaseTwoStateRow {
    const row = this.db
      .prepare(`SELECT watermark, lease_owner, lease_expires_at FROM memory_phase2_state WHERE id = 'singleton'`)
      .get() as PhaseTwoStateRow | undefined;
    if (!row) throw new Error("TwoPhaseMemoryStateDb invariant failed: missing singleton row");
    return row;
  }
}
