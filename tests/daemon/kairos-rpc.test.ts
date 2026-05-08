import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  KairosRPCHandler,
  type RPCResponse,
  type RPCStreamEvent,
} from "../../src/daemon/kairos-rpc.js";
import type { WotannRuntime, RuntimeStatus } from "../../src/core/runtime.js";
import { SnippetStore } from "../../src/snippets/snippet-store.js";

// ── Mock Helpers ────────────────────────────────────────────

function makeRPCRequest(
  method: string,
  params?: Record<string, unknown>,
  id: string | number = 1,
): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

function makeMockRuntime(overrides?: Partial<RuntimeStatus>): WotannRuntime {
  const status: RuntimeStatus = {
    providers: ["anthropic", "openai"],
    activeProvider: "anthropic",
    hookCount: 5,
    middlewareLayers: 25,
    memoryEnabled: true,
    sessionId: "session-123",
    totalTokens: 1000,
    totalCost: 0.05,
    currentMode: "default",
    traceEntries: 10,
    semanticIndexSize: 50,
    skillCount: 3,
    contextPercent: 0,
    messageCount: 0,
    ...overrides,
  };

  return {
    getStatus: vi.fn(() => status),
    query: vi.fn(async function* (_opts: unknown) {
      yield { type: "text", content: "hello", provider: "anthropic", model: "claude-sonnet" };
      yield { type: "done", content: "", provider: "anthropic", model: "claude-sonnet" };
    }),
  } as unknown as WotannRuntime;
}

function isRPCResponse(val: unknown): val is RPCResponse {
  return typeof val === "object" && val !== null && "jsonrpc" in val && "id" in val;
}

// ── Tests ──────────────────────────────────────────────────

