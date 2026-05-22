import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createCliRenderer, type CliRenderer, type ScreenMode } from "@opentui/core";
import { createRoot, useKeyboard, type Root } from "@opentui/react";
import type { AgentMessage, ProviderName, ProviderStatus } from "../core/types.js";
import type { WotannRuntime } from "../core/runtime.js";
import { runAgent } from "../core/runtime-agent-loop.js";
import { buildAgentToolContext } from "../core/agent-tool-context.js";
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from "../tools/agent-tools.js";

type AgentPermissionMode = "ask-always" | "smart" | "auto-approve" | "autonomous";

export interface OpenTuiChatOptions {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialProvider?: ProviderName;
  readonly initialModel?: string;
  readonly runtime: WotannRuntime;
  readonly fullscreen?: boolean;
}

export interface OpenTuiChatHandle {
  readonly renderer: CliRenderer;
  readonly root: Root;
  readonly waitUntilExit: Promise<void>;
  stop(): Promise<void>;
}

interface ChatMessage extends AgentMessage {
  readonly id: string;
  readonly toolName?: string;
  readonly model?: string;
  readonly provider?: ProviderName;
}

interface OpenTuiChatAppProps extends OpenTuiChatOptions {
  readonly onExit: () => void;
}

export async function mountOpenTuiChat(options: OpenTuiChatOptions): Promise<OpenTuiChatHandle> {
  const screenMode: ScreenMode = options.fullscreen === false ? "main-screen" : "alternate-screen";
  const renderer = await createCliRenderer({
    screenMode,
    exitOnCtrlC: false,
    useMouse: true,
    enableMouseMovement: true,
    targetFps: 30,
    maxFps: 60,
    clearOnShutdown: options.fullscreen !== false,
    useKittyKeyboard: {
      disambiguate: true,
      alternateKeys: true,
      events: false,
      allKeysAsEscapes: false,
      reportText: true,
    },
  });
  const root = createRoot(renderer);

  let done = false;
  let resolveExit: (() => void) | undefined;
  const waitUntilExit = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const stop = async (): Promise<void> => {
    if (done) return;
    done = true;
    root.unmount();
    renderer.destroy();
    resolveExit?.();
  };

  root.render(React.createElement(OpenTuiChatApp, { ...options, onExit: () => void stop() }));

  return { renderer, root, waitUntilExit, stop };
}

