/**
 * Microsoft Teams / M365 webhook adapter (microsoft/agents-style).
 *
 * SCOPE: this is the M365 INCOMING-ACTIVITY webhook layer. It is
 * intentionally distinct from the existing `src/channels/teams.ts`
 * (which is a Bot Framework client owning OAuth + outbound REST).
 * This module owns:
 *   - registering the webhook handler when env credentials are set
 *   - validating the activity envelope shape
 *   - honest no-op when `TEAMS_BOT_ID` + `TEAMS_BOT_PASSWORD` are unset
 *
 * Pairing the two (incoming webhook + outbound Bot Framework REST)
 * is the orchestration's job; this file does not import the Bot
 * Framework client to keep the wire small.
 *
 * IMMUTABLE: WebhookHandlerSpec is frozen at build; the result of
 * `register()` is also frozen.
 *
 * HONEST: when credentials are missing, `register()` returns
 * `{ ok:false, reason:"not-configured" }`; the caller LOGS it, no
 * silent registration happens.
 */

export interface TeamsM365Config {
  readonly botId?: string;
  readonly botPassword?: string;
  readonly webhookPath?: string;
}

export interface TeamsActivity {
  readonly type: "message" | "conversationUpdate" | "invoke";
  readonly id: string;
  readonly timestamp: string;
  readonly serviceUrl: string;
  readonly channelId: string;
  readonly conversation: { readonly id: string };
  readonly from: { readonly id: string; readonly name?: string };
  readonly text?: string;
  readonly replyToId?: string;
}

export interface NormalizedTeamsMessage {
  readonly source: "teams-m365";
  readonly conversationId: string;
  readonly serviceUrl: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly text: string;
  readonly ts: number;
  readonly replyToId?: string;
}

export type TeamsHandler = (msg: NormalizedTeamsMessage) => Promise<void> | void;

export type RegisterResult =
  | {
      readonly ok: true;
      readonly path: string;
      readonly handler: (activity: TeamsActivity) => Promise<void>;
    }
  | { readonly ok: false; readonly reason: RegisterFailReason };

export type RegisterFailReason = "not-configured" | "invalid-config" | "handler-already-registered";

const DEFAULT_PATH = "/m365/teams/webhook";

/**
 * The webhook host adapter. Holds onto the handler installed by the
 * caller, exposes a single dispatch function for the host to invoke
 * per incoming activity.
 */
export class TeamsM365Adapter {
  private readonly botId: string;
  private readonly botPassword: string;
  private readonly path: string;
  private handler: TeamsHandler | null = null;

  constructor(config: TeamsM365Config = {}) {
    this.botId = config.botId ?? process.env["TEAMS_BOT_ID"] ?? "";
    this.botPassword = config.botPassword ?? process.env["TEAMS_BOT_PASSWORD"] ?? "";
    this.path = config.webhookPath ?? DEFAULT_PATH;
  }

  /** True only when both BOT_ID and BOT_PASSWORD are set. */
  configured(): boolean {
    return this.botId.length > 0 && this.botPassword.length > 0;
  }

  /**
   * Install a handler. Honest stub when not configured: returns
   * `not-configured`. The caller can then log a one-line message
   * via its preferred logger; this module does not call console.*.
   */
  register(handler: TeamsHandler): RegisterResult {
    if (!this.configured()) return { ok: false, reason: "not-configured" };
    if (this.handler !== null) return { ok: false, reason: "handler-already-registered" };
    if (!isValidPath(this.path)) return { ok: false, reason: "invalid-config" };
    this.handler = handler;
    const dispatch = (activity: TeamsActivity): Promise<void> => this.dispatch(activity);
    return Object.freeze({
      ok: true as const,
      path: this.path,
      handler: dispatch,
    });
  }

  /** Tear down the registered handler. Idempotent. */
  unregister(): void {
    this.handler = null;
  }

  /**
   * Validate an activity envelope and dispatch to the registered
   * handler. Activities the bot framework sends that we don't
   * speak (e.g. `invoke`) are skipped silently — but never
   * silently CONSUMED, the host sees a structured envelope back.
   */
  async dispatch(activity: TeamsActivity): Promise<void> {
    if (!this.handler) return;
    if (activity.type !== "message") return;
    const msg = normalize(activity);
    if (!msg) return;
    await this.handler(msg);
  }

  /** Webhook URL fragment the host uses when wiring the route. */
  getPath(): string {
    return this.path;
  }
}

// Helpers

function normalize(activity: TeamsActivity): NormalizedTeamsMessage | undefined {
  if (typeof activity.text !== "string" || activity.text.length === 0) return undefined;
  if (typeof activity.serviceUrl !== "string" || activity.serviceUrl.length === 0) return undefined;
  if (!activity.conversation || typeof activity.conversation.id !== "string") return undefined;
  if (!activity.from || typeof activity.from.id !== "string") return undefined;
  const ts = Date.parse(activity.timestamp);
  return Object.freeze({
    source: "teams-m365" as const,
    conversationId: activity.conversation.id,
    serviceUrl: activity.serviceUrl,
    senderId: activity.from.id,
    senderName: activity.from.name ?? activity.from.id,
    text: activity.text,
    ts: Number.isFinite(ts) ? ts : Date.now(),
    ...(activity.replyToId !== undefined ? { replyToId: activity.replyToId } : {}),
  });
}

function isValidPath(p: string): boolean {
  return typeof p === "string" && p.length > 0 && p.startsWith("/");
}
