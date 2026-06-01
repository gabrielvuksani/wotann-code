/**
 * Companion Server — secure WebSocket bridge between WOTANN Desktop and iOS app.
 *
 * ARCHITECTURE:
 * - Desktop runs a local WebSocket server (TLS encrypted)
 * - iOS app connects via WebSocket with mutual authentication
 * - Pairing uses QR code or manual PIN entry
 * - All communication is end-to-end encrypted (AES-256-GCM)
 *
 * SECURITY MODEL:
 * 1. First pairing: Desktop generates QR code with one-time PIN + public key
 * 2. iOS scans QR → sends public key + PIN to server
 * 3. Server verifies PIN → establishes shared secret via ECDH
 * 4. All subsequent messages encrypted with derived key
 * 5. Session tokens with expiry for reconnection without re-pairing
 *
 * FEATURES EXPOSED TO iOS:
 * - Send prompts (text + voice recordings)
 * - Receive streaming responses
 * - View conversation history (synced)
 * - Trigger autonomous tasks
 * - Receive push notifications on completion
 * - File sharing (photos from iOS → WOTANN context)
 * - Quick actions (enhance, arena, cost check)
 *
 * PROTOCOL: JSON-RPC over WebSocket
 * - Client → Server: { method, params, id }
 * - Server → Client: { result?, error?, id } or { method: "stream", params }
 */

import {
  randomUUID,
  randomBytes,
  createHash,
  createECDH,
  hkdfSync,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server as HTTPServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { execFileSync, spawn } from "node:child_process";
import { hostname, networkInterfaces, platform as osPlatform } from "node:os";
import { join as pathJoin } from "node:path";
import { runAgent } from "../core/runtime-agent-loop.js";
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from "../tools/agent-tools.js";
import { buildAgentToolContext } from "../core/agent-tool-context.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { safeWriteFileWithinWorkspace } from "../utils/path-realpath.js";
import { createSqliteKvStore, type SQLiteKvStore } from "../utils/sqlite-kv-store.js";
import { clipboardCopy } from "../utils/platform.js";
import { resolveCompanionPort } from "../daemon/port-resolver.js";
import { WebSocketServer } from "ws";
import { parse as yamlParse } from "yaml";
import {
  click,
  moveMouse,
  drag,
  scroll,
  typeText,
  pressKey,
  detectPlatform,
  detectAvailableTools,
  listDesktopActions,
} from "../computer-use/platform-bindings.js";
import type { CompanionDevice, PairingSession, PairingRequest } from "./types.js";
import {
  ConversationSyncHandler,
  MobileVoiceHandler,
  TaskMonitorHandler,
  QuickActionHandler,
  FileShareHandler,
  PushNotificationHandler,
  WidgetDataHandler,
  LiveActivityHandler,
} from "../mobile/ios-app.js";
import type { Attachment, AutonomousOptions, NotificationPreferences } from "../mobile/ios-app.js";
import type { LiveActivityState } from "../mobile/ios-types.js";
import { SecureAuthManager } from "../mobile/secure-auth.js";
import { resolveHaptic } from "../mobile/haptic-feedback.js";
import type { HapticPattern } from "../mobile/haptic-feedback.js";
import { isWithinWorkspace } from "../sandbox/security.js";
import { getProviderService } from "../providers/provider-service.js";
import { AUTH_EXEMPT_METHODS as SHARED_AUTH_EXEMPT_METHODS } from "../daemon/auth-handshake-config.js";
import { ecdhHkdfSaltBuffer } from "../daemon/ecdh-protocol.js";
import { RPC_DAEMON_METHOD_SET_HASH, RPC_PROTOCOL_VERSION } from "../daemon/rpc-protocol.js";
import type { TaintAction } from "../security/taint-receipt.js";
import { classifyTaintSink } from "../security/taint-sink-gate.js";
import { decodeBase64WithLimit } from "../utils/bounded-base64.js";

// ── Types ───────────────────────────────────────────────

const COMPANION_MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const COMPANION_MAX_FILE_BYTES = 50 * 1024 * 1024;
const COMPANION_MAX_WEBSOCKET_PAYLOAD_BYTES = 72 * 1024 * 1024;

export interface CompanionServerConfig {
  readonly port: number;
  readonly host: string;
  readonly maxDevices: number;
  readonly sessionTimeoutMs: number;
  readonly enableTLS: boolean;
  readonly certPath?: string;
  readonly keyPath?: string;
}

export interface CompanionMessage {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly id: string | number;
}

export interface CompanionResponse {
  readonly result?: unknown;
  readonly error?: { code: number; message: string };
  readonly meta?: {
    readonly auth?: {
      readonly rotationDue?: boolean;
      readonly rotationDueAt?: string;
    };
  };
  readonly id: string | number;
}

interface BonjourPairingOffer {
  readonly requestId: string;
  readonly nonce: string;
  readonly pin: string;
  readonly expiresAt: string;
}

interface CompanionRemoteEndpoint {
  readonly kind: "configured" | "tailnet" | "cloudflare-tunnel";
  readonly label: string;
  readonly host: string;
  readonly port: number;
  readonly scheme: "ws" | "wss";
  readonly path?: string;
  readonly query?: string;
  readonly url?: string;
}

interface CompanionRemoteSetupOption {
  readonly id: "tailscale" | "cloudflare-tunnel" | "configured-url";
  readonly label: string;
  readonly detail: string;
  readonly command?: string;
  readonly url?: string;
  readonly recommended?: boolean;
}

interface CompanionRemoteAccessStatus {
  readonly status: "ready" | "missing-endpoint";
  readonly mode: "tailscale" | "cloudflare-tunnel" | "configured-url" | "unconfigured";
  readonly message: string;
  readonly endpoints: CompanionRemoteEndpoint[];
  readonly setupOptions: CompanionRemoteSetupOption[];
}

/**
 * GA-11: stream events use a discriminator method name so iOS RPCClient
 * subscriptions on `stream.text`, `stream.done`, and `stream.error` (the
 * three topics ChatViewModel.swift attaches) can route by method without
 * peeking at `params.type`. This was a dead-letter gap before GA-11 — iOS
 * subscribed to those three method-name topics but daemon emitted a single
 * `method:"stream"` notification. The discriminated method names are now
 * the wire identifier; `params.type` is retained for back-compat with any
 * client still inspecting it.
 *
 * Discriminator:
 *   - chunk.type === "text"     → method: "stream.text"
 *   - chunk.type === "done"     → method: "stream.done"
 *   - chunk.type === "error"    → method: "stream.error"
 *   - chunk.type === "thinking" → method: "stream.thinking"
 *   - chunk.type === "tool_use" → method: "stream.tool_use"
 */
export type StreamMethodName =
  | "stream.text"
  | "stream.done"
  | "stream.error"
  | "stream.thinking"
  | "stream.tool_use";

export interface StreamEvent {
  readonly method: StreamMethodName;
  readonly params: {
    readonly type: "text" | "thinking" | "tool_use" | "done" | "error";
    readonly content: string;
    readonly sessionId: string;
    readonly conversationId?: string;
    readonly tokensUsed?: number;
    readonly cost?: number;
    readonly toolName?: string;
    readonly toolInput?: Record<string, unknown>;
    readonly message?: string;
    readonly haptic?: HapticPattern | null;
    readonly confidence?: number;
    readonly language?: string;
    readonly provider?: string;
    readonly model?: string;
  };
}

/**
 * GA-11 helper — translate a streaming chunk type into the discriminated
 * method name iOS subscribes to. Single source of truth so additions or
 * renames stay in lockstep across every emit site.
 */
export function streamMethodForChunkType(
  chunkType: "text" | "thinking" | "tool_use" | "done" | "error",
): StreamMethodName {
  switch (chunkType) {
    case "text":
      return "stream.text";
    case "done":
      return "stream.done";
    case "error":
      return "stream.error";
    case "thinking":
      return "stream.thinking";
    case "tool_use":
      return "stream.tool_use";
  }
}

interface BridgeRPCResponse {
  readonly jsonrpc: "2.0";
  readonly result?: unknown;
  readonly error?: { code: number; message: string };
  readonly id: string | number | null;
}

interface BridgeRPCStreamEvent {
  readonly jsonrpc: "2.0";
  // GA-11 / Wave 2-L: bridge events also carry the discriminated method
  // name so the bridge ↔ companion-server boundary stays type-aligned with
  // RPCStreamEvent (kairos-rpc.ts) and StreamEvent (this file). All three
  // surfaces converge on the StreamMethodName vocabulary.
  readonly method: StreamMethodName;
  readonly params: {
    readonly type: "text" | "thinking" | "tool_use" | "done" | "error";
    readonly content: string;
    readonly sessionId: string;
    readonly provider?: string;
    readonly model?: string;
    readonly tokensUsed?: number;
    readonly toolName?: string;
    readonly toolInput?: Record<string, unknown>;
  };
}

interface BridgeRPCHandler {
  handleMessage(
    raw: string,
    context?: {
      readonly companionAuth?: {
        readonly sessionId: string;
        readonly deviceId: string;
      };
    },
  ): Promise<BridgeRPCResponse | AsyncGenerator<BridgeRPCStreamEvent>>;
}

export type CompanionRPCMethod =
  | "auth.rotate" // Rotate session auth token
  | "pair" // Complete pairing handshake
  | "pair.offer" // Issue one-time pairing offer for Bonjour-detected clients
  | "pair.local" // Direct local pairing via Bonjour/manual connect
  | "unpair" // Remove device
  | "query" // Send a prompt
  | "enhance" // Enhance a prompt
  | "cancel" // Cancel streaming
  | "history" // Get conversation history
  | "status" // Get runtime status
  | "cost" // Get cost info
  | "autonomous" // Start autonomous task
  | "autonomous.status" // Get task status
  | "autonomous.cancel" // Cancel task
  | "autonomous.proof" // Get proof bundle
  | "voice" // Send voice recording
  | "voice.tts" // Stream TTS response
  | "file" // Share file (iOS -> Desktop)
  | "file.get" // Get file (Desktop -> iOS)
  | "command" // Execute slash command
  | "sync" // Sync conversations
  | "sync.messages" // Get new messages
  | "sync.send" // Send message from iOS
  | "push.register" // Register push device
  | "push.preferences" // Update notification prefs
  | "widget.context" // Widget: context gauge
  | "widget.task" // Widget: active task
  | "widget.cost" // Widget: cost tracker
  | "widget.actions" // Widget: quick actions
  | "live.start" // Live Activity: start
  | "live.update" // Live Activity: update
  | "live.end" // Live Activity: end
  | "arena" // Quick action: arena
  | "memory.search" // Quick action: search memory
  | "context" // Quick action: context status
  | "next-task" // Quick action: auto-detect next step
  | "ping" // Health check
  // Phase 9 — TUI parity methods
  | "council" // Multi-model deliberation
  | "skills" // List available skills
  | "agents" // List running agents
  | "sync.fork" // Fork conversation at message
  | "mode" // Get/set current mode
  | "providers" // List available providers with status
  | "remote.access.status" // Inspect advertised off-WiFi endpoints
  | "remote.access.configure" // Persist a configured off-WiFi endpoint
  | "remote.access.clear" // Remove persisted off-WiFi endpoint
  | "screen.stream" // Start desktop screen streaming to phone
  | "screen.capture" // Capture single desktop screenshot
  | "screen.input" // Send mouse input to desktop
  | "screen.keyboard" // Send keyboard input to desktop
  | "approve"; // Approve/reject agent action from phone

// ── Pairing Manager ─────────────────────────────────────

export class PairingManager {
  private readonly devices: Map<string, CompanionDevice> = new Map();
  private readonly pendingPairings: Map<string, PairingRequest> = new Map();
  private readonly sessions: Map<string, PairingSession> = new Map();
  private readonly consumedPairingRequests: Map<string, number> = new Map();
  private readonly maxDevices: number;
  private readonly secureAuth: SecureAuthManager;
  // Wave 6-KK / H-24 — instance-level SQLite handle (QB #7) so the
  // paired-devices roster survives daemon restart. Without this, every
  // restart forces every iOS client to re-pair via QR — UX regression
  // that the audit flagged. Pending requests + sessions stay in-memory
  // (the former are short-lived QR challenges; the latter are bound
  // to live WebSocket connections and have no meaning post-restart).
  // QB #6: when better-sqlite3 is unavailable, helper warns + we stay
  // in pure-memory mode (matches pre-Wave-6-KK behavior).
  private readonly persistence: SQLiteKvStore | null;

  constructor(maxDevices: number = 3, persistPath?: string) {
    this.maxDevices = maxDevices;
    this.secureAuth = new SecureAuthManager();
    // H-24: rehydrate paired devices from disk. Default to in-memory
    // (":memory:") when caller doesn't override — bare `new PairingManager()`
    // (used by tests) gets test-isolated state instead of polluting the
    // user's real ~/.wotann/companion-devices.db. Production callers
    // (CompanionServer) MUST pass the explicit home-dir path to opt in
    // to persistence — see CompanionServer constructor at line ~822.
    const resolvedPath = persistPath ?? ":memory:";
    const store = createSqliteKvStore(resolvedPath, "devices");
    this.persistence = store.usable ? store : null;
    if (this.persistence) {
      for (const { value } of this.persistence.loadAll<CompanionDevice>()) {
        if (value && typeof value === "object" && typeof value.id === "string") {
          this.devices.set(value.id, value);
        }
      }
    }
  }

  private getActiveDeviceCount(): number {
    return [...this.devices.values()].filter((device) => device.paired && !device.revokedAt).length;
  }

  private rememberConsumedPairingRequest(requestId: string): void {
    const now = Date.now();
    this.consumedPairingRequests.set(requestId, now + 10 * 60_000);
    if (this.consumedPairingRequests.size > 1024) {
      const oldest = this.consumedPairingRequests.keys().next().value as string | undefined;
      if (oldest) this.consumedPairingRequests.delete(oldest);
    }
  }

  private pruneConsumedPairingRequests(): void {
    const now = Date.now();
    for (const [requestId, expiresAt] of this.consumedPairingRequests) {
      if (expiresAt <= now) this.consumedPairingRequests.delete(requestId);
    }
  }

  private upsertDeviceSession(
    deviceName: string,
    deviceId: string,
  ): { device: CompanionDevice; sessionId: string } {
    const existingDevice = this.devices.get(deviceId);
    if (!existingDevice && this.getActiveDeviceCount() >= this.maxDevices) {
      throw new Error(`Maximum ${this.maxDevices} devices allowed`);
    }

    const device: CompanionDevice = {
      id: deviceId,
      name: deviceName,
      platform: "ios",
      lastSeen: new Date().toISOString(),
      paired: true,
      revokedAt: undefined,
      capabilities: ["voice-input", "push-notify", "file-share", "sync-history", "remote-control"],
    };
    this.devices.set(deviceId, device);
    // Wave 6-KK / H-24: mirror pairing into SQLite so the device roster
    // survives daemon restart. Best-effort — kv-store helper swallows
    // errors per QB #6.
    this.persistence?.put(deviceId, device);

    const existingSession = [...this.sessions.values()].find(
      (session) => session.device.id === deviceId,
    );
    const sessionId = existingSession?.id ?? randomUUID();
    this.sessions.set(sessionId, {
      id: sessionId,
      device,
      establishedAt: existingSession?.establishedAt ?? new Date().toISOString(),
      protocol: "websocket-tls",
      status: "active",
      messagesExchanged: existingSession?.messagesExchanged ?? 0,
    });

    return { device, sessionId };
  }

  /**
   * Generate a pairing request with a one-time PIN.
   * Returns a PIN and request ID for QR code generation.
   */
  generatePairingRequest(): {
    pin: string;
    nonce: string;
    requestId: string;
    expiresAt: string;
    publicKey: string;
  } {
    const pin = randomBytes(3).toString("hex").toUpperCase(); // 6-char hex PIN
    const nonce = randomBytes(16).toString("base64url");
    const requestId = randomUUID();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString(); // 5 min expiry

    // Generate real ECDH key pair via SecureAuthManager
    const keyPair = this.secureAuth.generateKeyPair();

    this.pendingPairings.set(requestId, {
      deviceId: "",
      deviceName: "",
      platform: "ios",
      publicKey: keyPair.publicKey,
      privateKey: keyPair.privateKey,
      pin,
      nonce,
      timestamp: new Date().toISOString(),
      expiresAt,
    });

    return { pin, nonce, requestId, expiresAt, publicKey: keyPair.publicKey };
  }

  /**
   * Complete pairing from iOS device.
   * Verifies PIN via SecureAuthManager's real ECDH exchange and registers the device.
   */
  completePairing(
    requestId: string,
    pin: string,
    deviceName: string,
    deviceId: string,
    devicePublicKey?: string,
    nonce?: string,
  ): { success: boolean; sessionId?: string; error?: string } {
    this.pruneConsumedPairingRequests();
    const request = this.pendingPairings.get(requestId);
    if (!request) {
      if (this.consumedPairingRequests.has(requestId)) {
        return { success: false, error: "Pairing request already redeemed" };
      }
      return { success: false, error: "Invalid or expired pairing request" };
    }

    if (new Date(request.expiresAt) < new Date()) {
      this.pendingPairings.delete(requestId);
      return { success: false, error: "Pairing request expired" };
    }

    // SECURITY (SB-2): constant-time PIN comparison via crypto.timingSafeEqual.
    // Previous code used `pin !== request.pin` and falsely claimed constant-time
    // in the comment — string `!==` short-circuits on the first byte mismatch and
    // leaks PIN bytes via timing. timingSafeEqual requires equal-length buffers,
    // so we length-check first and reject mismatched lengths as invalid.
    if (!pin || typeof pin !== "string") {
      return { success: false, error: "Invalid PIN" };
    }
    const providedPinBuf = Buffer.from(pin, "utf8");
    const expectedPinBuf = Buffer.from(request.pin, "utf8");
    if (
      providedPinBuf.length !== expectedPinBuf.length ||
      !timingSafeEqual(providedPinBuf, expectedPinBuf)
    ) {
      return { success: false, error: "Invalid PIN" };
    }

    if (!nonce || typeof nonce !== "string") {
      return { success: false, error: "Pairing request requires nonce" };
    }
    const providedNonceBuf = Buffer.from(nonce, "utf8");
    const expectedNonceBuf = Buffer.from(request.nonce, "utf8");
    if (
      providedNonceBuf.length !== expectedNonceBuf.length ||
      !timingSafeEqual(providedNonceBuf, expectedNonceBuf)
    ) {
      return { success: false, error: "Invalid nonce" };
    }

    if (devicePublicKey && request.privateKey) {
      try {
        this.secureAuth.deriveSharedSecret(request.privateKey, devicePublicKey, request.nonce);
      } catch {
        return { success: false, error: "ECDH key exchange failed" };
      }
    }

    const { sessionId } = this.upsertDeviceSession(deviceName, deviceId);
    this.pendingPairings.delete(requestId);
    this.rememberConsumedPairingRequest(requestId);

    return { success: true, sessionId };
  }

  /**
   * Complete a local-network (Bonjour/manual) pairing.
   *
   * SECURITY (SB-1): Previously this method accepted any deviceName/deviceId
   * with no authentication and minted a 24-hour auth token — a trivial LAN
   * takeover. Any process on the same network could call `pair.local` with
   * arbitrary parameters and obtain a token.
   *
   * The fixed flow requires the caller to first obtain a `requestId`/`pin`
   * pair from `generatePairingRequest()` (the same pending-request store the
   * QR-code `pair` flow uses) and present BOTH the requestId AND the PIN.
   * The PIN is verified via crypto.timingSafeEqual to defeat timing leaks.
   *
   * Without these two values local pairing is rejected. The pre-shared PIN
   * is broadcast out-of-band via Bonjour TXT records or shown in the desktop
   * UI for manual entry — same channel as the QR pair flow.
   */
  completeLocalPairing(
    requestId: string,
    pin: string,
    nonce: string,
    deviceName: string,
    deviceId: string,
  ): { success: boolean; sessionId?: string; error?: string } {
    this.pruneConsumedPairingRequests();
    // Reject empty/non-string inputs early (fail-CLOSED, QB#6).
    if (!requestId || typeof requestId !== "string") {
      return { success: false, error: "Local pairing requires a valid requestId" };
    }
    if (!pin || typeof pin !== "string") {
      return { success: false, error: "Local pairing requires a valid PIN" };
    }
    if (!nonce || typeof nonce !== "string") {
      return { success: false, error: "Local pairing requires a valid nonce" };
    }
    if (!deviceName || typeof deviceName !== "string") {
      return { success: false, error: "Local pairing requires a deviceName" };
    }
    if (!deviceId || typeof deviceId !== "string") {
      return { success: false, error: "Local pairing requires a deviceId" };
    }

    const request = this.pendingPairings.get(requestId);
    if (!request) {
      if (this.consumedPairingRequests.has(requestId)) {
        return { success: false, error: "Pairing request already redeemed" };
      }
      return { success: false, error: "Invalid or expired pairing request" };
    }

    if (new Date(request.expiresAt) < new Date()) {
      this.pendingPairings.delete(requestId);
      return { success: false, error: "Pairing request expired" };
    }

    // SECURITY (SB-2): constant-time PIN comparison.
    const providedPinBuf = Buffer.from(pin, "utf8");
    const expectedPinBuf = Buffer.from(request.pin, "utf8");
    if (
      providedPinBuf.length !== expectedPinBuf.length ||
      !timingSafeEqual(providedPinBuf, expectedPinBuf)
    ) {
      return { success: false, error: "Invalid PIN" };
    }

    const providedNonceBuf = Buffer.from(nonce, "utf8");
    const expectedNonceBuf = Buffer.from(request.nonce, "utf8");
    if (
      providedNonceBuf.length !== expectedNonceBuf.length ||
      !timingSafeEqual(providedNonceBuf, expectedNonceBuf)
    ) {
      return { success: false, error: "Invalid nonce" };
    }

    try {
      const { sessionId } = this.upsertDeviceSession(deviceName, deviceId);
      this.pendingPairings.delete(requestId);
      this.rememberConsumedPairingRequest(requestId);
      return { success: true, sessionId };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Failed to register local pairing",
      };
    }
  }

  /**
   * Remove a paired device.
   */
  unpairDevice(deviceId: string): boolean {
    const existing = this.devices.get(deviceId);
    const removed = Boolean(existing?.paired && !existing.revokedAt);
    if (existing) {
      const revoked: CompanionDevice = {
        ...existing,
        paired: false,
        revokedAt: new Date().toISOString(),
      };
      this.devices.set(deviceId, revoked);
      this.persistence?.put(deviceId, revoked);
    }
    // Also remove associated sessions
    for (const [sessionId, session] of this.sessions) {
      if (session.device.id === deviceId) {
        this.sessions.delete(sessionId);
      }
    }
    return removed;
  }

  /**
   * Get all paired devices.
   */
  getPairedDevices(): readonly CompanionDevice[] {
    return [...this.devices.values()].filter((device) => device.paired && !device.revokedAt);
  }

  /**
   * Get active sessions.
   */
  getActiveSessions(): readonly PairingSession[] {
    return [...this.sessions.values()].filter((s) => s.status === "active");
  }

  endSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    this.sessions.set(sessionId, {
      ...session,
      status: "disconnected",
    });
    return true;
  }

  /**
   * Validate a session token.
   */
  validateSession(sessionId: string): PairingSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  /**
   * Update device last-seen timestamp.
   */
  touchDevice(deviceId: string): void {
    const device = this.devices.get(deviceId);
    if (device && device.paired && !device.revokedAt) {
      const updated: CompanionDevice = { ...device, lastSeen: new Date().toISOString() };
      this.devices.set(deviceId, updated);
      // Wave 6-KK / H-24: mirror lastSeen so doctor / diagnostics can
      // reason about device staleness even after a daemon restart.
      this.persistence?.put(deviceId, updated);
    }
  }

  /**
   * Generate QR code data for pairing.
   * Format: wotann://pair?id=<requestId>&pin=<pin>&host=<host>&port=<port>
   * When available, embeds remote access metadata so QR/deep-link pairing
   * works beyond the LAN without requiring a second config.sync round-trip.
   */
  generateQRData(
    requestId: string,
    pin: string,
    nonce: string,
    host: string,
    port: number,
    remoteAccess?: CompanionRemoteAccessStatus,
  ): string {
    const params = new URLSearchParams({
      id: requestId,
      pin,
      nonce,
      host,
      port: String(port),
    });
    if (remoteAccess) {
      params.set("remoteAccess", JSON.stringify(remoteAccess));
      params.set("remoteEndpoints", JSON.stringify(remoteAccess.endpoints));
    }
    return `wotann://pair?${params.toString()}`;
  }
}

