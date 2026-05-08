import type { Readable } from "node:stream";
import { createRuntime } from "../core/runtime.js";
import { KairosRPCHandler, type RPCResponse, type RPCStreamEvent } from "./kairos-rpc.js";
import { attachJsonLineReader, serializeJsonLine } from "./transport/jsonl.js";

function isAsyncIterable(value: unknown): value is AsyncGenerator<RPCStreamEvent> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

function requestIdFromLine(line: string): string | number {
  try {
    const parsed = JSON.parse(line) as { id?: unknown };
    return typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : "";
  } catch {
    return "";
  }
}

export async function dispatchJsonRpcLine(
  handler: KairosRPCHandler,
  line: string,
  output: NodeJS.WritableStream,
): Promise<void> {
  try {
    const result = await handler.handleMessage(line);
    if (isAsyncIterable(result)) {
      for await (const event of result) {
        output.write(serializeJsonLine(event));
      }
      return;
    }
    output.write(serializeJsonLine(result));
  } catch (error) {
    const response: RPCResponse = {
      jsonrpc: "2.0",
      id: requestIdFromLine(line),
      error: {
        code: -32603,
        message: error instanceof Error ? error.message : "Internal error",
      },
    };
    output.write(serializeJsonLine(response));
  }
}

export interface JsonlModeOptions {
  readonly cwd?: string;
  readonly stdin?: Readable;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
}

export async function runKairosJsonlMode(options: JsonlModeOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const input = options.stdin ?? process.stdin;
  const output = options.stdout ?? process.stdout;
  const errorOutput = options.stderr ?? process.stderr;

  const runtime = await createRuntime(cwd);
  const handler = new KairosRPCHandler();
  handler.setRuntime(runtime);

  await new Promise<void>((resolve, reject) => {
    const pending = new Set<Promise<void>>();

    const dispatch = (line: string): void => {
      const task = dispatchJsonRpcLine(handler, line, output)
        .catch((error: unknown) => {
          errorOutput.write(
            `[KAIROS JSONL] ${error instanceof Error ? error.message : String(error)}\n`,
          );
        })
        .finally(() => {
          pending.delete(task);
        });
      pending.add(task);
    };

    const detach = attachJsonLineReader(input, {
      onLine: dispatch,
      onEnd: dispatch,
    });

    const finish = (): void => {
      Promise.allSettled([...pending])
        .then(() => resolve())
        .catch(reject);
    };

    input.once("end", finish);
    input.once("error", (error: Error) => {
      detach();
      reject(error);
    });
  }).finally(() => {
    runtime.close();
  });
}
