/**
 * Streaming parser facade for Codex apply_patch DSL.
 *
 * The underlying grammar remains `parsePatch`; this wrapper lets model
 * streams feed token chunks incrementally and emits exactly one parse result
 * once `*** End Patch` arrives.
 */

import { parsePatch, type ParseResult } from "./apply-patch-dsl.js";

export type ApplyPatchStreamEvent =
  | { readonly kind: "pending"; readonly bytesBuffered: number }
  | { readonly kind: "parsed"; readonly result: ParseResult; readonly bytesBuffered: number }
  | { readonly kind: "error"; readonly error: string; readonly bytesBuffered: number };

export interface ApplyPatchStreamParserOptions {
  readonly maxBytes?: number;
}

const END_MARKER = "*** End Patch";
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export class ApplyPatchStreamParser {
  private readonly maxBytes: number;
  private buffer = "";
  private completed = false;

  constructor(options: ApplyPatchStreamParserOptions = {}) {
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  push(chunk: string): ApplyPatchStreamEvent {
    if (this.completed) {
      return {
        kind: "error",
        error: "apply_patch stream already completed",
        bytesBuffered: this.buffer.length,
      };
    }
    if (typeof chunk !== "string" || chunk.length === 0) {
      return { kind: "pending", bytesBuffered: this.buffer.length };
    }
    if (this.buffer.length + chunk.length > this.maxBytes) {
      this.completed = true;
      return {
        kind: "error",
        error: `apply_patch stream exceeded maxBytes=${this.maxBytes}`,
        bytesBuffered: this.buffer.length,
      };
    }
    this.buffer += chunk;
    const endIndex = this.buffer.indexOf(END_MARKER);
    if (endIndex < 0) return { kind: "pending", bytesBuffered: this.buffer.length };

    const source = this.buffer.slice(0, endIndex + END_MARKER.length);
    this.completed = true;
    return {
      kind: "parsed",
      result: parsePatch(source),
      bytesBuffered: this.buffer.length,
    };
  }

  snapshot(): string {
    return this.buffer;
  }

  reset(): void {
    this.buffer = "";
    this.completed = false;
  }
}

export function parsePatchStream(
  chunks: readonly string[],
  options: ApplyPatchStreamParserOptions = {},
): ApplyPatchStreamEvent {
  const parser = new ApplyPatchStreamParser(options);
  let event: ApplyPatchStreamEvent = { kind: "pending", bytesBuffered: 0 };
  for (const chunk of chunks) {
    event = parser.push(chunk);
    if (event.kind !== "pending") return event;
  }
  return event;
}