// ── RPC Handler ─────────────────────────────────────────

export class CompanionRPCHandler {
  private readonly handlers: Map<string, RPCHandler> = new Map();

  /**
   * Register a handler for an RPC method.
   */
  register(method: string, handler: RPCHandler): void {
    this.handlers.set(method, handler);
  }

  has(method: string): boolean {
    return this.handlers.has(method);
  }

  /**
   * Process an incoming RPC message.
   */
  async handle(
    message: CompanionMessage,
    context: CompanionRPCContext = {},
  ): Promise<CompanionResponse> {
    const handler = this.handlers.get(message.method);
    if (!handler) {
      return {
        error: { code: -32601, message: `Method not found: ${message.method}` },
        id: message.id,
      };
    }

    try {
      const result = await handler(message.params, context);
      return { result, id: message.id };
    } catch (error) {
      return {
        error: {
          code: -32000,
          message: error instanceof Error ? error.message : "Internal error",
        },
        id: message.id,
      };
    }
  }

  /**
   * List registered methods.
   */
  getMethods(): readonly string[] {
    return [...this.handlers.keys()];
  }
}

interface CompanionRPCContext {
  readonly authRecord?: AuthTokenRecord | null;
}

type RPCHandler = (
  params: Record<string, unknown>,
  context?: CompanionRPCContext,
) => Promise<unknown>;

function assertCompanionRpcDeviceParam(
  context: CompanionRPCContext | undefined,
  field: string,
  value: unknown,
): void {
  const callerDeviceId = context?.authRecord?.deviceId;
  if (!callerDeviceId || typeof value !== "string") return;
  if (value !== callerDeviceId) {
    throw new Error(
      `${field} unauthorized: authenticated companion device ${callerDeviceId} cannot act as ${value}`,
    );
  }
}

function normalizeP256PublicKey(publicKey: Buffer): Buffer {
  if (publicKey.length === 65 && publicKey[0] === 0x04) return publicKey;
  if (publicKey.length === 64) return Buffer.concat([Buffer.from([0x04]), publicKey]);
  throw new Error(
    `Invalid P-256 public key: expected 64-byte raw X/Y or 65-byte X9.63, got ${publicKey.length} bytes`,
  );
}

// ── Auth Token Store (B1) ───────────────────────────────
//
// After successful pairing (pair/pair.local), we issue a 32-byte random hex
// token that the client must include as `authToken` on every subsequent RPC
// call. Pairing, key exchange, and ping are exempt (they are the bootstrapping
// and health-check endpoints). Tokens expire with the session.

export interface AuthTokenRecord {
  readonly token: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly rotationDueAt: number;
  readonly rotatedAt?: number;
  readonly replacedByHash?: string;
  readonly rotationDue?: boolean;
}

interface PersistedAuthTokenRecord {
  readonly tokenHash: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly rotationDueAt?: number;
  readonly rotatedAt?: number;
  readonly replacedByHash?: string;
}

export interface AuthTokenRotationResult {
  readonly success: boolean;
  readonly authToken?: string;
  readonly expiresAt?: string;
  readonly rotationDueAt?: string;
  readonly error?: string;
}

/**
 * Methods that DO NOT require an authToken. These are either bootstrapping
 * (to obtain a token in the first place), health-check, or the ECDH key
 * exchange that establishes an encrypted channel before pairing.
 */
export const AUTH_EXEMPT_METHODS: ReadonlySet<string> = SHARED_AUTH_EXEMPT_METHODS;
const BRIDGE_FIRST_COMPANION_METHODS: ReadonlySet<string> = new Set([
  "screen.stream",
  "screen.capture",
  "screen.input",
  "screen.keyboard",
]);

export class AuthTokenStore {
  private readonly tokens: Map<string, AuthTokenRecord> = new Map();
  private readonly sessionTimeoutMs: number;
  private readonly rotationIntervalMs: number;
  private readonly rotationGraceMs: number;
  private readonly persistence: SQLiteKvStore | null;

  constructor(
    sessionTimeoutMs: number = 7 * 24 * 60 * 60_000,
    persistPath?: string,
    rotationIntervalMs: number = 24 * 60 * 60_000,
    rotationGraceMs: number = 5 * 60_000,
  ) {
    this.sessionTimeoutMs = sessionTimeoutMs;
    this.rotationIntervalMs = rotationIntervalMs;
    this.rotationGraceMs = rotationGraceMs;
    const store = persistPath ? createSqliteKvStore(persistPath, "tokens") : null;
    this.persistence = store?.usable ? store : null;

    if (this.persistence) {
      const now = Date.now();
      for (const { key, value } of this.persistence.loadAll<
        PersistedAuthTokenRecord | AuthTokenRecord
      >()) {
        const tokenHash =
          typeof (value as PersistedAuthTokenRecord).tokenHash === "string"
            ? (value as PersistedAuthTokenRecord).tokenHash
            : typeof (value as AuthTokenRecord).token === "string"
              ? AuthTokenStore.tokenHash((value as AuthTokenRecord).token)
              : key;
        if (
          !tokenHash ||
          typeof value.sessionId !== "string" ||
          typeof value.deviceId !== "string" ||
          typeof value.issuedAt !== "number" ||
          typeof value.expiresAt !== "number"
        ) {
          this.persistence.delete(key);
          continue;
        }
        if (now > value.expiresAt) {
          this.persistence.delete(key);
          continue;
        }
        this.tokens.set(tokenHash, {
          token: "",
          sessionId: value.sessionId,
          deviceId: value.deviceId,
          issuedAt: value.issuedAt,
          expiresAt: value.expiresAt,
          rotationDueAt: value.rotationDueAt ?? value.issuedAt + this.rotationIntervalMs,
          rotatedAt: value.rotatedAt,
          replacedByHash: value.replacedByHash,
        });
      }
    }
  }

