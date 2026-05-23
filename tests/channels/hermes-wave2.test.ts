import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlueBubblesAdapter } from "../../src/channels/bluebubbles.js";
import { HomeAssistantAdapter } from "../../src/channels/home-assistant.js";
import { MattermostAdapter } from "../../src/channels/mattermost.js";
import { QQBotAdapter } from "../../src/channels/qq.js";
import { createAvailableAdapters, getChannelStatus } from "../../src/channels/auto-detect.js";
import { WeComAdapter } from "../../src/channels/wechat.js";
import { WeixinOfficialAccountAdapter } from "../../src/channels/weixin.js";

const okJson = (body: unknown = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("Hermes Wave 2 channel adapters", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends BlueBubbles text through the documented message/text endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const adapter = new BlueBubblesAdapter({
      baseUrl: "https://bb.example",
      password: "pw",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return okJson({ ok: true });
      },
    });

    await adapter.start();
    const sent = await adapter.send({
      channelType: "bluebubbles",
      channelId: "iMessage;+;chat-guid",
      content: "hello",
      replyTo: "msg-guid",
    });

    expect(sent).toBe(true);
    expect(calls[0]?.url).toBe("https://bb.example/api/v1/server/info?password=pw");
    expect(calls[1]?.url).toBe("https://bb.example/api/v1/message/text?password=pw");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual(
      expect.objectContaining({
        chatGuid: "iMessage;+;chat-guid",
        message: "hello",
        method: "apple-script",
        selectedMessageGuid: "msg-guid",
      }),
    );
  });

  it("maps BlueBubbles socket events into inbound messages", async () => {
    const adapter = new BlueBubblesAdapter({ baseUrl: "https://bb.example", password: "pw" });
    const received: unknown[] = [];
    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.handleSocketEvent({
      guid: "msg-1",
      chatGuid: "chat-1",
      handle: { address: "alice@example.com" },
      text: "from iMessage",
      dateCreated: 1_700_000_000_000,
    });

    expect(received[0]).toEqual(
      expect.objectContaining({
        channelType: "bluebubbles",
        channelId: "chat-1",
        senderId: "alice@example.com",
        content: "from iMessage",
      }),
    );
  });

  it("sends Mattermost posts and dispatches posted events", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const adapter = new MattermostAdapter({
      baseUrl: "https://mattermost.example",
      token: "token",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return calls.length === 1 ? okJson({ id: "bot" }) : okJson({ id: "post-1" });
      },
    });
    const received: unknown[] = [];
    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.start();
    await adapter.send({ channelType: "mattermost", channelId: "channel-1", content: "ship it" });
    await adapter.handlePostEvent({
      event: "posted",
      data: {
        sender_name: "Alice",
        post: JSON.stringify({
          id: "post-2",
          user_id: "alice",
          channel_id: "channel-1",
          message: "hi",
          create_at: 1_700_000_000_000,
        }),
      },
    });

    expect(calls[0]?.url).toBe("https://mattermost.example/api/v4/users/me");
    expect(calls[1]?.url).toBe("https://mattermost.example/api/v4/posts");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      channel_id: "channel-1",
      message: "ship it",
    });
    expect(received[0]).toEqual(expect.objectContaining({ channelType: "mattermost", content: "hi" }));
  });

  it("sends QQ Bot group messages through the v2 group endpoint", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const adapter = new QQBotAdapter({
      accessToken: "qq-token",
      sandbox: true,
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return okJson({ id: "qq-msg" });
      },
    });

    await adapter.start();
    const sent = await adapter.send({
      channelType: "qq",
      channelId: "group:group-openid",
      content: "hello QQ",
      replyTo: "source-msg",
    });

    expect(sent).toBe(true);
    expect(calls[0]?.url).toBe("https://sandbox.api.sgroup.qq.com/v2/groups/group-openid/messages");
    expect(calls[0]?.init?.headers).toEqual(
      expect.objectContaining({ Authorization: "QQBot qq-token" }),
    );
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      content: "hello QQ",
      msg_type: 0,
      msg_id: "source-msg",
      msg_seq: 1,
    });
  });

  it("calls Home Assistant services and maps events", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const adapter = new HomeAssistantAdapter({
      baseUrl: "http://ha.local:8123",
      token: "ha-token",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return okJson({ message: "API running." });
      },
    });
    const received: unknown[] = [];
    adapter.onMessage(async (msg) => {
      received.push(msg);
    });

    await adapter.start();
    await adapter.send({
      channelType: "home-assistant",
      channelId: "notify.mobile_app_phone",
      content: "WOTANN update",
    });
    await adapter.handleEvent({
      event_type: "wotann_command",
      data: { message: "run scene" },
      time_fired: "2026-05-21T00:00:00Z",
    });

    expect(calls[0]?.url).toBe("http://ha.local:8123/api/");
    expect(calls[1]?.url).toBe("http://ha.local:8123/api/services/notify/mobile_app_phone");
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ message: "WOTANN update" });
    expect(received[0]).toEqual(
      expect.objectContaining({ channelType: "home-assistant", content: "run scene" }),
    );
  });

  it("sends Weixin customer-service messages and keeps WeCom as a first-class channel", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const adapter = new WeixinOfficialAccountAdapter({
      appId: "wx-app",
      appSecret: "wx-secret",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return calls.length === 1 ? okJson({ access_token: "wx-token", expires_in: 7200 }) : okJson({ errcode: 0 });
      },
    });

    await adapter.start();
    const sent = await adapter.send({
      channelType: "weixin",
      channelId: "openid-1",
      content: "hello Weixin",
    });
    const wecom = new WeComAdapter({ webhookUrl: "https://wecom.example/hook" });

    expect(sent).toBe(true);
    expect(calls[0]?.url).toContain("/cgi-bin/token?grant_type=client_credential");
    expect(calls[1]?.url).toBe(
      "https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=wx-token",
    );
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      touser: "openid-1",
      msgtype: "text",
      text: { content: "hello Weixin" },
    });
    expect(wecom.type).toBe("wecom");
  });

  it("detects Hermes Wave 2 adapters from channels.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-channels-"));
    const configPath = join(dir, "channels.json");
    try {
      writeFileSync(
        configPath,
        JSON.stringify({
          bluebubbles: { baseUrl: "https://bb.example", password: "pw" },
          qq: { accessToken: "qq-token", sandbox: true },
          mattermost: { baseUrl: "https://mm.example", token: "mm-token" },
          homeAssistant: { baseUrl: "http://ha.local:8123", token: "ha-token" },
          wecom: { webhookUrl: "https://wecom.example/hook" },
          weixin: { appId: "wx-app", appSecret: "wx-secret" },
        }),
      );

      const adapters = createAvailableAdapters(configPath)
        .filter((entry) => entry.adapter)
        .map((entry) => entry.type);
      const status = getChannelStatus(configPath).channels.filter((entry) => entry.configured);

      expect(adapters).toEqual(
        expect.arrayContaining([
          "bluebubbles",
          "qq",
          "mattermost",
          "home-assistant",
          "wecom",
          "weixin",
        ]),
      );
      expect(status.map((entry) => entry.type)).toEqual(expect.arrayContaining(adapters));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
