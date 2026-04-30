import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  renderSnapshot,
  writeSnapshot,
  readAndConsumeSnapshot,
} from "../../src/hooks/compact-snapshot.js";

const ORIGINAL_HOME = process.env["WOTANN_HOME"];

describe("renderSnapshot", () => {
  it("returns empty xml when no priority blocks have content", () => {
    const result = renderSnapshot({ sessionId: "s1" });
    expect(result.xml).toBe("");
    expect(result.truncated).toBe(false);
  });

  it("renders all priority blocks in order when populated", () => {
    const result = renderSnapshot({
      sessionId: "s1",
      role: "Refactor the auth middleware",
      decisions: ["Drop the legacy token store", "Add JWT rotation"],
      recentSkills: ["search", "edit", "tdd"],
      activeFiles: ["src/auth/middleware.ts", "src/auth/jwt.ts"],
      currentTask: "Wire JWT rotation into the existing middleware test",
    });
    expect(result.xml).toContain('<snapshot session="s1">');
    expect(result.xml).toContain("<role>");
    expect(result.xml).toContain("Refactor the auth middleware");
    expect(result.xml).toContain("<decisions>");
    expect(result.xml).toContain("Drop the legacy token store");
    expect(result.xml).toContain("<skills>");
    expect(result.xml).toContain("search");
    expect(result.xml).toContain("<files>");
    expect(result.xml).toContain("src/auth/middleware.ts");
    expect(result.xml).toContain("<task>");
    expect(result.xml).toContain("</snapshot>");
    expect(result.truncated).toBe(false);
  });

  it("escapes XML metacharacters in inputs", () => {
    const result = renderSnapshot({
      sessionId: "s2",
      role: "Fix <script> tag handling & quote escapes",
    });
    expect(result.xml).toContain("&lt;script&gt;");
    expect(result.xml).toContain("&amp;");
    expect(result.xml).not.toContain("<script>");
  });

  it("truncates over-long role to its budget", () => {
    const longRole = "A".repeat(1000);
    const result = renderSnapshot({ sessionId: "s3", role: longRole });
    // Budget is 200; truncation suffix "…" added.
    expect(result.xml.length).toBeLessThan(longRole.length + 200);
    expect(result.truncated).toBe(true);
  });

  it("limits decisions to 5 most recent and flags truncation", () => {
    const result = renderSnapshot({
      sessionId: "s4",
      decisions: Array.from({ length: 10 }, (_, i) => `Decision ${i}`),
    });
    // Only the first 5 should appear.
    expect(result.xml).toContain("Decision 0");
    expect(result.xml).toContain("Decision 4");
    expect(result.xml).not.toContain("Decision 5");
    expect(result.truncated).toBe(true);
  });

  it("limits files to 10 most recent and flags truncation", () => {
    const result = renderSnapshot({
      sessionId: "s5",
      activeFiles: Array.from({ length: 20 }, (_, i) => `file${i}.ts`),
    });
    expect(result.xml).toContain("file0.ts");
    expect(result.xml).toContain("file9.ts");
    expect(result.xml).not.toContain("file10.ts");
    expect(result.truncated).toBe(true);
  });

  it("respects total budget (2KB) on pathological input", () => {
    const result = renderSnapshot({
      sessionId: "s6",
      role: "A".repeat(5000), // overflows even after per-block budget
      decisions: Array.from({ length: 100 }, (_, i) => `D${i}: `.padEnd(200, "x")),
    });
    expect(result.xml.length).toBeLessThanOrEqual(2048);
    expect(result.truncated).toBe(true);
  });
});

describe("writeSnapshot + readAndConsumeSnapshot (round-trip)", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), "wotann-snapshot-test-"));
    process.env["WOTANN_HOME"] = tempHome;
  });

  afterEach(() => {
    rmSync(tempHome, { recursive: true, force: true });
    if (ORIGINAL_HOME === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = ORIGINAL_HOME;
    }
  });

  it("writes a snapshot to disk and returns its path", () => {
    const result = writeSnapshot({
      sessionId: "session-abc",
      role: "Test session",
    });
    expect(result).not.toBeNull();
    expect(result?.path).toContain("session-abc");
    expect(existsSync(result!.path)).toBe(true);
  });

  it("returns null when there's nothing to write", () => {
    const result = writeSnapshot({ sessionId: "empty" });
    expect(result).toBeNull();
  });

  it("readAndConsumeSnapshot returns the xml then deletes the file", () => {
    writeSnapshot({ sessionId: "session-xyz", role: "Captured role" });
    const consumed = readAndConsumeSnapshot("session-xyz");
    expect(consumed?.xml).toContain("Captured role");
    // Second read should return null (file was deleted).
    const second = readAndConsumeSnapshot("session-xyz");
    expect(second).toBeNull();
  });

  it("returns null when no snapshot exists for the session", () => {
    const consumed = readAndConsumeSnapshot("never-existed");
    expect(consumed).toBeNull();
  });

  it("sanitizes the sessionId so traversal is impossible", () => {
    const result = writeSnapshot({
      sessionId: "../../../etc/passwd",
      role: "evil",
    });
    expect(result).not.toBeNull();
    // Sanitized to underscores; file lives inside tempHome/sessions/.
    expect(result!.path).toContain(tempHome);
    expect(result!.path).not.toContain("..");
  });
});
