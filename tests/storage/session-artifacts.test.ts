/**
 * Tests for `SessionArtifacts` — the Hmbown/DeepSeek-TUI port.
 *
 * Covers:
 *   - spill writes content and returns metadata (path/size/sha)
 *   - read round-trips the spilled content
 *   - list enumerates every artifact in a session
 *   - Different sessions are isolated
 *   - Name sanitisation strips path-traversal attempts
 *   - Invalid session ids are rejected
 *   - Missing session returns empty list / null read
 *   - SHA is deterministic for identical content
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

import {
  SessionArtifacts,
  sanitizeName,
  DEFAULT_SPILL_THRESHOLD_BYTES,
} from "../../src/storage/session-artifacts.js";

function mkRoot(): string {
  const dir = join(tmpdir(), `wotann-session-artifacts-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("SessionArtifacts — spill / read", () => {
  let root: string;
  beforeEach(() => { root = mkRoot(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("writes content and returns metadata", () => {
    const a = new SessionArtifacts({ root });
    const record = a.spill("sess-1", "shell-output.txt", "hello world");

    expect(record.name).toBe("shell-output.txt");
    expect(record.sizeBytes).toBe(Buffer.byteLength("hello world", "utf8"));
    expect(record.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(record.path).toContain(root);
    expect(record.path).toContain("sess-1");
  });

  it("read() round-trips spilled content", () => {
    const a = new SessionArtifacts({ root });
    a.spill("sess-1", "log.txt", "the answer is 42");

    expect(a.read("sess-1", "log.txt")).toBe("the answer is 42");
  });

  it("returns null when reading a missing artifact", () => {
    const a = new SessionArtifacts({ root });
    expect(a.read("sess-1", "missing.txt")).toBeNull();
  });

  it("returns null when reading from a session that doesn't exist", () => {
    const a = new SessionArtifacts({ root });
    expect(a.read("never-existed", "anything.txt")).toBeNull();
  });
});

describe("SessionArtifacts — list", () => {
  let root: string;
  beforeEach(() => { root = mkRoot(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("enumerates every artifact for a session, sorted by name", () => {
    const a = new SessionArtifacts({ root });
    a.spill("sess-1", "z.txt", "Z");
    a.spill("sess-1", "a.txt", "A");
    a.spill("sess-1", "m.txt", "M");

    const list = a.list("sess-1");

    expect(list.length).toBe(3);
    expect(list.map((r) => r.name)).toEqual(["a.txt", "m.txt", "z.txt"]);
  });

  it("isolates artifacts between sessions", () => {
    const a = new SessionArtifacts({ root });
    a.spill("sess-1", "one.txt", "session1");
    a.spill("sess-2", "two.txt", "session2");

    expect(a.list("sess-1").map((r) => r.name)).toEqual(["one.txt"]);
    expect(a.list("sess-2").map((r) => r.name)).toEqual(["two.txt"]);
    // Cross-session read returns null.
    expect(a.read("sess-1", "two.txt")).toBeNull();
  });

  it("returns empty list for an unknown session", () => {
    const a = new SessionArtifacts({ root });
    expect(a.list("nobody-was-here")).toEqual([]);
  });
});

describe("SessionArtifacts — safety", () => {
  let root: string;
  beforeEach(() => { root = mkRoot(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("rejects invalid session ids (path traversal attempts)", () => {
    const a = new SessionArtifacts({ root });
    expect(() => a.spill("../escape", "x.txt", "danger")).toThrow();
    expect(() => a.spill("", "x.txt", "danger")).toThrow();
    expect(() => a.spill("with/slash", "x.txt", "danger")).toThrow();
  });

  it("sanitises names that would escape the session directory", () => {
    const a = new SessionArtifacts({ root });
    const record = a.spill("sess-1", "../etc/passwd", "fake");

    // The dots and slashes were sanitised to underscores; the file lives in
    // the session dir, not in /etc.
    expect(record.name).not.toContain("/");
    expect(record.path).toContain(join(root, "sess-1"));
    expect(record.path).not.toContain("/etc/passwd");
  });

  it("sanitizeName strips path separators but keeps . _ - and alphanumerics", () => {
    expect(sanitizeName("safe-name_1.txt")).toBe("safe-name_1.txt");
    // Slashes → underscores; dots are part of the allow-list, so they're kept.
    expect(sanitizeName("../../bad")).toBe(".._.._bad");
    expect(sanitizeName("with space")).toBe("with_space");
    expect(sanitizeName("")).toBe("artifact");
  });
});

describe("SessionArtifacts — determinism & threshold", () => {
  let root: string;
  beforeEach(() => { root = mkRoot(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("produces a deterministic SHA for identical content", () => {
    const a = new SessionArtifacts({ root });
    const r1 = a.spill("sess-1", "a.txt", "stable content");
    const r2 = a.spill("sess-2", "b.txt", "stable content");

    expect(r1.sha).toBe(r2.sha);
  });

  it("exposes the spill threshold (defaults to 8 KB)", () => {
    const a = new SessionArtifacts({ root });
    expect(a.spillThreshold).toBe(DEFAULT_SPILL_THRESHOLD_BYTES);
    expect(DEFAULT_SPILL_THRESHOLD_BYTES).toBe(8 * 1024);

    const custom = new SessionArtifacts({ root, spillThresholdBytes: 1024 });
    expect(custom.spillThreshold).toBe(1024);
  });
});
