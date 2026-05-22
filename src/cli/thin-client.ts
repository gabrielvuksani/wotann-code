/**
 * Thin-client TUI mode (D12).
 *
 * Default-mode: `wotann` always loads the full WotannRuntime (~408 modules)
 * so the user gets the complete agent toolkit out of the box.
 *
 * Opt-in: pass `--thin` or set `WOTANN_THIN=1`. When opted in, we connect
 * to a running daemon over IPC and render streaming responses in a tiny
 * Ink TUI. Cold start drops from ~2-5s to ~150ms — useful for fast
 * one-shot interactions when the daemon is already up.
 *
 * Safety net: if thin is requested but no daemon is reachable (or
 * runThinTUI throws), `launchOrFallback` returns false and the caller in
 * src/index.ts falls through to the full runtime — never traps the user
 * in a dead screen.
 */

import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { mountInteractiveInk } from "../ui/mount-interactive-ink.js";
import { resolveDaemonSocketPath, isNamedPipe } from "../daemon/transport/socket-path.js";

// POSIX: ~/.wotann/kairos.sock (matches kairos-ipc.ts server default).
// Windows: \\.\pipe\wotann-kairos — server and client must agree.
const IPC_SOCKET_PATH =
  process.platform === "win32"
    ? resolveDaemonSocketPath({ daemonId: "kairos" })
    : resolveWotannHomeSubdir("kairos.sock");
const SESSION_TOKEN_PATH = "session-token.json";
const STREAMING_METHODS = new Set(["chat.send", "query", "autonomous.run"]);

function readSessionToken(): string | undefined {
  try {
    const raw = readFileSync(resolveWotannHomeSubdir(SESSION_TOKEN_PATH), "utf-8");
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed.token === "string" && parsed.token.length > 0 ? parsed.token : undefined;
  } catch {
    return undefined;
  }
}

export interface ThinClientOptions {
  readonly socketPath?: string;
  readonly timeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly token?: string;
  readonly sessionId?: string;
}

export interface AttachOptions extends ThinClientOptions {
  readonly last?: boolean;
}

export interface ThinRPCCall {
  readonly method: string;
  readonly params?: Record<string, unknown>;
  readonly id: string | number;
}

export interface ThinRPCResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number;
  readonly result?: unknown;
  readonly error?: { code: number; message: string };
}

export interface ThinStreamEvent {
  readonly jsonrpc: "2.0";
  readonly method:
    | "stream.text"
    | "stream.thinking"
    | "stream.tool_use"
    | "stream.done"
    | "stream.error";
  readonly params: {
    readonly type: "text" | "thinking" | "tool_use" | "done" | "error";
    readonly content: string;
    readonly sessionId?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly toolName?: string;
    readonly toolInput?: Record<string, unknown>;
    readonly toolCallId?: string;
  };
}

/**
 * Probe for a running daemon without spinning up the full runtime.
 * Returns true when the IPC socket exists and accepts a connection.
 */
export async function detectDaemon(options: ThinClientOptions = {}): Promise<boolean> {
  const path = options.socketPath ?? IPC_SOCKET_PATH;
  // Named pipes don't exist on the filesystem — skip the existsSync
  // pre-check on Windows and go straight to the connection attempt.
  if (!isNamedPipe(path) && !existsSync(path)) return false;
  return new Promise<boolean>((resolve) => {
    const sock = createConnection({ path });
    const done = (result: boolean): void => {
      sock.destroy();
      resolve(result);
    };
    sock.on("connect", () => done(true));
    sock.on("error", () => done(false));
    setTimeout(() => done(false), options.timeoutMs ?? 200);
  });
}

/**
 * Thin RPC client — talks JSON-RPC over the daemon unix socket. No runtime
 * is instantiated on the client side; every call is round-tripped.
 */
