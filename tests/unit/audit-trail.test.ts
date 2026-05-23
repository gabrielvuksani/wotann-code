import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { AuditTrail } from "../../src/telemetry/audit-trail.js";
import { getTierModel } from "../_helpers/model-tier.js";

describe("Audit Trail", () => {
  let trail: AuditTrail;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-audit-test-"));
    trail = new AuditTrail(join(tempDir, "audit.db"));
  });

  afterEach(() => {
    trail.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("records an action", () => {
    trail.record({
      id: "act-1",
      sessionId: "s1",
      timestamp: "2026-04-01T12:00:00Z",
      tool: "Read",
      riskLevel: "low",
      success: true,
    });

    expect(trail.getCount()).toBe(1);
  });

  it("queries by tool name", () => {
    trail.record({ id: "a1", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z", tool: "Read", riskLevel: "low", success: true });
    trail.record({ id: "a2", sessionId: "s1", timestamp: "2026-04-01T12:01:00Z", tool: "Write", riskLevel: "medium", success: true });
    trail.record({ id: "a3", sessionId: "s1", timestamp: "2026-04-01T12:02:00Z", tool: "Read", riskLevel: "low", success: true });

    const reads = trail.query({ tool: "Read" });
    expect(reads.length).toBe(2);
    expect(reads.every((e) => e.tool === "Read")).toBe(true);
  });

  it("queries by date prefix", () => {
    trail.record({ id: "a1", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z", tool: "Read", riskLevel: "low", success: true });
    trail.record({ id: "a2", sessionId: "s1", timestamp: "2026-04-02T12:00:00Z", tool: "Read", riskLevel: "low", success: true });

    const day1 = trail.query({ date: "2026-04-01" });
    expect(day1.length).toBe(1);
    expect(day1[0]!.id).toBe("a1");
  });

  it("queries by session ID", () => {
    trail.record({ id: "a1", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z", tool: "Read", riskLevel: "low", success: true });
    trail.record({ id: "a2", sessionId: "s2", timestamp: "2026-04-01T12:00:00Z", tool: "Read", riskLevel: "low", success: true });

    const s1Results = trail.query({ sessionId: "s1" });
    expect(s1Results.length).toBe(1);
  });

  it("queries by risk level", () => {
    trail.record({ id: "a1", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z", tool: "Bash", riskLevel: "high", success: true });
    trail.record({ id: "a2", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z", tool: "Read", riskLevel: "low", success: true });

    const highRisk = trail.query({ riskLevel: "high" });
    expect(highRisk.length).toBe(1);
    expect(highRisk[0]!.tool).toBe("Bash");
  });

  it("records token usage and cost", () => {
    // PROVIDER-AGNOSTIC: model id is round-tripped audit data, not asserted
    // for behavior. Wave DH-3: tier helper.
    const { provider: prov, model: mdl } = getTierModel("balanced");
    trail.record({
      id: "a1", sessionId: "s1", timestamp: "2026-04-01T12:00:00Z",
      tool: "Query", riskLevel: "medium", success: true,
      tokensUsed: 1500, costUsd: 0.045, durationMs: 2300,
      model: mdl, provider: prov,
    });

    const entries = trail.query({ tool: "Query" });
    expect(entries[0]!.tokensUsed).toBe(1500);
    expect(entries[0]!.costUsd).toBeCloseTo(0.045);
    expect(entries[0]!.model).toBe(mdl);
  });

  it("verifies entry integrity", () => {
    trail.record({
      id: "integrity-test", sessionId: "s1",
      timestamp: "2026-04-01T12:00:00Z", tool: "Read",
      riskLevel: "low", success: true,
    });

    expect(trail.verifyIntegrity("integrity-test")).toBe(true);
    expect(trail.verifyIntegrity("nonexistent")).toBe(false);
  });

  it("respects query limit", () => {
    for (let i = 0; i < 50; i++) {
      trail.record({
        id: `a${i}`, sessionId: "s1",
        timestamp: `2026-04-01T12:${String(i).padStart(2, "0")}:00Z`,
        tool: "Read", riskLevel: "low", success: true,
      });
    }

    const limited = trail.query({ limit: 10 });
    expect(limited.length).toBe(10);
  });

  it("is append-only (no update/delete methods)", () => {
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(trail));
    expect(methods).not.toContain("update");
    expect(methods).not.toContain("delete");
    expect(methods).not.toContain("remove");
  });

  it("encrypts sensitive input/output fields at rest and decrypts on query", () => {
    const dbPath = join(tempDir, "encrypted.db");
    trail.close();
    trail = new AuditTrail(dbPath, { encryption: { key: "test-key-for-audit-trail" } });

    trail.record({
      id: "encrypted-1",
      sessionId: "s1",
      timestamp: "2026-04-01T12:00:00Z",
      tool: "Bash",
      riskLevel: "high",
      input: "cat ~/.ssh/id_rsa",
      output: "secret-token sk-test-secret-123456789",
      success: true,
    });

    const entries = trail.query({ sessionId: "s1" });
    expect(entries[0]?.input).toBe("cat ~/.ssh/id_rsa");
    expect(entries[0]?.output).toBe("secret-token sk-test-secret-123456789");

    const raw = new Database(dbPath, { readonly: true });
    try {
      const row = raw.prepare("SELECT input, output FROM audit_trail WHERE id = ?").get("encrypted-1") as {
        input: string;
        output: string;
      };
      expect(row.input).toMatch(/^enc:v1:/);
      expect(row.output).toMatch(/^enc:v1:/);
      expect(row.input).not.toContain("id_rsa");
      expect(row.output).not.toContain("sk-test-secret");
    } finally {
      raw.close();
    }
  });

  it("migrates legacy plaintext payload rows to encrypted storage", () => {
    const dbPath = join(tempDir, "legacy.db");
    trail.close();
    const legacy = new Database(dbPath);
    try {
      legacy.exec(`
        CREATE TABLE audit_trail (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          timestamp TEXT NOT NULL,
          tool TEXT NOT NULL,
          agent_id TEXT,
          model TEXT,
          provider TEXT,
          risk_level TEXT NOT NULL DEFAULT 'medium',
          input TEXT,
          output TEXT,
          tokens_used INTEGER,
          cost_usd REAL,
          duration_ms INTEGER,
          success INTEGER NOT NULL DEFAULT 1,
          content_hash TEXT NOT NULL DEFAULT ''
        );
      `);
      legacy
        .prepare(
          "INSERT INTO audit_trail (id, session_id, timestamp, tool, risk_level, input, output, success, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "legacy-1",
          "s1",
          "2026-04-01T12:00:00Z",
          "Write",
          "high",
          "password=hunter2",
          "wrote secret file",
          1,
          "",
        );
    } finally {
      legacy.close();
    }

    trail = new AuditTrail(dbPath, { encryption: { key: "test-key-for-audit-trail" } });
    expect(trail.query({ sessionId: "s1" })[0]?.input).toBe("password=hunter2");

    const raw = new Database(dbPath, { readonly: true });
    try {
      const row = raw.prepare("SELECT input, output FROM audit_trail WHERE id = ?").get("legacy-1") as {
        input: string;
        output: string;
      };
      expect(row.input).toMatch(/^enc:v1:/);
      expect(row.output).toMatch(/^enc:v1:/);
      expect(row.input).not.toContain("hunter2");
      expect(row.output).not.toContain("secret file");
    } finally {
      raw.close();
    }
  });

  it("supports an explicit plaintext mode with honest status", () => {
    const dbPath = join(tempDir, "plain.db");
    trail.close();
    trail = new AuditTrail(dbPath, { encryption: { enabled: false } });
    expect(trail.getEncryptionStatus()).toEqual({ enabled: false, source: "disabled" });

    trail.record({
      id: "plain-1",
      sessionId: "s1",
      timestamp: "2026-04-01T12:00:00Z",
      tool: "Read",
      riskLevel: "low",
      input: "plain input",
      success: true,
    });

    const raw = new Database(dbPath, { readonly: true });
    try {
      const row = raw.prepare("SELECT input FROM audit_trail WHERE id = ?").get("plain-1") as {
        input: string;
      };
      expect(row.input).toBe("plain input");
    } finally {
      raw.close();
    }
  });
});
