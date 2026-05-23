/**
 * QQ Bot channel adapter.
 *
 * Implements Tencent QQ Bot v2 send endpoints for C2C and group messages:
 * /v2/users/{openid}/messages and /v2/groups/{group_openid}/messages.
 */

import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

export interface QQBotMessageEvent {
  readonly id?: string;
  readonly event_id?: string;
  readonly content?: string;
  readonly author?: { readonly id?: string; readonly username?: string };
  readonly user_openid?: string;
  readonly group_openid?: string;
  readonly channel_id?: string;
  readonly timestamp?: string | number;
}

interface QQBotConfig {
  readonly accessToken?: string;
  readonly sandbox?: boolean;
  readonly fetch?: typeof fetch;
}

export class QQBotAdapter implements ChannelAdapter {
  readonly type: ChannelType = "qq";
  readonly name = "QQ Bot";

  private readonly accessToken: string;
  private readonly apiBase: string;
  private readonly fetcher: typeof fetch;
  private connected = false;
  private messageHandler: ((msg: IncomingMessage) => Promise<void>) | null = null;

  constructor(config: QQBotConfig = {}) {
    this.accessToken = config.accessToken ?? process.env["QQ_BOT_ACCESS_TOKEN"] ?? "";
    this.apiBase = config.sandbox === true || process.env["QQ_BOT_SANDBOX"] === "1"
      ? "https://sandbox.api.sgroup.qq.com"
      : "https://api.sgroup.qq.com";
    this.fetcher = config.fetch ?? fetch;
  }

  async start(): Promise<void> {
    if (!this.accessToken) {
      throw new Error("QQ_BOT_ACCESS_TOKEN is required");
    }
    this.connected = true;
  }

  async stop(): Promise<void> {
    this.connected = false;
  }

  async send(message: OutgoingMessage): Promise<boolean> {
    if (!this.connected) return false;
    const target = parseTarget(message.channelId);
    const response = await this.fetcher(`${this.apiBase}${target.path}`, {
      method: "POST",
      headers: {
        Authorization: `QQBot ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content: message.content,
        msg_type: 0,
        msg_id: message.replyTo,
        msg_seq: 1,
      }),
    });
    return response.ok;
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async handleEvent(event: QQBotMessageEvent): Promise<void> {
    if (!this.messageHandler || !event.content) return;
    const channelId = event.group_openid
      ? `group:${event.group_openid}`
      : event.user_openid
        ? `user:${event.user_openid}`
        : event.channel_id
          ? `channel:${event.channel_id}`
          : "";
    if (!channelId) return;
    await this.messageHandler({
      channelType: "qq",
      channelId,
      senderId: event.author?.id ?? event.user_openid ?? channelId,
      senderName: event.author?.username ?? event.author?.id ?? event.user_openid ?? channelId,
      content: event.content,
      timestamp: new Date(event.timestamp ?? Date.now()),
      replyTo: event.id,
    });
  }
}

function parseTarget(channelId: string): { readonly path: string } {
  const [kind, id] = channelId.split(":", 2);
  if (!id) {
    return { path: `/v2/users/${encodeURIComponent(channelId)}/messages` };
  }
  if (kind === "group") {
    return { path: `/v2/groups/${encodeURIComponent(id)}/messages` };
  }
  if (kind === "user") {
    return { path: `/v2/users/${encodeURIComponent(id)}/messages` };
  }
  if (kind === "channel") {
    return { path: `/channels/${encodeURIComponent(id)}/messages` };
  }
  return { path: `/v2/users/${encodeURIComponent(id)}/messages` };
}
