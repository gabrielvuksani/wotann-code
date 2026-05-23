/**
 * Weixin Official Account adapter.
 *
 * Uses the public Official Account token endpoint and customer-service
 * message API: /cgi-bin/message/custom/send?access_token=...
 */

import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

export interface WeixinTextMessage {
  readonly ToUserName?: string;
  readonly FromUserName?: string;
  readonly CreateTime?: number | string;
  readonly MsgType?: string;
  readonly Content?: string;
  readonly MsgId?: string;
}

interface WeixinConfig {
  readonly appId?: string;
  readonly appSecret?: string;
  readonly fetch?: typeof fetch;
}

interface WeixinTokenResponse {
  readonly access_token?: string;
  readonly expires_in?: number;
  readonly errcode?: number;
  readonly errmsg?: string;
}

interface WeixinSendResponse {
  readonly errcode?: number;
  readonly errmsg?: string;
}

export class WeixinOfficialAccountAdapter implements ChannelAdapter {
  readonly type: ChannelType = "weixin";
  readonly name = "Weixin Official Account";

  private readonly appId: string;
  private readonly appSecret: string;
  private readonly fetcher: typeof fetch;
  private connected = false;
  private accessToken = "";
  private tokenExpiresAt = 0;
  private messageHandler: ((msg: IncomingMessage) => Promise<void>) | null = null;

  constructor(config: WeixinConfig = {}) {
    this.appId = config.appId ?? process.env["WEIXIN_APP_ID"] ?? "";
    this.appSecret = config.appSecret ?? process.env["WEIXIN_APP_SECRET"] ?? "";
    this.fetcher = config.fetch ?? fetch;
  }

  async start(): Promise<void> {
    if (!this.appId || !this.appSecret) {
      throw new Error("WEIXIN_APP_ID and WEIXIN_APP_SECRET are required");
    }
    await this.refreshToken();
    this.connected = true;
  }

  async stop(): Promise<void> {
    this.connected = false;
    this.accessToken = "";
    this.tokenExpiresAt = 0;
  }

  async send(message: OutgoingMessage): Promise<boolean> {
    if (!this.connected) return false;
    await this.ensureToken();
    const response = await this.fetcher(
      `https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=${this.accessToken}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          touser: message.channelId,
          msgtype: "text",
          text: { content: message.content },
        }),
      },
    );
    if (!response.ok) return false;
    const data = (await response.json()) as WeixinSendResponse;
    return (data.errcode ?? 0) === 0;
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async handleMessage(message: WeixinTextMessage): Promise<void> {
    if (!this.messageHandler) return;
    if (message.MsgType !== "text" || !message.Content || !message.FromUserName) return;
    await this.messageHandler({
      channelType: "weixin",
      channelId: message.FromUserName,
      senderId: message.FromUserName,
      senderName: message.FromUserName,
      content: message.Content,
      timestamp: new Date(Number(message.CreateTime ?? Date.now()) * 1000),
      replyTo: message.MsgId,
    });
  }

  private async refreshToken(): Promise<void> {
    const params = new URLSearchParams({
      grant_type: "client_credential",
      appid: this.appId,
      secret: this.appSecret,
    });
    const response = await this.fetcher(`https://api.weixin.qq.com/cgi-bin/token?${params}`);
    if (!response.ok) {
      throw new Error(`Weixin token fetch failed: HTTP ${response.status} ${await response.text()}`);
    }
    const data = (await response.json()) as WeixinTokenResponse;
    if (!data.access_token) {
      throw new Error(`Weixin token fetch failed: ${data.errmsg ?? "unknown"} (code ${data.errcode ?? "n/a"})`);
    }
    this.accessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + Math.max(60, (data.expires_in ?? 7200) - 300) * 1000;
  }

  private async ensureToken(): Promise<void> {
    if (Date.now() >= this.tokenExpiresAt) {
      await this.refreshToken();
    }
  }
}