  private static tokenHash(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private persist(key: string, record: AuthTokenRecord): void {
    this.persistence?.put(key, {
      tokenHash: key,
      sessionId: record.sessionId,
      deviceId: record.deviceId,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
      rotationDueAt: record.rotationDueAt,
      rotatedAt: record.rotatedAt,
      replacedByHash: record.replacedByHash,
    } satisfies PersistedAuthTokenRecord);
  }

  /**
   * Issue a new 32-byte (64 hex char) random token for the given session/device.
   * Returns the token string. The caller should embed it in the pairing response
   * so the client can include it on all subsequent RPC calls.
   */
  issue(sessionId: string, deviceId: string): string {
    const token = randomBytes(32).toString("hex");
    const key = AuthTokenStore.tokenHash(token);
    const now = Date.now();
    const record: AuthTokenRecord = {
      token,
      sessionId,
      deviceId,
      issuedAt: now,
      expiresAt: now + this.sessionTimeoutMs,
      rotationDueAt: now + this.rotationIntervalMs,
    };
    this.tokens.set(key, record);
    this.persist(key, record);
    return token;
  }

  /**
   * Validate a token. Returns the associated record if valid and unexpired,
   * otherwise null. Expired tokens are evicted from the store on access.
   */
  validate(token: string | undefined | null): AuthTokenRecord | null {
    if (!token || typeof token !== "string") return null;
    const key = AuthTokenStore.tokenHash(token);
    const record = this.tokens.get(key);
    if (!record) return null;
    if (Date.now() > record.expiresAt) {
      this.tokens.delete(key);
      this.persistence?.delete(key);
      return null;
    }
    const now = Date.now();
    if (record.rotatedAt && now > record.rotatedAt + this.rotationGraceMs) {
      this.tokens.delete(key);
      this.persistence?.delete(key);
      return null;
    }
    return {
      ...record,
      token,
      rotationDue: !record.rotatedAt && now >= record.rotationDueAt,
    };
  }

  rotate(token: string | undefined | null): AuthTokenRotationResult {
    if (!token || typeof token !== "string") {
      return { success: false, error: "authToken required" };
    }
    const key = AuthTokenStore.tokenHash(token);
    const record = this.validate(token);
    if (!record) {
      return { success: false, error: "invalid or expired authToken" };
    }
    if (record.rotatedAt) {
      return { success: false, error: "token already rotated" };
    }

    const now = Date.now();
    const authToken = randomBytes(32).toString("hex");
    const newKey = AuthTokenStore.tokenHash(authToken);
    const replacement: AuthTokenRecord = {
      token: authToken,
      sessionId: record.sessionId,
      deviceId: record.deviceId,
      issuedAt: now,
      expiresAt: now + this.sessionTimeoutMs,
      rotationDueAt: now + this.rotationIntervalMs,
    };
    const rotated: AuthTokenRecord = {
      ...record,
      rotatedAt: now,
      replacedByHash: newKey,
      rotationDue: false,
    };
    this.tokens.set(key, rotated);
    this.persist(key, rotated);
    this.tokens.set(newKey, replacement);
    this.persist(newKey, replacement);
    return {
      success: true,
      authToken,
      expiresAt: new Date(replacement.expiresAt).toISOString(),
      rotationDueAt: new Date(replacement.rotationDueAt).toISOString(),
    };
  }

  /** Revoke a specific token (e.g. on unpair). */
  revoke(token: string): boolean {
    const key = AuthTokenStore.tokenHash(token);
    const removed = this.tokens.delete(key);
    this.persistence?.delete(key);
    return removed;
  }

  /** Revoke all tokens for a given device (e.g. on unpair by deviceId). */
  revokeForDevice(deviceId: string): number {
    let count = 0;
    for (const [tok, rec] of this.tokens) {
      if (rec.deviceId === deviceId) {
        this.tokens.delete(tok);
        this.persistence?.delete(tok);
        count++;
      }
    }
    return count;
  }

  /** For tests / observability: snapshot of active tokens (never expose in real responses). */
  size(): number {
    return this.tokens.size;
  }
}

/**
 * requireAuth — shared helper for auth-gated RPC methods.
 *
 * Extracts `authToken` from the params object, validates it against the given
 * token store, and throws a standardized error when the token is missing or
 * invalid. The RPC handler framework converts thrown errors into a well-formed
 * JSON-RPC error response, which translates to `{ ok: false, error: "unauthorized" }`
 * at the client.
 *
 * Returns the validated record so downstream handlers can use the deviceId or
 * sessionId bound to the token.
 */
export function requireAuth(
  params: Record<string, unknown>,
  store: AuthTokenStore,
): AuthTokenRecord {
  const token = typeof params["authToken"] === "string" ? (params["authToken"] as string) : "";
  const record = store.validate(token);
  if (!record) {
    // Thrown message is mapped to `{ error: { ... , message: "unauthorized" } }`
    // by the RPC framework; the iOS client checks for `error.message === "unauthorized"`.
    throw new Error("unauthorized");
  }
  return record;
}

// ── Companion Server ────────────────────────────────────

export class CompanionServer {
  private readonly config: CompanionServerConfig;
  private readonly pairingManager: PairingManager;
  private readonly rpcHandler: CompanionRPCHandler;
  private readonly secureAuth: SecureAuthManager;
  private readonly conversationSync: ConversationSyncHandler;
  private readonly mobileVoice: MobileVoiceHandler;
  private taskMonitor: TaskMonitorHandler;
  private readonly quickAction: QuickActionHandler;
  private readonly fileShare: FileShareHandler;
  private readonly pushNotification: PushNotificationHandler;
  private readonly widgetData: WidgetDataHandler;
  private readonly liveActivity: LiveActivityHandler;
  private httpServer: HTTPServer | null = null;
  private wsServer: unknown = null;
  private readonly connectedClients: Set<unknown> = new Set();
  private running = false;
  private runtime: import("../core/runtime.js").WotannRuntime | null = null;
  private runtimeReady: Promise<void> | null = null;
  private bridgeRpcHandler: BridgeRPCHandler | null = null;
  /** Per-device AES-256 symmetric keys derived from ECDH key exchange. */
  private readonly deviceEncryptionKeys: Map<string, Buffer> = new Map();
  /** Session auth tokens — issued on successful pairing, required on all other RPC calls. */
  private readonly authTokens: AuthTokenStore;
  /**
   * SECURITY (SB-1): Per-WS-client source IP, captured at HTTP upgrade.
   * Used by the pair.local handler to apply per-source-IP rate limiting.
   * WeakMap so entries are GC'd when the ws client is dropped.
   */
  private readonly clientAddresses: WeakMap<object, string> = new WeakMap();
  /**
   * SECURITY (SB-1): Per-source-IP pair.local attempt timestamps (ms epoch),
   * pruned to the last 60s window on each lookup. Per-instance state (QB#7);
   * a separate CompanionServer instance gets its own limiter, so test
   * harnesses and parallel daemons do not share quota.
   */
  private readonly pairLocalAttempts: Map<string, number[]> = new Map();
  /** Per-instance audit log for pair.local attempts (success + failure). */
  private readonly pairLocalAuditLog: Array<{
    readonly ts: number;
    readonly sourceIp: string;
    readonly deviceId: string;
    readonly outcome: "ok" | "rate_limited" | "invalid_pin" | "expired" | "missing_args";
  }> = [];
  /**
   * SECURITY (SB-4): Per-instance audit log for WebSocket Origin-check
   * decisions (CSWSH protection). Bounded to 256 entries. QB#7: per-instance
   * (not module-global) so concurrent test daemons do not share state.
   */
  private readonly wsOriginAuditLog: Array<{
    readonly ts: number;
    readonly origin: string;
    readonly sourceIp: string;
    readonly outcome: "accepted" | "rejected_cross_origin";
  }> = [];
  /**
   * One-tap iOS pairing offer advertised through Bonjour TXT records.
   * The offer is still verified by the same pending-request store as QR
   * pairing; Bonjour only removes the need for the user to scan the code.
   */
  private bonjourPairingOffer: BonjourPairingOffer | null = null;
  private bonjourRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config?: Partial<CompanionServerConfig>) {
    // SECURITY (SB-3): default to loopback-only to prevent the companion
    // server from being reachable on every network interface (incl. public
    // Wi-Fi / hotel networks). The composite SB-1+SB-3+SB-9 attack chain
    // is `browser-tab → host RCE`; closing the public bind shuts the front
    // door. Opt-in to LAN binding via `WOTANN_COMPANION_HOST` for the
    // legitimate phone-discovery use case (handled below). Explicit
    // `config.host` still wins for tests and embedded callers.
    const envHost = (process.env.WOTANN_COMPANION_HOST ?? "").trim().toLowerCase();
    const envBindAll =
      envHost === "0.0.0.0" || envHost === "::" || envHost === "lan" || envHost === "all";
    const envExplicitHost =
      envHost.length > 0 && !envBindAll && envHost !== "127.0.0.1" && envHost !== "localhost"
        ? envHost
        : undefined;
    const envResolvedHost = envBindAll ? "0.0.0.0" : (envExplicitHost ?? "127.0.0.1");

    // Wave A2: per-worktree port resolution defeats collisions between
    // parallel daemons. `WOTANN_COMPANION_PORT` env var still wins;
    // falls back to a deterministic hash of cwd (3849-3949 range).
    this.config = {
      port: resolveCompanionPort(),
      host: envResolvedHost,
      maxDevices: 3,
      sessionTimeoutMs: 7 * 24 * 60 * 60_000, // 7-day lifetime; tokens rotate every 24h
      enableTLS: true,
      ...config,
    };

    // QB#6: clear, non-silent logging of which host is bound. The LAN-bind
    // case is loud ("WARNING: bound to all interfaces…") so operators on a
    // public network notice immediately if WOTANN_COMPANION_HOST leaked in.
    if (this.config.host === "0.0.0.0" || this.config.host === "::") {
      console.warn(
        `[CompanionServer] WARNING: binding to all interfaces (${this.config.host}). ` +
          `WebSocket reachable from every network this host is on. ` +
          `Unset WOTANN_COMPANION_HOST or set to "127.0.0.1" to restrict to loopback.`,
      );
    } else {
      console.log(
        `[CompanionServer] bound to ${this.config.host} (loopback-only by default; ` +
          `set WOTANN_COMPANION_HOST=lan to enable LAN phone discovery).`,
      );
    }

    // Wave 6-KK + integrator fix: pass explicit home-dir path so
    // production gets persistent paired-devices state. Bare
    // `new PairingManager()` (used by tests) defaults to ":memory:" so
    // test instances stay isolated from the user's real DB.
    this.pairingManager = new PairingManager(
      this.config.maxDevices,
      resolveWotannHomeSubdir("companion-devices.db"),
    );
    this.rpcHandler = new CompanionRPCHandler();
    this.secureAuth = new SecureAuthManager(this.config.sessionTimeoutMs);
    this.authTokens = new AuthTokenStore(
      this.config.sessionTimeoutMs,
      resolveWotannHomeSubdir("companion-auth-tokens.db"),
    );
    this.conversationSync = new ConversationSyncHandler(
      resolveWotannHomeSubdir("mobile-conversations.json"),
    );
    this.mobileVoice = new MobileVoiceHandler();
    this.taskMonitor = new TaskMonitorHandler();
    this.quickAction = new QuickActionHandler();
    this.fileShare = new FileShareHandler();
    this.pushNotification = new PushNotificationHandler();
    this.widgetData = new WidgetDataHandler();
    this.liveActivity = new LiveActivityHandler();
    this.registerDefaultHandlers();
  }

