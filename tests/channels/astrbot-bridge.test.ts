/**
 * AstrBot multi-platform bridge tests.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  AstrBotBridge,
  configFromEnv,
  type PlatformBinding,
  type AstrPlatformType,
  type AstrMessage,
} from "../../src/channels/astrbot-bridge.js";

class FakeBinding implements PlatformBinding {
  readonly type: AstrPlatformType;
  private connected = false;
  private handler: ((m: AstrMessage) => Promise<void> | void) | null = null;
  public sent: { chatId: string; content: string }[] = [];
  public sendReturn = true;

  constructor(type: AstrPlatformType) {
    this.type = type;
  }
  async start(): Promise<void> {
    this.connected = true;
  }
  async stop(): Promise<void> {
    this.connected = false;
  }
  async send(chatId: string, content: string): Promise<boolean> {
    this.sent.push({ chatId, content });
    return this.sendReturn;
  }
  isConnected(): boolean {
    return this.connected;
  }
  onMessage(h: (m: AstrMessage) => Promise<void> | void): void {
    this.handler = h;
  }
  emit(msg: AstrMessage): Promise<void> {
    return this.handler ? Promise.resolve(this.handler(msg)) : Promise.resolve();
  }
}

beforeEach(() => {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("ASTRBOT_")) delete process.env[k];
  }
});

describe("AstrBotBridge", () => {
  it("is a no-op when no platforms configured", async () => {
    const bridge = new AstrBotBridge();
    expect(bridge.configured()).toBe(false);
    const r = await bridge.start();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no-platforms-configured");
    expect(bridge.getBoundPlatforms().length).toBe(0);
  });

  it("addPlatform fails when platform not in config", () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "qq", config: {} }] });
    const r = bridge.addPlatform(new FakeBinding("discord"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("platform-not-bound");
  });

  it("rejects double-binding the same platform", () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "telegram", config: {} }] });
    expect(bridge.addPlatform(new FakeBinding("telegram")).ok).toBe(true);
    const r2 = bridge.addPlatform(new FakeBinding("telegram"));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("platform-already-bound");
  });

  it("start brings up all bound platforms", async () => {
    const bridge = new AstrBotBridge({
      platforms: [
        { type: "discord", config: {} },
        { type: "telegram", config: {} },
      ],
    });
    const d = new FakeBinding("discord");
    const t = new FakeBinding("telegram");
    expect(bridge.addPlatform(d).ok).toBe(true);
    expect(bridge.addPlatform(t).ok).toBe(true);
    const r = await bridge.start();
    expect(r.ok).toBe(true);
    expect(d.isConnected()).toBe(true);
    expect(t.isConnected()).toBe(true);
  });

  it("send fails when platform not bound", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const r = await bridge.send("discord", "ch", "hi");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("platform-not-bound");
  });

  it("send fails when binding disconnected", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const d = new FakeBinding("discord");
    bridge.addPlatform(d);
    // No start() — still disconnected
    const r = await bridge.send("discord", "ch", "hi");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("platform-not-connected");
  });

  it("send forwards to binding when connected", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const d = new FakeBinding("discord");
    bridge.addPlatform(d);
    await bridge.start();
    const r = await bridge.send("discord", "ch-1", "yo");
    expect(r.ok).toBe(true);
    expect(d.sent).toEqual([{ chatId: "ch-1", content: "yo" }]);
  });

  it("send returns send-failed when binding returns false", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const d = new FakeBinding("discord");
    d.sendReturn = false;
    bridge.addPlatform(d);
    await bridge.start();
    const r = await bridge.send("discord", "x", "y");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("send-failed");
  });

  it("broadcast delivers to every bound platform", async () => {
    const bridge = new AstrBotBridge({
      platforms: [
        { type: "discord", config: {} },
        { type: "telegram", config: {} },
      ],
    });
    const d = new FakeBinding("discord");
    const t = new FakeBinding("telegram");
    bridge.addPlatform(d);
    bridge.addPlatform(t);
    await bridge.start();
    const out = await bridge.broadcast("ch-1", "hello");
    expect(out.length).toBe(2);
    expect(out.every((r) => r.result.ok)).toBe(true);
    expect(d.sent[0]?.content).toBe("hello");
    expect(t.sent[0]?.content).toBe("hello");
  });

  it("subscribe receives messages from any platform", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const d = new FakeBinding("discord");
    bridge.addPlatform(d);
    const handler = vi.fn();
    bridge.subscribe(handler);
    await d.emit({
      platform: "discord",
      chatId: "c",
      senderId: "s",
      senderName: "n",
      content: "x",
      ts: 1,
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("subscriber exception does not break others", async () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    const d = new FakeBinding("discord");
    bridge.addPlatform(d);
    const fail = vi.fn().mockImplementation(() => {
      throw new Error("boom");
    });
    const ok = vi.fn();
    bridge.subscribe(fail);
    bridge.subscribe(ok);
    await d.emit({
      platform: "discord",
      chatId: "c",
      senderId: "s",
      senderName: "n",
      content: "x",
      ts: 1,
    });
    expect(ok).toHaveBeenCalled();
  });

  it("removePlatform detaches binding", () => {
    const bridge = new AstrBotBridge({ platforms: [{ type: "discord", config: {} }] });
    bridge.addPlatform(new FakeBinding("discord"));
    expect(bridge.getBoundPlatforms()).toEqual(["discord"]);
    bridge.removePlatform("discord");
    expect(bridge.getBoundPlatforms()).toEqual([]);
  });
});

describe("configFromEnv", () => {
  it("returns empty platforms when no env keys set", () => {
    const cfg = configFromEnv({});
    expect(cfg.platforms.length).toBe(0);
  });

  it("includes only platforms with token env keys present", () => {
    const cfg = configFromEnv({
      ASTRBOT_DISCORD_TOKEN: "t1",
      ASTRBOT_TELEGRAM_TOKEN: "t2",
    });
    const types = cfg.platforms.map((p) => p.type).sort();
    expect(types).toEqual(["discord", "telegram"]);
  });

  it("handles all 5 platform env vars", () => {
    const cfg = configFromEnv({
      ASTRBOT_QQ_TOKEN: "1",
      ASTRBOT_WECHAT_TOKEN: "2",
      ASTRBOT_KOOK_TOKEN: "3",
      ASTRBOT_DISCORD_TOKEN: "4",
      ASTRBOT_TELEGRAM_TOKEN: "5",
    });
    expect(cfg.platforms.length).toBe(5);
  });
});
