import { describe, it, expect } from "vitest";
import {
  createWebhookTriggerBridge,
  withAuditLog,
  type AgentRunner,
  type AgentTrigger,
} from "../../src/orchestration/webhook-trigger-bridge.js";
import type { DispatchEvent } from "../../src/connectors/connector-webhook-server.js";

const SAMPLE_EVENT: DispatchEvent = {
  connectorId: "github-pr",
  kind: "github",
  eventId: "evt-abc",
  receivedAt: 1714663200000,
  headers: { "x-github-event": "pull_request" },
  payload: { pr: 42, action: "opened" },
};

describe("createWebhookTriggerBridge", () => {
  it("invokes the runner with a normalized AgentTrigger", async () => {
    let captured: AgentTrigger | null = null;
    const runner: AgentRunner = async (trigger) => {
      captured = trigger;
      return { ok: true, triggerId: trigger.id };
    };
    const bridge = createWebhookTriggerBridge(runner);
    await bridge(SAMPLE_EVENT);
    expect(captured).not.toBeNull();
    if (!captured) return;
    expect((captured as AgentTrigger).source).toBe("webhook");
    expect((captured as AgentTrigger).connectorId).toBe("github-pr");
    expect((captured as AgentTrigger).connectorKind).toBe("github");
    expect((captured as AgentTrigger).id).toBe("trig_evt-abc");
    expect((captured as AgentTrigger).prompt).toContain("github-pr");
  });

  it("respects a filter function — skipped events never invoke runner", async () => {
    let calls = 0;
    const runner: AgentRunner = async (trigger) => {
      calls++;
      return { ok: true, triggerId: trigger.id };
    };
    const bridge = createWebhookTriggerBridge(runner, {
      filter: (event) => event.kind !== "github", // skip github events
    });
    await bridge(SAMPLE_EVENT);
    expect(calls).toBe(0);
  });

  it("uses a custom prompt template when provided", async () => {
    let captured: AgentTrigger | null = null;
    const runner: AgentRunner = async (trigger) => {
      captured = trigger;
      return { ok: true, triggerId: trigger.id };
    };
    const bridge = createWebhookTriggerBridge(runner, {
      promptTemplate: (event) => `CUSTOM: ${event.connectorId}`,
    });
    await bridge(SAMPLE_EVENT);
    if (!captured) return;
    expect((captured as AgentTrigger).prompt).toBe("CUSTOM: github-pr");
  });

  it("uses a custom metadata builder when provided", async () => {
    let captured: AgentTrigger | null = null;
    const runner: AgentRunner = async (trigger) => {
      captured = trigger;
      return { ok: true, triggerId: trigger.id };
    };
    const bridge = createWebhookTriggerBridge(runner, {
      metadataBuilder: () => ({ extra: "yes", number: 42 }),
    });
    await bridge(SAMPLE_EVENT);
    if (!captured) return;
    expect((captured as AgentTrigger).metadata).toEqual({ extra: "yes", number: 42 });
  });

  it("logs but does not propagate when runner throws", async () => {
    const runner: AgentRunner = async () => {
      throw new Error("kaboom");
    };
    const bridge = createWebhookTriggerBridge(runner);
    // bridge resolves cleanly even when runner throws — host
    // acknowledges separately
    await expect(bridge(SAMPLE_EVENT)).resolves.toBeUndefined();
  });

  it("trigger.id is stable per eventId for retry deduplication", async () => {
    const ids: string[] = [];
    const runner: AgentRunner = async (trigger) => {
      ids.push(trigger.id);
      return { ok: true, triggerId: trigger.id };
    };
    const bridge = createWebhookTriggerBridge(runner);
    await bridge(SAMPLE_EVENT);
    await bridge(SAMPLE_EVENT); // retry — same eventId
    expect(ids[0]).toBe(ids[1]);
  });
});

describe("withAuditLog", () => {
  it("invokes audit sink after runner returns", async () => {
    const audited: { trigger: AgentTrigger; ok: boolean }[] = [];
    const runner: AgentRunner = async (trigger) => ({ ok: true, triggerId: trigger.id });
    const audited_runner = withAuditLog(runner, (trigger, result) => {
      audited.push({ trigger, ok: result.ok });
    });
    const bridge = createWebhookTriggerBridge(audited_runner);
    await bridge(SAMPLE_EVENT);
    expect(audited.length).toBe(1);
    expect(audited[0]?.ok).toBe(true);
  });

  it("audit failures are swallowed (don't kill the runner result)", async () => {
    const runner: AgentRunner = async (trigger) => ({ ok: true, triggerId: trigger.id });
    const audited_runner = withAuditLog(runner, () => {
      throw new Error("audit-broken");
    });
    const bridge = createWebhookTriggerBridge(audited_runner);
    await expect(bridge(SAMPLE_EVENT)).resolves.toBeUndefined();
  });
});