describe("KairosRPCHandler", () => {
  let handler: KairosRPCHandler;
  let previousWotannHome: string | undefined;
  let testWotannHome: string;

  beforeEach(() => {
    previousWotannHome = process.env["WOTANN_HOME"];
    testWotannHome = mkdtempSync(join(tmpdir(), "wotann-rpc-test-"));
    process.env["WOTANN_HOME"] = testWotannHome;
    handler = new KairosRPCHandler();
  });

  afterEach(() => {
    if (previousWotannHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = previousWotannHome;
    }
    rmSync(testWotannHome, { recursive: true, force: true });
  });

  describe("handleMessage — parsing", () => {
    it("returns parse error for invalid JSON", async () => {
      const result = await handler.handleMessage("not valid json{{{");

      expect(isRPCResponse(result)).toBe(true);
      const resp = result as RPCResponse;
      expect(resp.error?.code).toBe(-32700);
      expect(resp.error?.message).toBe("Parse error");
    });

    it("returns invalid request when method is missing", async () => {
      const result = await handler.handleMessage(
        JSON.stringify({ jsonrpc: "2.0", id: 1 }),
      );

      const resp = result as RPCResponse;
      expect(resp.error?.code).toBe(-32600);
      expect(resp.error?.message).toBe("Invalid request");
    });

    it("returns invalid request when id is missing", async () => {
      const result = await handler.handleMessage(
        JSON.stringify({ jsonrpc: "2.0", method: "ping" }),
      );

      const resp = result as RPCResponse;
      expect(resp.error?.code).toBe(-32600);
    });

    it("returns method not found for unknown methods", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("nonexistent.method"),
      );

      const resp = result as RPCResponse;
      expect(resp.error?.code).toBe(-32601);
      expect(resp.error?.message).toContain("Method not found");
      expect(resp.error?.message).toContain("nonexistent.method");
    });
  });

  describe("handleMessage — builtin methods", () => {
    it("handles ping and returns pong", async () => {
      const result = await handler.handleMessage(makeRPCRequest("ping"));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      const data = resp.result as { pong: boolean; timestamp: number };
      expect(data.pong).toBe(true);
      expect(data.timestamp).toBeGreaterThan(0);
    });

    it("handles status without runtime returning stopped", async () => {
      const result = await handler.handleMessage(makeRPCRequest("status"));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toEqual({ status: "stopped" });
    });

    it("handles status with runtime returning full status", async () => {
      handler.setRuntime(makeMockRuntime());

      const result = await handler.handleMessage(makeRPCRequest("status"));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      const status = resp.result as RuntimeStatus;
      expect(status.activeProvider).toBe("anthropic");
      expect(status.sessionId).toBe("session-123");
    });

    it("routes screen input through platform bindings without runtime extension hooks", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("screen.input", { action: "move", x: "", y: "nope" }),
      );

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toEqual({
        success: false,
        error: "Valid x and y coordinates are required",
      });
    });

    it("exposes screen.stream through the daemon RPC surface", async () => {
      const result = await handler.handleMessage(makeRPCRequest("screen.stream"));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toMatchObject({
        streamId: expect.stringMatching(/^stream-/),
        format: "mjpeg",
      });
      expect(["active", "unavailable"]).toContain(
        (resp.result as { status: string }).status,
      );
    });

    it("marks cloud-offload providers available from cloud-offload.yaml", async () => {
      writeFileSync(
        join(testWotannHome, "cloud-offload.yaml"),
        [
          "providers:",
          "  anthropic-managed:",
          "    apiKey: test-anthropic-key",
          "  fly-sprites:",
          "    apiToken: test-fly-token",
          "    orgSlug: test-fly-app",
        ].join("\n"),
        "utf8",
      );

      const result = await handler.handleMessage(makeRPCRequest("offload.providers"));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      const providers = (resp.result as {
        providers: readonly { id: string; available: boolean }[];
      }).providers;
      expect(providers.find((provider) => provider.id === "anthropic-managed")?.available).toBe(true);
      expect(providers.find((provider) => provider.id === "fly-sprites")?.available).toBe(true);
      expect(providers.find((provider) => provider.id === "cloudflare-agents")?.available).toBe(false);
    });

    it("accepts the iOS keyboard combo alias without requiring runtime bindings", async () => {
      const result = await handler.handleMessage(makeRPCRequest("screen.keyboard", { combo: "" }));

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toEqual({
        success: false,
        error: "Key is required",
      });
    });

    it("exposes provider-neutral computer driver validation errors", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("computer.driver.execute", {
          action: "click",
          params: { x: Number.NaN, y: 5 },
        }),
      );

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toEqual({
        success: false,
        error: "click coordinates must be finite",
      });
    });

    it("handles session.list returning empty array", async () => {
      const result = await handler.handleMessage(makeRPCRequest("session.list"));

      const resp = result as RPCResponse;
      expect(resp.result).toEqual([]);
    });

    it("handles session.create with default name", async () => {
      const result = await handler.handleMessage(makeRPCRequest("session.create", {}));

      const resp = result as RPCResponse;
      const session = resp.result as { id: string; name: string; createdAt: number };
      expect(session.id).toBeTruthy();
      expect(session.createdAt).toBeGreaterThan(0);
    });

    it("handles session.create with custom name", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("session.create", { name: "my-session" }),
      );

      const resp = result as RPCResponse;
      const session = resp.result as { id: string; name: string };
      expect(session.name).toBe("my-session");
    });

    it("handles providers.list without runtime", async () => {
      const result = await handler.handleMessage(makeRPCRequest("providers.list"));

      const resp = result as RPCResponse;
      // Without runtime, handler still probes available providers (Ollama, env vars)
      const providers = resp.result as Array<{ id: string; name: string }>;
      expect(Array.isArray(providers)).toBe(true);
    });

    it("handles providers.list with runtime", async () => {
      handler.setRuntime(makeMockRuntime());

      const result = await handler.handleMessage(makeRPCRequest("providers.list"));

      const resp = result as RPCResponse;
      // CI may have no API keys, no Ollama, no Codex CLI — the probe legitimately
      // returns an empty array. Locally the same test sees ≥1 provider. What we
      // care about is that the handler returns a real array (no error response).
      if (resp.error) {
        // No-runtime fallback path threw — that's a real bug; surface it.
        throw new Error(`providers.list returned error: ${JSON.stringify(resp.error)}`);
      }
      const providers = resp.result as Array<{ id: string; name: string; available: boolean }>;
      expect(Array.isArray(providers)).toBe(true);
    });

    it("handles providers.switch with valid params", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("providers.switch", { provider: "openai", model: "gpt-4" }),
      );

      const resp = result as RPCResponse;
      // Test environment may not have OPENAI_API_KEY set, in which case
      // setActive throws "openai is not configured". Either outcome is
      // acceptable — what we're verifying is that the params reached the
      // handler (didn't get rejected as missing).
      if (resp.error) {
        expect(resp.error.message).toMatch(/(not configured|Unknown provider|Model .* not available)/);
      } else {
        const data = resp.result as { success: boolean; provider: string; model: string };
        expect(data.success).toBe(true);
        expect(data.provider).toBe("openai");
      }
    });

    it("handles providers.switch with missing params", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("providers.switch", {}),
      );

      const resp = result as RPCResponse;
      // SB-N2 fix (QB#15): missing required params surface -32602 (invalid
      // params) per JSON-RPC 2.0 spec, not -32603 (internal error).
      expect(resp.error?.code).toBe(-32602);
      expect(resp.error?.message).toContain("provider and model required");
    });

    it("forwards configured remote endpoints through the daemon IPC surface", async () => {
      const remoteStatus = {
        status: "ready",
        mode: "configured-url",
        message: "ready",
        endpoints: [{ kind: "configured", host: "phone.example.org", port: 443, scheme: "wss" }],
        setupOptions: [],
      };
      const configureRemoteAccessUrl = vi.fn(() => remoteStatus);
      handler.setDaemon({
        getCompanionServer: () => ({
          isRunning: () => true,
          configureRemoteAccessUrl,
        }),
      } as any);

      const result = await handler.handleMessage(
        makeRPCRequest("remote.access.configure", { url: "https://phone.example.org" }),
      );

      const resp = result as RPCResponse;
      expect(resp.error).toBeUndefined();
      expect(resp.result).toEqual(remoteStatus);
      expect(configureRemoteAccessUrl).toHaveBeenCalledWith("https://phone.example.org");
    });

    it("forwards remote endpoint status and clear through the daemon IPC surface", async () => {
      const status = {
        status: "missing-endpoint",
        mode: "unconfigured",
        message: "missing",
        endpoints: [],
        setupOptions: [],
      };
      const cleared = { ...status, message: "cleared" };
      const getRemoteAccessSnapshot = vi.fn(() => status);
      const clearConfiguredRemoteAccessUrl = vi.fn(() => cleared);
      handler.setDaemon({
        getCompanionServer: () => ({
          isRunning: () => true,
          getRemoteAccessSnapshot,
          clearConfiguredRemoteAccessUrl,
        }),
      } as any);

      const statusResult = await handler.handleMessage(makeRPCRequest("remote.access.status"));
      const clearResult = await handler.handleMessage(makeRPCRequest("remote.access.clear"));

      expect((statusResult as RPCResponse).result).toEqual(status);
      expect((clearResult as RPCResponse).result).toEqual(cleared);
      expect(getRemoteAccessSnapshot).toHaveBeenCalledTimes(1);
      expect(clearConfiguredRemoteAccessUrl).toHaveBeenCalledTimes(1);
    });

    it("keeps companion.remote aliases for TUI compatibility", async () => {
      const status = {
        status: "ready",
        mode: "configured-url",
        message: "ready",
        endpoints: [{ kind: "configured", host: "phone.example.org", port: 443, scheme: "wss" }],
        setupOptions: [],
      };
      const getRemoteAccessSnapshot = vi.fn(() => status);
      handler.setDaemon({
        getCompanionServer: () => ({
          isRunning: () => true,
          getRemoteAccessSnapshot,
        }),
      } as any);

      const result = await handler.handleMessage(makeRPCRequest("companion.remote.status"));

      expect((result as RPCResponse).result).toEqual(status);
      expect(getRemoteAccessSnapshot).toHaveBeenCalledTimes(1);
    });

    it("handles cost.current returning default zeros", async () => {
      const result = await handler.handleMessage(makeRPCRequest("cost.current"));

      const resp = result as RPCResponse;
      const cost = resp.result as { sessionCost: number; budget: number };
      expect(cost.sessionCost).toBe(0);
      expect(cost.budget).toBe(0);
    });

    it("handles memory.search with empty query returning empty", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("memory.search", { query: "" }),
      );

      const resp = result as RPCResponse;
      expect(resp.result).toEqual([]);
    });

    it("handles enhance with valid prompt", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("enhance", { prompt: "help me write code" }),
      );

      const resp = result as RPCResponse;
      const data = resp.result as { original: string; enhanced: string; style: string };
      expect(data.original).toBe("help me write code");
      expect(data.style).toBe("detailed");
    });

    it("handles enhance with missing prompt", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("enhance", {}),
      );

      const resp = result as RPCResponse;
      // SB-N2 fix (QB#15): missing required param surfaces -32602 per spec.
      expect(resp.error?.code).toBe(-32602);
    });

    it("handles agents.spawn with task", async () => {
      // Wire a mock runtime with TaskDelegationManager
      const mockDelegation = {
        create: vi.fn(() => ({ id: "agent-123", task: "Write tests", status: "pending" })),
        getPending: vi.fn(() => []),
        complete: vi.fn(() => true),
      };
      const runtimeWithDelegation = {
        ...makeMockRuntime(),
        getTaskDelegationManager: vi.fn(() => mockDelegation),
      } as unknown as WotannRuntime;
      handler.setRuntime(runtimeWithDelegation);

      const result = await handler.handleMessage(
        makeRPCRequest("agents.spawn", { task: "Write tests" }),
      );

      const resp = result as RPCResponse;
      const agent = resp.result as { id: string; task: string; status: string };
      expect(agent.task).toBe("Write tests");
      expect(agent.status).toBe("pending");
    });

    it("handles agents.spawn without task", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("agents.spawn", {}),
      );

      const resp = result as RPCResponse;
      // SB-N2 fix (QB#15): missing required param surfaces -32602 per spec.
      expect(resp.error?.code).toBe(-32602);
    });

    it("handles agents.kill with valid id", async () => {
      // Wire a mock runtime with TaskDelegationManager
      const mockDelegation = {
        create: vi.fn(() => ({ id: "agent-1", task: "test", status: "pending" })),
        getPending: vi.fn(() => []),
        complete: vi.fn(() => true),
      };
      const runtimeWithDelegation = {
        ...makeMockRuntime(),
        getTaskDelegationManager: vi.fn(() => mockDelegation),
      } as unknown as WotannRuntime;
      handler.setRuntime(runtimeWithDelegation);

      const result = await handler.handleMessage(
        makeRPCRequest("agents.kill", { id: "agent-1" }),
      );

      const resp = result as RPCResponse;
      const data = resp.result as { success: boolean; id: string };
      expect(data.success).toBe(true);
      expect(data.id).toBe("agent-1");
    });

    it("handles agents.kill without id", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("agents.kill", {}),
      );

      const resp = result as RPCResponse;
      // SB-N2 fix (QB#15): missing required param surfaces -32602 per spec.
      expect(resp.error?.code).toBe(-32602);
    });

    it("handles config.get", async () => {
      const result = await handler.handleMessage(makeRPCRequest("config.get"));

      const resp = result as RPCResponse;
      // config.get now reads real config from ~/.wotann/wotann.yaml
      expect(resp.result).toBeDefined();
      expect(typeof resp.result).toBe("object");
    });

    it("handles config.set", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("config.set", { key: "theme", value: "dark" }),
      );

      const resp = result as RPCResponse;
      expect((resp.result as { success: boolean }).success).toBe(true);
    });

    it("mcp.list returns sanitized runtime health metadata", async () => {
      const configPath = join(testWotannHome, "wotann.yaml");
      writeFileSync(
        configPath,
        [
          "mcpServers:",
          "  docs:",
          "    command: node",
          "    args: [server.js, --api-key, secret-arg-value, --token=inline-secret]",
          "    env:",
          "      OPENAI_API_KEY: secret-should-not-leak",
          "  disabled:",
          "    enabled: false",
          "    command: node",
          "  broken:",
          "    args: []",
        ].join("\n"),
      );

      const result = await handler.handleMessage(makeRPCRequest("mcp.list", { probe: false }));

      const resp = result as RPCResponse;
      const body = resp.result as {
        count: number;
        probed: boolean;
        servers: Array<{
          name: string;
          command: string | null;
          status: string;
          toolCount: number | null;
          args?: string[];
          rawArgs?: string[];
        }>;
      };
      expect(body.count).toBe(3);
      expect(body.probed).toBe(false);
      expect(body.servers.find((server) => server.name === "docs")).toMatchObject({
        command: "node",
        args: ["server.js", "--api-key", "[redacted]", "--token=[redacted]"],
        status: "not_probed",
        toolCount: null,
      });
      expect(body.servers.find((server) => server.name === "disabled")?.status).toBe("disabled");
      expect(body.servers.find((server) => server.name === "broken")?.status).toBe(
        "missing_command",
      );
      expect(JSON.stringify(body)).not.toContain("secret-should-not-leak");
      expect(JSON.stringify(body)).not.toContain("secret-arg-value");
      expect(JSON.stringify(body)).not.toContain("inline-secret");
      expect(JSON.stringify(body)).not.toContain("rawArgs");
    });

    it("ingest.capabilities returns honest runtime-probed ingestion metadata", async () => {
      const result = await handler.handleMessage(makeRPCRequest("ingest.capabilities"));

      const resp = result as RPCResponse;
      const body = resp.result as {
        ok: boolean;
        markitdown: {
          capabilities: Array<{ kind: string; status: string; extensions: string[] }>;
          supportedExtensions: string[];
        };
        modalities: { documents: string[]; images: string[]; audio: string[]; notes: string[] };
      };
      expect(body.ok).toBe(true);
      expect(body.markitdown.supportedExtensions).toContain(".pdf");
      expect(body.markitdown.capabilities.find((capability) => capability.kind === "text")).toMatchObject(
        {
          status: "available",
        },
      );
      expect(body.modalities.notes).toContain("frontmatter");
    });

    it("snippet.import loads markdown corpora through the daemon store", async () => {
      const snippets = new SnippetStore(join(testWotannHome, "snippets.db"));
      handler.setRuntime({
        ...makeMockRuntime(),
        getSnippetStore: () => snippets,
      } as unknown as WotannRuntime);
      try {
        const result = await handler.handleMessage(
          makeRPCRequest("snippet.import", {
            text: [
              "---",
              "source: prompts.chat",
              "version: v1",
              "tags: [public]",
              "---",
              "# Debug helper",
              "Help debug {{error}}.",
            ].join("\n"),
          }),
        );

        const resp = result as RPCResponse;
        expect(resp.result).toMatchObject({ ok: true, imported: 1, updated: 0, count: 1 });

        const list = await handler.handleMessage(
          makeRPCRequest("snippet.list", { source: "prompts.chat", tag: "public" }),
        );
        const body = (list as RPCResponse).result as {
          snippets: Array<{ title: string; source: string; version: string }>;
        };
        expect(body.snippets).toHaveLength(1);
        expect(body.snippets[0]).toMatchObject({
          title: "Debug helper",
          source: "prompts.chat",
          version: "v1",
        });
      } finally {
        snippets.close();
      }
    });

    it("handles channels.status", async () => {
      const result = await handler.handleMessage(makeRPCRequest("channels.status"));

      const resp = result as RPCResponse;
      expect(resp.result).toEqual([]);
    });

    it("handles agents.list", async () => {
      const result = await handler.handleMessage(makeRPCRequest("agents.list"));

      const resp = result as RPCResponse;
      expect(resp.result).toEqual([]);
    });
  });

  describe("handleMessage — streaming (query)", () => {
    it("returns error stream when runtime not set", async () => {
      const result = await handler.handleMessage(
        makeRPCRequest("query", { prompt: "hello" }),
      );

      // Should be an async generator
      const generator = result as AsyncGenerator<RPCStreamEvent>;
      const events: RPCStreamEvent[] = [];
      for await (const event of generator) {
        events.push(event);
      }

      expect(events.length).toBe(1);
      expect(events[0]!.params.type).toBe("error");
      expect(events[0]!.params.content).toContain("Runtime not initialized");
    });

    it("streams events from runtime query", async () => {
      handler.setRuntime(makeMockRuntime());

      const result = await handler.handleMessage(
        makeRPCRequest("query", { prompt: "hello", sessionId: "sess-1" }),
      );

      const generator = result as AsyncGenerator<RPCStreamEvent>;
      const events: RPCStreamEvent[] = [];
      for await (const event of generator) {
        events.push(event);
      }

      expect(events.length).toBe(2);
      expect(events[0]!.params.type).toBe("text");
      expect(events[0]!.params.content).toBe("hello");
      expect(events[0]!.params.sessionId).toBe("sess-1");
      expect(events[1]!.params.type).toBe("done");
    });

    it("preserves structured tool metadata in runtime query streams", async () => {
      handler.setRuntime({
        getStatus: vi.fn(() => ({
          providers: ["codex"],
          activeProvider: "codex",
          activeModel: "gpt-5.3-codex",
          hookCount: 5,
          middlewareLayers: 25,
          memoryEnabled: true,
          sessionId: "session-123",
          totalTokens: 1000,
          totalCost: 0.05,
          currentMode: "default",
          traceEntries: 10,
          semanticIndexSize: 50,
          skillCount: 3,
          contextPercent: 0,
          messageCount: 0,
        })),
        query: vi.fn(async function* () {
          yield {
            type: "tool_use",
            content: "{\"command\":\"open ~/Downloads\"}",
            provider: "codex",
            model: "gpt-5.3-codex",
            toolName: "Bash",
            toolInput: { command: "open ~/Downloads" },
            toolCallId: "call-1",
          };
          yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
        }),
      } as unknown as WotannRuntime);

      const result = await handler.handleMessage(
        makeRPCRequest("query", { prompt: "open downloads", sessionId: "sess-tools" }),
      );

      const events: RPCStreamEvent[] = [];
      for await (const event of result as AsyncGenerator<RPCStreamEvent>) {
        events.push(event);
      }

      expect(events[0]!.method).toBe("stream.tool_use");
      expect(events[0]!.params).toMatchObject({
        type: "tool_use",
        content: "{\"command\":\"open ~/Downloads\"}",
        sessionId: "sess-tools",
        provider: "codex",
        model: "gpt-5.3-codex",
        toolName: "Bash",
        toolInput: { command: "open ~/Downloads" },
        toolCallId: "call-1",
      });
    });
  });

  describe("register / getMethods", () => {
    it("lists all builtin methods", () => {
      const methods = handler.getMethods();

      expect(methods).toContain("ping");
      expect(methods).toContain("status");
      expect(methods).toContain("session.list");
      expect(methods).toContain("providers.list");
      expect(methods).toContain("cost.current");
      expect(methods).toContain("agents.list");
    });

    it("registers a custom method", async () => {
      handler.register("custom.hello", async (params) => {
        return { greeting: `Hello, ${params.name}` };
      });

      expect(handler.getMethods()).toContain("custom.hello");

      const result = await handler.handleMessage(
        makeRPCRequest("custom.hello", { name: "World" }),
      );

      const resp = result as RPCResponse;
      expect((resp.result as { greeting: string }).greeting).toBe("Hello, World");
    });

    it("custom handler errors produce internal error response", async () => {
      handler.register("custom.fail", async () => {
        throw new Error("custom failure");
      });

      const result = await handler.handleMessage(makeRPCRequest("custom.fail"));

      const resp = result as RPCResponse;
      expect(resp.error?.code).toBe(-32603);
      expect(resp.error?.message).toBe("custom failure");
    });
  });

  describe("response format", () => {
    it("always includes jsonrpc 2.0 in responses", async () => {
      const result = await handler.handleMessage(makeRPCRequest("ping"));

      const resp = result as RPCResponse;
      expect(resp.jsonrpc).toBe("2.0");
    });

    it("preserves request id in response", async () => {
      const result = await handler.handleMessage(makeRPCRequest("ping", {}, 42));

      const resp = result as RPCResponse;
      expect(resp.id).toBe(42);
    });

    it("preserves string request id", async () => {
      const result = await handler.handleMessage(makeRPCRequest("ping", {}, "req-abc"));

      const resp = result as RPCResponse;
      expect(resp.id).toBe("req-abc");
    });

    it("uses id 0 for parse errors where id is unknown", async () => {
      const result = await handler.handleMessage("garbage");

      const resp = result as RPCResponse;
      expect(resp.id).toBe(0);
    });
  });
});
