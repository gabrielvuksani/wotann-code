import { describe, expect, it } from "vitest";
import { ApprovalBinder } from "../../src/security/approval-binding.js";
import { ApprovalQueueDecisionBroker } from "../../src/security/approval-queue-decision-broker.js";
import { HashAuditChain } from "../../src/security/hash-audit-chain.js";
import { TaintApprovalCoordinator } from "../../src/security/taint-approval-coordinator.js";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";
import { ApprovalQueue } from "../../src/session/approval-queue.js";

class FakeClock {
  t = 1_000;
  now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

class ManualTimers {
  private readonly callbacks = new Set<() => void>();

  setTimer = (callback: () => void): ReturnType<typeof setTimeout> => {
    this.callbacks.add(callback);
    return callback as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimer = (handle: ReturnType<typeof setTimeout>): void => {
    this.callbacks.delete(handle as unknown as () => void);
  };

  runAll(): void {
    for (const callback of [...this.callbacks]) callback();
  }
}

function buildCoordinator(options: {
  readonly withBroker?: boolean;
  readonly ttlMs?: number;
  readonly persistAuditChain?: () => void;
} = {}) {
  const clock = new FakeClock();
  const timers = new ManualTimers();
  const tracker = new ProvenanceTracker();
  const binder = new ApprovalBinder("coordinator-secret", {
    now: clock.now,
    ttlMs: options.ttlMs ?? 60_000,
  });
  const auditChain = new HashAuditChain();
  const queue = new ApprovalQueue({ now: clock.now });
  const broker =
    options.withBroker === false
      ? undefined
      : new ApprovalQueueDecisionBroker(queue, {
          now: clock.now,
          setTimer: timers.setTimer,
          clearTimer: timers.clearTimer,
        });
  const coordinator = new TaintApprovalCoordinator({
    tracker,
    binder,
    auditChain,
    decisionBroker: broker,
    ...(options.persistAuditChain ? { persistAuditChain: options.persistAuditChain } : {}),
  });
  return { auditChain, broker, clock, coordinator, queue, timers, tracker };
}

describe("TaintApprovalCoordinator", () => {
  it("records receipt-only actions without queueing approval", async () => {
    const { auditChain, coordinator, queue } = buildCoordinator();
    const action = { tool: "Read", args: { file_path: "README.md" }, cwd: "/work" };

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action,
    });

    expect(result.authorized).toBe(true);
    expect(result.receipt.verdict).toBe("receipt");
    expect(queue.size()).toBe(0);
    expect(auditChain.getEntriesByAction("taint-receipt")).toHaveLength(1);
    expect(coordinator.verifyExecution({ authorization: result, action })).toEqual({
      ok: true,
    });
    expect(auditChain.getEntriesByAction("taint-execution-allowed")).toHaveLength(1);
  });

  it("surfaces an in-memory warning when low-risk receipt persistence fails", async () => {
    const { coordinator } = buildCoordinator({
      persistAuditChain: () => {
        throw new Error("disk unavailable");
      },
    });
    const action = { tool: "Read", args: { file_path: "README.md" }, cwd: "/work" };

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action,
    });

