import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentToolContext } from "../../src/core/agent-tool-context.js";
import { WotannRuntime } from "../../src/core/runtime.js";
import { createSession } from "../../src/core/session.js";

describe("WotannRuntime taint substrate ownership", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function runtime(): WotannRuntime {
    const dir = mkdtempSync(join(tmpdir(), "wotann-runtime-taint-"));
    dirs.push(dir);
    return new WotannRuntime({ workingDir: dir });
  }

  it("owns one session-scoped coordinator and auto-wires it into standard tool contexts", () => {
    const instance = runtime();
    const coordinator = instance.getTaintApprovalCoordinator();
    const ctx = buildAgentToolContext(instance, { workingDir: instance.getWorkingDir() });

    expect(instance.getTaintApprovalCoordinator()).toBe(coordinator);
    expect(ctx.taintCoordinator).toBe(coordinator);
    expect(ctx.taintSessionId).toBe(instance.getSession().id);
  });

  it("keeps separate runtime sessions in separate provenance trust boundaries", () => {
    const first = runtime();
    const second = runtime();

    expect(first.getTaintApprovalCoordinator()).not.toBe(second.getTaintApprovalCoordinator());
    expect(first.getTaintAuditChain()).not.toBe(second.getTaintAuditChain());
  });

  it("fails closed without a daemon broker when untrusted input reaches a consequential sink", async () => {
    const instance = runtime();
    instance.registerInboundTaintSource("deploy-target-42");

    const result = await instance.getTaintApprovalCoordinator().authorize({
      sessionId: instance.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo deploy-target-42" },
        cwd: instance.getWorkingDir(),
      },
    });

    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/broker/i);
  });

  it("creates a fresh trust boundary on restored session restart and invalidates old approval pins", async () => {
    const instance = runtime();
    instance.setTaintDecisionBroker({ requestDecision: async () => "allow" });
    instance.registerInboundTaintSource("deploy-target-42");
    const action = {
      tool: "Bash",
      args: { command: "echo deploy-target-42" },
      cwd: instance.getWorkingDir(),
    };
    const before = instance.getTaintApprovalCoordinator();
    const authorization = await before.authorize({ sessionId: instance.getSession().id, action });
    expect(authorization.authorized).toBe(true);

    instance.restoreSession(createSession("codex", "gpt-test"));

    const after = instance.getTaintApprovalCoordinator();
    expect(after).not.toBe(before);
    expect(after.verifyExecution({ authorization, action }).ok).toBe(false);
  });
});
