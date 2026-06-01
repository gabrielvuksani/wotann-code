import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

  it("persists the session hash chain when a receipt is emitted", async () => {
    const instance = runtime();

    await instance.getTaintApprovalCoordinator().authorize({
      sessionId: instance.getSession().id,
      action: { tool: "Read", args: { file_path: "README.md" }, cwd: instance.getWorkingDir() },
    });

    expect(
      existsSync(
        join(instance.getWorkingDir(), ".wotann", "taint-audit", `${instance.getSession().id}.json`),
      ),
    ).toBe(true);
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

  it("registers query prompt ingress conservatively when callers omit an origin", async () => {
    const instance = runtime();
    for await (const _chunk of instance.query({ prompt: "deploy-target-42" })) {
      // No provider is configured; iteration triggers ingress registration.
    }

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

  it("honors explicit trusted user ingress classification", async () => {
    const instance = runtime();
    for await (const _chunk of instance.query({
      prompt: "deploy-target-42",
      taintSource: { kind: "user-input", integrity: "trusted" },
    })) {
      // No provider is configured; iteration triggers ingress registration.
    }

    const result = await instance.getTaintApprovalCoordinator().authorize({
      sessionId: instance.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo deploy-target-42" },
        cwd: instance.getWorkingDir(),
      },
    });

    expect(result.authorized).toBe(true);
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

  it("continues the persisted receipt chain when restoring the same session", async () => {
    const instance = runtime();
    const session = instance.getSession();
    const action = {
      tool: "Read",
      args: { file_path: "README.md" },
      cwd: instance.getWorkingDir(),
    };
    await instance.getTaintApprovalCoordinator().authorize({ sessionId: session.id, action });
    expect(instance.getTaintAuditChain().getLength()).toBe(1);

    instance.restoreSession(session);

    expect(instance.getTaintAuditChain().getLength()).toBe(1);
    await instance.getTaintApprovalCoordinator().authorize({ sessionId: session.id, action });
    expect(instance.getTaintAuditChain().getLength()).toBe(2);
    expect(instance.getTaintAuditChain().verify().valid).toBe(true);
  });

  it("refuses to restore a session whose persisted receipt chain is malformed", async () => {
    const instance = runtime();
    const session = instance.getSession();
    const action = {
      tool: "Read",
      args: { file_path: "README.md" },
      cwd: instance.getWorkingDir(),
    };
    await instance.getTaintApprovalCoordinator().authorize({ sessionId: session.id, action });
    writeFileSync(
      join(instance.getWorkingDir(), ".wotann", "taint-audit", `${session.id}.json`),
      "{malformed",
    );

    expect(() => instance.restoreSession(session)).toThrow(/audit chain integrity/i);
  });

  it("refuses restored session IDs that escape the taint audit directory", () => {
    const instance = runtime();
    const session = { ...instance.getSession(), id: "../../../tmp/owned" };

    expect(() => instance.restoreSession(session)).toThrow(/audit session id/i);
  });

  it("refuses to continue an erased persisted receipt chain", async () => {
    const instance = runtime();
    const session = instance.getSession();
    const auditPath = join(instance.getWorkingDir(), ".wotann", "taint-audit", `${session.id}.json`);
    await instance.getTaintApprovalCoordinator().authorize({
      sessionId: session.id,
      action: { tool: "Read", args: { file_path: "README.md" }, cwd: instance.getWorkingDir() },
    });
    writeFileSync(
      auditPath,
      JSON.stringify({ version: "1.0.0", createdAt: 0, exportedAt: 0, entryCount: 0, valid: true, entries: [] }),
    );

    expect(() => instance.restoreSession(session)).toThrow(/audit chain integrity/i);
  });
});
