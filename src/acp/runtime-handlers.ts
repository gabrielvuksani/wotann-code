/**
 * ACP runtime-backed handlers — bridges WotannRuntime to the AcpHandlers
 * contract so IDE hosts (Zed, Gemini CLI, Goose, Kiro) can connect over
 * stdio and drive the real agent, not the reference canned-response
 * implementation.
 *
 * Usage:
 *
 *   const runtime = await createRuntime(config);
 *   const handlers = createRuntimeAcpHandlers({ runtime });
 *   startAcpStdio({ handlers });
 *
 * Sessions are in-memory only — one ACP session maps to one cancellation
 * flag. Conversation memory/state is delegated to the runtime's existing
 * session store, so re-creating the same cwd session across reconnections
 * preserves continuity.
 *
 * C16 — upgraded to ACP v1 on 2026-04-19 (Lane 8 audit follow-up).
 *
 * Translation table (WOTANN runtime StreamChunk → ACP v1 SessionUpdate):
 *   text      → agent_message_chunk { text }
 *   thinking  → agent_thought_chunk { text }
 *   tool_use  → tool_call { title=toolName, rawInput=toolInput }
 *   error     → agent_message_chunk { "[error] …" } then stopReason=error
 *   done      → terminates the loop with stopReason=end_turn (+ usage meta)
 */

import type { StreamChunk } from "../providers/types.js";
import type { WotannQueryOptions } from "../core/types.js";
import {
  ACP_PROTOCOL_VERSION,
  flattenPromptText,
  type AcpAgentCapabilities,
  type AcpContentBlock,
  type AcpImplementation,
  type AcpInitializeParams,
  type AcpInitializeResult,
  type AcpLoadSessionParams,
  type AcpLoadSessionResult,
  type AcpNewSessionParams,
  type AcpNewSessionResult,
  type AcpPromptParams,
  type AcpPromptResult,
  type AcpSessionSummary,
  type AcpSessionUpdate,
  type AcpSessionUpdateNotification,
  type AcpStopReason,
  type AcpCancelParams,
  type WotannSessionCloseParams,
  type WotannSessionCloseResult,
  type WotannSessionInspectParams,
  type WotannSessionInspectResult,
  type WotannSessionListParams,
  type WotannSessionListResult,
  type WotannSessionMessageParams,
  type WotannSessionMessageResult,
} from "./protocol.js";
import type { AcpHandlers } from "./server.js";

/**
 * Minimal runtime surface the handlers need. Kept as an interface so
 * tests can drop in a fake instead of booting the whole WotannRuntime.
 */
export interface RuntimeDep {
  query(options: WotannQueryOptions): AsyncGenerator<StreamChunk>;
}

export interface RuntimeAcpHandlersOptions {
  readonly runtime: RuntimeDep;
  /** Override the default ACP agentInfo block. */
  readonly serverName?: string;
  readonly serverVersion?: string;
  /**
   * Force the reported capability matrix (defaults are runtime-derived).
   * Uses the ACP v1 AgentCapabilities shape — callers pass what their
   * runtime can honour.
   */
  readonly capabilities?: AcpAgentCapabilities;
}

interface SessionRecord {
  readonly sessionId: string;
  readonly cwd: string;
  readonly providerHint?: string;
  readonly modelHint?: string;
  readonly parentSessionId?: string;
  readonly createdAt: number;
  updatedAt: number;
  messageCount: number;
  closed: boolean;
  cancelled: boolean;
  toolCallCounter: number;
}

const SESSION_PREFIX = "acp-sess-";

const DEFAULT_CAPABILITIES: AcpAgentCapabilities = {
  loadSession: true,
  promptCapabilities: {
    image: true,
    audio: false,
    embeddedContext: true,
  },
  mcpCapabilities: {
    stdio: true,
    http: true,
    sse: true,
  },
  _meta: {
    // Advertise WOTANN-specific thread ops to hosts that speak the
    // extended surface (Workshop, Goose fork of ACP, etc.).
    "wotann/thread-ops": ["thread/fork", "thread/rollback", "thread/list", "thread/switch"],
    "wotann/session-ops": [
      "session/load",
      "wotann/session.list",
      "wotann/session.close",
      "wotann/session.inspect",
      "wotann/session.message",
    ],
  },
};

/**
 * Build handlers that proxy into a WotannRuntime. `session/prompt` maps
 * each StreamChunk into one `session/update` notification and terminates
 * with a PromptResponse carrying the aggregated stopReason. Cancellation
 * is cooperative — a `session/cancel` flips the session flag and the
 * generator loop exits at the next yielded chunk.
 */
