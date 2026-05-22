import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable, Writable } from "node:stream";
import { WotannMcpServer, type McpServerInfo, type ToolHostAdapter } from "./mcp-server.js";
import type { SkillRegistry } from "../skills/loader.js";

export interface McpHttpServerOptions {
  readonly info: McpServerInfo;
  readonly adapter: ToolHostAdapter;
  readonly skillRegistry?: SkillRegistry;
  readonly host?: string;
  readonly port?: number;
  readonly allowedOrigins?: readonly string[];
  readonly maxBodyBytes?: number;
}

export interface McpHttpServerHandle {
  readonly server: Server;
  readonly url: string;
  close(): Promise<void>;
}

interface HttpSession {
  readonly id: string;
  readonly server: WotannMcpServer;
  readonly createdAt: number;
  updatedAt: number;
}

export async function startMcpHttpServer(
  options: McpHttpServerOptions,
): Promise<McpHttpServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  const allowedOrigins = new Set(options.allowedOrigins ?? [`http://${host}`, `http://${host}:${port}`]);
  const sessions = new Map<string, HttpSession>();

  const server = createServer(async (req, res) => {
    try {
      if (!isAllowedOrigin(req, allowedOrigins, host)) {
        sendJson(res, 403, { error: "origin-not-allowed" });
        return;
      }
      if (req.method === "POST") {
        await handlePost(req, res, sessions, options, maxBodyBytes);
        return;
      }
      if (req.method === "GET") {
        handleSse(req, res, sessions);
        return;
      }
      sendJson(res, 405, { error: "method-not-allowed" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return {
    server,
    url: `http://${host}:${actualPort}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function handlePost(
  req: IncomingMessage,
  res: ServerResponse,
  sessions: Map<string, HttpSession>,
  options: McpHttpServerOptions,
  maxBodyBytes: number,
): Promise<void> {
  const body = await readBody(req, maxBodyBytes);
  const parsed = JSON.parse(body) as { method?: string };
  const incomingSessionId = req.headers["mcp-session-id"];
  const sessionId = typeof incomingSessionId === "string" ? incomingSessionId : undefined;
  const isInitialize = parsed.method === "initialize";

  let session: HttpSession | undefined;
  if (isInitialize) {
    session = createSession(options);
    sessions.set(session.id, session);
    res.setHeader("Mcp-Session-Id", session.id);
  } else {
    if (!sessionId) {
      sendJson(res, 400, { error: "missing-mcp-session-id" });
      return;
    }
    session = sessions.get(sessionId);
    if (!session) {
      sendJson(res, 401, { error: "invalid-mcp-session-id" });
      return;
    }
  }

  session.updatedAt = Date.now();
  const response = await session.server.handleRequest(body);
  if (response === null) {
    res.writeHead(202).end();
    return;
  }
  res.setHeader("Mcp-Session-Id", session.id);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(response.trim());
}

function handleSse(
  req: IncomingMessage,
  res: ServerResponse,
  sessions: ReadonlyMap<string, HttpSession>,
): void {
  const incomingSessionId = req.headers["mcp-session-id"];
  const sessionId = typeof incomingSessionId === "string" ? incomingSessionId : undefined;
  if (!sessionId || !sessions.has(sessionId)) {
    sendJson(res, 401, { error: "invalid-mcp-session-id" });
    return;
  }
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(`event: ready\ndata: ${JSON.stringify({ sessionId })}\n\n`);
  req.once("close", () => res.end());
}

function createSession(options: McpHttpServerOptions): HttpSession {
  const id = randomUUID();
  return {
    id,
    server: new WotannMcpServer({
      info: options.info,
      adapter: options.adapter,
      skillRegistry: options.skillRegistry,
      stdin: Readable.from([]),
      stdout: new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
    }),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function isAllowedOrigin(
  req: IncomingMessage,
  allowedOrigins: ReadonlySet<string>,
  host: string,
): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string") return false;
  if (allowedOrigins.has(origin)) return true;
  return host === "127.0.0.1" && origin.startsWith("http://127.0.0.1:");
}

async function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > maxBodyBytes) {
      throw new Error(`request body exceeds ${maxBodyBytes} bytes`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function sendJson(res: ServerResponse, statusCode: number, value: unknown): void {
  res.writeHead(statusCode, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}