export class ThinRPCClient {
  private socket: Socket | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<
    string | number,
    {
      method: string;
      resolve: (r: ThinRPCResponse) => void;
      reject: (err: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();
  private streamListeners = new Set<(ev: ThinStreamEvent) => void>();

  constructor(private readonly options: ThinClientOptions = {}) {}

  async connect(): Promise<void> {
    const path = this.options.socketPath ?? IPC_SOCKET_PATH;
    return new Promise((resolve, reject) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const sock = createConnection({ path });
      sock.setEncoding("utf-8");
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        fn();
      };
      sock.on("connect", () => {
        finish(() => {
          this.socket = sock;
          resolve();
        });
      });
      sock.on("error", (error) => {
        finish(() => {
          sock.destroy();
          reject(error);
        });
      });
      sock.on("data", (chunk: string) => this.onData(chunk));
      sock.on("close", () => this.onClose());
      timeout = setTimeout(() => {
        finish(() => {
          sock.destroy();
          reject(new Error("KAIROS daemon IPC connect timeout"));
        });
      }, this.options.timeoutMs ?? 3000);
    });
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.end();
      this.socket.destroy();
      this.socket = null;
    }
    for (const { reject } of this.pending.values()) {
      reject(new Error("Disconnected"));
    }
    for (const { timeout } of this.pending.values()) {
      clearTimeout(timeout);
    }
    this.pending.clear();
    this.streamListeners.clear();
  }

  /**
   * Send a single JSON-RPC call and await the non-streaming response. For
   * streaming methods (chat.send, autonomous.run), use `call` alongside
   * `onStream`.
   */
  async call(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.socket) throw new Error("Not connected");
    const id = this.nextId++;
    const mergedParams: Record<string, unknown> = { ...(params ?? {}) };
    const token = this.options.token ?? readSessionToken();
    if (token && mergedParams["authToken"] === undefined) {
      mergedParams["authToken"] = token;
    }
    const frame: Record<string, unknown> = { jsonrpc: "2.0", method, params: mergedParams, id };
    const promise = new Promise<ThinRPCResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.reject(new Error(`RPC timeout: ${method}`));
      }, this.options.requestTimeoutMs ?? 30_000);
      this.pending.set(id, { method, resolve, reject, timeout });
    });
    this.socket.write(JSON.stringify(frame) + "\n");
    const response = await promise;
    if (response.error) {
      throw new Error(`${response.error.code}: ${response.error.message}`);
    }
    return response.result;
  }

  onStream(listener: (ev: ThinStreamEvent) => void): () => void {
    this.streamListeners.add(listener);
    return () => this.streamListeners.delete(listener);
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let newlineIdx = this.buf.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = this.buf.slice(0, newlineIdx);
      this.buf = this.buf.slice(newlineIdx + 1);
      if (line.length > 0) this.processFrame(line);
      newlineIdx = this.buf.indexOf("\n");
    }
  }

  private processFrame(raw: string): void {
    try {
      const msg = JSON.parse(raw) as ThinRPCResponse | ThinStreamEvent;
      if ("method" in msg && typeof msg.method === "string" && msg.method.startsWith("stream.")) {
        for (const listener of this.streamListeners) listener(msg);
        if (msg.method === "stream.done" || msg.method === "stream.error") {
          this.resolveOldestStreamingCall(msg.method === "stream.error");
        }
        return;
      }
      const response = msg as ThinRPCResponse;
      const pending = this.pending.get(response.id);
      if (pending) {
        clearTimeout(pending.timeout);
        pending.resolve(response);
        this.pending.delete(response.id);
      }
    } catch {
      // Malformed frame — ignore
    }
  }

  private resolveOldestStreamingCall(asError: boolean): void {
    for (const [id, pending] of this.pending) {
      if (!STREAMING_METHODS.has(pending.method)) continue;
      this.pending.delete(id);
      clearTimeout(pending.timeout);
      if (asError) {
        pending.reject(new Error("Streaming RPC failed"));
      } else {
        pending.resolve({ jsonrpc: "2.0", id, result: { ok: true, done: true } });
      }
      return;
    }
  }

  private onClose(): void {
    this.socket = null;
    for (const { reject } of this.pending.values()) {
      reject(new Error("Socket closed"));
    }
    for (const { timeout } of this.pending.values()) {
      clearTimeout(timeout);
    }
    this.pending.clear();
  }
}