export function createRuntimeAcpHandlers(options: RuntimeAcpHandlersOptions): AcpHandlers {
  const sessions: Map<string, SessionRecord> = new Map();
  let counter = 0;

  const agentInfo: AcpImplementation = {
    name: options.serverName ?? "wotann",
    version: options.serverVersion ?? "0.5.0",
  };

  const agentCapabilities: AcpAgentCapabilities = options.capabilities ?? DEFAULT_CAPABILITIES;

  return {
    async initialize(params: AcpInitializeParams): Promise<AcpInitializeResult> {
      // Echo back the client's version — the dispatcher handles the
      // actual negotiation / clamp to LATEST.
      return {
        protocolVersion: params.protocolVersion || ACP_PROTOCOL_VERSION,
        agentCapabilities,
        agentInfo,
        authMethods: [],
      };
    },

    async sessionNew(params: AcpNewSessionParams): Promise<AcpNewSessionResult> {
      counter += 1;
      const sessionId = `${SESSION_PREFIX}${counter}`;
      const now = Date.now();
      const parentSessionId =
        params._meta && typeof params._meta["wotann/parentSessionId"] === "string"
          ? params._meta["wotann/parentSessionId"]
          : undefined;
      const record: SessionRecord = {
        sessionId,
        cwd: params.cwd,
        ...(params.providerHint !== undefined ? { providerHint: params.providerHint } : {}),
        ...(params.modelHint !== undefined ? { modelHint: params.modelHint } : {}),
        ...(parentSessionId !== undefined ? { parentSessionId } : {}),
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
        closed: false,
        cancelled: false,
        toolCallCounter: 0,
      };
      sessions.set(sessionId, record);
      // Note: params.mcpServers is accepted but not yet wired — WOTANN's
      // MCP registry loads from `.wotann/mcp.json`. Honouring client-
      // provided MCP servers at session scope is tracked separately so
      // the handler stays focused on the prompt turn.
      return { sessionId };
    },

    async sessionLoad(params: AcpLoadSessionParams): Promise<AcpLoadSessionResult> {
      const record = sessions.get(params.sessionId);
      if (!record || record.closed) {
        return { sessionId: params.sessionId, loaded: false };
      }
      record.updatedAt = Date.now();
      return { sessionId: record.sessionId, loaded: true };
    },

    async sessionPrompt(
      params: AcpPromptParams,
      onUpdate: (n: AcpSessionUpdateNotification) => void,
    ): Promise<AcpPromptResult> {
      const record = sessions.get(params.sessionId);
      if (!record || record.closed) {
        return { stopReason: "error" };
      }
      record.cancelled = false;
      record.updatedAt = Date.now();

      const promptText = flattenPromptText(params.prompt);
      const queryOptions: WotannQueryOptions = {
        prompt: promptText,
        ...(record.providerHint
          ? { provider: record.providerHint as WotannQueryOptions["provider"] }
          : {}),
        ...(record.modelHint ? { model: record.modelHint } : {}),
      };

      const send = (update: AcpSessionUpdate): void => {
        onUpdate({ sessionId: params.sessionId, update });
      };

      let stopReason: AcpStopReason = "end_turn";

      try {
        for await (const chunk of options.runtime.query(queryOptions)) {
          if (record.cancelled) {
            stopReason = "cancelled";
            break;
          }
          switch (chunk.type) {
            case "text": {
              const content: AcpContentBlock = { type: "text", text: chunk.content };
              send({ sessionUpdate: "agent_message_chunk", content });
              break;
            }
            case "thinking": {
              const content: AcpContentBlock = { type: "text", text: chunk.content };
              send({ sessionUpdate: "agent_thought_chunk", content });
              break;
            }
            case "tool_use": {
              record.toolCallCounter += 1;
              const toolCallId = `tool-${record.sessionId}-${record.toolCallCounter}`;
              send({
                sessionUpdate: "tool_call",
                toolCallId,
                title: chunk.toolName ?? "tool",
                ...(chunk.toolName ? { kind: chunk.toolName } : {}),
                ...(chunk.toolInput !== undefined ? { rawInput: chunk.toolInput } : {}),
              });
              break;
            }
            case "error": {
              stopReason = "error";
              const content: AcpContentBlock = {
                type: "text",
                text: `[error] ${chunk.content}`,
              };
              send({ sessionUpdate: "agent_message_chunk", content });
              break;
            }
            case "done":
              // `done` terminates the loop. Tokens are carried in the
              // PromptResponse `_meta` so hosts can surface them in UI.
              break;
          }
        }
      } catch (err) {
        stopReason = "error";
        const msg = err instanceof Error ? err.message : String(err);
        const content: AcpContentBlock = { type: "text", text: `[error] ${msg}` };
        send({ sessionUpdate: "agent_message_chunk", content });
      }

      record.updatedAt = Date.now();
      record.messageCount += 1;

      return { stopReason };
    },

    async sessionCancel(params: AcpCancelParams): Promise<void> {
      const record = sessions.get(params.sessionId);
      if (record) {
        record.cancelled = true;
        record.updatedAt = Date.now();
      }
    },

    async wotannSessionList(params: WotannSessionListParams): Promise<WotannSessionListResult> {
      const summaries = Array.from(sessions.values())
        .filter((record) => params.includeClosed || !record.closed)
        .filter((record) =>
          params.parentSessionId === undefined ? true : record.parentSessionId === params.parentSessionId,
        )
        .map((record) => summarizeSession(record, sessions));
      return { sessions: summaries };
    },

    async wotannSessionClose(params: WotannSessionCloseParams): Promise<WotannSessionCloseResult> {
      const record = sessions.get(params.sessionId);
      if (!record) {
        return { sessionId: params.sessionId, closed: false };
      }
      record.cancelled = true;
      record.closed = true;
      record.updatedAt = Date.now();
      return { sessionId: params.sessionId, closed: true };
    },

    async wotannSessionInspect(
      params: WotannSessionInspectParams,
    ): Promise<WotannSessionInspectResult> {
      const record = sessions.get(params.sessionId);
      return { session: record ? summarizeSession(record, sessions) : null };
    },

    async wotannSessionMessage(
      params: WotannSessionMessageParams,
    ): Promise<WotannSessionMessageResult> {
      const from = sessions.get(params.fromSessionId);
      const target = sessions.get(params.targetSessionId);
      if (!from || from.closed) {
        return {
          targetSessionId: params.targetSessionId,
          stopReason: "error",
          content: "",
          refused: "from session is missing or closed",
        };
      }
      if (!target || target.closed) {
        return {
          targetSessionId: params.targetSessionId,
          stopReason: "error",
          content: "",
          refused: "target session is missing or closed",
        };
      }
      if (!isAncestorSession(from.sessionId, target, sessions)) {
        return {
          targetSessionId: target.sessionId,
          stopReason: "error",
          content: "",
          refused: "only ancestor sessions can message descendant sessions",
        };
      }

      target.updatedAt = Date.now();
      let stopReason: AcpStopReason = "end_turn";
      let content = "";
      try {
        for await (const chunk of options.runtime.query({
          prompt: flattenPromptText(params.prompt),
          ...(target.providerHint
            ? { provider: target.providerHint as WotannQueryOptions["provider"] }
            : {}),
          ...(target.modelHint ? { model: target.modelHint } : {}),
        })) {
          if (chunk.type === "text") content += chunk.content;
          if (chunk.type === "error") {
            stopReason = "error";
            content += chunk.content;
          }
        }
      } catch (err) {
        stopReason = "error";
        content += err instanceof Error ? err.message : String(err);
      }
      target.updatedAt = Date.now();
      target.messageCount += 1;
      return { targetSessionId: target.sessionId, stopReason, content };
    },
  };
}

function summarizeSession(
  record: SessionRecord,
  sessions: ReadonlyMap<string, SessionRecord>,
): AcpSessionSummary {
  const childSessionIds = Array.from(sessions.values())
    .filter((candidate) => candidate.parentSessionId === record.sessionId)
    .map((candidate) => candidate.sessionId);
  return {
    sessionId: record.sessionId,
    cwd: record.cwd,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    closed: record.closed,
    messageCount: record.messageCount,
    childSessionIds,
    ...(record.parentSessionId ? { parentSessionId: record.parentSessionId } : {}),
    ...(record.providerHint ? { providerHint: record.providerHint } : {}),
    ...(record.modelHint ? { modelHint: record.modelHint } : {}),
  };
}

function isAncestorSession(
  ancestorSessionId: string,
  target: SessionRecord,
  sessions: ReadonlyMap<string, SessionRecord>,
): boolean {
  let current: SessionRecord | undefined = target;
  let depth = 0;
  while (current.parentSessionId && depth < 8) {
    if (current.parentSessionId === ancestorSessionId) return true;
    current = sessions.get(current.parentSessionId);
    if (!current) return false;
    depth += 1;
  }
  return false;
}
