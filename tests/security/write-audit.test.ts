/**
 * Tests for src/security/write-audit.ts (singleton audit chain).
 *
 * Coverage strategy:
 *   - getWriteAuditChain returns same instance across calls
 *   - resetWriteAuditChainForTests gives a fresh chain
 *   - recordWrite appends an entry to the chain with expected shape
 *   - recordWrite returns null when WOTANN_WRITE_AUDIT_DISABLED=1
 *   - actor format: `${pid}:${sessionId}` when sessionId provided, else just pid
 *   - Both tool types (hashline_edit, hash_anchored_edit) record correctly
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  getWriteAuditChain,
  resetWriteAuditChainForTests,
  recordWrite,
} from "../../src/security/write-audit.js";

beforeEach(() => {
  resetWriteAuditChainForTests();
  // Make sure env var doesn't leak from a prior test
  delete process.env["WOTANN_WRITE_AUDIT_DISABLED"];
});

afterEach(() => {
  resetWriteAuditChainForTests();
  delete process.env["WOTANN_WRITE_AUDIT_DISABLED"];
});

describe("write-audit - singleton chain", () => {
  it("returns the same instance on repeated getWriteAuditChain calls", () => {
    const a = getWriteAuditChain();
    const b = getWriteAuditChain();
    expect(a).toBe(b);
  });

  it("resetWriteAuditChainForTests gives a fresh chain", () => {
    const a = getWriteAuditChain();
    resetWriteAuditChainForTests();
    const b = getWriteAuditChain();
    expect(a).not.toBe(b);
  });
});

describe("write-audit - recordWrite", () => {
  it("appends an entry with the correct action, file, and SHA fields", () => {
    const entry = recordWrite({
      file: "/tmp/foo.ts",
      shaBefore: "a".repeat(64),
      shaAfter: "b".repeat(64),
      tool: "hashline_edit",
    });
    expect(entry).not.toBeNull();
    expect(entry!.action).toBe("file_write");
    expect(entry!.data["file"]).toBe("/tmp/foo.ts");
    expect(entry!.data["shaBefore"]).toBe("a".repeat(64));
    expect(entry!.data["shaAfter"]).toBe("b".repeat(64));
    expect(entry!.data["tool"]).toBe("hashline_edit");
  });

  it("actor includes sessionId when provided", () => {
    const entry = recordWrite({
      file: "/tmp/foo.ts",
      shaBefore: "0".repeat(64),
      shaAfter: "1".repeat(64),
      tool: "hash_anchored_edit",
      sessionId: "sess-abc",
    });
    expect(entry).not.toBeNull();
    expect(entry!.actor).toContain(":sess-abc");
    expect(entry!.actor).toContain(String(process.pid));
  });

  it("actor is just pid when sessionId is omitted", () => {
    const entry = recordWrite({
      file: "/tmp/foo.ts",
      shaBefore: "0".repeat(64),
      shaAfter: "1".repeat(64),
      tool: "hashline_edit",
    });
    expect(entry).not.toBeNull();
    expect(entry!.actor).toBe(String(process.pid));
  });

  it("returns null when WOTANN_WRITE_AUDIT_DISABLED=1", () => {
    process.env["WOTANN_WRITE_AUDIT_DISABLED"] = "1";
    const entry = recordWrite({
      file: "/tmp/foo.ts",
      shaBefore: "0".repeat(64),
      shaAfter: "1".repeat(64),
      tool: "hashline_edit",
    });
    expect(entry).toBeNull();
  });

  it("appends multiple entries chained via previousHash", () => {
    const first = recordWrite({
      file: "/tmp/a.ts",
      shaBefore: "0".repeat(64),
      shaAfter: "1".repeat(64),
      tool: "hashline_edit",
    });
    const second = recordWrite({
      file: "/tmp/b.ts",
      shaBefore: "1".repeat(64),
      shaAfter: "2".repeat(64),
      tool: "hash_anchored_edit",
    });
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.previousHash).toBe(first!.hash);
  });
});
