import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { KairosRPCHandler } from "../../src/daemon/kairos-rpc.js";
import { dispatchJsonRpcLine } from "../../src/daemon/jsonl-mode.js";
import { attachJsonLineReader, serializeJsonLine } from "../../src/daemon/transport/jsonl.js";

class CaptureStream extends Writable {
  chunks: string[] = [];

  _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    callback();
  }

  text(): string {
    return this.chunks.join("");
  }
}

describe("JSONL daemon transport", () => {
  it("splits only on LF so unicode line separators stay inside JSON strings", () => {
    const input = new PassThrough();
    const lines: string[] = [];
    attachJsonLineReader(input, { onLine: (line) => lines.push(line) });

    const payload = { text: "alpha\u2028beta\u2029gamma" };
    input.write(`${JSON.stringify(payload)}\n`);
    input.end();

    expect(lines).toEqual([JSON.stringify(payload)]);
    expect(JSON.parse(lines[0]!) as typeof payload).toEqual(payload);
  });

  it("flushes a trailing partial line at EOF", async () => {
    const input = new PassThrough();
    const partials: string[] = [];
    attachJsonLineReader(input, { onLine: () => undefined, onEnd: (line) => partials.push(line) });

    const ended = new Promise<void>((resolve) => input.once("end", () => resolve()));
    input.end(JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }));
    await ended;

    expect(partials).toEqual([JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 })]);
  });

  it("dispatches JSON-RPC requests as one JSON line per response", async () => {
    const handler = new KairosRPCHandler();
    const output = new CaptureStream();

    await dispatchJsonRpcLine(
      handler,
      serializeJsonLine({ jsonrpc: "2.0", method: "ping", id: 7 }).trimEnd(),
      output,
    );

    const response = JSON.parse(output.text().trim()) as {
      jsonrpc: "2.0";
      id: number;
      result: { pong: boolean };
    };
    expect(response.id).toBe(7);
    expect(response.result.pong).toBe(true);
  });
});