export interface AttachRPCClient {
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

interface DaemonSessionRecord {
  readonly id?: unknown;
  readonly sessionId?: unknown;
  readonly updatedAt?: unknown;
  readonly createdAt?: unknown;
}

export async function resolveAttachSessionId(
  client: AttachRPCClient,
  options: { readonly sessionId?: string; readonly last?: boolean },
): Promise<string> {
  if (options.sessionId && options.sessionId.trim()) return options.sessionId.trim();
  if (!options.last) {
    throw new Error("attach requires a session id or --last");
  }

  const result = await client.call("session.list");
  const sessions = parseDaemonSessions(result);
  if (sessions.length === 0) {
    throw new Error("No daemon sessions available to attach to");
  }
  sessions.sort((a, b) => timestampOf(b) - timestampOf(a));
  const sessionId = stringField(sessions[0]?.sessionId) ?? stringField(sessions[0]?.id);
  if (!sessionId) throw new Error("Daemon returned a session without an id");
  return sessionId;
}

export async function runAttach(options: AttachOptions = {}): Promise<void> {
  const daemonRunning = await detectDaemon(options);
  if (!daemonRunning) {
    throw new Error("No running WOTANN daemon found. Start one with `wotann daemon start`.");
  }

  const client = new ThinRPCClient(options);
  await client.connect();
  try {
    const sessionId = await resolveAttachSessionId(client, options);
    client.disconnect();
    await runThinTUI({ ...options, sessionId });
  } catch (err) {
    client.disconnect();
    throw err;
  }
}

function parseDaemonSessions(result: unknown): DaemonSessionRecord[] {
  if (Array.isArray(result)) return result as DaemonSessionRecord[];
  if (result && typeof result === "object") {
    const obj = result as { sessions?: unknown; current?: unknown; currentSession?: unknown };
    if (Array.isArray(obj.sessions)) return obj.sessions as DaemonSessionRecord[];
    if (obj.current && typeof obj.current === "object") return [obj.current as DaemonSessionRecord];
    if (obj.currentSession && typeof obj.currentSession === "object") {
      return [obj.currentSession as DaemonSessionRecord];
    }
  }
  return [];
}

function timestampOf(session: DaemonSessionRecord | undefined): number {
  const updated = Number(session?.updatedAt ?? session?.createdAt ?? 0);
  return Number.isFinite(updated) ? updated : 0;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Launch the thin TUI — Ink-based text UI that streams chat responses and
 * renders status via RPC calls only. Import dynamically so unit tests don't
 * pull in React.
 */
export async function runThinTUI(options: ThinClientOptions = {}): Promise<void> {
  const [{ default: React }, { Box, Text, useApp, useInput }, { default: TextInput }] =
    await Promise.all([
      import("react"),
      import("ink"),
      import("ink-text-input" as unknown as string).catch(() => ({ default: null })),
    ]);
  type InputComponent = React.ComponentType<{
    value: string;
    onChange: (v: string) => void;
    onSubmit?: () => void;
    placeholder?: string;
  }>;
  const Input = (TextInput as InputComponent | null) ?? null;

  // ink-text-input is a regular dependency now (was previously absent
  // from package.json, which left the thin TUI rendering a "not installed"
  // warning view that the user couldn't dismiss). If it ever fails to load
  // again — e.g. broken install, custom registry — throw so launchOrFallback
  // returns false and src/index.ts falls through to the full Ink runtime
  // instead of trapping the user in a dead screen.
  if (!Input) {
    throw new Error(
      "ink-text-input failed to load — falling back to full runtime " +
        "(set WOTANN_THIN=0 or pass --no-thin to skip the thin client).",
    );
  }

  const client = new ThinRPCClient(options);
  await client.connect();

  const ThinApp = (): React.ReactElement => {
    const [messages, setMessages] = React.useState<Array<{ role: "user" | "agent"; text: string }>>(
      [],
    );
    const [input, setInput] = React.useState("");
    const [streaming, setStreaming] = React.useState(false);
    const [buffer, setBuffer] = React.useState("");
    const app = useApp();

    React.useEffect(() => {
      return client.onStream((ev) => {
        if (ev.params.type === "text") {
          setBuffer((b) => b + ev.params.content);
        } else if (ev.params.type === "done") {
          setBuffer((b) => {
            setMessages((m) => [...m, { role: "agent", text: b }]);
            return "";
          });
          setStreaming(false);
        } else if (ev.params.type === "error") {
          setBuffer("");
          setStreaming(false);
          setMessages((m) => [...m, { role: "agent", text: `[error] ${ev.params.content}` }]);
        }
      });
    }, []);

    useInput((_input, key) => {
      if (key.ctrl && _input === "c") {
        client.disconnect();
        app.exit();
      }
    });

    const submit = React.useCallback(async (): Promise<void> => {
      if (streaming || input.trim().length === 0) return;
      const prompt = input.trim();
      setMessages((m) => [...m, { role: "user", text: prompt }]);
      setInput("");
      setStreaming(true);
      try {
        await client.call("chat.send", {
          prompt,
          stream: true,
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        });
      } catch (err) {
        setMessages((m) => [...m, { role: "agent", text: `[rpc error] ${String(err)}` }]);
        setStreaming(false);
      }
    }, [input, streaming]);

    return React.createElement(
      Box,
      { flexDirection: "column" },
      React.createElement(
        Text,
        { bold: true, color: "cyan" },
        "WOTANN thin client — Ctrl+C to exit",
      ),
      options.sessionId &&
        React.createElement(
          Text,
          { color: "gray" },
          `attached: ${options.sessionId}`,
        ),
      ...messages.map((m, i) =>
        React.createElement(
          Box,
          { key: i, marginTop: 1 },
          React.createElement(
            Text,
            { color: m.role === "user" ? "green" : "white" },
            `${m.role === "user" ? "› " : "  "}${m.text}`,
          ),
        ),
      ),
      streaming &&
        buffer.length > 0 &&
        React.createElement(
          Box,
          { marginTop: 1 },
          React.createElement(Text, { color: "white" }, `  ${buffer}▌`),
        ),
      React.createElement(
        Box,
        { marginTop: 1 },
        React.createElement(Text, { color: "cyan" }, "› "),
        React.createElement(Input, {
          value: input,
          onChange: setInput,
          onSubmit: submit,
          placeholder: "Ask anything (daemon responds)",
        }),
      ),
    );
  };

  // Same guarded gate as every other interactive Ink mount: the thin
  // TUI also calls useInput(), so an unguarded render here would
  // raw-mode-loop and hang under npx/piped stdin. On refusal we return
  // normally so launchOrFallback reports "handled" (guidance already
  // printed) instead of re-mounting the full runtime into the same hang.
  const { refused } = await mountInteractiveInk(React.createElement(ThinApp));
  if (refused) return;
}

/**
 * Top-level entry — detect daemon, fall back to full runtime if needed.
 * Called from src/index.ts when --thin is passed or daemon auto-detected.
 */
export async function launchOrFallback(options: ThinClientOptions = {}): Promise<boolean> {
  const daemonRunning = await detectDaemon(options);
  if (!daemonRunning) return false;
  try {
    await runThinTUI(options);
    return true;
  } catch (err) {
    console.error("[thin-client] fell back to full runtime:", err);
    return false;
  }
}
