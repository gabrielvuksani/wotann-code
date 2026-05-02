import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  registerTeamsWebhook,
  type NormalizedTeamsMessage,
} from "../../src/channels/teams.js";

const SAMPLE_ACTIVITY = {
  type: "message" as const,
  id: "act-1",
  timestamp: "2026-05-02T12:00:00Z",
  channelId: "msteams",
  from: { id: "user-1", name: "Test User" },
  conversation: { id: "conv-1" },
  text: "hello",
  serviceUrl: "https://smba.trafficmanager.net/amer/",
};

describe("registerTeamsWebhook — config gates", () => {
  beforeEach(() => {
    delete process.env["TEAMS_BOT_ID"];
    delete process.env["TEAMS_BOT_PASSWORD"];
  });

  afterEach(() => {
    delete process.env["TEAMS_BOT_ID"];
    delete process.env["TEAMS_BOT_PASSWORD"];
  });

  it("not-configured when env vars unset and no config provided", () => {
    const result = registerTeamsWebhook(() => {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not-configured");
  });

  it("not-configured when only botId provided", () => {
    const result = registerTeamsWebhook(() => {}, { botId: "abc" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not-configured");
  });

  it("invalid-config when webhook path does not start with /", () => {
    const result = registerTeamsWebhook(() => {}, {
      botId: "abc",
      botPassword: "xyz",
      webhookPath: "no-leading-slash",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid-config");
  });

  it("ok with config bypassing env vars", () => {
    const result = registerTeamsWebhook(() => {}, {
      botId: "abc",
      botPassword: "xyz",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.path).toBe("/m365/teams/webhook");
  });

  it("ok with env vars set", () => {
    process.env["TEAMS_BOT_ID"] = "abc";
    process.env["TEAMS_BOT_PASSWORD"] = "xyz";
    const result = registerTeamsWebhook(() => {});
    expect(result.ok).toBe(true);
  });

  it("respects custom webhookPath when valid", () => {
    const result = registerTeamsWebhook(() => {}, {
      botId: "abc",
      botPassword: "xyz",
      webhookPath: "/custom/teams",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.path).toBe("/custom/teams");
  });
});

describe("registerTeamsWebhook — dispatch", () => {
  it("dispatches normalized message to handler", async () => {
    let captured: NormalizedTeamsMessage | null = null;
    const result = registerTeamsWebhook(
      async (msg) => {
        captured = msg;
      },
      { botId: "abc", botPassword: "xyz" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await result.dispatch(SAMPLE_ACTIVITY);
    expect(captured).not.toBeNull();
    if (!captured) return;
    expect((captured as NormalizedTeamsMessage).source).toBe("teams-m365");
    expect((captured as NormalizedTeamsMessage).text).toBe("hello");
    expect((captured as NormalizedTeamsMessage).senderName).toBe("Test User");
  });

  it("skips non-message activity types silently", async () => {
    let called = false;
    const result = registerTeamsWebhook(
      () => {
        called = true;
      },
      { botId: "abc", botPassword: "xyz" },
    );
    if (!result.ok) return;
    await result.dispatch({ ...SAMPLE_ACTIVITY, type: "conversationUpdate" });
    await result.dispatch({ ...SAMPLE_ACTIVITY, type: "invoke" });
    expect(called).toBe(false);
  });

  it("skips messages without text", async () => {
    let called = false;
    const result = registerTeamsWebhook(
      () => {
        called = true;
      },
      { botId: "abc", botPassword: "xyz" },
    );
    if (!result.ok) return;
    await result.dispatch({ ...SAMPLE_ACTIVITY, text: undefined });
    expect(called).toBe(false);
  });

  it("preserves replyToId in normalized message when present", async () => {
    let captured: NormalizedTeamsMessage | null = null;
    const result = registerTeamsWebhook(
      async (msg) => {
        captured = msg;
      },
      { botId: "abc", botPassword: "xyz" },
    );
    if (!result.ok) return;
    await result.dispatch({ ...SAMPLE_ACTIVITY, replyToId: "act-0" });
    expect(captured).not.toBeNull();
    if (!captured) return;
    expect((captured as NormalizedTeamsMessage).replyToId).toBe("act-0");
  });
});