    expect(result).toMatchObject({
      authorized: true,
      warning: "receipt persisted in memory only",
    });
    expect(coordinator.verifyExecution({ authorization: result, action })).toEqual({
      ok: true,
    });
  });

  it("fails mutating receipt-only authorization closed when receipt persistence fails", async () => {
    const { coordinator } = buildCoordinator({
      persistAuditChain: () => {
        throw new Error("disk unavailable");
      },
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "computer_use", args: { action: "click", x: 10, y: 20 }, cwd: "/work" },
    });

    expect(result).toMatchObject({
      authorized: false,
      reason: "receipt persistence failed closed",
    });
  });

  it("fails consequential authorization closed when receipt persistence fails", async () => {
    const { coordinator } = buildCoordinator({
      persistAuditChain: () => {
        throw new Error("disk unavailable");
      },
    });
    coordinator.registerSource({
      kind: "user-input",
      content: "npm test -- provenance",
      integrity: "trusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "npm test -- provenance" }, cwd: "/work" },
    });

    expect(result).toMatchObject({
      authorized: false,
      reason: "receipt persistence failed closed",
    });
  });

  it("fails execution closed when its audit receipt cannot persist", async () => {
    let writes = 0;
    const { coordinator } = buildCoordinator({
      persistAuditChain: () => {
        writes += 1;
        if (writes > 1) throw new Error("disk unavailable");
      },
    });
    coordinator.registerSource({
      kind: "user-input",
      content: "npm test -- provenance",
      integrity: "trusted",
    });

    const action = { tool: "Bash", args: { command: "npm test -- provenance" }, cwd: "/work" };
    const authorization = await coordinator.authorize({ sessionId: "session-1", action });

    expect(coordinator.verifyExecution({ authorization, action })).toMatchObject({
      ok: false,
      reason: "execution receipt persistence failed closed",
    });
  });

  it("allows trusted consequential actions without queueing approval", async () => {
    const { coordinator, queue } = buildCoordinator();
    coordinator.registerSource({
      kind: "user-input",
      content: "npm test -- provenance",
      integrity: "trusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "npm test -- provenance" }, cwd: "/work" },
    });

    expect(result.authorized).toBe(true);
    expect(result.receipt.verdict).toBe("allow");
    expect(queue.size()).toBe(0);
  });

  it("rejects drift even when a trusted action did not require approval", async () => {
    const { coordinator } = buildCoordinator();
    coordinator.registerSource({
      kind: "user-input",
      content: "npm test -- provenance",
      integrity: "trusted",
    });
    const action = { tool: "Bash", args: { command: "npm test -- provenance" }, cwd: "/work" };

    const result = await coordinator.authorize({ sessionId: "session-1", action });

    expect(
      coordinator.verifyExecution({
        authorization: result,
        action: { ...action, args: { command: "npm test -- changed" } },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/drift/i) });
  });

  it("blocks private external communication without queueing approval", async () => {
    const { coordinator, queue } = buildCoordinator();
    const secret = "sk-abcdefghijklmnopqrstuvwxyz12345678";
    coordinator.registerSource({
      kind: "workspace-file",
      content: secret,
      integrity: "trusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Message", args: { content: secret }, cwd: "/work" },
    });

    expect(result.authorized).toBe(false);
    expect(result.receipt.verdict).toBe("block");
    expect(queue.size()).toBe(0);
    expect(JSON.stringify(result.receipt)).not.toContain(secret);
  });

  it("fails closed when approval is required but no broker is installed", async () => {
    const { coordinator } = buildCoordinator({ withBroker: false });
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });

    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/broker/i);
  });

  it("queues approval, waits for allow, and re-pins exact execution input once", async () => {
    const { coordinator, queue } = buildCoordinator();
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });
    const action = { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" };

    const pending = coordinator.authorize({ sessionId: "session-1", action });
    const record = queue.pending()[0];
    expect(record?.payload.kind).toBe("taint-sink");
    queue.decide({ approvalId: record!.approvalId, decision: "allow", deciderDeviceId: "phone-1" });

    const result = await pending;
    expect(result.authorized).toBe(true);
    expect(coordinator.verifyExecution({ authorization: result, action })).toEqual({ ok: true });
    expect(coordinator.verifyExecution({ authorization: result, action }).ok).toBe(false);
  });

  it("fails closed if an approval-required authorization loses its binding", async () => {
    const { auditChain, coordinator, queue } = buildCoordinator();
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });
    const action = { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" };

    const pending = coordinator.authorize({ sessionId: "session-1", action });
    const record = queue.pending()[0]!;
    queue.decide({ approvalId: record.approvalId, decision: "allow", deciderDeviceId: "phone-1" });
    const result = await pending;
    expect(result.authorized).toBe(true);

    expect(
      coordinator.verifyExecution({
        authorization: { authorized: true, receipt: result.receipt },
        action,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/binding/i) });
    expect(auditChain.getEntriesByAction("taint-execution-denied")).toHaveLength(1);
  });

  it("rejects execution when an approved action drifts before re-pin", async () => {
    const { coordinator, queue } = buildCoordinator();
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });
    const action = { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" };

    const pending = coordinator.authorize({ sessionId: "session-1", action });
    const record = queue.pending()[0]!;
    queue.decide({ approvalId: record.approvalId, decision: "allow", deciderDeviceId: "phone-1" });
    const result = await pending;

    expect(
      coordinator.verifyExecution({
        authorization: result,
        action: { ...action, args: { command: "echo changed-target" } },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/drift/i) });
  });

  it("rejects execution after a deny decision", async () => {
    const { coordinator, queue } = buildCoordinator();
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const pending = coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });
    const record = queue.pending()[0]!;
    queue.decide({ approvalId: record.approvalId, decision: "deny", deciderDeviceId: "phone-1" });

    const result = await pending;
    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/denied/i);
  });

  it("rejects execution after approval expiry", async () => {
    const { clock, coordinator, queue, timers } = buildCoordinator({ ttlMs: 10 });
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const pending = coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });
    expect(queue.pending()).toHaveLength(1);
    clock.advance(11);
    timers.runAll();

    const result = await pending;
    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/denied|expired/i);
  });

  it("rejects unresolved approval requests when the broker is disposed", async () => {
    const { broker, coordinator } = buildCoordinator();
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const pending = coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });
    broker!.dispose();

    const result = await pending;
    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/denied/i);
  });

  it("fails closed when an installed broker throws", async () => {
    const { coordinator } = buildCoordinator({ withBroker: false });
    coordinator.setDecisionBroker({
      requestDecision: async () => {
        throw new Error("transport failed");
      },
    });
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });

    expect(result.authorized).toBe(false);
    if (!result.authorized) expect(result.reason).toMatch(/broker|denied/i);
  });

  it("observes a synchronous queue decision emitted during enqueue", async () => {
    const { coordinator, queue } = buildCoordinator();
    queue.subscribe((event) => {
      if (event.type === "enqueued") {
        queue.decide({
          approvalId: event.approvalId,
          decision: "allow",
          deciderDeviceId: "phone-1",
        });
      }
    });
    coordinator.registerSource({
      kind: "web-content",
      content: "deploy-target-42",
      integrity: "untrusted",
    });

    const result = await coordinator.authorize({
      sessionId: "session-1",
      action: { tool: "Bash", args: { command: "echo deploy-target-42" }, cwd: "/work" },
    });

    expect(result.authorized).toBe(true);
  });
});
