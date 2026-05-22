import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  CUA_DRIVER_PROTOCOL_VERSION,
  CuaDriverClient,
  CuaDriverComputerDriver,
  type CuaDriverProcess,
} from "../../src/computer-use/cua-driver-backend.js";

class FakeCuaProcess extends EventEmitter implements CuaDriverProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.emit("exit", 0, null);
    return true;
  }
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const value = read();
    if (value !== undefined) return value;
    await nextTick();
  }
  throw new Error("timed out waiting for fake cua-driver frame");
}

function collectFrames(proc: FakeCuaProcess): unknown[] {
  const frames: unknown[] = [];
  let buffer = "";
  proc.stdin.on("data", (chunk) => {
    buffer += String(chunk);
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) frames.push(JSON.parse(line) as unknown);
    }
  });
  return frames;
}

function writeResponse(proc: FakeCuaProcess, id: number, result: unknown): void {
  proc.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function writeToolResponse(
  proc: FakeCuaProcess,
  id: number,
  result: {
    readonly text?: string;
    readonly image?: string;
    readonly structuredContent?: Readonly<Record<string, unknown>>;
    readonly isError?: boolean;
  },
): void {
  writeResponse(proc, id, {
    content: [
      ...(result.text !== undefined ? [{ type: "text", text: result.text }] : []),
      ...(result.image !== undefined ? [{ type: "image", data: result.image, mimeType: "image/png" }] : []),
    ],
    structuredContent: result.structuredContent,
    isError: result.isError === true,
  });
}

describe("CuaDriverClient", () => {
  it("performs the MCP initialize handshake before tool calls", async () => {
    const proc = new FakeCuaProcess();
    const frames = collectFrames(proc);
    const client = new CuaDriverClient({
      spawnProcess: () => proc,
      requestTimeoutMs: 250,
      initializeTimeoutMs: 250,
    });

    const started = client.start();
    const initialize = (await waitFor(() => frames[0])) as Record<string, unknown>;
    expect(initialize).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: CUA_DRIVER_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "wotann" },
      },
    });
    writeResponse(proc, 1, { protocolVersion: CUA_DRIVER_PROTOCOL_VERSION, capabilities: {} });
    await started;

    const initialized = (await waitFor(() => frames[1])) as Record<string, unknown>;
    expect(initialized).toMatchObject({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
  });

  it("buffers chunked stdout and flattens MCP tool content", async () => {
    const proc = new FakeCuaProcess();
    const frames = collectFrames(proc);
    const client = new CuaDriverClient({
      spawnProcess: () => proc,
      requestTimeoutMs: 250,
      initializeTimeoutMs: 250,
    });

    const started = client.start();
    await waitFor(() => frames[0]);
    writeResponse(proc, 1, { protocolVersion: CUA_DRIVER_PROTOCOL_VERSION, capabilities: {} });
    await started;

    const call = client.callTool("list_windows", { on_screen_only: true });
    const toolCall = (await waitFor(() => frames[2])) as Record<string, unknown>;
    expect(toolCall).toMatchObject({
      id: 2,
      method: "tools/call",
      params: { name: "list_windows", arguments: { on_screen_only: true } },
    });
    const line = `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      result: {
        content: [
          { type: "text", text: '{"ok":true}' },
          { type: "image", data: "aW1n", mimeType: "image/png" },
        ],
        structuredContent: { windows: [] },
        isError: false,
      },
    })}\n`;
    for (const ch of line) proc.stdout.write(ch);

    await expect(call).resolves.toMatchObject({
      data: { ok: true },
      images: ["aW1n"],
      structuredContent: { windows: [] },
      isError: false,
    });
  });

  it("routes overlapping tool responses by JSON-RPC id", async () => {
    const proc = new FakeCuaProcess();
    const frames = collectFrames(proc);
    const client = new CuaDriverClient({
      spawnProcess: () => proc,
      requestTimeoutMs: 250,
      initializeTimeoutMs: 250,
    });
    const started = client.start();
    await waitFor(() => frames[0]);
    writeResponse(proc, 1, { protocolVersion: CUA_DRIVER_PROTOCOL_VERSION, capabilities: {} });
    await started;

    const first = client.callTool("first", {});
    const second = client.callTool("second", {});
    await waitFor(() => frames[3]);
    writeToolResponse(proc, 3, { text: "second-ok" });
    writeToolResponse(proc, 2, { text: "first-ok" });

    await expect(first).resolves.toMatchObject({ data: "first-ok" });
    await expect(second).resolves.toMatchObject({ data: "second-ok" });
  });
});

describe("CuaDriverComputerDriver", () => {
  it("maps global click coordinates to window-local cua-driver coordinates", async () => {
    const proc = new FakeCuaProcess();
    const frames = collectFrames(proc);
    proc.stdin.on("data", () => {
      for (const frame of frames as Record<string, unknown>[]) {
        const id = frame["id"];
        if (typeof id !== "number") continue;
        if (frame["method"] === "initialize" && id === 1) {
          writeResponse(proc, id, { protocolVersion: CUA_DRIVER_PROTOCOL_VERSION, capabilities: {} });
        }
        const params = frame["params"] as Record<string, unknown> | undefined;
        if (frame["method"] === "tools/call" && params?.["name"] === "list_windows") {
          writeToolResponse(proc, id, {
            structuredContent: {
              windows: [
                {
                  app_name: "Safari",
                  pid: 42,
                  window_id: 99,
                  is_on_screen: true,
                  z_index: 0,
                  bounds: { x: 100, y: 200, width: 800, height: 600 },
                },
              ],
            },
          });
        }
        if (frame["method"] === "tools/call" && params?.["name"] === "click") {
          writeToolResponse(proc, id, { text: "clicked" });
        }
      }
    });
    const client = new CuaDriverClient({ spawnProcess: () => proc, requestTimeoutMs: 250 });
    const driver = new CuaDriverComputerDriver({ client, now: () => 1_000 });

    const result = await driver.execute({ type: "click", x: 110, y: 220, button: "left" });
    expect(result.ok).toBe(true);

    const clickFrame = frames
      .filter((frame): frame is Record<string, unknown> => typeof frame === "object" && frame !== null)
      .find((frame) => (frame["params"] as Record<string, unknown> | undefined)?.["name"] === "click");
    expect(clickFrame).toBeDefined();
    expect((clickFrame!["params"] as Record<string, unknown>)["arguments"]).toMatchObject({
      pid: 42,
      x: 10,
      y: 20,
    });
  });

  it("routes open_url through platform bindings instead of cua-driver", async () => {
    const proc = new FakeCuaProcess();
    const frames = collectFrames(proc);
    const driver = new CuaDriverComputerDriver({
      client: new CuaDriverClient({ spawnProcess: () => proc, requestTimeoutMs: 250 }),
      executeDesktopAction: (action) => ({
        success: action.action === "open-url",
        output: action.params["url"] ?? "",
      }),
      now: () => 10,
    });

    const result = await driver.execute({ type: "open_url", url: "https://example.com" });
    expect(result).toMatchObject({ ok: true, output: "https://example.com" });
    expect(frames).toHaveLength(0);
  });

  it("returns an honest error for drag because cua-driver has no drag tool", async () => {
    const proc = new FakeCuaProcess();
    collectFrames(proc);
    const driver = new CuaDriverComputerDriver({
      client: new CuaDriverClient({ spawnProcess: () => proc, requestTimeoutMs: 250 }),
      now: () => 10,
    });

    const result = await driver.execute({
      type: "drag_path",
      path: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("drag is not supported");
  });
});
