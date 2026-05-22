/**
 * Home Assistant channel adapter.
 *
 * Uses the documented REST API with Authorization: Bearer TOKEN. Outbound
 * messages call a service derived from channelId, e.g. notify.mobile_app_phone
 * or light.turn_on.
 */

import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

export interface HomeAssistantEvent {
  readonly event_type?: string;
  readonly time_fired?: string;
  readonly data?: Record<string, unknown>;
}

interface HomeAssistantConfig {
  readonly baseUrl?: string;
  readonly token?: string;
  readonly fetch?: typeof fetch;
}

export class HomeAssistantAdapter implements ChannelAdapter {
  readonly type: ChannelType = "home-assistant";
  readonly name = "Home Assistant";

  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;
  private connected = false;
  private messageHandler: ((msg: IncomingMessage) => Promise<void>) | null = null;

  constructor(config: HomeAssistantConfig = {}) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl ?? process.env["HOME_ASSISTANT_BASE_URL"] ?? "");
    this.token = config.token ?? process.env["HOME_ASSISTANT_TOKEN"] ?? "";
    this.fetcher = config.fetch ?? fetch;
  }

  async start(): Promise<void> {
    if (!this.baseUrl || !this.token) {
      throw new Error("HOME_ASSISTANT_BASE_URL and HOME_ASSISTANT_TOKEN are required");
    }
    const response = await this.fetcher(`${this.baseUrl}/api/`, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(`Home Assistant API failed: HTTP ${response.status} ${await response.text()}`);
    }
    this.connected = true;
  }

  async stop(): Promise<void> {
    this.connected = false;
  }

  async send(message: OutgoingMessage): Promise<boolean> {
    if (!this.connected) return false;
    const { domain, service } = parseService(message.channelId);
    const response = await this.fetcher(`${this.baseUrl}/api/services/${domain}/${service}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(servicePayload(message)),
    });
    return response.ok;
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async handleEvent(event: HomeAssistantEvent): Promise<void> {
    if (!this.messageHandler) return;
    const content = eventToText(event);
    if (!content) return;
    await this.messageHandler({
      channelType: "home-assistant",
      channelId: event.event_type ?? "home-assistant",
      senderId: "home-assistant",
      senderName: "Home Assistant",
      content,
      timestamp: new Date(event.time_fired ?? Date.now()),
      metadata: event.data,
    } as IncomingMessage);
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }
}

function parseService(channelId: string): { readonly domain: string; readonly service: string } {
  const [domain, service] = channelId.split(".", 2);
  if (!domain || !service) {
    throw new Error("Home Assistant channelId must be a service like notify.mobile_app_phone");
  }
  return { domain, service };
}

function servicePayload(message: OutgoingMessage): Record<string, unknown> {
  if (message.channelId.startsWith("notify.")) {
    return { message: message.content };
  }
  return { value: message.content };
}

function eventToText(event: HomeAssistantEvent): string | undefined {
  const data = event.data ?? {};
  for (const key of ["message", "new_state", "entity_id", "friendly_name"]) {
    const value = data[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return event.event_type;
}

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}
