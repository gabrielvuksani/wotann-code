/**
 * UnifiedInbox — multi-channel unified inbox aggregator (openclaw-style).
 *
 * Aggregates messages from registered ChannelAdapter instances into a
 * single ordered stream. Provides:
 *   - subscribe(handler)        — receive every message (chronological)
 *   - list({channel?, since?})  — read recent messages
 *   - markRead(msgId)           — flag a message as read
 *   - unreadCount(channel?)     — count unseen
 *   - reply(msgId, text)        — reply to a message via its source channel
 *
 * SCOPE: this module only ATTACHES to existing ChannelAdapter
 * implementations through their public interface (onMessage / send).
 * It does NOT modify any existing adapter file. Adapters are passed in
 * via `attach()` — the inbox is fully decoupled from concrete adapters.
 *
 * IMMUTABLE: every recorded message is frozen; lists return readonly
 * snapshots; markRead returns a new copy.
 *
 * HONEST FAILURES: reply() returns {ok:false, reason} when the channel
 * isn't connected, the message isn't known, or the adapter rejects.
 */

import type { ChannelAdapter, ChannelType, IncomingMessage, OutgoingMessage } from "./adapter.js";

// ── Public types ──────────────────────────────────────────────

export interface InboxMessage {
  readonly id: string;
  readonly channel: ChannelType;
  readonly channelId: string;
  readonly ts: number;
  readonly sender: string;
  readonly senderName: string;
  readonly content: string;
  readonly threadId?: string;
  readonly read: boolean;
}

export interface ListFilter {
  readonly channel?: ChannelType;
  readonly since?: number;
  readonly limit?: number;
  readonly unreadOnly?: boolean;
}

export type ReplyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ReplyFailReason };

export type ReplyFailReason =
  | "unknown-message"
  | "channel-not-attached"
  | "channel-disconnected"
  | "send-failed";

export type InboxHandler = (msg: InboxMessage) => void;

// ── Implementation ────────────────────────────────────────────

const DEFAULT_LIST_LIMIT = 100;
const MAX_BUFFER_SIZE = 5_000;

export class UnifiedInbox {
  /** Insertion-ordered map of all known messages by id. */
  private readonly messages: Map<string, InboxMessage> = new Map();

  /** ChannelType -> attached adapter (for reply()). */
  private readonly adapters: Map<ChannelType, ChannelAdapter> = new Map();

  /** Subscribers for the live message stream. */
  private readonly subscribers: Set<InboxHandler> = new Set();

  /**
   * Attach a channel adapter. The inbox installs its own onMessage
   * handler — adapters that follow the pattern of `messageHandler =
   * handler` will overwrite any pre-existing handler. Callers that
   * want to compose handlers should compose at the adapter level.
   *
   * Returns a detach function. Detaching does NOT call adapter.stop().
   */
  attach(adapter: ChannelAdapter): () => void {
    this.adapters.set(adapter.type, adapter);
    adapter.onMessage(async (msg) => this.onIncoming(msg));
    return () => {
      this.adapters.delete(adapter.type);
    };
  }

  /** Subscribe to live messages. Returns an unsubscribe function. */
  subscribe(handler: InboxHandler): () => void {
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }

  /** Read messages, optionally filtered. Newest LAST (chronological). */
  list(filter: ListFilter = {}): readonly InboxMessage[] {
    const limit = filter.limit ?? DEFAULT_LIST_LIMIT;
    const out: InboxMessage[] = [];
    for (const msg of this.messages.values()) {
      if (filter.channel !== undefined && msg.channel !== filter.channel) continue;
      if (filter.since !== undefined && msg.ts < filter.since) continue;
      if (filter.unreadOnly === true && msg.read) continue;
      out.push(msg);
    }
    out.sort((a, b) => a.ts - b.ts);
    return Object.freeze(out.slice(-limit));
  }

  get(msgId: string): InboxMessage | undefined {
    return this.messages.get(msgId);
  }

  /** Mark a message as read. Returns the updated message or undefined. */
  markRead(msgId: string): InboxMessage | undefined {
    const existing = this.messages.get(msgId);
    if (!existing) return undefined;
    if (existing.read) return existing;
    const updated: InboxMessage = Object.freeze({ ...existing, read: true });
    this.messages.set(msgId, updated);
    return updated;
  }

  /** Number of unread messages, optionally per channel. */
  unreadCount(channel?: ChannelType): number {
    let n = 0;
    for (const msg of this.messages.values()) {
      if (channel !== undefined && msg.channel !== channel) continue;
      if (!msg.read) n += 1;
    }
    return n;
  }

  /**
   * Reply to a known message via its source channel adapter.
   * Honest failure modes — never throws.
   */
  async reply(msgId: string, text: string): Promise<ReplyResult> {
    const msg = this.messages.get(msgId);
    if (!msg) return { ok: false, reason: "unknown-message" };
    const adapter = this.adapters.get(msg.channel);
    if (!adapter) return { ok: false, reason: "channel-not-attached" };
    if (!adapter.isConnected()) return { ok: false, reason: "channel-disconnected" };

    const out: OutgoingMessage = {
      channelType: msg.channel,
      channelId: msg.channelId,
      content: text,
      replyTo: msg.threadId ?? msg.id,
    };
    const sent = await adapter.send(out).catch(() => false);
    return sent ? { ok: true } : { ok: false, reason: "send-failed" };
  }

  /** Currently attached channel types. */
  attachedChannels(): readonly ChannelType[] {
    return Object.freeze([...this.adapters.keys()]);
  }

  /** Total messages held in the inbox (post-trim). */
  size(): number {
    return this.messages.size;
  }

  /** Clear the buffer entirely. Adapters remain attached. */
  clear(): void {
    this.messages.clear();
  }

  // ── Internal ─────────────────────────────────────────────────

  private onIncoming(msg: IncomingMessage): void {
    const inboxMsg = toInboxMessage(msg);
    this.messages.set(inboxMsg.id, inboxMsg);
    this.trimIfNeeded();
    for (const sub of this.subscribers) {
      try {
        sub(inboxMsg);
      } catch {
        // Subscriber errors must not break dispatch to other subscribers.
      }
    }
  }

  private trimIfNeeded(): void {
    if (this.messages.size <= MAX_BUFFER_SIZE) return;
    const drop = this.messages.size - MAX_BUFFER_SIZE;
    let removed = 0;
    for (const id of this.messages.keys()) {
      if (removed >= drop) break;
      this.messages.delete(id);
      removed += 1;
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────

/**
 * Build a stable id from an IncomingMessage. The same fields the
 * existing `integration.ts` builds for gateway delivery, so consumers
 * that bridge inbox <-> gateway get matching ids.
 */
export function toInboxMessage(msg: IncomingMessage): InboxMessage {
  const ts = msg.timestamp.getTime();
  const id = `${msg.channelType}:${msg.channelId}:${msg.senderId}:${msg.replyTo ?? "root"}:${ts}`;
  const base: InboxMessage = {
    id,
    channel: msg.channelType,
    channelId: msg.channelId,
    ts,
    sender: msg.senderId,
    senderName: msg.senderName,
    content: msg.content,
    read: false,
    ...(msg.replyTo !== undefined ? { threadId: msg.replyTo } : {}),
  };
  return Object.freeze(base);
}
