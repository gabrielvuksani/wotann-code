/**
 * Tests for src/computer-use/vm-isolation.ts.
 *
 * Verifies:
 *   - createVmSession honest-stubs when probe reports docker missing
 *   - createVmSession rejects malformed image names
 *   - createVmSession launches `docker run --rm --detach` and records
 *     a session descriptor
 *   - executeAction routes to `docker exec` and returns structured failure
 *   - destroySession calls `docker rm --force` and removes from list
 *   - listSessions returns immutable snapshots
 */
import { describe, expect, it } from "vitest";
import {
  createVmIsolation,
  type VmRunner,
} from "../../src/computer-use/vm-isolation.js";

interface RecordedRun {
  args: readonly string[];
}

function makeRunner(
  overrides: Partial<VmRunner> = {},
): { runner: VmRunner; runs: RecordedRun[] } {
  const runs: RecordedRun[] = [];
  let idCounter = 0;
  const runner: VmRunner = {
    probe: async () => ({ ok: true }),
    run: async (args) => {
      runs.push({ args });
      return { exitCode: 0, stdout: "container-abc", stderr: "" };
    },
    now: () => 1234,
    newId: () => `id-${++idCounter}`,
    ...overrides,
  };
  return { runner, runs };
}

describe("createVmSession", () => {
  it("honest stub when docker probe fails", async () => {
    const { runner } = makeRunner({
      probe: async () => ({ ok: false, reason: "no-binary" }),
    });
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "ubuntu:22.04" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("docker:unavailable");
  });

  it("rejects empty image name", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("image:empty");
  });

  it("rejects image name with shell metachars", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "ubuntu;rm -rf /" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("image:invalid-format");
  });

  it("creates a session and records a descriptor on happy path", async () => {
    const { runner, runs } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "ubuntu:22.04", displayPort: 5910 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.session.containerId).toBe("container-abc");
      expect(r.session.image).toBe("ubuntu:22.04");
      expect(r.session.displayPort).toBe(5910);
      expect(r.session.createdAt).toBe(1234);
    }
    expect(runs[0]?.args[0]).toBe("run");
    expect(runs[0]?.args).toContain("--rm");
    expect(runs[0]?.args).toContain("--detach");
  });

  it("rejects display port outside valid range", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "ubuntu", displayPort: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("invalid-display-port");
  });

  it("returns docker:run-failed when run exits non-zero", async () => {
    const { runner } = makeRunner({
      run: async () => ({ exitCode: 125, stdout: "", stderr: "image not found" }),
    });
    const isolation = createVmIsolation(runner);
    const r = await isolation.createVmSession({ image: "nonexistent" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("docker:run-failed");
  });
});

describe("executeAction", () => {
  it("returns session-not-found when sessionId unknown", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.executeAction("missing", {
      type: "navigate",
      url: "https://x.com",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("session:not-found");
  });

  it("dispatches docker exec with JSON-encoded action", async () => {
    const { runner, runs } = makeRunner();
    const isolation = createVmIsolation(runner);
    const created = await isolation.createVmSession({ image: "ubuntu" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const r = await isolation.executeAction(created.session.sessionId, {
      type: "navigate",
      url: "https://x.com",
    });
    expect(r.ok).toBe(true);
    const execRun = runs[runs.length - 1];
    expect(execRun?.args[0]).toBe("exec");
    expect(execRun?.args[2]).toBe("wotann-vm-exec");
  });

  it("surfaces non-zero exec exit as inner BrowserAction error", async () => {
    let calls = 0;
    const { runner } = makeRunner({
      run: async () => {
        calls += 1;
        if (calls === 1) return { exitCode: 0, stdout: "container-x", stderr: "" };
        return { exitCode: 7, stdout: "", stderr: "no-display" };
      },
    });
    const isolation = createVmIsolation(runner);
    const created = await isolation.createVmSession({ image: "ubuntu" });
    if (!created.ok) throw new Error("setup-fail");
    const r = await isolation.executeAction(created.session.sessionId, {
      type: "click_element",
      selector: "#x",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.result.ok).toBe(false);
      if (!r.result.ok) expect(r.result.error).toContain("vm-exec:exit=7");
    }
  });
});

describe("destroySession + listSessions", () => {
  it("removes the session and calls docker rm --force", async () => {
    const { runner, runs } = makeRunner();
    const isolation = createVmIsolation(runner);
    const created = await isolation.createVmSession({ image: "ubuntu" });
    if (!created.ok) throw new Error("setup-fail");
    expect(isolation.listSessions()).toHaveLength(1);
    const r = await isolation.destroySession(created.session.sessionId);
    expect(r.ok).toBe(true);
    expect(isolation.listSessions()).toHaveLength(0);
    const rmRun = runs[runs.length - 1];
    expect(rmRun?.args).toEqual(["rm", "--force", "container-abc"]);
  });

  it("returns session-not-found when destroying unknown id", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    const r = await isolation.destroySession("nope");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("session:not-found");
  });

  it("returns immutable snapshot from listSessions", async () => {
    const { runner } = makeRunner();
    const isolation = createVmIsolation(runner);
    await isolation.createVmSession({ image: "ubuntu" });
    const snapshot1 = isolation.listSessions();
    expect(Object.isFrozen(snapshot1)).toBe(true);
  });
});