function OpenTuiChatApp(props: OpenTuiChatAppProps): React.ReactElement {
  const providerSummary = useMemo(() => summarizeProviders(props.providers), [props.providers]);
  const [draft, setDraft] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [messages, setMessages] = useState<readonly ChatMessage[]>(() => [
    {
      id: "system-welcome",
      role: "system",
      content:
        `WOTANN ${props.version} native OpenTUI renderer ready. ` +
        "Type a prompt, /help, /clear, or /quit.",
    },
  ]);
  const messagesRef = useRef(messages);
  const queueRef = useRef<readonly string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const submitPromptRef = useRef<(prompt: string) => Promise<void>>(async () => {});

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const appendMessage = useCallback((message: ChatMessage) => {
    setMessages((prev) => [...prev, message]);
  }, []);

  const appendAssistantDelta = useCallback(
    (id: string, content: string, model?: string, provider?: ProviderName) => {
      setMessages((prev) => {
        const existing = prev.find((message) => message.id === id);
        if (!existing) {
          return [...prev, { id, role: "assistant", content, model, provider }];
        }
        return prev.map((message) =>
          message.id === id
            ? {
                ...message,
                content: `${message.content}${content}`,
                ...(model ? { model } : {}),
                ...(provider ? { provider } : {}),
              }
            : message,
        );
      });
    },
    [],
  );

  const runQueued = useCallback(() => {
    const [next, ...rest] = queueRef.current;
    queueRef.current = rest;
    if (next) {
      void submitPromptRef.current(next);
    }
  }, []);

  const submitPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim();
      if (!prompt) return;
      if (prompt === "/quit" || prompt === "/exit") {
        props.onExit();
        return;
      }
      if (prompt === "/clear") {
        setMessages([]);
        return;
      }
      if (prompt === "/help") {
        appendMessage({
          id: `system-${Date.now()}`,
          role: "system",
          content:
            "Commands: /help, /clear, /quit. Enter submits. Esc aborts an active turn. " +
            "OpenTUI provides native scroll, mouse, keyboard, and alternate-screen rendering.",
        });
        return;
      }
      if (isStreaming) {
        queueRef.current = [...queueRef.current, prompt];
        appendMessage({
          id: `queued-${Date.now()}`,
          role: "system",
          content: `Queued next turn: ${prompt}`,
        });
        return;
      }

      const userMessage: ChatMessage = {
        id: `user-${Date.now()}`,
        role: "user",
        content: prompt,
      };
      const turnContext = messagesRef.current;
      const abortController = new AbortController();
      abortRef.current = abortController;
      setIsStreaming(true);
      appendMessage(userMessage);

      const assistantId = `assistant-${Date.now()}`;
      let failed = false;
      try {
        for await (const event of runAgent({
          prompt,
          context: turnContext,
          model: props.initialModel || undefined,
          provider: props.initialProvider || undefined,
          tools: AGENT_TOOL_DEFINITIONS,
          signal: abortController.signal,
          query: (queryOptions) => props.runtime.query(queryOptions),
          executeTool: (name, input) =>
            executeAgentTool(
              name,
              input,
              buildAgentToolContext(props.runtime, {
                workingDir: props.runtime.getWorkingDir(),
                permissionMode: props.runtime.getPermissionMode() as AgentPermissionMode | undefined,
              }),
            ),
        })) {
          if (abortController.signal.aborted) break;
          if ("kind" in event) {
            if (event.kind === "tool_result") {
              appendMessage({
                id: `tool-${Date.now()}`,
                role: "tool",
                toolName: event.toolName,
                toolCallId: event.toolCallId,
                content: `${event.toolName}: ${previewToolResult(event.result)}`,
              });
            }
            continue;
          }
          if (event.type === "text" && event.content.length > 0) {
            appendAssistantDelta(assistantId, event.content, event.model, event.provider);
          } else if (event.type === "error") {
            failed = true;
            appendMessage({
              id: `error-${Date.now()}`,
              role: "system",
              content: `Runtime error: ${event.content || "query failed"}`,
            });
          }
        }
      } catch (err) {
        failed = true;
        appendMessage({
          id: `error-${Date.now()}`,
          role: "system",
          content: `Runtime error: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        abortRef.current = null;
        setIsStreaming(false);
        if (!failed && abortController.signal.aborted) {
          appendMessage({
            id: `abort-${Date.now()}`,
            role: "system",
            content: "Turn aborted.",
          });
        }
        runQueued();
      }
    },
    [
      appendAssistantDelta,
      appendMessage,
      isStreaming,
      props,
      runQueued,
    ],
  );

  useEffect(() => {
    submitPromptRef.current = submitPrompt;
  }, [submitPrompt]);

  useKeyboard((key) => {
    if (key.name === "escape" && abortRef.current) {
      abortRef.current.abort();
      return;
    }
    if ((key.name === "c" && key.ctrl) || key.name === "q") {
      props.onExit();
    }
  });

  const transcript = messages.map(formatMessage).join("\n\n");
  const status = isStreaming
    ? "streaming - Esc aborts"
    : queueRef.current.length > 0
      ? `${queueRef.current.length} queued`
      : "ready";

  return React.createElement(
    "box",
    {
      id: "wotann-opentui-root",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      padding: 1,
      backgroundColor: "#05070d",
      gap: 1,
    },
    React.createElement(
      "box",
      {
        id: "wotann-opentui-header",
        border: true,
        borderColor: "#6ee7f9",
        paddingX: 1,
        height: 5,
        flexDirection: "column",
      },
      React.createElement("text", {
        content: `WOTANN ${props.version}  |  OpenTUI native renderer  |  ${status}`,
        fg: "#67e8f9",
      }),
      React.createElement("text", {
        content: providerSummary,
        fg: "#a7f3d0",
      }),
    ),
    React.createElement(
      "scrollbox",
      {
        id: "wotann-opentui-transcript",
        flexGrow: 1,
        border: true,
        borderColor: "#334155",
        paddingX: 1,
        scrollY: true,
        stickyScroll: true,
        stickyStart: "bottom",
      },
      React.createElement("text", {
        content: transcript || "No messages yet.",
        fg: "#e5e7eb",
      }),
    ),
    React.createElement(
      "box",
      {
        id: "wotann-opentui-composer",
        border: true,
        borderColor: isStreaming ? "#f59e0b" : "#22c55e",
        paddingX: 1,
        height: 4,
      },
      React.createElement("input", {
        id: "wotann-opentui-input",
        value: draft,
        placeholder: isStreaming ? "Streaming... type to queue next prompt" : "Ask WOTANN...",
        focused: true,
        onInput: setDraft,
        onChange: setDraft,
        onSubmit: (value: string) => {
          setDraft("");
          void submitPrompt(value);
        },
      }),
    ),
  );
}

function summarizeProviders(providers: readonly ProviderStatus[]): string {
  const available = providers.filter((provider) => provider.available);
  if (available.length === 0) {
    return "No provider configured. Run wotann init or set a provider API key.";
  }
  return `Providers: ${available.map((provider) => provider.label || provider.provider).join(", ")}`;
}

function formatMessage(message: ChatMessage): string {
  const label =
    message.role === "assistant" && message.provider
      ? `assistant:${message.provider}${message.model ? `/${message.model}` : ""}`
      : message.toolName
        ? `tool:${message.toolName}`
        : message.role;
  return `${label}> ${message.content}`;
}

function previewToolResult(result: string): string {
  const oneLine = result.replace(/\s+/g, " ").trim();
  return oneLine.length > 240 ? `${oneLine.slice(0, 237)}...` : oneLine;
}
