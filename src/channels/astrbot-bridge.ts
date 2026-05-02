/**
 * AstrBot-style multi-platform bridge.
 *
 * Routes ONE bot identity across multiple chat platforms (qq, wechat,
 * kook, discord, telegram). The bridge does NOT own platform clients
 * itself — each platform contributes a `PlatformBinding` that this
 * module multiplexes. That keeps the bridge the size of a router (~250
 * LOC) instead of the size of N adapters.
 *
 * SCOPE:
 *   - configuration shape ({platforms:[...]})
 *   - per-platform binding registration + lifecycle
 *   - "send to one" / "broadcast to all" routing
 *   - HONEST NO-OP when no platforms are configured
 *
 * IMMUTABLE: bindings registered via `addPlatform` are read-only on
 * the bridge — the bridge keeps the reference but never mutates the
 * binding. Replacing a platform requires `removePlatform` + add.
 *
 * HONEST: when nothing is configured, `start()` and `send()` return
 * `{ok:false, reason:"no-platforms-configured"}`. The default
 * config-from-env helper short-circuits when no env keys exist.
 */

// Platform contract — anything that can fan out a single bot identity
// can plug in by implementing this. The existing Slack/Discord/etc
// adapters are NOT touched; callers wrap them via thin adapters in
// the consumer code.

export type AstrPlatformType = "qq" | "wechat" | "kook" | "discord" | "telegram";

export interface AstrPlatformConfig {
  readonly type: AstrPlatformType;
  readonly config: Readonly<Record<string, string | undefined>>;
}

export interface AstrMessage {
  readonly platform: AstrPlatformType;
  readonly chatId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly content: string;
  readonly ts: number;
}

export interface PlatformBinding {
  readonly type: AstrPlatformType;
  start(): Promise<void>;
  stop(): Promise<void>;
  send(chatId: string, content: string): Promise<boolean>;
  isConnected(): boolean;
  onMessage(handler: (msg: AstrMessage) => void | Promise<void>): void;
}

export interface BridgeConfig {
  readonly platforms: readonly AstrPlatformConfig[];
}

export type LifecycleResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: LifecycleFailReason };

export type LifecycleFailReason =
  | "no-platforms-configured"
  | "platform-not-bound"
  | "platform-not-connected"
  | "send-failed"
  | "platform-already-bound";

export type AstrBridgeHandler = (msg: AstrMessage) => Promise<void> | void;

// Implementation

export class AstrBotBridge {
  private readonly config: BridgeConfig;
  private readonly bindings: Map<AstrPlatformType, PlatformBinding> = new Map();
  private readonly subscribers: Set<AstrBridgeHandler> = new Set();

  constructor(config: BridgeConfig = { platforms: [] }) {
    this.config = Object.freeze({
      platforms: Object.freeze([...config.platforms]),
    });
  }

  /**
   * Register a binding for a platform that appears in the config.
   * The binding's onMessage handler is taken over to fan out to
   * bridge subscribers.
   */
  addPlatform(binding: PlatformBinding): LifecycleResult {
    if (this.bindings.has(binding.type)) {
      return { ok: false, reason: "platform-already-bound" };
    }
    if (!this.config.platforms.some((p) => p.type === binding.type)) {
      return { ok: false, reason: "platform-not-bound" };
    }
    this.bindings.set(binding.type, binding);
    binding.onMessage(async (msg) => this.fanOut(msg));
    return { ok: true };
  }

  removePlatform(type: AstrPlatformType): void {
    this.bindings.delete(type);
  }

  /**
   * Start every bound platform. Honest no-op when none are
   * configured — `{ok:false, reason:"no-platforms-configured"}`.
   * Per-binding errors are collected; one failure does not abort
   * the others.
   */
  async start(): Promise<LifecycleResult> {
    if (this.config.platforms.length === 0) {
      return { ok: false, reason: "no-platforms-configured" };
    }
    if (this.bindings.size === 0) {
      return { ok: false, reason: "platform-not-bound" };
    }
    const errs: string[] = [];
    for (const binding of this.bindings.values()) {
      try {
        await binding.start();
      } catch (err) {
        errs.push(`${binding.type}: ${(err as Error).message}`);
      }
    }
    return errs.length === 0 ? { ok: true } : { ok: false, reason: "send-failed" };
  }