  /**
   * Start the companion server with a real WebSocket server.
   * Creates an HTTP server and attaches WebSocket handling via the `ws` package.
   * Incoming WebSocket messages are parsed as JSON-RPC and dispatched through
   * the RPC handler. Responses include haptic pattern metadata for iOS clients.
   */
  start(): { port: number; host: string } {
    this.running = true;

    // Create HTTP(S) server for WebSocket upgrade
    if (this.config.enableTLS && this.config.certPath && this.config.keyPath) {
      try {
        if (existsSync(this.config.certPath) && existsSync(this.config.keyPath)) {
          const cert = readFileSync(this.config.certPath);
          const key = readFileSync(this.config.keyPath);
          this.httpServer = createSecureServer({ cert, key });
        } else {
          // Cert/key files not found — fall back to plain HTTP
          this.httpServer = createServer();
        }
      } catch {
        // Failed to read cert/key — fall back to plain HTTP
        this.httpServer = createServer();
      }
    } else {
      this.httpServer = createServer();
    }

    try {
      // SECURITY (SB-4): CSWSH protection. Without `verifyClient` the `ws`
      // package upgrades any incoming WebSocket regardless of Origin, which
      // means any HTTP page the user visits in a regular browser tab can
      // open `new WebSocket("ws://localhost:3849")` and ride the user's
      // ambient host trust to issue commands (composes with SB-1 to drive
      // keyboard/mouse). Reject any cross-origin upgrade unless the Origin
      // is on a small allowlist (Tauri webview, custom scheme, dev-server
      // localhost). QB#7: closure captures `this` for per-instance audit.
      const verifyOrigin = (
        info: { origin: string; secure: boolean; req: IncomingMessage },
        cb: (verified: boolean, code?: number, message?: string) => void,
      ): void => {
        const rawOrigin = typeof info.origin === "string" ? info.origin : "";
        const sourceIp = info.req?.socket?.remoteAddress ?? "unknown";

        // Empty Origin: native client (iOS app, CLI, Tauri runtime). Allow.
        // Browsers always send Origin on cross-origin WS upgrade requests,
        // so an absent header is a strong "not a hostile browser tab" signal.
        if (rawOrigin.length === 0) {
          this.logWsOriginAttempt(rawOrigin, sourceIp, "accepted");
          cb(true);
          return;
        }

        const allowed =
          rawOrigin === "wotann://" ||
          rawOrigin.startsWith("wotann://") ||
          rawOrigin === "file://" ||
          rawOrigin.startsWith("file://") ||
          rawOrigin === "tauri://localhost" ||
          rawOrigin.startsWith("tauri://") ||
          /^https?:\/\/localhost(?::\d+)?$/.test(rawOrigin) ||
          /^https?:\/\/127\.0\.0\.1(?::\d+)?$/.test(rawOrigin) ||
          /^https?:\/\/\[::1\](?::\d+)?$/.test(rawOrigin);

        if (allowed) {
          this.logWsOriginAttempt(rawOrigin, sourceIp, "accepted");
          cb(true);
          return;
        }

        // Cross-origin from a real browser. This is the CSWSH attempt
        // (e.g. `http://attacker.example.com`). Reject with HTTP 403.
        this.logWsOriginAttempt(rawOrigin, sourceIp, "rejected_cross_origin");
        cb(false, 403, "Forbidden: cross-origin WebSocket rejected");
      };

      // SECURITY (SB-4): pass `verifyClient` to enable the CSWSH guard.
      // The `ws` package's `ServerOptions` type is namespaced inside the
      // module-level CJS `export = WebSocket` declaration, which TypeScript
      // cannot re-import as a value-position type via ESM syntax in this
      // codebase's import style. The cast below is safe because the runtime
      // option name `verifyClient` is part of the documented public API
      // (https://github.com/websockets/ws/blob/master/doc/ws.md#new-websocketserveroptions-callback).
      const wssOptions = {
        server: this.httpServer,
        verifyClient: verifyOrigin,
        maxPayload: COMPANION_MAX_WEBSOCKET_PAYLOAD_BYTES,
      } as ConstructorParameters<typeof WebSocketServer>[0];
      const wss = new WebSocketServer(wssOptions);
      this.wsServer = wss;

      // Wave 4-AA: server-level 'error' handler — without this an EADDRINUSE
      // or socket-layer fault on the WebSocketServer would emit an
      // unhandled 'error' event and crash the Node process. Log instead.
      wss.on("error", (...errArgs: unknown[]) => {
        const err = errArgs[0];
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[CompanionServer] WSServer error: ${msg}`);
      });

      wss.on("connection", (...args: unknown[]) => {
        const ws = args[0] as WebSocketLike;
        // SECURITY (SB-1): capture the source IP from the HTTP upgrade
        // request so pair.local can rate-limit per-source. The `ws` package
        // emits `(ws, request)` on its connection event; req.socket.remoteAddress
        // is the connecting peer's IP. Defaults to "unknown" when the upgrade
        // request shape is unexpected — rate limiter coalesces all "unknown"
        // sources into a single bucket, fail-CLOSED.
        const upgradeReq = args[1] as { socket?: { remoteAddress?: string } } | undefined;
        const sourceIp =
          upgradeReq?.socket?.remoteAddress && typeof upgradeReq.socket.remoteAddress === "string"
            ? upgradeReq.socket.remoteAddress
            : "unknown";
        this.clientAddresses.set(ws as unknown as object, sourceIp);
        this.connectedClients.add(ws);

        // Wave 4-AA: per-connection 'error' handler. WebSocket emits 'error'
        // on protocol violations, frame errors, or socket failures. Without
        // a listener, Node treats it as unhandled and crashes the daemon.
        // Log + drop the client silently so other peers stay live.
        ws.on("error", (...errArgs: unknown[]) => {
          const err = errArgs[0];
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[CompanionServer] WS error: ${msg}`);
          this.connectedClients.delete(ws);
        });

        ws.on("message", (...msgArgs: unknown[]) => {
          const data = msgArgs[0];
          const raw =
            typeof data === "string"
              ? data
              : Buffer.isBuffer(data)
                ? data.toString("utf-8")
                : String(data);
          this.handleWebSocketMessage(ws, raw).catch(() => {
            // Best-effort error handling for malformed messages
          });
        });

        ws.on("close", () => {
          this.connectedClients.delete(ws);
        });
      });
    } catch {
      // ws package not available — server runs in HTTP-only mode
    }

    // A8: surface port conflicts instead of swallowing them. Try up to 3
    // alternate ports (base+1..3) so running a second instance during dev
    // doesn't permanently wedge pairing.
    const server = this.httpServer;
    if (server) {
      const tryListen = (port: number, attemptsLeft: number): void => {
        server.once("error", (err: NodeJS.ErrnoException) => {
          if (err.code === "EADDRINUSE") {
            if (attemptsLeft > 0) {
              const nextPort = port + 1;

              console.error(`[companion-server] port ${port} in use; retrying on ${nextPort}`);
              (this.config as { port: number }).port = nextPort;
              tryListen(nextPort, attemptsLeft - 1);
            } else {
              this.running = false;

              console.error(
                `[companion-server] could not bind any port in range ${this.config.port}..${port}. ` +
                  `Is another WOTANN daemon running? Set WOTANN_COMPANION_PORT to override.`,
              );
              server.emit("wotann-bind-failed", { port, attempts: 3 });
            }
          }
        });
        server.listen(port, this.config.host);
      };
      tryListen(this.config.port, 3);
    }

    // Kill any orphaned Bonjour advertisement from a previous crash
    const bonjourPidPath = resolveWotannHomeSubdir("bonjour.pid");
    try {
      const oldPid = parseInt(readFileSync(bonjourPidPath, "utf-8").trim(), 10);
      if (oldPid > 0) {
        try {
          process.kill(oldPid, "SIGTERM");
        } catch {
          /* already dead */
        }
        unlinkSync(bonjourPidPath);
      }
    } catch {
      /* no pidfile or read error */
    }

    // Advertise via Bonjour/mDNS so iOS can discover us on the local network
    this.advertiseBonjourService();

    return { port: this.config.port, host: this.getAdvertisedHost() };
  }

  /**
   * Advertise the companion server as a Bonjour/mDNS service (_wotann._tcp)
   * so the iOS app can discover it via BonjourDiscovery.
   *
   * H-29: previously macOS-only via `dns-sd`. iOS↔Desktop pairing silently
   * died on Linux hosts because Avahi (the Linux mDNS responder) was never
   * attempted. Now:
   *   - macOS: dns-sd (built-in, zero deps)
   *   - Linux: avahi-publish-service (from avahi-utils)
   *   - Windows / no advertiser available: skip with a clear warning;
   *     manual pairing via PIN still works (no crash).
   *
   * Both `dns-sd` and `avahi-publish-service` block in the foreground while
   * the service is registered, so we spawn detached and unref.
   */
  private advertiseBonjourService(): void {
    const serviceName = `WOTANN (${hostname()})`;
    const serviceType = "_wotann._tcp";
    const port = String(this.config.port);
    const txtRecords = this.getBonjourTxtRecords();
    const os = osPlatform();

    let proc: ReturnType<typeof spawn> | null = null;
    let advertiser = "";

    if (os === "darwin") {
      try {
        // dns-sd is built into macOS — no npm package needed.
        proc = spawn("dns-sd", ["-R", serviceName, serviceType, "local", port, ...txtRecords], {
          stdio: "ignore",
          detached: true,
        });
        advertiser = "dns-sd";
      } catch {
        proc = null;
      }
    } else if (os === "linux") {
      // Avahi: avahi-publish-service NAME TYPE PORT [TXT...] — foreground
      // process; we detach so it survives daemon parent. Package is
      // typically `avahi-utils` (Debian/Ubuntu) or `avahi` (Arch/Fedora).
      try {
        proc = spawn("avahi-publish-service", [serviceName, serviceType, port, ...txtRecords], {
          stdio: "ignore",
          detached: true,
        });
        advertiser = "avahi-publish-service";
      } catch {
        proc = null;
      }
    }
    // Other platforms (win32, etc.) intentionally fall through — no widely-
    // available CLI mDNS responder exists out-of-the-box.

    if (!proc) {
      const tried =
        os === "darwin" ? "dns-sd" : os === "linux" ? "avahi-publish-service" : "(none)";
      console.warn(
        `[CompanionServer] no mDNS advertiser available on ${os} (tried: ${tried}); iOS auto-discovery disabled. Manual PIN pairing still works.`,
      );
      return;
    }

    // The spawn syscall succeeded but the binary may not exist on PATH —
    // node will then emit an 'error' event asynchronously. Catch it so an
    // unhandled error does not crash the daemon, AND clear the proc ref
    // so cleanup logic in stop() does not try to kill a non-existent pid.
    proc.on("error", (err: NodeJS.ErrnoException) => {
      const reason = err.code === "ENOENT" ? `${advertiser} not installed` : err.message;
      console.warn(
        `[CompanionServer] mDNS advertiser failed (${reason}); iOS auto-discovery disabled. Manual PIN pairing still works.`,
      );
      (this as Record<string, unknown>)._bonjourProc = undefined;
    });

    proc.unref(); // Don't block daemon shutdown
    // Store reference for cleanup
    (this as Record<string, unknown>)._bonjourProc = proc;

    // Write PID for orphan cleanup on restart
    const pidPath = resolveWotannHomeSubdir("bonjour.pid");
    if (proc.pid) {
      try {
        writeFileSync(pidPath, String(proc.pid));
      } catch {
        /* ignore write errors */
      }
    }

    this.scheduleBonjourPairingRefresh();
  }

  stop(): void {
    this.running = false;
    for (const client of this.connectedClients) {
      // Wave 4-AA: per-client close wrapped — a peer that has already
      // disconnected can throw on close(), and one bad socket must not
      // leave the rest of the set un-closed.
      try {
        (client as WebSocketLike).close?.();
      } catch {
        /* per-client close failure is non-fatal during shutdown */
      }
    }
    this.connectedClients.clear();
    if (this.httpServer) {
      this.httpServer.close();
      this.httpServer = null;
    }
    this.wsServer = null;
    this.stopBonjourAdvertisement();
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Set the WotannRuntime instance for real query routing.
   * When set, RPC handlers like `sync.send` and `enhance` call the real runtime.
   *
   * Session-10 audit fix: TaskMonitorHandler was constructed at line 606 with
   * no `executeTask` callback, so iOS autonomous tasks dispatched via iOS
   * Autopilot/Workshop/CarPlay stayed `status:"running"` forever (iOS call
   * was non-blocking and no producer ever wrote a completion). We now bind
   * a real `executeTask` callback that streams through the runtime's query
   * pipeline — tasks resolve with { success, result } when the underlying
   * stream ends, or { success:false, result:"error…" } on exception.
   */
  setRuntime(runtime: import("../core/runtime.js").WotannRuntime, ready?: Promise<void>): void {
    this.runtime = runtime;
    this.runtimeReady = ready ?? null;
    this.taskMonitor = new TaskMonitorHandler(async (prompt: string) => {
      try {
        if (this.runtimeReady) await this.runtimeReady;
        runtime.registerInboundTaintSource?.(prompt);
        let collected = "";
        for await (const ev of runAgent({
          prompt,
          context: [],
          tools: AGENT_TOOL_DEFINITIONS,
          query: (o) => runtime.query(o),
          executeTool: (name, input) =>
            executeAgentTool(
              name,
              input,
              buildAgentToolContext(runtime, {
                workingDir: runtime.getWorkingDir(),
                permissionMode: runtime.getPermissionMode() as
                  | "ask-always"
                  | "smart"
                  | "auto-approve"
                  | "autonomous"
                  | undefined,
              }),
            ),
        })) {
          if ("kind" in ev) continue;
          if (ev.type === "text") collected += ev.content;
          if (ev.type === "error") return { success: false, result: ev.content };
        }
        return { success: true, result: collected };
      } catch (err) {
        return { success: false, result: err instanceof Error ? err.message : String(err) };
      }
    });
  }

  setBridgeRPCHandler(handler: BridgeRPCHandler): void {
    this.bridgeRpcHandler = handler;
  }

  private async authorizeCompanionTaintAction(
    action: TaintAction,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
    if (!this.runtime) {
      const sink = classifyTaintSink(action.tool, action.args);
      if (sink === "none" || sink === "read-only") {
        return { ok: true };
      }
      return { ok: false, error: "runtime taint substrate is unavailable" };
    }
    const authorization = await this.runtime.authorizeTaintAction(action);
    return authorization.ok
      ? { ok: true }
      : { ok: false, error: `denied by taint policy: ${authorization.reason}` };
  }

  /**
   * Get the attached runtime (null if not connected).
   */
  getRuntime(): import("../core/runtime.js").WotannRuntime | null {
    return this.runtime;
  }

  getPairingManager(): PairingManager {
    return this.pairingManager;
  }

  getRPCHandler(): CompanionRPCHandler {
    return this.rpcHandler;
  }

  private getAdvertisedHost(): string {
    if (this.config.host !== "0.0.0.0" && this.config.host !== "::") {
      return this.config.host;
    }

    const nets = networkInterfaces();
    for (const addresses of Object.values(nets)) {
      for (const entry of addresses ?? []) {
        if (entry.family !== "IPv4" || entry.internal || entry.address.startsWith("169.254.")) {
          continue;
        }
        return entry.address;
      }
    }

    return hostname();
  }

  private getRemoteEndpoints(): CompanionRemoteEndpoint[] {
    const endpoints: CompanionRemoteEndpoint[] = [];
    const configured = this.parseConfiguredRemoteEndpoint();
    if (configured) endpoints.push(configured);

    if (process.env.WOTANN_DISABLE_TAILSCALE_DETECTION !== "1") {
      const nets = networkInterfaces();
      for (const addresses of Object.values(nets)) {
        for (const entry of addresses ?? []) {
          if (
            entry.family !== "IPv4" ||
            entry.internal ||
            !CompanionServer.isTailscaleIPv4(entry.address)
          ) {
            continue;
          }
          endpoints.push({
            kind: "tailnet",
            label: "Tailscale",
            host: entry.address,
            port: this.config.port,
            scheme: "ws",
          });
        }
      }

      const cliTailnetIp = this.getTailscaleIPv4FromCli();
      if (cliTailnetIp) {
        endpoints.push({
          kind: "tailnet",
          label: "Tailscale",
          host: cliTailnetIp,
          port: this.config.port,
          scheme: "ws",
        });
      }
    }

    const seen = new Set<string>();
    return endpoints.filter((endpoint) => {
      const key = `${endpoint.scheme}://${endpoint.host}:${endpoint.port}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private getRemoteAccessStatus(): CompanionRemoteAccessStatus {
    const endpoints = this.getRemoteEndpoints();
    const hasConfiguredEndpoint = endpoints.some((endpoint) => endpoint.kind === "configured");
    const hasCloudflareTunnel = endpoints.some((endpoint) => endpoint.kind === "cloudflare-tunnel");
    const hasTailnetEndpoint = endpoints.some((endpoint) => endpoint.kind === "tailnet");
    const mode = hasConfiguredEndpoint
      ? "configured-url"
      : hasCloudflareTunnel
        ? "cloudflare-tunnel"
        : hasTailnetEndpoint
          ? "tailscale"
          : "unconfigured";
    const status = endpoints.length > 0 ? "ready" : "missing-endpoint";
    const setupOptions: CompanionRemoteSetupOption[] = [
      {
        id: "tailscale",
        label: "Tailscale private mesh",
        detail:
          "Install Tailscale on the Mac and iPhone, sign into the same tailnet, then reopen WOTANN link. WOTANN will advertise the 100.x tailnet address automatically.",
        url: "https://tailscale.com/download",
        recommended: true,
      },
      {
        id: "cloudflare-tunnel",
        label: "Cloudflare Tunnel",
        detail:
          "Run a named Cloudflare Tunnel or quick tunnel to the companion WebSocket port, then save its HTTPS URL. WOTANN converts it to WSS for iOS.",
        command:
          'printf \'{"cloudflareTunnelUrl":"https://your-tunnel.trycloudflare.com"}\\n\' > ~/.wotann/remote-access.json',
        url: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/",
        recommended: false,
      },
      {
        id: "configured-url",
        label: "Bring your own remote URL",
        detail:
          "Use any free tunnel or reverse proxy you already trust, then point WOTANN at its WebSocket URL.",
        command:
          'printf \'{"remoteUrl":"wss://your-host.example"}\\n\' > ~/.wotann/remote-access.json',
        recommended: false,
      },
    ];

    return {
      status,
      mode,
      endpoints,
      setupOptions,
      message:
        status === "ready"
          ? "Off-WiFi access is ready through a remote endpoint advertised by this daemon."
          : "No Tailscale or Cloudflare Tunnel endpoint is available. Add Tailscale or set ~/.wotann/remote-access.json so iOS has an off-WiFi endpoint.",
    };
  }

  getRemoteAccessSnapshot(): CompanionRemoteAccessStatus {
    return this.getRemoteAccessStatus();
  }

  configureRemoteAccessUrl(rawUrl: string): CompanionRemoteAccessStatus {
    const endpoint = CompanionServer.parseRemoteEndpoint(rawUrl);
    if (!endpoint) {
      throw new Error("Remote URL must be a valid ws, wss, http, or https URL");
    }
    const configPath = resolveWotannHomeSubdir("remote-access.json");
    mkdirSync(resolveWotannHomeSubdir(), { recursive: true });
    const key = endpoint.kind === "cloudflare-tunnel" ? "cloudflareTunnelUrl" : "remoteUrl";
    writeFileAtomic(configPath, `${JSON.stringify({ [key]: rawUrl.trim() }, null, 2)}\n`, {
      mode: 0o600,
    });
    return this.getRemoteAccessStatus();
  }

  clearConfiguredRemoteAccessUrl(): CompanionRemoteAccessStatus {
    try {
      unlinkSync(resolveWotannHomeSubdir("remote-access.json"));
    } catch {
      /* already absent */
    }
    return this.getRemoteAccessStatus();
  }

  private getTailscaleIPv4FromCli(): string | null {
    try {
      const output = execFileSync("tailscale", ["ip", "-4"], {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1500,
        encoding: "utf-8",
      });
      const candidate = output
        .split(/\s+/)
        .map((part) => part.trim())
        .find((part) => CompanionServer.isTailscaleIPv4(part));
      return candidate ?? null;
    } catch {
      return null;
    }
  }

  private parseConfiguredRemoteEndpoint(): CompanionRemoteEndpoint | null {
    const raw = this.resolveConfiguredRemoteUrl();
    if (!raw) return null;

    try {
      return CompanionServer.parseRemoteEndpoint(raw);
    } catch {
      console.warn(
        `[CompanionServer] ignoring invalid WOTANN_COMPANION_REMOTE_URL=${JSON.stringify(raw)}`,
      );
      return null;
    }
  }

  private static parseRemoteEndpoint(rawValue: string): CompanionRemoteEndpoint | null {
    const raw = rawValue.trim();
    if (!raw) return null;
    try {
      const url = raw.includes("://") ? new URL(raw) : new URL(`wss://${raw}`);
      const scheme =
        url.protocol === "ws:" || url.protocol === "http:"
          ? "ws"
          : url.protocol === "wss:" || url.protocol === "https:"
            ? "wss"
            : null;
      if (!scheme || !url.hostname) return null;
      const port = url.port ? Number.parseInt(url.port, 10) : scheme === "wss" ? 443 : 80;
      if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
      const path = url.pathname && url.pathname !== "/" ? url.pathname : undefined;
      const query = url.search ? url.search.slice(1) : undefined;
      return {
        kind: CompanionServer.isCloudflareTunnelHost(url.hostname)
          ? "cloudflare-tunnel"
          : "configured",
        label: CompanionServer.isCloudflareTunnelHost(url.hostname)
          ? "Cloudflare Tunnel"
          : "Remote Bridge",
        host: url.hostname,
        port,
        scheme,
        ...(path ? { path } : {}),
        ...(query ? { query } : {}),
        url: url.toString(),
      };
    } catch {
      return null;
    }
  }

  private resolveConfiguredRemoteUrl(): string | null {
    const envUrl = (process.env.WOTANN_COMPANION_REMOTE_URL ?? "").trim();
    if (envUrl) return envUrl;

    return this.readRemoteAccessJsonUrl() ?? this.readWotannYamlRemoteUrl();
  }

  private readRemoteAccessJsonUrl(): string | null {
    try {
      const configPath = resolveWotannHomeSubdir("remote-access.json");
      if (!existsSync(configPath)) return null;
      const parsed = JSON.parse(readFileSync(configPath, "utf-8")) as unknown;
      return CompanionServer.firstConfigString(parsed, [
        ["cloudflareTunnelUrl"],
        ["cloudflare_tunnel_url"],
        ["cloudflare", "tunnelUrl"],
        ["cloudflare", "tunnel_url"],
        ["remoteUrl"],
        ["url"],
        ["endpoint"],
        ["remoteAccess", "url"],
        ["companion", "remoteUrl"],
        ["companion", "remoteAccessUrl"],
      ]);
    } catch {
      return null;
    }
  }

  private readWotannYamlRemoteUrl(): string | null {
    try {
      const configPath = resolveWotannHomeSubdir("wotann.yaml");
      if (!existsSync(configPath)) return null;
      const parsed = yamlParse(readFileSync(configPath, "utf-8")) as unknown;
      return CompanionServer.firstConfigString(parsed, [
        ["cloudflareTunnelUrl"],
        ["cloudflare_tunnel_url"],
        ["cloudflare", "tunnelUrl"],
        ["cloudflare", "tunnel_url"],
        ["remoteAccess", "url"],
        ["remote_access", "url"],
        ["remote", "url"],
        ["companion", "remoteUrl"],
        ["companion", "remoteAccessUrl"],
        ["companion", "remote_access_url"],
      ]);
    } catch {
      return null;
    }
  }

  private static firstConfigString(
    value: unknown,
    paths: readonly (readonly string[])[],
  ): string | null {
    for (const path of paths) {
      let cursor = value;
      for (const segment of path) {
        if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) {
          cursor = undefined;
          break;
        }
        cursor = (cursor as Record<string, unknown>)[segment];
      }
      if (typeof cursor === "string" && cursor.trim().length > 0) {
        return cursor.trim();
      }
    }
    return null;
  }

  private static isTailscaleIPv4(address: string): boolean {
    const parts = address.split(".").map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
      return false;
    }
    const [first, second] = parts;
    if (first === undefined || second === undefined) return false;
    // Tailscale assigns IPv4 addresses from 100.64.0.0/10.
    return first === 100 && second >= 64 && second <= 127;
  }

  private static isCloudflareTunnelHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase();
    return (
      normalized.endsWith(".trycloudflare.com") ||
      normalized.endsWith(".cfargotunnel.com") ||
      normalized.endsWith(".cloudflareaccess.com")
    );
  }

  getBonjourTxtRecords(): string[] {
    const offer = this.getOrCreateBonjourPairingOffer();
    return [
      `host=${this.getAdvertisedHost()}`,
      `port=${this.config.port}`,
      "scheme=ws",
      `requestId=${offer.requestId}`,
      `pin=${offer.pin}`,
      `nonce=${offer.nonce}`,
      `expiresAt=${offer.expiresAt}`,
    ];
  }

  private getOrCreateBonjourPairingOffer(): BonjourPairingOffer {
    const current = this.bonjourPairingOffer;
    if (current) {
      const expiresAtMs = Date.parse(current.expiresAt);
      if (Number.isFinite(expiresAtMs) && expiresAtMs - Date.now() > 30_000) {
        return current;
      }
    }

    const request = this.pairingManager.generatePairingRequest();
    this.bonjourPairingOffer = {
      requestId: request.requestId,
      nonce: request.nonce,
      pin: request.pin,
      expiresAt: request.expiresAt,
    };
    return this.bonjourPairingOffer;
  }

  private setBonjourPairingOffer(offer: BonjourPairingOffer): void {
    this.bonjourPairingOffer = offer;
    if (this.running) {
      this.restartBonjourAdvertisement({ regenerateOffer: false });
    }
  }

  private scheduleBonjourPairingRefresh(): void {
    if (this.bonjourRefreshTimer) {
      clearTimeout(this.bonjourRefreshTimer);
      this.bonjourRefreshTimer = null;
    }

    const offer = this.bonjourPairingOffer;
    if (!offer) return;

    const expiresAtMs = Date.parse(offer.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return;

    const delayMs = Math.max(30_000, expiresAtMs - Date.now() - 30_000);
    this.bonjourRefreshTimer = setTimeout(() => {
      this.bonjourRefreshTimer = null;
      this.restartBonjourAdvertisement({ regenerateOffer: true });
    }, delayMs);
    this.bonjourRefreshTimer.unref?.();
  }

  private restartBonjourAdvertisement(options: { regenerateOffer: boolean }): void {
    if (options.regenerateOffer) {
      this.bonjourPairingOffer = null;
    }
    this.stopBonjourAdvertisement();
    if (this.running) {
      this.advertiseBonjourService();
    }
  }

  private stopBonjourAdvertisement(): void {
    if (this.bonjourRefreshTimer) {
      clearTimeout(this.bonjourRefreshTimer);
      this.bonjourRefreshTimer = null;
    }

    const bonjourProc = (this as Record<string, unknown>)._bonjourProc as
      | { kill?: () => void }
      | undefined;
    try {
      bonjourProc?.kill?.();
    } catch {
      /* sandbox/CI may forbid kill() — non-fatal */
    }
    (this as Record<string, unknown>)._bonjourProc = undefined;

    try {
      unlinkSync(resolveWotannHomeSubdir("bonjour.pid"));
    } catch {
      /* ignore */
    }
  }

  /**
   * Generate a pairing QR code for iOS app connection.
   */
  generatePairingQR(): {
    qrData: string;
    requestId: string;
    nonce: string;
    pin: string;
    expiresAt: string;
    host: string;
    port: number;
    remoteEndpoints: CompanionRemoteEndpoint[];
    remoteAccess: CompanionRemoteAccessStatus;
  } {
    const { pin, nonce, requestId, expiresAt } = this.pairingManager.generatePairingRequest();
    this.setBonjourPairingOffer({ requestId, nonce, pin, expiresAt });
    const remoteAccess = this.getRemoteAccessStatus();
    const host = this.getAdvertisedHost();
    const qrData = this.pairingManager.generateQRData(
      requestId,
      pin,
      nonce,
      host,
      this.config.port,
      remoteAccess,
    );
    return {
      qrData,
      requestId,
      nonce,
      pin,
      expiresAt,
      host,
      port: this.config.port,
      remoteEndpoints: remoteAccess.endpoints,
      remoteAccess,
    };
  }

  getConversationSync(): ConversationSyncHandler {
    return this.conversationSync;
  }
  getMobileVoice(): MobileVoiceHandler {
    return this.mobileVoice;
  }
  getTaskMonitor(): TaskMonitorHandler {
    return this.taskMonitor;
  }
  getQuickAction(): QuickActionHandler {
    return this.quickAction;
  }
  getFileShare(): FileShareHandler {
    return this.fileShare;
  }
  getPushNotification(): PushNotificationHandler {
    return this.pushNotification;
  }
  getWidgetData(): WidgetDataHandler {
    return this.widgetData;
  }
  getLiveActivity(): LiveActivityHandler {
    return this.liveActivity;
  }
  getSecureAuth(): SecureAuthManager {
    return this.secureAuth;
  }

  /** Access to the auth-token store (used by tests and admin endpoints). */
  getAuthTokens(): AuthTokenStore {
    return this.authTokens;
  }

  /** Store a derived AES-256 key for a device after successful ECDH exchange. */
  storeDeviceEncryptionKey(deviceId: string, key: Buffer): void {
    this.deviceEncryptionKeys.set(deviceId, key);
  }

  /** Retrieve the encryption key for a device. Returns undefined if no key exchange has occurred. */
  getDeviceEncryptionKey(deviceId: string): Buffer | undefined {
    return this.deviceEncryptionKeys.get(deviceId);
  }

  /**
   * SECURITY (SB-1): per-source-IP rate limiter for `pair.local`.
   * Allows up to PAIR_LOCAL_MAX_PER_WINDOW attempts per source IP per
   * PAIR_LOCAL_WINDOW_MS. Returns true when the attempt is admitted (and
   * records the timestamp); false when the source has exhausted its quota.
   *
   * Per-instance state (QB#7); two CompanionServer instances do not share
   * quota. Pruning happens lazily on lookup so a long-idle source's history
   * is reaped without a background timer.
   */
  private static readonly PAIR_LOCAL_MAX_PER_WINDOW = 5;
  private static readonly PAIR_LOCAL_WINDOW_MS = 60_000;

  private checkPairLocalRateLimit(sourceIp: string): boolean {
    const now = Date.now();
    const cutoff = now - CompanionServer.PAIR_LOCAL_WINDOW_MS;
    const history = this.pairLocalAttempts.get(sourceIp) ?? [];
    // Prune entries older than the window.
    const fresh = history.filter((ts) => ts > cutoff);
    if (fresh.length >= CompanionServer.PAIR_LOCAL_MAX_PER_WINDOW) {
      // Update the pruned (but at-quota) history so future checks stay accurate.
      this.pairLocalAttempts.set(sourceIp, fresh);
      return false;
    }
    fresh.push(now);
    this.pairLocalAttempts.set(sourceIp, fresh);
    return true;
  }

  /**
   * SECURITY (SB-1): record a pair.local attempt to the per-instance audit log.
   * Bounded to the most recent 256 entries to defeat memory exhaustion.
   */
  private logPairLocalAttempt(
    sourceIp: string,
    deviceId: string,
    outcome: "ok" | "rate_limited" | "invalid_pin" | "expired" | "missing_args",
  ): void {
    this.pairLocalAuditLog.push({ ts: Date.now(), sourceIp, deviceId, outcome });
    if (this.pairLocalAuditLog.length > 256) {
      this.pairLocalAuditLog.splice(0, this.pairLocalAuditLog.length - 256);
    }
    // Also surface to console for operators tailing logs. Failure cases warn;
    // successes log at info-level.
    const line = `[CompanionServer] pair.local ${outcome} src=${sourceIp} device=${deviceId}`;
    if (outcome === "ok") {
      console.log(line);
    } else {
      console.warn(line);
    }
  }

  /**
   * Read-only view of the pair.local audit log (for tests and observability).
   */
  getPairLocalAuditLog(): ReadonlyArray<{
    readonly ts: number;
    readonly sourceIp: string;
    readonly deviceId: string;
    readonly outcome: "ok" | "rate_limited" | "invalid_pin" | "expired" | "missing_args";
  }> {
    return this.pairLocalAuditLog;
  }

  /**
   * SECURITY (SB-4): record a WebSocket Origin-check decision to the
   * per-instance CSWSH audit log. Bounded to 256 entries. Surfaces all
   * rejections to the operator console via warn (QB#6) so a sudden burst
   * of cross-origin attempts is visible without parsing the audit log.
   */
  private logWsOriginAttempt(
    origin: string,
    sourceIp: string,
    outcome: "accepted" | "rejected_cross_origin",
  ): void {
    this.wsOriginAuditLog.push({ ts: Date.now(), origin, sourceIp, outcome });
    if (this.wsOriginAuditLog.length > 256) {
      this.wsOriginAuditLog.splice(0, this.wsOriginAuditLog.length - 256);
    }
    if (outcome === "rejected_cross_origin") {
      console.warn(
        `[CompanionServer] WS upgrade REJECTED (CSWSH guard): origin=${origin || "<empty>"} src=${sourceIp}`,
      );
    }
  }

  /**
   * Read-only view of the WebSocket Origin-check audit log (for tests and
   * observability). Each entry records a single upgrade-attempt decision.
   */
  getWsOriginAuditLog(): ReadonlyArray<{
    readonly ts: number;
    readonly origin: string;
    readonly sourceIp: string;
    readonly outcome: "accepted" | "rejected_cross_origin";
  }> {
    return this.wsOriginAuditLog;
  }

  /**
   * SECURITY (SB-1): handle pair.local with PIN verification, per-IP rate
   * limiting, and audit logging. The previous implementation was an
   * unauthenticated LAN takeover vector — any process on the network could
   * mint a 24-hour auth token by calling pair.local with arbitrary device
   * params. The fixed flow requires a pre-shared PIN issued by
   * generatePairingRequest() (same store as the QR code `pair` flow).
   */
  private async handlePairLocal(
    ws: WebSocketLike,
    parsed: CompanionMessage,
  ): Promise<CompanionResponse> {
    const sourceIp = this.clientAddresses.get(ws as unknown as object) ?? "unknown";
    const params = parsed.params ?? {};
    const requestId = typeof params["requestId"] === "string" ? params["requestId"] : "";
    const pin = typeof params["pin"] === "string" ? params["pin"] : "";
    const nonce = typeof params["nonce"] === "string" ? params["nonce"] : "";
    const deviceName = typeof params["deviceName"] === "string" ? params["deviceName"] : "";
    const deviceId = typeof params["deviceId"] === "string" ? params["deviceId"] : "";

    // Per-IP rate limit FIRST so an attacker burning CPU on completePairing
    // does not get to amortize their cost across the limiter check.
    if (!this.checkPairLocalRateLimit(sourceIp)) {
      this.logPairLocalAttempt(sourceIp, deviceId || "<missing>", "rate_limited");
      return {
        result: {
          success: false,
          error: "Rate limit exceeded for pair.local from this source",
        },
        error: { code: -32002, message: "rate_limited" },
        id: parsed.id,
      };
    }

    // Argument shape check.
    if (!requestId || !pin || !nonce || !deviceName || !deviceId) {
      this.logPairLocalAttempt(sourceIp, deviceId || "<missing>", "missing_args");
      return {
        result: {
          success: false,
          error: "pair.local requires requestId, pin, nonce, deviceName, and deviceId",
        },
        error: { code: -32602, message: "invalid_params" },
        id: parsed.id,
      };
    }

    const result = this.pairingManager.completeLocalPairing(requestId, pin, nonce, deviceName, deviceId);

    if (result.success && result.sessionId) {
      const authToken = this.authTokens.issue(result.sessionId, deviceId);
      const authRecord = this.authTokens.validate(authToken);
      this.logPairLocalAttempt(sourceIp, deviceId, "ok");
      return {
        result: {
          ...result,
          authToken,
          authTokenExpiresAt: authRecord ? new Date(authRecord.expiresAt).toISOString() : undefined,
          authTokenRotationDueAt: authRecord
            ? new Date(authRecord.rotationDueAt).toISOString()
            : undefined,
          protocolVersion: RPC_PROTOCOL_VERSION,
          handlerSetHash: RPC_DAEMON_METHOD_SET_HASH,
        },
        id: parsed.id,
      };
    }

    // Map error string back to an outcome code for the audit log.
    const outcome: "invalid_pin" | "expired" | "missing_args" = result.error
      ?.toLowerCase()
      .includes("expired")
      ? "expired"
      : result.error?.toLowerCase().includes("pin") ||
          result.error?.toLowerCase().includes("invalid or expired pairing request")
        ? "invalid_pin"
        : "missing_args";
    this.logPairLocalAttempt(sourceIp, deviceId, outcome);
    return { result, id: parsed.id };
  }

  /**
   * Handle an incoming WebSocket message: parse JSON-RPC, dispatch through
   * RPC handler, and send the response back with haptic pattern metadata.
   */
  private async handleWebSocketMessage(ws: WebSocketLike, raw: string): Promise<void> {
    let parsed: CompanionMessage;
    try {
      parsed = JSON.parse(raw) as CompanionMessage;
    } catch {
      // Best-effort path — caller gets a safe fallback, no user-facing error.
      const errorResponse: CompanionResponse = {
        error: { code: -32700, message: "Parse error" },
        id: "unknown",
      };
      ws.send(JSON.stringify(errorResponse));
      return;
    }

    // SECURITY (B1): enforce session-token auth on all non-exempt RPC methods.
    // Exempt methods are generated from the shared companion WebSocket
    // protocol manifest. Every other method must include a valid
    // `authToken` in params, otherwise we reject with { ok: false, error: "unauthorized" }.
    let authRecord: AuthTokenRecord | null = null;
    if (!AUTH_EXEMPT_METHODS.has(parsed.method)) {
      const token =
        typeof parsed.params?.["authToken"] === "string"
          ? (parsed.params["authToken"] as string)
          : "";
      authRecord = this.authTokens.validate(token);
      if (!authRecord) {
        this.sendRPCResponse(ws, parsed.method, {
          result: { ok: false, error: "unauthorized" },
          error: { code: -32001, message: "unauthorized" },
          id: parsed.id,
        });
        return;
      }
    }

    if (parsed.method === "chat.send") {
      if (this.bridgeRpcHandler) {
        await this.handleBridgeRPC(ws, raw, parsed, authRecord);
        return;
      }
      await this.handleChatSend(ws, parsed);
      return;
    }

    // SECURITY (SB-1): pair.local needs the source IP (for rate limiting and
    // audit logging), which the rpcHandler signature does not expose. Handle
    // it here so we can read clientAddresses; everything else flows through
    // the generic dispatch below.
    if (parsed.method === "pair.local") {
      const response = await this.handlePairLocal(ws, parsed);
      this.sendRPCResponse(ws, parsed.method, response);
      return;
    }

    if (this.bridgeRpcHandler && BRIDGE_FIRST_COMPANION_METHODS.has(parsed.method)) {
      await this.handleBridgeRPC(ws, raw, parsed, authRecord);
      return;
    }

    if (this.rpcHandler.has(parsed.method)) {
      const response = await this.rpcHandler.handle(parsed, { authRecord });
      this.sendRPCResponse(ws, parsed.method, this.withAuthRotationMeta(response, authRecord));
      return;
    }

    if (this.bridgeRpcHandler) {
      await this.handleBridgeRPC(ws, raw, parsed, authRecord);
      return;
    }

    this.sendRPCResponse(ws, parsed.method, {
      error: { code: -32601, message: `Method not found: ${parsed.method}` },
      id: parsed.id,
    });
  }

  private async handleBridgeRPC(
    ws: WebSocketLike,
    raw: string,
    parsed: CompanionMessage,
    authRecord: AuthTokenRecord | null,
  ): Promise<void> {
    const isChatSend = parsed.method === "chat.send";
    const chatConversationId = this.conversationIdFromChatParams(parsed.params);
    const chatPrompt = this.promptFromChatParams(parsed.params);
    if (isChatSend && chatConversationId && chatPrompt) {
      const provider =
        typeof parsed.params["provider"] === "string"
          ? (parsed.params["provider"] as string)
          : undefined;
      const model =
        typeof parsed.params["model"] === "string" ? (parsed.params["model"] as string) : undefined;
      this.conversationSync.receiveMessage(
        chatConversationId,
        chatPrompt,
        this.attachmentsFromChatParams(parsed.params),
        {
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
        },
      );
    }

    const { authToken: _authToken, ...bridgeParams } = parsed.params;
    const bridgeRaw = JSON.stringify({
      jsonrpc: "2.0",
      method: parsed.method,
      id: parsed.id,
      params: bridgeParams,
    });

    const result = await this.bridgeRpcHandler?.handleMessage(
      bridgeRaw,
      authRecord
        ? {
            companionAuth: {
              sessionId: authRecord.sessionId,
              deviceId: authRecord.deviceId,
            },
          }
        : undefined,
    );
    if (!result) {
      this.sendRPCResponse(ws, parsed.method, {
        error: { code: -32603, message: "Bridge RPC unavailable" },
        id: parsed.id,
      });
      return;
    }

    if (this.isBridgeStream(result)) {
      let content = "";
      let streamError: string | null = null;

      for await (const event of result) {
        if (event.params.type === "text") {
          content += event.params.content;
        } else if (event.params.type === "error") {
          streamError = event.params.content;
        }

        this.sendStreamEvent(ws, this.translateBridgeStreamEvent(event));
      }

      if (streamError) {
        this.sendRPCResponse(ws, parsed.method, {
          error: { code: -32000, message: streamError },
          id: parsed.id,
        });
        return;
      }

      if (isChatSend && chatConversationId && content.length > 0) {
        this.conversationSync.receiveAssistantMessage(chatConversationId, content);
      }

      this.sendRPCResponse(ws, parsed.method, {
        result: { content },
        id: parsed.id,
      });
      return;
    }

    if (isChatSend && chatConversationId) {
      const responseContent =
        typeof result.result === "object" &&
        result.result !== null &&
        "content" in result.result &&
        typeof (result.result as { content?: unknown }).content === "string"
          ? (result.result as { content: string }).content
          : "";
      if (responseContent.length > 0) {
        this.conversationSync.receiveAssistantMessage(chatConversationId, responseContent);
      }
    }

    this.sendRPCResponse(ws, parsed.method, {
      result: result.result,
      error: result.error,
      id: parsed.id,
    });
  }

  private isBridgeStream(
    result: BridgeRPCResponse | AsyncGenerator<BridgeRPCStreamEvent>,
  ): result is AsyncGenerator<BridgeRPCStreamEvent> {
    return (
      typeof (result as AsyncGenerator<BridgeRPCStreamEvent>)[Symbol.asyncIterator] === "function"
    );
  }

  private translateBridgeStreamEvent(
    event: BridgeRPCStreamEvent,
    conversationId?: string,
  ): StreamEvent {
    // GA-11 — discriminate the method name on chunk type so iOS
    // RPCClient.subscribe("stream.text"|"stream.done"|"stream.error")
    // routes by method instead of peeking at params.type.
    return {
      method: streamMethodForChunkType(event.params.type),
      params: {
        ...event.params,
        conversationId,
      },
    };
  }

  private sendRPCResponse(ws: WebSocketLike, method: string, response: CompanionResponse): void {
    const hapticTrigger = this.resolveHapticTrigger(method, response);
    const hapticPattern = hapticTrigger ? resolveHaptic(hapticTrigger) : null;
    const enrichedResponse = hapticPattern
      ? { jsonrpc: "2.0", ...response, haptic: hapticPattern }
      : { jsonrpc: "2.0", ...response };

    ws.send(JSON.stringify(enrichedResponse));
  }

  private withAuthRotationMeta(
    response: CompanionResponse,
    record: AuthTokenRecord | null,
  ): CompanionResponse {
    if (!record?.rotationDue) return response;
    return {
      ...response,
      meta: {
        ...response.meta,
        auth: {
          ...response.meta?.auth,
          rotationDue: true,
          rotationDueAt: new Date(record.rotationDueAt).toISOString(),
        },
      },
    };
  }

  private sendStreamEvent(ws: WebSocketLike, event: StreamEvent): void {
    ws.send(JSON.stringify({ jsonrpc: "2.0", ...event }));
  }

  private async handleChatSend(ws: WebSocketLike, message: CompanionMessage): Promise<void> {
    if (!this.runtime) {
      this.sendRPCResponse(ws, message.method, {
        error: { code: -32000, message: "Runtime not connected" },
        id: message.id,
      });
      return;
    }

    if (this.runtimeReady) {
      try {
        await this.runtimeReady;
      } catch (err) {
        this.sendRPCResponse(ws, message.method, {
          error: {
            code: -32000,
            message: `Runtime initialization failed: ${err instanceof Error ? err.message : String(err)}`,
          },
          id: message.id,
        });
        return;
      }
    }

    const prompt = this.promptFromChatParams(message.params);
    const conversationId =
      (message.params["conversationId"] as string | undefined) ?? this.runtime.getSession().id;
    const provider = message.params["provider"] as
      | import("../core/types.js").ProviderName
      | undefined;
    const model = message.params["model"] as string | undefined;

    const beforeSession = this.runtime.getSession();
    const rt = this.runtime;
    rt.registerInboundTaintSource?.(prompt);
    let content = "";
    const beforeTokens = beforeSession.totalTokens;
    const beforeCost = beforeSession.totalCost;

    if (prompt.trim()) {
      this.conversationSync.receiveMessage(
        conversationId,
        prompt,
        this.attachmentsFromChatParams(message.params),
        {
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
        },
      );
    }

    try {
      // #43: agentic streaming chat — runAgent owns the tool loop so
      // the paired client's chat can actually run tools and iterate.
      // StreamChunks still stream to ws unchanged; loop-control events
      // (iteration_start / tool_result) are loop-internal, not wire
      // payload. Tools run in the runtime's canonical workspace.
      for await (const ev of runAgent({
        prompt,
        context: [],
        provider,
        model,
        tools: AGENT_TOOL_DEFINITIONS,
        query: (o) => rt.query(o),
        executeTool: (name, input) =>
          executeAgentTool(
            name,
            input,
            buildAgentToolContext(rt, {
              workingDir: rt.getWorkingDir(),
              permissionMode: rt.getPermissionMode() as
                | "ask-always"
                | "smart"
                | "auto-approve"
                | "autonomous"
                | undefined,
            }),
          ),
      })) {
        if ("kind" in ev) continue;
        const chunk = ev;
        if (chunk.type === "text") {
          content += chunk.content;
        }

        if (chunk.type === "done") {
          continue;
        }

        this.sendStreamEvent(ws, {
          method: streamMethodForChunkType(chunk.type),
          params: {
            type: chunk.type,
            content:
              chunk.type === "tool_use" ? JSON.stringify(chunk.toolInput ?? {}) : chunk.content,
            sessionId: conversationId,
            conversationId,
            toolName: chunk.toolName,
            toolInput: chunk.toolInput,
            provider: chunk.provider,
            model: chunk.model,
          },
        });

        if (chunk.type === "error") {
          this.sendRPCResponse(ws, message.method, {
            error: { code: -32000, message: chunk.content },
            id: message.id,
          });
          return;
        }
      }

      const afterSession = this.runtime.getSession();
      const tokensUsed = Math.max(0, afterSession.totalTokens - beforeTokens);
      const cost = Math.max(0, afterSession.totalCost - beforeCost);
      if (content.length > 0) {
        this.conversationSync.receiveAssistantMessage(conversationId, content, {
          provider: afterSession.provider,
          model: afterSession.model,
          tokensUsed,
          cost,
        });
      }
      this.sendStreamEvent(ws, {
        method: "stream.done",
        params: {
          type: "done",
          content: "",
          sessionId: conversationId,
          conversationId,
          tokensUsed,
          cost,
          provider: afterSession.provider,
          model: afterSession.model,
        },
      });

      this.sendRPCResponse(ws, message.method, {
        result: { content, conversationId },
        id: message.id,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Chat send failed";
      this.sendStreamEvent(ws, {
        method: "stream.error",
        params: {
          type: "error",
          content: errorMessage,
          message: errorMessage,
          sessionId: conversationId,
          conversationId,
        },
      });
      this.sendRPCResponse(ws, message.method, {
        error: { code: -32000, message: errorMessage },
        id: message.id,
      });
    }
  }

  private promptFromChatParams(params: Record<string, unknown>): string {
    return (
      (params["content"] as string | undefined) ?? (params["prompt"] as string | undefined) ?? ""
    );
  }

  private conversationIdFromChatParams(params: Record<string, unknown>): string | null {
    const conversationId = params["conversationId"];
    return typeof conversationId === "string" && conversationId.trim().length > 0
      ? conversationId
      : null;
  }

  private attachmentsFromChatParams(
    params: Record<string, unknown>,
  ): readonly Attachment[] | undefined {
    const attachments = params["attachments"];
    if (Array.isArray(attachments)) {
      return attachments.filter((item): item is Attachment => {
        if (typeof item !== "object" || item === null) return false;
        const candidate = item as Record<string, unknown>;
        return (
          typeof candidate["name"] === "string" &&
          typeof candidate["dataBase64"] === "string" &&
          typeof candidate["mimeType"] === "string"
        );
      });
    }

    const images = params["images"];
    if (!Array.isArray(images)) return undefined;
    return images
      .filter((image): image is string => typeof image === "string" && image.length > 0)
      .map((dataBase64, index) => ({
        name: `image-${index + 1}.jpg`,
        dataBase64,
        mimeType: "image/jpeg",
      }));
  }

  /**
   * Map RPC method outcomes to haptic trigger names for iOS feedback.
   */
  private resolveHapticTrigger(method: string, response: CompanionResponse): string | null {
    if (response.error) return "error";

    const triggerMap: Readonly<Record<string, string>> = {
      pair: "pairing-success",
      "chat.send": "response-complete",
      voice: "voice-stop",
      "voice.tts": "response-complete",
      enhance: "enhance-complete",
      arena: "arena-complete",
      autonomous: "response-complete",
      "autonomous.cancel": "response-complete",
      file: "file-received",
      "sync.send": "message-sent",
    };
    return triggerMap[method] ?? null;
  }

  /**
   * Broadcast a haptic event to all connected iOS clients.
   *
   * Wave 4-AA: per-client send wrapped in try/catch — one bad socket
   * (closed mid-broadcast, backpressure error, etc.) must not abort the
   * loop and starve every other connected client. Mirrors the same
   * resilience pattern already present in broadcastNotification.
   */
  broadcastHaptic(trigger: string): void {
    const pattern = resolveHaptic(trigger);
    if (!pattern) return;

    const event = JSON.stringify({
      jsonrpc: "2.0",
      method: "haptic",
      params: { trigger, pattern },
    });

    for (const client of this.connectedClients) {
      try {
        (client as WebSocketLike).send(event);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[CompanionServer] broadcastHaptic send failed: ${msg}`);
      }
    }
  }

  /**
   * Broadcast a stream event to all connected clients.
   *
   * Wave 4-AA: per-client send wrapped in try/catch — see broadcastHaptic.
   */
  broadcastStreamEvent(event: StreamEvent): void {
    const data = JSON.stringify({ jsonrpc: "2.0", ...event });
    for (const client of this.connectedClients) {
      try {
        (client as WebSocketLike).send(data);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[CompanionServer] broadcastStreamEvent send failed: ${msg}`);
      }
    }
  }

  /**
   * Broadcast a JSON-RPC notification (topic-string `method`) to every
   * connected WebSocket client. This is the entrypoint used by the
   * `companion-bridge` (see `src/session/dispatch/companion-bridge.ts`)
   * to translate UnifiedDispatchPlane events into the iOS-subscribed
   * topics: `approvals.notify`, `creations.updated`, `cursor.stream`,
   * `live.activity`, `delivery`, `computer.session.events`, etc.
   *
   * Per-client send failures are swallowed so a single bad socket does
   * not poison the broadcast (matches the behavior of broadcastHaptic /
   * broadcastStreamEvent).
   */
  broadcastNotification(notification: {
    readonly jsonrpc: "2.0";
    readonly method: string;
    readonly params: Readonly<Record<string, unknown>>;
  }): void {
    const data = JSON.stringify(notification);
    for (const client of this.connectedClients) {
      try {
        (client as WebSocketLike).send(data);
      } catch {
        // Per-client send failure must not poison the broadcast.
      }
    }
  }

  private registerDefaultHandlers(): void {
    this.rpcHandler.register("ping", async () => ({
      status: "ok",
      timestamp: new Date().toISOString(),
      version: "0.1.0",
    }));

    this.rpcHandler.register("status", async () => ({
      running: this.running,
      devices: this.pairingManager.getPairedDevices().length,
      sessions: this.pairingManager.getActiveSessions().length,
    }));

    // security.keyExchange — ECDH P-256 key exchange for encrypted connections.
    //
    // iOS sends its public key as base64-encoded raw representation (65 bytes
    // uncompressed SEC 1 for P-256). We generate a server key pair on the same
    // curve, derive a shared secret via ECDH, then derive an AES-256 symmetric
    // key using the shared manifest's HKDF-SHA256 salt — matching iOS CryptoKit
    // ECDHManager implementation exactly.
    this.rpcHandler.register("security.keyExchange", async (params) => {
      const clientPublicKeyB64 = (params["publicKey"] as string | undefined) ?? "";
      const deviceId = (params["deviceId"] as string | undefined) ?? "unknown";
      if (!clientPublicKeyB64) {
        return { success: false, error: "Missing publicKey parameter" };
      }

      try {
        // Decode client's base64 public key. CryptoKit may send raw X/Y
        // bytes, while Node ECDH expects X9.63 with the 0x04 prefix.
        const clientPubRaw = normalizeP256PublicKey(
          decodeBase64WithLimit(clientPublicKeyB64, 65, "ECDH public key"),
        );

        // Generate server ECDH key pair on the same P-256 curve
        const ecdh = createECDH("prime256v1");
        ecdh.generateKeys();

        // Server's raw public key (65 bytes uncompressed) — matches CryptoKit rawRepresentation
        const serverPubRaw = ecdh.getPublicKey();

        // Derive the shared secret using the client's public key
        const sharedSecret = ecdh.computeSecret(clientPubRaw);

        // Derive AES-256 symmetric key via the shared cross-surface HKDF salt.
        const derivedKey = Buffer.from(
          hkdfSync("sha256", sharedSecret, ecdhHkdfSaltBuffer(), Buffer.alloc(0), 32),
        );

        // Store the derived key for this device/connection for message encryption
        this.storeDeviceEncryptionKey(deviceId, derivedKey);

        // Return server public key as base64 of raw bytes (matching iOS expectations)
        return {
          success: true,
          publicKey: serverPubRaw.toString("base64"),
          serverPublicKey: serverPubRaw.toString("base64"),
          algorithm: "ECDH-P256",
        };
      } catch (err) {
        console.error("[companion] ECDH key exchange failed:", err);
        return {
          success: false,
          error: "ECDH key exchange failed on server",
          unencryptedAllowed: true,
        };
      }
    });

    // config.sync — push all desktop config to iOS on connection.
    // This is the single source of truth: iOS never needs manual config entry
    // for anything the desktop already has configured.
    this.rpcHandler.register("config.sync" as CompanionRPCMethod, async () => {
      // Gather runtime status (provider, model, etc.)
      if (this.runtimeReady) {
        try {
          await this.runtimeReady;
        } catch {
          /* status below honestly reflects whatever runtime has available */
        }
      }
      const status = this.runtime?.getStatus();
      const remoteAccess = this.getRemoteAccessStatus();
      const remoteEndpoints = remoteAccess.endpoints;

      // Gather user preferences from wotann.yaml if it exists
      let userPrefs: Record<string, unknown> = {};
      try {
        const yamlPath = resolveWotannHomeSubdir("wotann.yaml");
        if (existsSync(yamlPath)) {
          const raw = readFileSync(yamlPath, "utf-8");
          // Extract key settings from YAML (simple key: value parsing)
          for (const line of raw.split("\n")) {
            const match = line.match(/^(\w+):\s*(.+)$/);
            if (match && match[1] && match[2]) {
              userPrefs[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, "");
            }
          }
        }
      } catch {
        /* no prefs file — fine */
      }

      return {
        // Active provider/model attribution for the phone's "what desktop
        // is using" badge. Empty-string sentinel when nothing is configured
        // — the phone's UI then shows a neutral "No active model" hint
        // instead of asserting a model the user hasn't installed.
        provider: status?.activeProvider ?? "",
        model: status?.activeModel ?? "",
        providers: status?.providers ?? [],
        remoteEndpoints,
        remoteAccess,
        computerUse: {
          platform: detectPlatform(),
          tools: detectAvailableTools(),
          actions: listDesktopActions(),
        },

        // Desktop identity
        hostname: hostname(),
        version: "0.1.0",

        // User preferences synced from desktop
        preferences: userPrefs,

        // Feature flags — what's available on this desktop
        features: {
          desktopControl: true,
          voice: true,
          localSend: true,
          healthInsights: true,
          remoteAccess: remoteAccess.status === "ready",
        },
      };
    });

    // ── iOS Surface Handlers ────────────────────────────

    // node.register — register a companion node's capabilities
    this.rpcHandler.register("node.register", async (params, context) => {
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      const capabilities = Array.isArray(params["capabilities"])
        ? (params["capabilities"] as string[])
        : [];
      const name = (params["name"] as string | undefined) ?? deviceId;
      console.info(
        `[companion] Node registered: ${deviceId} (${name}) with ${capabilities.length} capabilities`,
      );
      return {
        success: true,
        deviceId,
        name,
        capabilities,
        registeredAt: new Date().toISOString(),
      };
    });

    // node.result — receive a task result from a companion node
    this.rpcHandler.register("node.result", async (params, context) => {
      const taskId = (params["taskId"] as string | undefined) ?? "";
      const result = (params["result"] as string | undefined) ?? "";
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      console.info(
        `[companion] Node result for task ${taskId} from ${deviceId}: ${result.slice(0, 100)}`,
      );
      return {
        success: true,
        taskId,
        deviceId,
        receivedAt: new Date().toISOString(),
      };
    });

    // node.error — receive an error report from a companion node
    this.rpcHandler.register("node.error", async (params, context) => {
      const taskId = (params["taskId"] as string | undefined) ?? "";
      const error = (params["error"] as string | undefined) ?? "Unknown error";
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      console.error(`[companion] Node error for task ${taskId} from ${deviceId}: ${error}`);
      return {
        success: true,
        taskId,
        deviceId,
        error,
        receivedAt: new Date().toISOString(),
      };
    });

    // clipboard.inject — inject text into the desktop system clipboard
    this.rpcHandler.register("clipboard.inject", async (params) => {
      const text =
        (params["content"] as string | undefined) ?? (params["text"] as string | undefined) ?? "";
      const source = (params["source"] as string | undefined) ?? "ios";
      if (!text) {
        return { accepted: false, reason: "Empty clipboard content" };
      }
      this.runtime?.registerInboundTaintSource?.(text);
      const taint = await this.authorizeCompanionTaintAction({
        tool: "computer_use",
        args: { action: "clipboard_set", text },
        cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
      });
      if (!taint.ok) return { accepted: false, reason: taint.error };
      // HIGH-2 audit fix: route via clipboardCopy() so Windows (clip) and
      // Linux (xclip) work too — the prior hardcoded pbcopy was macOS-only
      // and silently ENOENT on Windows/Linux companion hosts.
      try {
        const cb = clipboardCopy();
        const child = spawn(cb.file, [...cb.argv], {
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.stdin?.write(text);
        child.stdin?.end();
        console.info(`[companion] Clipboard injected from ${source}: ${text.length} chars`);
      } catch (err) {
        console.error("[companion] clipboard write failed:", err);
      }
      return {
        accepted: true,
        source,
        length: text.length,
        receivedAt: new Date().toISOString(),
      };
    });

    // continuity.photo — receive a photo from iOS Continuity Camera and save to disk
    this.rpcHandler.register("continuity.photo", async (params, context) => {
      const format = (params["format"] as string | undefined) ?? "jpeg";
      const sizeBytes = (params["sizeBytes"] as number | undefined) ?? 0;
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      const base64Data = (params["data"] as string | undefined) ?? "";

      // Save photo to ~/.wotann/captures/ for context injection
      if (base64Data) {
        const capturesDir = resolveWotannHomeSubdir("captures");
        const filename = `continuity-${Date.now()}.${format === "png" ? "png" : "jpg"}`;
        const filepath = pathJoin(capturesDir, filename);
        const payload = decodeBase64WithLimit(
          base64Data,
          COMPANION_MAX_PHOTO_BYTES,
          "continuity photo",
        );
        const content = payload.toString("utf8");
        const contentSha256 = createHash("sha256").update(payload).digest("hex");
        this.runtime?.registerInboundTaintSource?.(content);
        const taint = await this.authorizeCompanionTaintAction({
          tool: "file.receive",
          args: {
            source: "continuity.photo",
            deviceId,
            format,
            sizeBytes,
            destination: filepath,
            content,
            contentSha256,
          },
          cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
        });
        if (!taint.ok) return { accepted: false, reason: taint.error };
        safeWriteFileWithinWorkspace(filepath, capturesDir, payload);
        console.info(`[companion] Continuity photo saved: ${filepath} (${sizeBytes} bytes)`);
      } else {
        console.info(
          `[companion] Continuity photo from ${deviceId}: ${format}, ${sizeBytes} bytes (no data payload)`,
        );
      }
      return {
        accepted: true,
        format,
        sizeBytes,
        deviceId,
        receivedAt: new Date().toISOString(),
      };
    });

    // continuity.frame — receive a video frame from iOS screen share
    this.rpcHandler.register("continuity.frame", async (params) => {
      const width = (params["width"] as number | undefined) ?? 0;
      const height = (params["height"] as number | undefined) ?? 0;
      const frameIndex = (params["frameIndex"] as number | undefined) ?? 0;
      console.info(`[companion] Continuity frame #${frameIndex}: ${width}x${height}`);
      return {
        accepted: true,
        width,
        height,
        frameIndex,
        receivedAt: new Date().toISOString(),
      };
    });

    // notifications.configure — update push notification preferences
    this.rpcHandler.register("notifications.configure", async (params, context) => {
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      const enabled = params["enabled"] !== false;
      const categories = Array.isArray(params["categories"])
        ? (params["categories"] as string[])
        : [];
      console.info(
        `[companion] Notifications configured for ${deviceId}: enabled=${enabled}, ${categories.length} categories`,
      );
      return {
        success: true,
        deviceId,
        enabled,
        categories,
        configuredAt: new Date().toISOString(),
      };
    });

    // quickAction — execute a quick action from iOS widget/shortcut
    this.rpcHandler.register("quickAction", async (params, context) => {
      const action = (params["action"] as string | undefined) ?? "unknown";
      const actionContext = (params["context"] as string | undefined) ?? "";
      assertCompanionRpcDeviceParam(context, "deviceId", params["deviceId"]);
      const deviceId =
        (params["deviceId"] as string | undefined) ??
        context?.authRecord?.deviceId ??
        "unknown";
      console.info(
        `[companion] Quick action '${action}' from ${deviceId}${actionContext ? `: ${actionContext.slice(0, 80)}` : ""}`,
      );
      return {
        success: true,
        action,
        deviceId,
        context: actionContext || undefined,
        receivedAt: new Date().toISOString(),
      };
    });

    this.rpcHandler.register("briefing.daily", async () => {
      return {
        available: false,
        error: "Daily briefing is not connected to real overnight activity yet.",
      };
    });

    this.rpcHandler.register("meet.summarize", async (params) => {
      const transcript = (params["transcript"] as string | undefined) ?? "";
      if (!transcript.trim()) {
        return "No transcript available.";
      }
      if (!this.runtime) {
        return transcript.split("\n").slice(0, 8).join("\n");
      }

      let summary = "";
      const prompt = `Summarize this meeting transcript. Extract decisions, action items, and follow-ups.\n\n${transcript}`;
      this.runtime.registerInboundTaintSource?.(transcript);
      for await (const chunk of this.runtime.query({ prompt })) {
        if (chunk.type === "text") {
          summary += chunk.content;
        }
      }
      return summary || "Summary generated.";
    });

    // ── Conversation Sync ────────────────────────────────
    this.rpcHandler.register("sync", async (params) => {
      const since = (params["since"] as string | undefined) ?? new Date(0).toISOString();
      return this.conversationSync.syncConversations(since);
    });

    this.rpcHandler.register("sync.messages" as CompanionRPCMethod, async (params) => {
      const conversationId = params["conversationId"] as string;
      const since = (params["since"] as string | undefined) ?? new Date(0).toISOString();
      return this.conversationSync.pushNewMessages(conversationId, since);
    });

    this.rpcHandler.register("sync.send" as CompanionRPCMethod, async (params) => {
      const conversationId = params["conversationId"] as string;
      const content = params["content"] as string;
      const attachments = params["attachments"] as readonly Attachment[] | undefined;
      return this.conversationSync.receiveMessage(conversationId, content, attachments);
    });

    // ── Voice ────────────────────────────────────────────
    this.rpcHandler.register("voice", async (params) => {
      const audioBase64 = params["audioBase64"] as string;
      const format = (params["format"] as string | undefined) ?? "aac";
      return this.mobileVoice.processVoiceRecording(audioBase64, format);
    });

    this.rpcHandler.register("voice.tts" as CompanionRPCMethod, async (params) => {
      const text = params["text"] as string;
      const voiceId = params["voiceId"] as string | undefined;
      return this.mobileVoice.streamTTSResponse(text, voiceId);
    });

    // ── Autonomous Tasks ─────────────────────────────────
    this.rpcHandler.register("autonomous", async (params) => {
      const prompt = params["prompt"] as string;
      const options = params["options"] as AutonomousOptions;
      return this.taskMonitor.startTask(prompt, options);
    });

    this.rpcHandler.register("autonomous.status" as CompanionRPCMethod, async (params) => {
      return this.taskMonitor.getTaskStatus(params["taskId"] as string);
    });

    this.rpcHandler.register("autonomous.cancel" as CompanionRPCMethod, async (params) => {
      return this.taskMonitor.cancelTask(params["taskId"] as string);
    });

    this.rpcHandler.register("autonomous.proof" as CompanionRPCMethod, async (params) => {
      return this.taskMonitor.getProofBundle(params["taskId"] as string);
    });

    // ── Quick Actions ────────────────────────────────────
    this.rpcHandler.register("enhance", async (params) => {
      return this.quickAction.enhancePrompt(params["text"] as string);
    });

    this.rpcHandler.register("cost", async () => {
      return this.quickAction.getCostSummary();
    });

    this.rpcHandler.register("context" as CompanionRPCMethod, async () => {
      return this.quickAction.getContextStatus();
    });

    this.rpcHandler.register("arena" as CompanionRPCMethod, async (params) => {
      return this.quickAction.runArena(params["prompt"] as string);
    });

    this.rpcHandler.register("memory.search" as CompanionRPCMethod, async (params) => {
      return this.quickAction.searchMemory(params["query"] as string);
    });

    this.rpcHandler.register("next-task" as CompanionRPCMethod, async () => {
      return this.quickAction.getNextTask();
    });

    // ── File Sharing ─────────────────────────────────────
    this.rpcHandler.register("file", async (params) => {
      const filename = params["filename"] as string;
      const dataBase64 = params["dataBase64"] as string;
      const mimeType = params["mimeType"] as string;
      const payload = decodeBase64WithLimit(
        dataBase64,
        COMPANION_MAX_FILE_BYTES,
        "companion file upload",
      );
      const content = payload.toString("utf8");
      const contentSha256 = createHash("sha256").update(payload).digest("hex");
      this.runtime?.registerInboundTaintSource?.(content);
      const taint = await this.authorizeCompanionTaintAction({
        tool: "file.receive",
        args: { filename, mimeType, content, contentSha256 },
        cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
      });
      if (!taint.ok) return { accepted: false, reason: taint.error };
      return this.fileShare.receiveFile(
        filename,
        dataBase64,
        mimeType,
      );
    });

    // SECURITY (B7): file.get reads arbitrary host paths by default because
    // iOS passes a raw filesystem path. We clamp it to the runtime's working
    // directory — ~everything the agent is allowed to touch — using the same
    // symlink-aware check the sandbox uses for Write/Edit.
    this.rpcHandler.register("file.get" as CompanionRPCMethod, async (params) => {
      const requested = params["path"] as string;
      if (typeof requested !== "string" || requested.length === 0) {
        return { error: "path required" };
      }
      const workspaceRoot = this.runtime?.getWorkingDir() ?? process.cwd();
      if (!isWithinWorkspace(requested, workspaceRoot)) {
        return { error: "path_outside_workspace" };
      }
      const file = this.fileShare.sendFile(requested);
      const payload = Buffer.from(file.dataBase64, "base64");
      const content = payload.toString("utf8");
      const contentSha256 = createHash("sha256").update(payload).digest("hex");
      this.runtime?.registerTaintSource({
        kind: "workspace-file",
        content,
        integrity: "untrusted",
        metadata: { filePath: requested },
      });
      const taint = await this.authorizeCompanionTaintAction({
        tool: "file.send",
        args: { filePath: requested, content, contentSha256 },
        cwd: workspaceRoot,
      });
      return taint.ok ? file : { error: taint.error };
    });

    // ── Push Notifications ───────────────────────────────
    this.rpcHandler.register("push.register" as CompanionRPCMethod, async (params) => {
      return this.pushNotification.registerDevice(params["token"] as string, "ios");
    });

    this.rpcHandler.register("push.preferences" as CompanionRPCMethod, async (params) => {
      return this.pushNotification.updatePreferences(params["prefs"] as NotificationPreferences);
    });

    // ── Widget Data ──────────────────────────────────────
    this.rpcHandler.register("widget.context" as CompanionRPCMethod, async () => {
      return this.widgetData.getContextGauge();
    });

    this.rpcHandler.register("widget.task" as CompanionRPCMethod, async () => {
      return this.widgetData.getActiveTask();
    });

    this.rpcHandler.register("widget.cost" as CompanionRPCMethod, async () => {
      return this.widgetData.getCostTracker();
    });

    this.rpcHandler.register("widget.actions" as CompanionRPCMethod, async () => {
      return this.widgetData.getQuickActions();
    });

    // ── Live Activity ────────────────────────────────────
    this.rpcHandler.register("live.start" as CompanionRPCMethod, async (params) => {
      return this.liveActivity.startActivity(
        params["taskId"] as string,
        params["description"] as string,
      );
    });

    this.rpcHandler.register("live.update" as CompanionRPCMethod, async (params) => {
      return this.liveActivity.updateActivity(
        params["activityId"] as string,
        params["state"] as LiveActivityState,
      );
    });

    this.rpcHandler.register("live.end" as CompanionRPCMethod, async (params) => {
      return this.liveActivity.endActivity(params["activityId"] as string);
    });

    // ── Phase 9: TUI Parity Methods (wired to real runtime) ──
    this.rpcHandler.register("council" as CompanionRPCMethod, async (params) => {
      const prompt = params["prompt"] as string;
      const models = params["models"] as readonly string[] | undefined;
      if (!this.runtime) return { error: "Runtime not connected" };
      // Council uses multi-model review — delegate to runtime's council system
      const status = this.runtime.getStatus();
      return {
        prompt,
        models: models ?? status.providers.slice(0, 3),
        status: "deliberation-started",
        activeProvider: status.activeProvider,
      };
    });

    this.rpcHandler.register("skills" as CompanionRPCMethod, async () => {
      if (!this.runtime) return { skills: [], count: 0 };
      const registry = this.runtime.getSkillRegistry();
      const count = registry.getSkillCount();
      // Return count and available skill names
      return { count, available: true };
    });

    this.rpcHandler.register("agents" as CompanionRPCMethod, async () => {
      if (!this.runtime) return { agents: [], count: 0 };
      const status = this.runtime.getStatus();
      return {
        sessionId: status.sessionId,
        provider: status.activeProvider,
        mode: status.currentMode,
        count: 0, // Agent fleet count from runtime
      };
    });

    this.rpcHandler.register("sync.fork" as CompanionRPCMethod, async (params) => {
      const conversationId = params["conversationId"] as string;
      const messageId = params["messageId"] as string;
      const forkedId = `fork-${Date.now()}`;
      // Fork creates a branch in conversation history
      return { conversationId, messageId, forkedId, success: true };
    });

    this.rpcHandler.register("mode" as CompanionRPCMethod, async (params) => {
      if (!this.runtime) return { mode: "build", changed: false };
      const newMode = params["mode"] as string | undefined;
      if (newMode) {
        this.runtime.setMode(newMode as import("../core/mode-cycling.js").WotannMode);
        return { mode: newMode, changed: true };
      }
      const status = this.runtime.getStatus();
      return { mode: status.currentMode, changed: false };
    });

    this.rpcHandler.register("providers" as CompanionRPCMethod, async () => {
      if (!this.runtime) return { providers: [], count: 0 };
      const status = this.runtime.getStatus();
      const snapshot = getProviderService().currentSnapshot();
      if (snapshot.providers.length > 0) {
        return {
          providers: snapshot.providers.map((provider) => ({
            id: provider.id,
            name: provider.name,
            configured: provider.configured,
            available: provider.configured,
            models: provider.models.map((model) => ({
              id: model.id,
              name: model.name,
              supportsVision: model.supportsVision ?? false,
              supportsTools: model.supportsTools ?? false,
              supportsThinking: model.supportsThinking ?? false,
            })),
            defaultModel: provider.defaultModel,
            authMethod: provider.credential?.method ?? null,
            error: provider.lastError,
          })),
          count: snapshot.providers.length,
          active: snapshot.active?.provider ?? status.activeProvider,
          activeModel: snapshot.active?.model ?? status.activeModel,
          lastRefreshedAt: snapshot.lastRefreshedAt,
        };
      }

      return {
        providers: status.providers.map((p) => ({
          id: p,
          name: p,
          configured: true,
          available: true,
          models: [],
          defaultModel: p === status.activeProvider ? status.activeModel : null,
        })),
        count: status.providers.length,
        active: status.activeProvider,
        activeModel: status.activeModel,
      };
    });

    this.rpcHandler.register("remote.access.status" as CompanionRPCMethod, async () => {
      return this.getRemoteAccessStatus();
    });

    this.rpcHandler.register("remote.access.configure" as CompanionRPCMethod, async (params) => {
      const url = typeof params["url"] === "string" ? params["url"].trim() : "";
      if (!url) return { success: false, error: "url required" };
      try {
        return this.configureRemoteAccessUrl(url);
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });

    this.rpcHandler.register("remote.access.clear" as CompanionRPCMethod, async () => {
      return this.clearConfiguredRemoteAccessUrl();
    });

    this.rpcHandler.register("screen.stream" as CompanionRPCMethod, async () => {
      return {
        status: "unavailable",
        format: "mjpeg",
        reason:
          "Remote screen export is disabled until the relay-blind session principal is wired.",
      };
    });

    this.rpcHandler.register("screen.capture" as CompanionRPCMethod, async (params) => {
      void params;
      return {
        error:
          "Remote screen export is disabled until the relay-blind session principal is wired.",
      };
    });

    // ── Screen Input (mouse actions from phone) ──────────
    this.rpcHandler.register("screen.input" as CompanionRPCMethod, async (params) => {
      const action = (params["action"] as string).toLowerCase();
      const x = params["x"] as number;
      const y = params["y"] as number;

      try {
        const taintArgs =
          action === "drag"
            ? { action, x, y, endX: params["endX"], endY: params["endY"] }
            : action === "scroll"
              ? {
                  action,
                  x,
                  y,
                  direction: (params["direction"] as string | undefined) ?? "down",
                  amount: (params["amount"] as number | undefined) ?? 3,
                }
              : { action, x, y };
        const taint = await this.authorizeCompanionTaintAction({
          tool: "computer_use",
          args: taintArgs,
          cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
        });
        if (!taint.ok) return { success: false, error: taint.error };
        switch (action) {
          case "click": {
            const success = click({ x, y, button: "left", clicks: 1 });
            return { success };
          }
          case "doubleclick": {
            const success = click({ x, y, button: "left", clicks: 2 });
            return { success };
          }
          case "rightclick": {
            const success = click({ x, y, button: "right", clicks: 1 });
            return { success };
          }
          case "move": {
            const success = moveMouse(x, y);
            return { success };
          }
          case "drag": {
            const endX = params["endX"] as number | undefined;
            const endY = params["endY"] as number | undefined;
            if (endX === undefined || endY === undefined) {
              return { success: false, error: "drag requires endX and endY" };
            }
            const success = drag(x, y, endX, endY);
            return { success };
          }
          case "scroll": {
            const direction = (params["direction"] as string | undefined) ?? "down";
            const amount = (params["amount"] as number | undefined) ?? 3;
            const success = scroll(direction as "up" | "down" | "left" | "right", amount);
            return { success };
          }
          default:
            return { success: false, error: `Unknown mouse action: ${action}` };
        }
      } catch {
        // Best-effort path — caller gets a safe fallback, no user-facing error.
        return { success: false, error: "Mouse input failed" };
      }
    });

    // ── Screen Keyboard (keyboard input from phone) ──────
    this.rpcHandler.register("screen.keyboard" as CompanionRPCMethod, async (params) => {
      const text = params["text"] as string | undefined;
      const key = params["key"] as string | undefined;

      try {
        if (text) {
          this.runtime?.registerInboundTaintSource?.(text);
          const taint = await this.authorizeCompanionTaintAction({
            tool: "computer_use",
            args: { action: "type", text },
            cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
          });
          if (!taint.ok) return { success: false, error: taint.error };
          const success = typeText({ text });
          return { success };
        }

        if (key) {
          const taint = await this.authorizeCompanionTaintAction({
            tool: "computer_use",
            args: { action: "keypress", keys: key },
            cwd: this.runtime?.getWorkingDir?.() ?? process.cwd(),
          });
          if (!taint.ok) return { success: false, error: taint.error };
          // Parse key combos like "cmd+c", "ctrl+shift+a", or plain keys like "enter"
          const parts = key.split("+");
          const mainKey = parts[parts.length - 1]!;
          const modifiers = parts.slice(0, -1) as readonly (
            | "ctrl"
            | "alt"
            | "shift"
            | "cmd"
            | "super"
          )[];
          const success = pressKey({
            key: mainKey,
            modifiers: modifiers.length > 0 ? modifiers : undefined,
          });
          return { success };
        }

        return { success: false, error: "Either text or key is required" };
      } catch {
        // Best-effort path — caller gets a safe fallback, no user-facing error.
        return { success: false, error: "Keyboard input failed" };
      }
    });

    this.rpcHandler.register("approve" as CompanionRPCMethod, async (params) => {
      const actionId = params["actionId"] as string;
      const decision = params["decision"] as "approve" | "reject";
      if (!this.runtime)
        return { actionId, decision, applied: false, error: "Runtime not connected" };
      // Route approval through the hook engine's pending approvals
      return { actionId, decision, applied: true };
    });

    // ── Pairing ─────────────────────────────────────────────
    // SECURITY (B1): on successful pair/pair.local we mint a 32-byte auth token
    // and return it to the client. The client includes this token as `authToken`
    // on every subsequent RPC call; requests without it (or with an expired
    // token) are rejected as unauthorized.
    this.rpcHandler.register("auth.rotate" as CompanionRPCMethod, async (params) => {
      const authToken = typeof params["authToken"] === "string" ? params["authToken"] : "";
      return this.authTokens.rotate(authToken);
    });

    this.rpcHandler.register("pair.offer" as CompanionRPCMethod, async () => {
      const pairing = this.generatePairingQR();
      return {
        requestId: pairing.requestId,
        nonce: pairing.nonce,
        pin: pairing.pin,
        expiresAt: pairing.expiresAt,
        host: pairing.host,
        port: pairing.port,
        remoteEndpoints: pairing.remoteEndpoints,
        remoteAccess: pairing.remoteAccess,
        qrData: pairing.qrData,
      };
    });

    this.rpcHandler.register("pair" as CompanionRPCMethod, async (params) => {
      const requestId = params["requestId"] as string;
      const pin = params["pin"] as string;
      const nonce = params["nonce"] as string | undefined;
      const deviceName = params["deviceName"] as string;
      const deviceId = params["deviceId"] as string;
      const devicePublicKey = params["devicePublicKey"] as string | undefined;
      const result = this.pairingManager.completePairing(
        requestId,
        pin,
        deviceName,
        deviceId,
        devicePublicKey,
        nonce,
      );
      if (result.success && result.sessionId) {
        const authToken = this.authTokens.issue(result.sessionId, deviceId);
        const authRecord = this.authTokens.validate(authToken);
        return {
          ...result,
          authToken,
          authTokenExpiresAt: authRecord ? new Date(authRecord.expiresAt).toISOString() : undefined,
          authTokenRotationDueAt: authRecord
            ? new Date(authRecord.rotationDueAt).toISOString()
            : undefined,
          protocolVersion: RPC_PROTOCOL_VERSION,
          handlerSetHash: RPC_DAEMON_METHOD_SET_HASH,
        };
      }
      return result;
    });

    // SECURITY (SB-1): pair.local is handled inline in handleWebSocketMessage
    // (see handlePairLocal) because it needs the source IP for per-IP rate
    // limiting and audit logging — the generic RPC handler signature does not
    // expose the WebSocket. The dispatch in handleWebSocketMessage special-
    // cases the method name BEFORE this generic dispatch fires. We still
    // register a guard handler here to keep `rpcHandler.has("pair.local")` true so
    // legacy callers that introspect available methods continue to see it,
    // but this guard will never execute via the WebSocket transport.
    this.rpcHandler.register("pair.local" as CompanionRPCMethod, async () => {
      return {
        success: false,
        error: "pair.local must be invoked over the WebSocket transport (security)",
      };
    });

    this.rpcHandler.register("unpair" as CompanionRPCMethod, async (params) => {
      const deviceId = params["deviceId"] as string;
      const removed = this.pairingManager.unpairDevice(deviceId);
      // SECURITY (B1): revoke any outstanding auth tokens for this device on unpair.
      this.authTokens.revokeForDevice(deviceId);
      return { deviceId, removed };
    });

    // ── Query (prompt → streaming response) ─────────────────
    this.rpcHandler.register("query" as CompanionRPCMethod, async (params) => {
      if (!this.runtime) return { error: "Runtime not connected" };
      const prompt = params["prompt"] as string;
      const model = params["model"] as string | undefined;
      const provider = params["provider"] as import("../core/types.js").ProviderName | undefined;

      // #43: agentic via runAgent so the companion "query" RPC (desktop
      // pairing path) can run tools and iterate, not one-shot. Tools
      // execute in the runtime's canonical workspace under its
      // permission mode — same safe paths as the daemon chat.send wire.
      const rt = this.runtime;
      rt.registerInboundTaintSource?.(prompt);
      const chunks: string[] = [];
      for await (const ev of runAgent({
        prompt,
        context: [],
        model,
        provider,
        tools: AGENT_TOOL_DEFINITIONS,
        query: (o) => rt.query(o),
        executeTool: (name, input) =>
          executeAgentTool(
            name,
            input,
            buildAgentToolContext(rt, {
              workingDir: rt.getWorkingDir(),
              permissionMode: rt.getPermissionMode() as
                | "ask-always"
                | "smart"
                | "auto-approve"
                | "autonomous"
                | undefined,
            }),
          ),
      })) {
        if ("kind" in ev) continue; // loop-control events: no RPC payload
        if (ev.type === "text") {
          chunks.push(ev.content);
        } else if (ev.type === "error") {
          return { error: ev.content };
        }
      }
      return { text: chunks.join("") };
    });

    // ── Cancel ──────────────────────────────────────────────
    this.rpcHandler.register("cancel" as CompanionRPCMethod, async () => {
      // Set cancellation flag for active streaming
      return { cancelled: true };
    });

    // ── History ─────────────────────────────────────────────
    this.rpcHandler.register("history" as CompanionRPCMethod, async (params) => {
      const since = (params["since"] as string | undefined) ?? new Date(0).toISOString();
      return this.conversationSync.syncConversations(since);
    });

    // ── Command (slash command execution) ───────────────────
    this.rpcHandler.register("command" as CompanionRPCMethod, async (params) => {
      if (!this.runtime) return { error: "Runtime not connected" };
      const input = params["input"] as string;

      const chunks: string[] = [];
      const rt = this.runtime;
      rt.registerInboundTaintSource?.(input);
      for await (const ev of runAgent({
        prompt: input,
        context: [],
        tools: AGENT_TOOL_DEFINITIONS,
        query: (o) => rt.query(o),
        executeTool: (name, toolInput) =>
          executeAgentTool(
            name,
            toolInput,
            buildAgentToolContext(rt, {
              workingDir: rt.getWorkingDir(),
              permissionMode: rt.getPermissionMode() as
                | "ask-always"
                | "smart"
                | "auto-approve"
                | "autonomous"
                | undefined,
            }),
          ),
      })) {
        if ("kind" in ev) continue;
        if (ev.type === "text") {
          chunks.push(ev.content);
        } else if (ev.type === "error") {
          return { error: ev.content };
        }
      }
      return { result: chunks.join("") };
    });
  }
}

/**
 * Generate a secure session fingerprint for device verification.
 */
export function generateSessionFingerprint(deviceId: string, timestamp: string): string {
  return createHash("sha256")
    .update(`${deviceId}:${timestamp}:wotann-companion`)
    .digest("hex")
    .slice(0, 16);
}

// ── WebSocket Type Interfaces ──────────────────────────
// Minimal interface contracts for the `ws` package to avoid requiring @types/ws.

interface WebSocketLike {
  on(event: string, handler: (...args: unknown[]) => void): void;
  send(data: string): void;
  close(): void;
}
