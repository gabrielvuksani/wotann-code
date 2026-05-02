/**
 * UnifiedInbox tests — multi-channel aggregator.
 */

import { describe, it, expect, vi } from "vitest";
import { UnifiedInbox } from "../../src/channels/unified-inbox.js";
import type {
  ChannelAdapter,
  ChannelType,
  IncomingMessage,
  OutgoingMessage,
} from "../../src/channels/adapter.js";

class FakeAdapter implements ChannelAdapter {
  readonly type: ChannelType;
  readonly name: string;
  private connected = true;
  private handler: ((msg: IncomingMessage) => Promise<void>) | null = null;
  public sent: OutgoingMessage[] = [];
  public sendReturn = true;

  constructor(type: ChannelType, name: string) {
    this.type = type;
    this.name = name;
  }
  async start(): Promise<void> {
    this.connected = true;
  }
  async stop(): Promise<void> {
    this.connected = false;
  }
  setConnected(c: boolean): void {
    this.connected = c;
  }
  async send(message: OutgoingMessage): Promise<boolean> {
    this.sent.push(message);
    return this.sendReturn;
  }
  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.handler = handler;
  }
  isConnected(): boolean {
    return this.connected;
  }
  emit(msg: IncomingMessage): Promise<void> {
    return this.handler ? this.handler(msg) : Promise.resolve();
  }
}

function mkMsg(channel: ChannelType, ts: number, sender = "u1", content = "hi"): IncomingMessage {
  return {
    channelType: channel,
    channelId: `${channel}-chat-1`,
    senderId: sender,
    senderName: `${sender}-name`,
    content,
    timestamp: new Date(ts),
  };
}

describe("UnifiedInbox", () => {
  it("aggregates messages from multiple attached adapters in chronological order", async () => {
    const inbox = new UnifiedInbox();
    const slack = new FakeAdapter("slack", "Slack");
    const tele = new FakeAdapter("telegram", "Telegram");
    inbox.attach(slack);
    inbox.attach(tele);

    await tele.emit(mkMsg("telegram", 200));
    await slack.emit(mkMsg("slack", 100));
    await tele.emit(mkMsg("telegram", 300));

    const all = inbox.list();
    expect(all.map((m) => m.ts)).toEqual([100, 200, 300]);
    expect(all.map((m) => m.channel)).toEqual(["slack", "telegram", "telegram"]);
  });

  it("filters by channel and unreadOnly", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    const b = new FakeAdapter("discord", "Discord");
    inbox.attach(a);
    inbox.attach(b);
    await a.emit(mkMsg("slack", 100));
    await b.emit(mkMsg("discord", 200));

    expect(inbox.list({ channel: "slack" }).length).toBe(1);
    expect(inbox.list({ channel: "discord" }).length).toBe(1);
    expect(inbox.unreadCount()).toBe(2);
    expect(inbox.unreadCount("slack")).toBe(1);
  });

  it("markRead is immutable and idempotent", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    await a.emit(mkMsg("slack", 100));
    const [msg] = inbox.list();
    expect(msg).toBeDefined();
    if (!msg) return;

    const updated = inbox.markRead(msg.id);
    expect(updated?.read).toBe(true);
    expect(msg.read).toBe(false); // original immutable
    const second = inbox.markRead(msg.id);
    expect(second?.read).toBe(true);
    expect(inbox.unreadCount()).toBe(0);
  });

  it("markRead returns undefined for unknown id", () => {
    const inbox = new UnifiedInbox();
    expect(inbox.markRead("nope")).toBeUndefined();
  });

  it("reply returns unknown-message when id is unknown", async () => {
    const inbox = new UnifiedInbox();
    const r = await inbox.reply("nope", "hi");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unknown-message");
  });

  it("reply returns channel-not-attached when adapter detached", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    const detach = inbox.attach(a);
    await a.emit(mkMsg("slack", 100));
    const [msg] = inbox.list();
    expect(msg).toBeDefined();
    detach();
    if (!msg) return;
    const r = await inbox.reply(msg.id, "test");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("channel-not-attached");
  });

  it("reply returns channel-disconnected when adapter offline", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    await a.emit(mkMsg("slack", 100));
    const [msg] = inbox.list();
    expect(msg).toBeDefined();
    a.setConnected(false);
    if (!msg) return;
    const r = await inbox.reply(msg.id, "test");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("channel-disconnected");
  });

  it("reply forwards to adapter.send and returns ok=true on success", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    await a.emit(mkMsg("slack", 100));
    const [msg] = inbox.list();
    if (!msg) throw new Error("expected message");
    const r = await inbox.reply(msg.id, "hello back");
    expect(r.ok).toBe(true);
    expect(a.sent.length).toBe(1);
    expect(a.sent[0]?.content).toBe("hello back");
    expect(a.sent[0]?.channelType).toBe("slack");
  });

  it("reply returns send-failed when adapter returns false", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    a.sendReturn = false;
    inbox.attach(a);
    await a.emit(mkMsg("slack", 100));
    const [msg] = inbox.list();
    if (!msg) throw new Error("expected message");
    const r = await inbox.reply(msg.id, "x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("send-failed");
  });

  it("subscribe receives every new message and unsubscribe stops", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    const handler = vi.fn();
    const unsub = inbox.subscribe(handler);
    await a.emit(mkMsg("slack", 100));
    await a.emit(mkMsg("slack", 200));
    expect(handler).toHaveBeenCalledTimes(2);
    unsub();
    await a.emit(mkMsg("slack", 300));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("subscriber exception does not break dispatch to other subscribers", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    const fail = vi.fn(() => {
      throw new Error("boom");
    });
    const ok = vi.fn();
    inbox.subscribe(fail);
    inbox.subscribe(ok);
    await a.emit(mkMsg("slack", 1));
    expect(fail).toHaveBeenCalled();
    expect(ok).toHaveBeenCalled();
  });

  it("clear empties the buffer; attachedChannels remain", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    await a.emit(mkMsg("slack", 1));
    expect(inbox.size()).toBe(1);
    inbox.clear();
    expect(inbox.size()).toBe(0);
    expect(inbox.attachedChannels()).toEqual(["slack"]);
  });

  it("attached channels list reflects attach/detach", () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    const b = new FakeAdapter("discord", "Discord");
    const detachA = inbox.attach(a);
    inbox.attach(b);
    expect(inbox.attachedChannels()).toEqual(["slack", "discord"]);
    detachA();
    expect(inbox.attachedChannels()).toEqual(["discord"]);
  });

  it("emitted messages are frozen", async () => {
    const inbox = new UnifiedInbox();
    const a = new FakeAdapter("slack", "Slack");
    inbox.attach(a);
    await a.emit(mkMsg("slack", 1));
    const [m] = inbox.list();
    expect(Object.isFrozen(m)).toBe(true);
  });
});
