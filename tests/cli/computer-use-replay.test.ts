/**
 * Tests for `wotann computer-use replay <file>` — the Phase-2 wire that
 * loads a serialized ReplaySession JSON and plays it back through
 * action-replay.ts.
 *
 * Verified contracts:
 *   - Missing <file> argument errors honestly.
 *   - Unreadable file surfaces a structured error (no throw).
 *   - Malformed JSON returns the deserialize-failure path.
 *   - Valid session is replayed against a dry-run executor.
 *   - --execute path surfaces the daemon-required boundary.
 *   - Result envelope includes session id + step count + report.
 *   - formatComputerUseResult prints the replay summary.
 */
import { describe, expect, it } from "vitest";
import {
  runComputerUseCommand,
  formatComputerUseResult,
} from "../../src/cli/commands/computer-use.js";
import {
  appendStep,
  serializeSession,
  startRecording,
} from "../../src/computer-use/action-replay.js";
import type { AtomicAction } from "../../src/computer-use/action-repertoire.js";

/** Build a fixture session and return its serialized JSON. */
function makeSessionJson(id: string, n: number): string {
  let session = startRecording(id, () => 1_000);
  for (let i = 0; i < n; i += 1) {
    const action: AtomicAction = { type: "click", at: { x: i, y: i * 10 } };
    session = appendStep(session, action, "ok", {}, () => 1_001 + i);
  }
  return serializeSession(session);
}

describe("runComputerUseCommand — replay subcommand (load + dry-run)", () => {
  it("errors when no file argument is given", async () => {
    const r = await runComputerUseCommand({ subcommand: "replay", args: [] });
    expect(r.ok).toBe(false);
    expect(r.subcommand).toBe("replay");
    expect(r.error).toContain("replay needs");
  });

  it("surfaces an honest error when the file cannot be read", async () => {
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/non/existent/path.json"],
      readFile: async () => {
        throw new Error("ENOENT: no such file");
      },
    });
    expect(r.ok).toBe(false);
    expect(r.subcommand).toBe("replay");
    expect(r.error).toContain("read failed");
    expect(r.error).toContain("ENOENT");
  });

  it("returns deserialize-failure when JSON is malformed", async () => {
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => "not valid json {{{",
    });
    expect(r.ok).toBe(false);
    expect(r.subcommand).toBe("replay");
    expect(r.error).toContain("deserialize failed");
  });

  it("returns deserialize-failure when JSON parses but has wrong shape", async () => {
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => JSON.stringify({ random: "object" }),
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("deserialize failed");
  });

  it("replays a valid session against a dry-run executor", async () => {
    const json = makeSessionJson("dry-run-session", 3);
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => json,
    });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.replay).toBeDefined();
    expect(r.replay?.sessionId).toBe("dry-run-session");
    expect(r.replay?.stepCount).toBe(3);
    expect(r.replay?.report.results).toHaveLength(3);
    for (const step of r.replay?.report.results ?? []) {
      expect(step.status).toBe("ok");
      expect(step.detail).toContain("dry-run:click");
    }
    expect(r.replay?.report.stoppedEarly).toBe(false);
  });

  it("zero-step session replays cleanly with empty results", async () => {
    const json = makeSessionJson("empty-session", 0);
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => json,
    });
    expect(r.ok).toBe(true);
    expect(r.replay?.stepCount).toBe(0);
    expect(r.replay?.report.results).toHaveLength(0);
  });

  it("--execute surfaces the daemon-required boundary (no host input)", async () => {
    const json = makeSessionJson("execute-session", 2);
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => json,
      execute: true,
    });
    expect(r.ok).toBe(false);
    expect(r.dryRun).toBe(false);
    expect(r.error).toContain("daemon");
  });

  it("dry-run is the default (no --execute → dryRun=true)", async () => {
    const json = makeSessionJson("default-dry", 1);
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => json,
    });
    expect(r.dryRun).toBe(true);
  });
});

describe("formatComputerUseResult — replay summary line", () => {
  it("formats a successful replay with session id + step counts", async () => {
    const json = makeSessionJson("fmt-session", 4);
    const r = await runComputerUseCommand({
      subcommand: "replay",
      args: ["/fake/path"],
      readFile: async () => json,
    });
    const line = formatComputerUseResult(r);
    expect(line).toContain("replay");
    expect(line).toContain("fmt-session");
    expect(line).toContain("4/4 ok");
    expect(line).toContain("dry-run");
  });

  it("formats a failure with the error reason", () => {
    const line = formatComputerUseResult({
      ok: false,
      subcommand: "replay",
      dryRun: true,
      error: "replay deserialize failed — file is not a valid ReplaySession",
    });
    expect(line).toContain("error:");
    expect(line).toContain("deserialize failed");
  });
});
