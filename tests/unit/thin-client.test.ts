import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThinRPCClient, type ThinStreamEvent } from "../../src/cli/thin-client.js";

describe("ThinRPCClient", () => {
  let previousWotannHome: string | undefined;
  let tempHome = "";

  afterEach(async () => {
    if (previousWotannHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = previousWotannHome;
    }
    previousWotannHome = undefined;
    if (tempHome) rmSync(tempHome, { recursive: true, force: true });
    tempHome = "";
  });

  it("dispatches daemon stream.* frames to stream listeners", async () => {
    const client = new ThinRPCClient();
    const eventPromise = new Promise<ThinStreamEvent>((resolve) => {
      client.onStream(resolve);
    });
    (client as unknown as { processFrame(raw: string): void }).processFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "stream.text",
        params: {
          type: "text",
          content: "hello from daemon",
          sessionId: "sess-1",
          provider: "codex",
          model: "gpt-5.3-codex",
        },
      }),
    );

    const event = await eventPromise;

    expect(event.method).toBe("stream.text");
    expect(event.params.content).toBe("hello from daemon");
  });

  it("sends the daemon session token as params.authToken", async () => {
    const client = new ThinRPCClient({ token: "session-secret" });
    let written = "";
    (client as unknown as { socket: { write: (frame: string) => void } }).socket = {
      write(frame: string) {
        written = frame;
        setTimeout(() => {
          (client as unknown as { processFrame(raw: string): void }).processFrame(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          );
        }, 0);
      },
    };

    await client.call("chat.send", { prompt: "hello" });

    const frame = JSON.parse(written) as {
      params?: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    };
    expect(frame.params?.["authToken"]).toBe("session-secret");
    expect(frame._meta).toBeUndefined();
  });

  it("reads the daemon session token by default for local IPC calls", async () => {
    previousWotannHome = process.env["WOTANN_HOME"];
    tempHome = mkdtempSync(join(tmpdir(), "wotann-thin-home-"));
    process.env["WOTANN_HOME"] = tempHome;
    mkdirSync(tempHome, { recursive: true });
    writeFileSync(
      join(tempHome, "session-token.json"),
      JSON.stringify({ token: "file-session-token", createdAt: Date.now(), pid: process.pid }),
    );

    const client = new ThinRPCClient();
    let written = "";
    (client as unknown as { socket: { write: (frame: string) => void } }).socket = {
      write(frame: string) {
        written = frame;
        setTimeout(() => {
          (client as unknown as { processFrame(raw: string): void }).processFrame(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }),
          );
        }, 0);
      },
    };

    await client.call("chat.send", { prompt: "hello" });

    const frame = JSON.parse(written) as { params?: Record<string, unknown> };
    expect(frame.params?.["authToken"]).toBe("file-session-token");
  });

  it("resolves streaming calls when stream.done arrives", async () => {
    const client = new ThinRPCClient({ token: "session-secret" });
    (client as unknown as { socket: { write: (_frame: string) => void } }).socket = {
      write() {
        setTimeout(() => {
          (client as unknown as { processFrame(raw: string): void }).processFrame(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "stream.done",
              params: { type: "done", content: "", sessionId: "sess-1" },
            }),
          );
        }, 0);
      },
    };

    await expect(client.call("chat.send", { prompt: "hello", stream: true })).resolves.toEqual({
      ok: true,
      done: true,
    });
  });

  it("times out unanswered daemon RPC calls and clears the pending request", async () => {
    const client = new ThinRPCClient({
      token: "session-secret",
      requestTimeoutMs: 10,
    } as ConstructorParameters<typeof ThinRPCClient>[0] & { requestTimeoutMs: number });
    (client as unknown as { socket: { write: (_frame: string) => void } }).socket = {
      write() {
        // Simulate a wedged daemon: socket accepts the frame but never replies.
      },
    };

    const result = await Promise.race([
      client.call("file.list").then(
        () => "resolved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("test timed out"), 80)),
    ]);

    expect(result).toBe("RPC timeout: file.list");
    expect((client as unknown as { pending: Map<unknown, unknown> }).pending.size).toBe(0);
  });

  it("destroys the IPC socket on disconnect so short-lived commands can exit", () => {
    const client = new ThinRPCClient();
    let ended = false;
    let destroyed = false;
    (client as unknown as { socket: { end: () => void; destroy: () => void } }).socket = {
      end() {
        ended = true;
      },
      destroy() {
        destroyed = true;
      },
    };

    client.disconnect();

    expect(ended).toBe(true);
    expect(destroyed).toBe(true);
  });
});
