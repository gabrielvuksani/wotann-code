/**
 * Mattermost channel adapter.
 *
 * Uses Mattermost REST v4: GET /api/v4/users/me for credential verification
 * and POST /api/v4/posts for outbound channel posts.
 */

import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

export interface MattermostPostEvent {
  readonly event?: string;
  readonly data?: {
    readonly post?: string | Record<string, unknown>;
    readonly sender_name?: string;
  };
}

interface MattermostConfig {
  readonly baseUrl?: string;
  readonly token?: string;
  readonly fetch?: typeof fetch;
}

export class MattermostAdapter implements ChannelAdapter {
  readonly type: ChannelType = "mattermost";
  readonly name = "Mattermost";

  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;
  private connected = false;
  private ownUserId = "";
  private messageHandler: ((msg: IncomingMessage) => Promise<void>) | null = null;

  constructor(config: MattermostConfig = {}) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl ?? process.env["MATTERMOST_BASE_URL"] ?? "");
    this.token = config.token ?? process.env["MATTERMOST_TOKEN"] ?? "";
    this.fetcher = config.fetch ?? fetch;
  }

  async start(): Promise<void> {
    if (!this.baseUrl || !this.token) {
      throw new Error("MATTERMOST_BASE_URL and MATTERMOST_TOKEN are required");
    }
    const user = await this.api<Record<string, unknown>>("/api/v4/users/me");
    this.ownUserId = String(user.id ?? "");
    this.connected = true;
  }

  async stop(): Promise<void> {
    this.connected = false;
  }

  async send(message: OutgoingMessage): Promise<boolean> {
    if (!this.connected) return false;
    const response = await this.fetcher(`${this.baseUrl}/api/v4/posts`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        channel_id: message.channelId,
        message: message.content,
        root_id: message.replyTo,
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

  async handlePostEvent(event: MattermostPostEvent): Promise<void> {
    if (!this.messageHandler || event.event !== "posted") return;
    const post = parsePost(event.data?.post);
    if (!post) return;
    if (post.user_id === this.ownUserId) return;
    await this.messageHandler({
      channelType: "mattermost",
      channelId: post.channel_id,
      senderId: post.user_id,
      senderName: event.data?.sender_name ?? post.user_id,
      content: post.message,
      timestamp: new Date(post.create_at),
      replyTo: post.id,
    });
  }

  private async api<T>(path: string): Promise<T> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(`Mattermost API failed: HTTP ${response.status} ${await response.text()}`);
    }
    return (await response.json()) as T;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }
}

function parsePost(value: unknown): {
  readonly id: string;
  readonly user_id: string;
  readonly channel_id: string;
  readonly message: string;
  readonly create_at: number;
} | null {
  const parsed = typeof value === "string" ? safeJson(value) : value;
  if (!isRecord(parsed)) return null;
  const id = parsed.id;
  const userId = parsed.user_id;
  const channelId = parsed.channel_id;
  const message = parsed.message;
  if (typeof id !== "string" || typeof userId !== "string" || typeof channelId !== "string" || typeof message !== "string") {
    return null;
  }
  return {
    id,
    user_id: userId,
    channel_id: channelId,
    message,
    create_at: Number(parsed.create_at ?? Date.now()),
  };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}