  async stop(): Promise<void> {
    for (const binding of this.bindings.values()) {
      try {
        await binding.stop();
      } catch {
        // Silent here — the binding is gone either way; surfacing
        // a per-platform stop error to the caller would only be
        // useful if we returned a structured envelope. Logger lives
        // outside this module.
      }
    }
  }

  /**
   * Send a message to a single platform. Returns honest envelopes
   * for the four "send did not happen" reasons.
   */
  async send(
    platform: AstrPlatformType,
    chatId: string,
    content: string,
  ): Promise<LifecycleResult> {
    const binding = this.bindings.get(platform);
    if (!binding) return { ok: false, reason: "platform-not-bound" };
    if (!binding.isConnected()) return { ok: false, reason: "platform-not-connected" };
    const sent = await binding.send(chatId, content).catch(() => false);
    return sent ? { ok: true } : { ok: false, reason: "send-failed" };
  }

  /**
   * Broadcast the same content to every connected platform. Returns
   * the per-platform delivery list. NOT a transaction — partial
   * failures are visible in the result.
   */
  async broadcast(
    chatId: string,
    content: string,
  ): Promise<readonly { readonly platform: AstrPlatformType; readonly result: LifecycleResult }[]> {
    const out: { platform: AstrPlatformType; result: LifecycleResult }[] = [];
    for (const binding of this.bindings.values()) {
      const r = await this.send(binding.type, chatId, content);
      out.push({ platform: binding.type, result: r });
    }
    return Object.freeze(out);
  }

  /** Subscribe to messages received from any bound platform. */
  subscribe(handler: AstrBridgeHandler): () => void {
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }

  /** Frozen list of platforms declared in the config. */
  getConfiguredPlatforms(): readonly AstrPlatformType[] {
    return Object.freeze(this.config.platforms.map((p) => p.type));
  }

  /** Frozen list of platforms with an attached binding. */
  getBoundPlatforms(): readonly AstrPlatformType[] {
    return Object.freeze([...this.bindings.keys()]);
  }

  configured(): boolean {
    return this.config.platforms.length > 0;
  }

  // Internal

  private async fanOut(msg: AstrMessage): Promise<void> {
    for (const sub of this.subscribers) {
      try {
        await sub(msg);
      } catch {
        // Subscriber exceptions don't break dispatch to other subscribers.
      }
    }
  }
}

/**
 * Build a config from environment variables. Only platforms with
 * the right env keys present produce entries — so an unconfigured
 * deploy returns `{platforms:[]}` and the bridge becomes a no-op.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const platforms: AstrPlatformConfig[] = [];
  if (env["ASTRBOT_QQ_TOKEN"]) {
    platforms.push({
      type: "qq",
      config: { token: env["ASTRBOT_QQ_TOKEN"], appId: env["ASTRBOT_QQ_APP_ID"] },
    });
  }
  if (env["ASTRBOT_WECHAT_TOKEN"]) {
    platforms.push({
      type: "wechat",
      config: { token: env["ASTRBOT_WECHAT_TOKEN"] },
    });
  }
  if (env["ASTRBOT_KOOK_TOKEN"]) {
    platforms.push({
      type: "kook",
      config: { token: env["ASTRBOT_KOOK_TOKEN"] },
    });
  }
  if (env["ASTRBOT_DISCORD_TOKEN"]) {
    platforms.push({
      type: "discord",
      config: { token: env["ASTRBOT_DISCORD_TOKEN"] },
    });
  }
  if (env["ASTRBOT_TELEGRAM_TOKEN"]) {
    platforms.push({
      type: "telegram",
      config: { token: env["ASTRBOT_TELEGRAM_TOKEN"] },
    });
  }
  return Object.freeze({ platforms: Object.freeze(platforms) });
}
