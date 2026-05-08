import type { Readable } from "node:stream";

export interface JsonLineReaderCallbacks {
  readonly onLine: (line: string) => void;
  readonly onEnd?: (partialLine: string) => void;
}

export function serializeJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

export function attachJsonLineReader(
  input: NodeJS.ReadableStream,
  callbacks: JsonLineReaderCallbacks,
): () => void {
  let buffer = "";

  const readable = input as Readable;
  readable.setEncoding?.("utf8");

  const handleData = (chunk: string | Buffer): void => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");

    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = buffer.slice(0, newlineIndex);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) callbacks.onLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  };

  const handleEnd = (): void => {
    if (buffer.length === 0) return;
    let line = buffer;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    buffer = "";
    if (line.length > 0) callbacks.onEnd?.(line);
  };

  input.on("data", handleData);
  input.on("end", handleEnd);

  return () => {
    input.off("data", handleData);
    input.off("end", handleEnd);
  };
}
