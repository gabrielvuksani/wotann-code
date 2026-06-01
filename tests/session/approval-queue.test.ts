/**
 * Phase 3 P1-F6 — Approval subscription channel tests.
 *
 * Per docs/internal/CROSS_SURFACE_SYNERGY_DESIGN.md §P1-S6 and MASTER_PLAN_V8
 * §5 P1-F6 (1 day), F1 landed `computer.session.approve` lifecycle. F6 adds a
 * dedicated subscription channel so phones/watches can RECEIVE approval
 * requests and respond, independent of the full session stream. It also adds
 * typed approval payloads (shell-exec, file-write, destructive, custom) for
 * per-surface UI rendering.
 *
 * Tests exercise:
 *   Queue-level (ApprovalQueue):
 *     1.  enqueue pending approval
 *     2.  pendingForSession returns only that session's approvals
 *     3.  decide resolves + emits decided event
 *     4.  TTL expiration auto-denies and emits expiration event
 *     5.  subscribe emits on enqueue + decide
 *     6.  typed payload — shell-exec requires non-empty command
 *     7.  typed payload — file-write requires path and preview
 *     8.  typed payload — destructive requires operation + target + reason
 *     9.  typed payload — custom requires schemaId
 *    10.  unknown approvalId decide → ErrorApprovalNotFound
 *    11.  already-decided decide → ErrorAlreadyDecided
 *    12.  expired decide → ErrorExpired
 *    13.  two sessions' approvals don't leak (per-session filter)
 *    14.  broadcast fires on enqueue (approval-request) + decide (approval-decided)
 *    15.  broadcast fires on auto-expire (approval-expired)
 *    16.  file-write preview trimmed to 1 KiB
 *    17.  pending() returns all queued approvals, no terminal ones
 *
 *   RPC-level (via KairosRPCHandler):
 *    18.  approvals.pending returns empty list initially
 *    19.  approvals.subscribe seeds a subscription + poll drains events
 *    20.  approvals.decide full cycle (enqueue → subscribe → decide → event visible)
 *    21.  approvals.decide surfaces ErrorApprovalNotFound as RPC error
 *
 * Uses a deterministic FakeClock (QB #12 — no wall-clock dependence) so TTL
 * windows are reliable on clean CI.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  ApprovalQueue,
  ErrorApprovalNotFound,
  ErrorAlreadyDecided,
  ErrorExpired,
  ErrorInvalidPayload,
  type ApprovalPayload,
} from "../../src/session/approval-queue.js";
import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";
import type { UnifiedEvent } from "../../src/channels/fan-out.js";
import type { ApprovalBinding } from "../../src/security/approval-binding.js";
import { ProvenanceTracker } from "../../src/security/provenance-tracker.js";
import { evaluateTaintSink } from "../../src/security/taint-sink-gate.js";
import type { TaintReceipt } from "../../src/security/taint-receipt.js";
import type { SQLiteKvStore } from "../../src/utils/sqlite-kv-store.js";

// ── Deterministic clock ────────────────────────────────────

class FakeClock {
  t = 1_000_000;
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

function sampleTaintReceipt(): TaintReceipt {
  return {
    id: "receipt-1",
    sessionId: "cs-1",
    createdAt: "1970-01-01T00:00:01.000Z",
    sink: "local-exec",
    verdict: "require-approval",
    actionDigest: `sha256:${"a".repeat(64)}`,
    tool: "Bash",
    cwd: "/tmp",
    label: { integrity: "untrusted", confidentiality: "public", origins: ["sha256:web"] },
    originPreviews: [],
    reason: "untrusted command",
  };
}

function sampleApprovalBinding(): ApprovalBinding {
  return {
    bindingId: "bind-1",
    actionHash: "b".repeat(64),
    nonce: "nonce-1",
    expiresAt: 2_000_000,
  };
}

function fakePersistence(
  put: SQLiteKvStore["put"],
  restored: readonly { readonly key: string; readonly value: unknown }[] = [],
): SQLiteKvStore {
  return {
    usable: true,
    dbPath: ":memory:",
    initError: "",
    migrate: () => {},
    put,
    get: () => null,
    delete: () => {},
    loadAll: () => restored,
    size: () => 0,
    close: () => {},
  };
}

// ── Queue-level tests ──────────────────────────────────────

describe("ApprovalQueue — F6 typed approval + subscription", () => {
  let clock: FakeClock;
  let queue: ApprovalQueue;
  let broadcasts: UnifiedEvent[];

  beforeEach(() => {
    clock = new FakeClock();
    broadcasts = [];
    queue = new ApprovalQueue({
      now: clock.now.bind(clock),
      broadcast: (ev) => {
        broadcasts.push(ev);
      },
    });
  });

  // 1. enqueue + basic retrieval
  it("enqueue stores a pending approval visible via pending()", () => {
    const payload: ApprovalPayload = {
      kind: "shell-exec",
      command: "rm -rf /tmp/foo",
      cwd: "/tmp",
    };
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload,
      summary: "delete temp",
      riskLevel: "medium",
      ttlMs: 60_000,
    });
    expect(record.approvalId).toMatch(/^ap-/);
    expect(record.sessionId).toBe("cs-1");
    expect(record.state).toBe("pending");
    expect(record.payload).toEqual(payload);
    expect(record.expiresAt).toBe(clock.now() + 60_000);

    const list = queue.pending();
    expect(list).toHaveLength(1);
    expect(list[0]?.approvalId).toBe(record.approvalId);
  });

  // 2. per-session filtering
  it("pendingForSession returns only that session's approvals", () => {
    queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "ls",
      riskLevel: "low",
    });
    queue.enqueue({
      sessionId: "cs-2",
      payload: { kind: "shell-exec", command: "pwd", cwd: "/" },
      summary: "pwd",
      riskLevel: "low",
    });
    const s1 = queue.pendingForSession("cs-1");
    const s2 = queue.pendingForSession("cs-2");
    expect(s1).toHaveLength(1);
    expect(s2).toHaveLength(1);
    expect(s1[0]?.sessionId).toBe("cs-1");
    expect(s2[0]?.sessionId).toBe("cs-2");
  });

  // 3. decide emits decided event + removes from pending
  it("decide resolves pending approval and emits decided event", () => {
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "whoami", cwd: "/" },
      summary: "whoami",
      riskLevel: "low",
    });
    const events: Array<{ type: string; approvalId: string; decision?: string }> = [];
    queue.subscribe((ev) => {
      events.push({ type: ev.type, approvalId: ev.approvalId, decision: ev.decision });
    });
    const decided = queue.decide({
      approvalId: record.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(decided.state).toBe("decided");
    expect(decided.decision).toBe("allow");
    expect(decided.deciderDeviceId).toBe("phone-1");
    expect(decided.decidedAt).toBe(clock.now());

    // pending list no longer contains it
    expect(queue.pending()).toHaveLength(0);

    // subscriber saw the decided event
    expect(events.map((e) => e.type)).toContain("decided");
    const decidedEv = events.find((e) => e.type === "decided");
    expect(decidedEv?.approvalId).toBe(record.approvalId);
    expect(decidedEv?.decision).toBe("allow");
  });

  // 4. TTL auto-expire
  it("TTL expiration marks approval as expired with decision=deny", () => {
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "sleep", cwd: "/" },
      summary: "sleep",
      riskLevel: "low",
      ttlMs: 5_000,
    });
    // Before expiry: still pending
    clock.advance(4_999);
    expect(queue.sweepExpired()).toHaveLength(0);
    expect(queue.pending()).toHaveLength(1);

    // After expiry: sweep returns the expired record, state=expired,
    // decision auto-set to deny so callers that poll see a terminal
    // resolution with clear semantics.
    clock.advance(2);
    const swept = queue.sweepExpired();
    expect(swept).toHaveLength(1);
    expect(swept[0]?.approvalId).toBe(record.approvalId);
    expect(swept[0]?.state).toBe("expired");
    expect(swept[0]?.decision).toBe("deny");
    expect(queue.pending()).toHaveLength(0);
  });

  // 5. subscribe receives enqueue + decide events
  it("subscribe emits events for enqueue and decide", () => {
    const types: string[] = [];
    queue.subscribe((ev) => {
      types.push(ev.type);
    });
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "ls",
      riskLevel: "low",
    });
    queue.decide({
      approvalId: record.approvalId,
      decision: "deny",
      deciderDeviceId: "phone-1",
    });
    expect(types).toEqual(["enqueued", "decided"]);
  });

  // 6. shell-exec validation
  it("shell-exec payload without command → ErrorInvalidPayload", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "shell-exec", command: "", cwd: "/" },
        summary: "bad",
        riskLevel: "low",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  // 7. file-write validation
  it("file-write payload without path → ErrorInvalidPayload", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "file-write", path: "", preview: "hi" },
        summary: "bad",
        riskLevel: "low",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  // 8. destructive validation
  it("destructive payload missing operation/target/reason → ErrorInvalidPayload", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "destructive", operation: "", target: "x", reason: "y" },
        summary: "bad",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "destructive", operation: "drop", target: "", reason: "y" },
        summary: "bad",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "destructive", operation: "drop", target: "db", reason: "" },
        summary: "bad",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  // 9. custom validation
  it("custom payload missing schemaId → ErrorInvalidPayload", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: { kind: "custom", schemaId: "", data: {} },
        summary: "bad",
        riskLevel: "low",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  it("taint-sink payload preserves the receipt and approval binding", () => {
    const receipt = sampleTaintReceipt();
    const binding = sampleApprovalBinding();
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "taint-sink", receipt, binding } as unknown as ApprovalPayload,
      summary: "tainted local command",
      riskLevel: "high",
    });

    expect(record.payload).toEqual({ kind: "taint-sink", receipt, binding });
  });

  it("taint-sink broadcast never contains raw source secrets", () => {
    const rawSecret = "sk-live-cross-surface-secret-1234567890";
    const tracker = new ProvenanceTracker();
    tracker.registerSource({
      kind: "workspace-file",
      content: `OPENAI_API_KEY=${rawSecret}`,
      integrity: "untrusted",
    });
    const trace = tracker.traceArguments({ command: `printf ${rawSecret}` });
    const evaluation = evaluateTaintSink({
      sessionId: "cs-1",
      action: {
        tool: "Bash",
        args: { command: `printf ${rawSecret}` },
        cwd: "/tmp",
      },
      sink: "local-exec",
      label: trace.label,
      sources: trace.sources,
    });
    expect(evaluation.receipt.verdict).toBe("require-approval");

    queue.enqueue({
      sessionId: "cs-1",
      payload: {
        kind: "taint-sink",
        receipt: evaluation.receipt,
        binding: sampleApprovalBinding(),
      } as unknown as ApprovalPayload,
      summary: "tainted local command",
      riskLevel: "high",
    });

    const eventJson = JSON.stringify(broadcasts[0]);
    expect(eventJson).not.toContain(rawSecret);
    expect(eventJson).toContain("[redacted]");
  });

  it("fails closed before broadcasting when a durable taint enqueue cannot persist", () => {
    const durableQueue = new ApprovalQueue({
      persistence: fakePersistence(() => false),
      broadcast: (event) => broadcasts.push(event),
    });

    expect(() =>
      durableQueue.enqueue({
        sessionId: "cs-1",
        payload: {
          kind: "taint-sink",
          receipt: sampleTaintReceipt(),
          binding: sampleApprovalBinding(),
        } as unknown as ApprovalPayload,
        summary: "tainted local command",
        riskLevel: "high",
      }),
    ).toThrow(/persistence failed closed/i);
    expect(durableQueue.pending()).toEqual([]);
    expect(broadcasts).toEqual([]);
  });

  it("keeps a durable taint approval pending when its allow decision cannot persist", () => {
    let writes = 0;
    const durableQueue = new ApprovalQueue({
      persistence: fakePersistence(() => {
        writes += 1;
        return writes === 1;
      }),
    });
    const record = durableQueue.enqueue({
      sessionId: "cs-1",
      payload: {
        kind: "taint-sink",
        receipt: sampleTaintReceipt(),
        binding: sampleApprovalBinding(),
      } as unknown as ApprovalPayload,
      summary: "tainted local command",
      riskLevel: "high",
    });

    expect(() =>
      durableQueue.decide({
        approvalId: record.approvalId,
        decision: "allow",
        deciderDeviceId: "phone-1",
      }),
    ).toThrow(/persistence failed closed/i);
    expect(durableQueue.getRecord(record.approvalId)?.state).toBe("pending");
  });

  it("expires rehydrated pending approvals because process-bound execution cannot resume", () => {
    const pending = {
      approvalId: "ap-stale",
      sessionId: "cs-1",
      payload: {
        kind: "taint-sink" as const,
        receipt: sampleTaintReceipt(),
        binding: sampleApprovalBinding(),
      },
      summary: "stale tainted command",
      riskLevel: "high" as const,
      createdAt: 1_000,
      expiresAt: 2_000_000,
      state: "pending" as const,
      decision: null,
      deciderDeviceId: null,
      decidedAt: null,
    };
    const put = vi.fn(() => true);
    const durableQueue = new ApprovalQueue({
      now: () => 1_500,
      persistence: fakePersistence(put, [{ key: pending.approvalId, value: pending }]),
    });

    expect(durableQueue.pending()).toEqual([]);
    expect(durableQueue.getRecord(pending.approvalId)).toMatchObject({
      state: "expired",
      decision: "deny",
      decidedAt: 1_500,
    });
    expect(put).toHaveBeenCalledWith(
      pending.approvalId,
      expect.objectContaining({ state: "expired", decision: "deny", decidedAt: 1_500 }),
    );
    expect(() =>
      durableQueue.decide({
        approvalId: pending.approvalId,
        decision: "allow",
        deciderDeviceId: "phone-1",
      }),
    ).toThrow(ErrorExpired);
  });

  it("closes durable persistence exactly once when disposed repeatedly", () => {
    const close = vi.fn();
    const durableQueue = new ApprovalQueue({
      persistence: {
        ...fakePersistence(() => true),
        close,
      },
    });

    durableQueue.dispose();
    durableQueue.dispose();

    expect(close).toHaveBeenCalledOnce();
  });

  it("taint-sink payload rejects malformed receipts and bindings", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: {
          kind: "taint-sink",
          receipt: { ...sampleTaintReceipt(), actionDigest: "" },
          binding: sampleApprovalBinding(),
        } as unknown as ApprovalPayload,
        summary: "bad receipt",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);

    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: {
          kind: "taint-sink",
          receipt: sampleTaintReceipt(),
          binding: { ...sampleApprovalBinding(), nonce: "" },
        } as unknown as ApprovalPayload,
        summary: "bad binding",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  it("taint-sink payload rejects a receipt from a different session", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-2",
        payload: {
          kind: "taint-sink",
          receipt: sampleTaintReceipt(),
          binding: sampleApprovalBinding(),
        } as unknown as ApprovalPayload,
        summary: "wrong session",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  it("taint-sink payload rejects impossible approval verdicts and malformed HMAC pins", () => {
    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: {
          kind: "taint-sink",
          receipt: { ...sampleTaintReceipt(), verdict: "allow" },
          binding: sampleApprovalBinding(),
        } as unknown as ApprovalPayload,
        summary: "already allowed",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);

    expect(() =>
      queue.enqueue({
        sessionId: "cs-1",
        payload: {
          kind: "taint-sink",
          receipt: sampleTaintReceipt(),
          binding: { ...sampleApprovalBinding(), actionHash: "not-a-full-hmac" },
        } as unknown as ApprovalPayload,
        summary: "malformed binding",
        riskLevel: "high",
      }),
    ).toThrow(ErrorInvalidPayload);
  });

  // 10. unknown approvalId
  it("decide unknown approvalId → ErrorApprovalNotFound", () => {
    expect(() =>
      queue.decide({
        approvalId: "ap-nonexistent",
        decision: "allow",
        deciderDeviceId: "phone-1",
      }),
    ).toThrow(ErrorApprovalNotFound);
  });

  // 11. already decided
  it("decide already-decided approvalId → ErrorAlreadyDecided", () => {
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "pwd", cwd: "/" },
      summary: "pwd",
      riskLevel: "low",
    });
    queue.decide({
      approvalId: record.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(() =>
      queue.decide({
        approvalId: record.approvalId,
        decision: "deny",
        deciderDeviceId: "phone-1",
      }),
    ).toThrow(ErrorAlreadyDecided);
  });

  // 12. decide after expiry
  it("decide after TTL expiry → ErrorExpired", () => {
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "uptime", cwd: "/" },
      summary: "uptime",
      riskLevel: "low",
      ttlMs: 1_000,
    });
    clock.advance(2_000);
    expect(() =>
      queue.decide({
        approvalId: record.approvalId,
        decision: "allow",
        deciderDeviceId: "phone-1",
      }),
    ).toThrow(ErrorExpired);
  });

  // 13. per-session isolation
  it("approvals from two sessions do not leak", () => {
    const r1 = queue.enqueue({
      sessionId: "cs-A",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "A",
      riskLevel: "low",
    });
    const r2 = queue.enqueue({
      sessionId: "cs-B",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "B",
      riskLevel: "low",
    });
    // Deciding A does NOT affect B
    queue.decide({
      approvalId: r1.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(queue.pendingForSession("cs-A")).toHaveLength(0);
    expect(queue.pendingForSession("cs-B")).toHaveLength(1);
    expect(queue.pendingForSession("cs-B")[0]?.approvalId).toBe(r2.approvalId);
  });

  // 14. broadcast on enqueue + decide
  it("broadcast fires on enqueue (approval-request) and decide (approval-decided)", () => {
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "ls",
      riskLevel: "low",
    });
    queue.decide({
      approvalId: record.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(broadcasts).toHaveLength(2);
    expect(broadcasts[0]?.type).toBe("approval");
    expect((broadcasts[0]?.payload as Record<string, unknown>)["action"]).toBe("approval-request");
    expect(broadcasts[1]?.type).toBe("approval");
    expect((broadcasts[1]?.payload as Record<string, unknown>)["action"]).toBe("approval-decided");
  });

  // 15. broadcast on auto-expire
  it("broadcast fires on sweepExpired (approval-expired)", () => {
    queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "ls", cwd: "/" },
      summary: "ls",
      riskLevel: "low",
      ttlMs: 1_000,
    });
    broadcasts.length = 0; // clear enqueue broadcast
    clock.advance(2_000);
    queue.sweepExpired();
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]?.type).toBe("approval");
    expect((broadcasts[0]?.payload as Record<string, unknown>)["action"]).toBe("approval-expired");
  });

  // 16. file-write preview trimmed
  it("file-write preview is trimmed to 1 KiB", () => {
    const bigPreview = "x".repeat(2_000);
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "file-write", path: "/tmp/big.txt", preview: bigPreview },
      summary: "big",
      riskLevel: "low",
    });
    const payload = record.payload as ApprovalPayload & { kind: "file-write" };
    expect(payload.kind).toBe("file-write");
    expect(payload.preview.length).toBeLessThanOrEqual(1024);
  });

  // 17. pending() excludes decided approvals
  it("pending() returns pending only; decided records are excluded", () => {
    const r1 = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "a", cwd: "/" },
      summary: "a",
      riskLevel: "low",
    });
    queue.enqueue({
      sessionId: "cs-2",
      payload: { kind: "shell-exec", command: "b", cwd: "/" },
      summary: "b",
      riskLevel: "low",
    });
    expect(queue.pending()).toHaveLength(2);
    queue.decide({
      approvalId: r1.approvalId,
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(queue.pending()).toHaveLength(1);
  });
});

// ── RPC-level tests (end-to-end via KairosRPCHandler) ──────

describe("approvals.* RPC family (F6)", () => {
  let handler: KairosRPCHandler;
  let nextId = 1;

  beforeEach(() => {
    handler = new KairosRPCHandler();
    nextId = 1;
  });

  async function call(
    method: string,
    params?: Record<string, unknown>,
    context?: { readonly companionAuth: { readonly sessionId: string; readonly deviceId: string } },
  ): Promise<RPCResponse> {
    const raw = JSON.stringify({ jsonrpc: "2.0", method, params, id: nextId++ });
    const res = await handler.handleMessage(raw, context);
    return res as RPCResponse;
  }

  // 18. empty pending
  it("approvals.pending returns empty list initially", async () => {
    const res = await call("approvals.pending", {});
    expect(res.error).toBeUndefined();
    const out = res.result as { pending: unknown[] };
    expect(out.pending).toEqual([]);
  });

  // 19. subscribe + poll drain
  it("approvals.subscribe seeds a subscription + poll drains events", async () => {
    // Seed an approval via the queue accessor
    const queue = handler.getApprovalQueue();
    const subscribeRes = await call("approvals.subscribe", {});
    expect(subscribeRes.error).toBeUndefined();
    const subOut = subscribeRes.result as { subscriptionId: string; events: unknown[] };
    expect(subOut.subscriptionId).toMatch(/^aps-/);
    expect(subOut.events).toEqual([]);

    // Enqueue AFTER subscribing so the subscriber sees the event live
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "shell-exec", command: "pwd", cwd: "/" },
      summary: "pwd",
      riskLevel: "low",
    });

    // Poll drains the enqueued event
    const pollRes = await call("approvals.subscribe", {
      subscriptionId: subOut.subscriptionId,
    });
    expect(pollRes.error).toBeUndefined();
    const pollOut = pollRes.result as {
      events: Array<{ type: string; approvalId: string }>;
    };
    expect(pollOut.events).toHaveLength(1);
    expect(pollOut.events[0]?.type).toBe("enqueued");
    expect(pollOut.events[0]?.approvalId).toBe(record.approvalId);
  });

  // 20. full cycle: enqueue → pending → decide
  it("approvals.decide full cycle resolves + surfaces via pending", async () => {
    const queue = handler.getApprovalQueue();
    const record = queue.enqueue({
      sessionId: "cs-1",
      payload: { kind: "destructive", operation: "drop", target: "prod_db", reason: "cleanup" },
      summary: "drop prod",
      riskLevel: "high",
    });

    // pending reflects it
    const pendRes = await call("approvals.pending", {});
    const pendOut = pendRes.result as { pending: Array<{ approvalId: string }> };
    expect(pendOut.pending).toHaveLength(1);
    expect(pendOut.pending[0]?.approvalId).toBe(record.approvalId);

    // decide
    const decideRes = await call("approvals.decide", {
      approvalId: record.approvalId,
      decision: "deny",
      deciderDeviceId: "phone-1",
    });
    expect(decideRes.error).toBeUndefined();
    const decideOut = decideRes.result as { approval: { state: string; decision: string } };
    expect(decideOut.approval.state).toBe("decided");
    expect(decideOut.approval.decision).toBe("deny");

    // pending now empty
    const pendRes2 = await call("approvals.pending", {});
    const pendOut2 = pendRes2.result as { pending: unknown[] };
    expect(pendOut2.pending).toHaveLength(0);
  });

  // 21. unknown approvalId surfaces as JSON-RPC error
  it("approvals.decide surfaces ErrorApprovalNotFound as RPC error", async () => {
    const res = await call("approvals.decide", {
      approvalId: "ap-nope",
      decision: "allow",
      deciderDeviceId: "phone-1",
    });
    expect(res.error).toBeDefined();
    expect(res.error?.message).toMatch(/not found/i);
  });

  it("paired devices cannot inspect or decide runtime taint approvals without a bound computer session", async () => {
    const runtimeSessionId = "runtime-conversation-1";
    const context = {
      companionAuth: { sessionId: "paired-device-session", deviceId: "phone-1" },
    };
    const record = handler.getApprovalQueue().enqueue({
      sessionId: runtimeSessionId,
      payload: {
        kind: "taint-sink",
        receipt: { ...sampleTaintReceipt(), sessionId: runtimeSessionId },
        binding: sampleApprovalBinding(),
      } as unknown as ApprovalPayload,
      summary: "tainted runtime command",
      riskLevel: "high",
    });

    const pending = await call("approvals.pending", { sessionId: runtimeSessionId }, context);
    expect(pending.error).toBeUndefined();
    expect((pending.result as { pending: unknown[] }).pending).toHaveLength(0);

    const decided = await call(
      "approvals.decide",
      { approvalId: record.approvalId, decision: "deny", deciderDeviceId: "phone-1" },
      context,
    );
    expect(decided.error?.message).toMatch(/unauthorized|cannot access/i);
    expect(handler.getApprovalQueue().getRecord(record.approvalId)?.state).toBe("pending");
  });

  it.each([
    "agentless.run",
    "canary.captureBaseline",
    "composer.apply",
    "execute",
    "recipe.run",
    "sop.run",
    "workflow.save",
    "workflow.start",
  ])(
    "rejects companion-authenticated %s calls",
    async (method) => {
    const response = await call(
      method,
      {},
      { companionAuth: { sessionId: "paired-device-session", deviceId: "phone-1" } },
    );

    expect(response.error?.message).toContain("local-only");
    },
  );
});
