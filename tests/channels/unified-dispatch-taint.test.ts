import { describe, expect, it } from "vitest";
import type { ChannelAdapter, ChannelMessage } from "../../src/channels/gateway.js";
import { UnifiedDispatchPlane } from "../../src/channels/unified-dispatch.js";

class MemoryAdapter implements ChannelAdapter {
  readonly type = "slack";
  readonly name = "memory-slack";
  connected = true;
  readonly sent: Array<{ readonly channelId: string; readonly content: string }> = [];

  async send(channelId: string, content: string): Promise<boolean> {
    this.sent.push({ channelId, content });
    return true;
  }

  onMessage(_handler: (message: ChannelMessage) => void): void {}

  async connect(): Promise<boolean> {
    return true;
  }

  async disconnect(): Promise<void> {}
}

describe("UnifiedDispatchPlane outbound taint gate", () => {
  it("fails closed before adapter dispatch when runtime authorization is required", async () => {
    const plane = new UnifiedDispatchPlane({ requireOutboundAuthorization: true });
    const adapter = new MemoryAdapter();
    plane.registerAdapter(adapter);

    expect(await plane.sendToChannel("slack", "C1", "private output")).toBe(false);
    expect(adapter.sent).toEqual([]);
  });

  it("authorizes the exact destination and content before dispatch", async () => {
    const plane = new UnifiedDispatchPlane({ requireOutboundAuthorization: true });
    const payloads: unknown[] = [];
    plane.setOutboundAuthorizer(async (payload) => {
      payloads.push(payload);
      return { ok: true };
    });
    const adapter = new MemoryAdapter();
    plane.registerAdapter(adapter);

    expect(await plane.sendToChannel("slack", "C1", "bound output", "m1")).toBe(true);
    expect(payloads).toEqual([
      {
        channelType: "slack",
        channelId: "C1",
        content: "bound output",
        replyTo: "m1",
        purpose: "send",
      },
    ]);
    expect(adapter.sent).toEqual([{ channelId: "C1", content: "bound output" }]);
  });
});
