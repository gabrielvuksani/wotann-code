/**
 * BlueBubbles channel adapter.
 *
 * BlueBubbles exposes a REST API from the macOS BlueBubbles Server app.
 * Sending text uses POST /api/v1/message/text?password=... with chatGuid,
 * tempGuid, message, and method per the published Postman collection.
 */

import { randomUUID } from "node:crypto";
import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

export interface BlueBubblesSocketEvent {
  readonly type?: string;
  readonly guid?: string;
  readonly chatGuid?: string;
  readonly handle?: { readonly address?: string };
  readonly text?: string;
  readonly message?: string;
  readonly dateCreated?: number;
  readonly isFromMe?: boolean;
}

interface BlueBubblesConfig {
  readonly baseUrl?: string;
  readonly password?: string;
  readonly method?: "apple-script" | "private-api";
  readonly fetch?: typeof fetch;
}

export class BlueBubblesAdapter implements ChannelAdapter {
  readonly type: ChannelType = "bluebubbles";
  readonly name = "BlueBubbles";

  private readonly baseUrl: string;
  private readonly password: string;
  private readonly method: "apple-script" | "private-api";
  private readonly fetcher: typeof fetch;
  private connected = false;
  private messageHandler: ((msg: IncomingMessage) => Promise<void>) | null = null;

  constructor(config: BlueBubblesConfig = {}) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl ?? process.env["BLUEBUBBLES_BASE_URL"] ?? "");
    this.password = config.password ?? process.env["BLUEBUBBLES_PASSWORD"] ?? "";
    this.method =
      config.method ?? (process.env["BLUEBUBBLES_METHOD"] as "apple-script" | "private-api") ?? "apple-script";
    this.fetcher = config.fetch ?? fetch;
  }

  async start(): Promise<void> {
    if (!this.baseUrl || !this.password) {
      throw new Error("BLUEBUBBLES_BASE_URL and BLUEBUBBLES_PASSWORD are required");
    }
    const response = await this.fetcher(this.url("/api/v1/server/info"));
    if (!response.ok) {
      throw new Error(`BlueBubbles server info failed: HTTP ${response.status} ${await response.text()}`);
    }
    this.connected = true;
  }

  async stop(): Promise<void> {
    this.connected = false;
  }

  async send(message: OutgoingMessage): Promise<boolean> {
    if (!this.connected) return false;
    const response = await this.fetcher(this.url("/api/v1/message/text"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatGuid: message.channelId,
        tempGuid: randomUUID(),
        message: message.content,
        method: this.method,
        selectedMessageGuid: message.replyTo ?? "",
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

  async handleSocketEvent(event: BlueBubblesSocketEvent): Promise<void> {
    if (!this.messageHandler) return;
    if (event.isFromMe === true) return;
    const content = event.text ?? event.message;
    const channelId = event.chatGuid;
    if (!content || !channelId) return;

    await this.messageHandler({
      channelType: "bluebubbles",
      channelId,
      senderId: event.handle?.address ?? channelId,
      senderName: event.handle?.address ?? channelId,
      content,
      timestamp: new Date(event.dateCreated ?? Date.now()),
      replyTo: event.guid,
    });
  }

  private url(path: string): string {
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set("password", this.password);
    return url.toString();
  }
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}
