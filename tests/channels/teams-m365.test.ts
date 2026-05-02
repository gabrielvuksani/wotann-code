/**
 * Teams M365 webhook adapter tests.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  TeamsM365Adapter,
  type TeamsActivity,
} from "../../src/channels/teams-m365.js";

beforeEach(() => {
  delete process.env["TEAMS_BOT_ID"];
  delete process.env["TEAMS_BOT_PASSWORD"];
});

function activity(overrides: Partial<TeamsActivity> = {}): TeamsActivity {
  return {
    type: "message",
    id: "act-1",
    timestamp: new Date(1700000000000).toISOString(),
    serviceUrl: "https://service.example",
    channelId: "msteams",
    conversation: { id: "conv-1" },
    from: { id: "u1", name: "User One" },
    text: "hello",
    ...overrides,
  };
}

describe("TeamsM365Adapter", () => {
  it("reports not configured when env vars missing", () => {
    const adapter = new TeamsM365Adapter();
    expect(adapter.configured()).toBe(false);
    const r = adapter.register(async () => {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("not-configured");
  });

  it("reads credentials from env", () => {
    process.env["TEAMS_BOT_ID"] = "bot-id";
    process.env["TEAMS_BOT_PASSWORD"] = "bot-pass";
    const adapter = new TeamsM365Adapter();
    expect(adapter.configured()).toBe(true);
  });

  it("rejects an invalid webhookPath", () => {
    const adapter = new TeamsM365Adapter({
      botId: "x",
      botPassword: "y",
      webhookPath: "no-leading-slash",
    });
    const r = adapter.register(async () => {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("invalid-config");
  });

  it("rejects double registration", () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const a = adapter.register(async () => {});
    expect(a.ok).toBe(true);
    const b = adapter.register(async () => {});
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toBe("handler-already-registered");
  });

  it("dispatches a normalized message envelope to the handler", async () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const handler = vi.fn();
    const r = adapter.register(handler);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await r.handler(activity());
    expect(handler).toHaveBeenCalledTimes(1);
    const [msg] = handler.mock.calls[0] as [Record<string, unknown>];
    expect(msg["source"]).toBe("teams-m365");
    expect(msg["text"]).toBe("hello");
    expect(msg["conversationId"]).toBe("conv-1");
    expect(msg["senderName"]).toBe("User One");
  });

  it("skips non-message activity types", async () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const handler = vi.fn();
    const r = adapter.register(handler);
    if (!r.ok) throw new Error("expected register");
    await r.handler(activity({ type: "conversationUpdate", text: undefined }));
    expect(handler).not.toHaveBeenCalled();
  });

  it("skips activities with empty text", async () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const handler = vi.fn();
    const r = adapter.register(handler);
    if (!r.ok) throw new Error("expected register");
    await r.handler(activity({ text: "" }));
    expect(handler).not.toHaveBeenCalled();
  });

  it("falls back to senderId when name missing", async () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const handler = vi.fn();
    const r = adapter.register(handler);
    if (!r.ok) throw new Error("expected register");
    await r.handler(activity({ from: { id: "anon" } }));
    const [msg] = handler.mock.calls[0] as [Record<string, unknown>];
    expect(msg["senderName"]).toBe("anon");
  });

  it("unregister disables the handler", async () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    const handler = vi.fn();
    const r = adapter.register(handler);
    if (!r.ok) throw new Error("expected register");
    adapter.unregister();
    await r.handler(activity());
    expect(handler).not.toHaveBeenCalled();
  });

  it("getPath defaults to /m365/teams/webhook", () => {
    const adapter = new TeamsM365Adapter({ botId: "x", botPassword: "y" });
    expect(adapter.getPath()).toBe("/m365/teams/webhook");
  });

  it("getPath accepts a custom path", () => {
    const adapter = new TeamsM365Adapter({
      botId: "x",
      botPassword: "y",
      webhookPath: "/custom",
    });
    expect(adapter.getPath()).toBe("/custom");
  });
});
