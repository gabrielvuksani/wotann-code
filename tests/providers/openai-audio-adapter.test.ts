/**
 * Tests for `src/providers/openai-audio-adapter.ts`.
 *
 * The adapter replaces five hardcoded `fetch("https://api.openai.com/v1/audio/...")`
 * sites in the voice subsystem with a single provider-agnostic factory.
 * These tests pin the contract:
 *   - `transcribe()` POSTs to `<baseUrl>/audio/transcriptions`
 *   - `synthesize()` POSTs to `<baseUrl>/audio/speech`
 *   - Missing API key yields a clear error message — no silent 401
 *   - Custom `config.baseUrl` overrides PROVIDER_DEFAULTS
 *   - All requests go through the injected `fetchImpl` stub — no live API
 *
 * QB#7: per-call state. Each test instantiates a fresh adapter with a
 * scoped fetch stub; nothing leaks across tests via module state.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createOpenAIAudioAdapter,
  type AudioTranscribeInput,
  type AudioSynthesizeInput,
} from "../../src/providers/openai-audio-adapter.js";
import { PROVIDER_DEFAULTS } from "../../src/providers/model-defaults.js";

interface CapturedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly bodyKind: "form-data" | "json" | "other";
  readonly bodyJson?: Record<string, unknown>;
  readonly bodyFormEntries?: ReadonlyArray<readonly [string, unknown]>;
}

// Capture into a per-test array so we can assert exactly what got sent.
function makeFetchCapture(
  responder: (req: CapturedRequest) => {
    readonly status: number;
    readonly bodyJson?: unknown;
    readonly bodyBytes?: Uint8Array;
    readonly bodyText?: string;
  },
): { fetchImpl: typeof fetch; captured: CapturedRequest[] } {
  const captured: CapturedRequest[] = [];

  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = normalizeHeaders(init?.headers);

    let bodyKind: CapturedRequest["bodyKind"] = "other";
    let bodyJson: Record<string, unknown> | undefined;
    let bodyFormEntries: Array<readonly [string, unknown]> | undefined;

    const rawBody = init?.body;
    if (rawBody instanceof FormData) {
      bodyKind = "form-data";
      bodyFormEntries = Array.from(rawBody.entries()).map(
        ([k, v]) => [k, v] as const,
      );
    } else if (typeof rawBody === "string") {
      try {
        bodyJson = JSON.parse(rawBody) as Record<string, unknown>;
        bodyKind = "json";
      } catch {
        // Leave as "other".
      }
    }

    const req: CapturedRequest = bodyJson !== undefined
      ? { url, method, headers, bodyKind, bodyJson }
      : bodyFormEntries !== undefined
        ? { url, method, headers, bodyKind, bodyFormEntries }
        : { url, method, headers, bodyKind };
    captured.push(req);

    const r = responder(req);
    if (r.bodyBytes) {
      return new Response(r.bodyBytes, { status: r.status });
    }
    if (r.bodyJson !== undefined) {
      return new Response(JSON.stringify(r.bodyJson), {
        status: r.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(r.bodyText ?? "", { status: r.status });
  }) as unknown as typeof fetch;

  return { fetchImpl, captured };
}

function normalizeHeaders(h: RequestInit["headers"] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  if (h instanceof Headers) {
    h.forEach((v, k) => (out[k.toLowerCase()] = v));
    return out;
  }
  if (Array.isArray(h)) {
    for (const [k, v] of h) out[k.toLowerCase()] = v;
    return out;
  }
  for (const [k, v] of Object.entries(h as Record<string, string>)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

// Most tests want a known API key. The "missing API key" tests scrub it.
function withTestApiKey(value: string | undefined): () => void {
  const previous = process.env["OPENAI_API_KEY"];
  if (value === undefined) {
    delete process.env["OPENAI_API_KEY"];
  } else {
    process.env["OPENAI_API_KEY"] = value;
  }
  return () => {
    if (previous === undefined) {
      delete process.env["OPENAI_API_KEY"];
    } else {
      process.env["OPENAI_API_KEY"] = previous;
    }
  };
}

describe("openai-audio-adapter — transcribe()", () => {
  let restoreEnv: () => void;

  beforeEach(() => {
    restoreEnv = withTestApiKey("sk-test-key");
  });

  afterEach(() => {
    restoreEnv();
  });

  it("POSTs to <baseUrl>/audio/transcriptions with the canonical base URL", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "hello world", language: "en", duration: 1.5 },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    const input: AudioTranscribeInput = {
      audio: new Uint8Array([0x52, 0x49, 0x46, 0x46]), // "RIFF" header bytes
      model: "whisper-1",
    };
    const result = await adapter.transcribe(input);

    expect(captured).toHaveLength(1);
    const req = captured[0]!;
    // The base URL must resolve from PROVIDER_DEFAULTS["openai"].baseUrl
    // — anchor that explicitly so a future drop of the registry entry
    // gets caught here.
    const expectedBase = PROVIDER_DEFAULTS["openai"]?.baseUrl ?? "https://api.openai.com/v1";
    expect(req.url).toBe(`${expectedBase}/audio/transcriptions`);
    expect(req.method).toBe("POST");
    expect(req.headers["authorization"]).toBe("Bearer sk-test-key");
    expect(req.bodyKind).toBe("form-data");

    expect(result.text).toBe("hello world");
    expect(result.language).toBe("en");
    expect(result.durationMs).toBe(1500);
  });

  it("honours a custom baseUrl from config", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "from gateway" },
    }));
    const adapter = createOpenAIAudioAdapter({
      fetchImpl,
      baseUrl: "https://gateway.example.com/openai-v1",
    });

    await adapter.transcribe({
      audio: new Uint8Array([0]),
    });

    expect(captured[0]!.url).toBe(
      "https://gateway.example.com/openai-v1/audio/transcriptions",
    );
  });

  it("strips a trailing slash from a custom baseUrl so we never produce //audio/...", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "ok" },
    }));
    const adapter = createOpenAIAudioAdapter({
      fetchImpl,
      baseUrl: "https://gateway.example.com/v1/",
    });

    await adapter.transcribe({ audio: new Uint8Array([0]) });

    expect(captured[0]!.url).toBe("https://gateway.example.com/v1/audio/transcriptions");
    expect(captured[0]!.url).not.toContain("//audio/");
  });

  it("includes language hint and model fields in the multipart body", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "bonjour", language: "fr" },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await adapter.transcribe({
      audio: new Uint8Array([0xff, 0xfb]),
      model: "whisper-2-future",
      language: "fr",
    });

    const entries = captured[0]!.bodyFormEntries!;
    const map = new Map(entries.map(([k, v]) => [k, v] as const));
    expect(map.get("model")).toBe("whisper-2-future");
    expect(map.get("language")).toBe("fr");
    expect(map.get("response_format")).toBe("verbose_json");
    // The `file` part must exist as a Blob-shaped object.
    expect(map.has("file")).toBe(true);
  });

  it("accepts a Blob directly without re-wrapping", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "blob-direct" },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" });
    const result = await adapter.transcribe({ audio: blob });
    expect(result.text).toBe("blob-direct");

    const entries = captured[0]!.bodyFormEntries!;
    expect(entries.some(([k]) => k === "file")).toBe(true);
  });

  it("throws a clear error when no API key is reachable (no env, no config)", async () => {
    restoreEnv();
    restoreEnv = withTestApiKey(undefined);
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "should never run" },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await expect(
      adapter.transcribe({ audio: new Uint8Array([0]) }),
    ).rejects.toThrow(/no API key/i);
    // Honest failure: no network call attempted.
    expect(captured).toHaveLength(0);
  });

  it("surfaces non-OK upstream status as an error with the status code", async () => {
    const { fetchImpl } = makeFetchCapture(() => ({
      status: 429,
      bodyText: "Rate limit exceeded",
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await expect(
      adapter.transcribe({ audio: new Uint8Array([0]) }),
    ).rejects.toThrow(/429/);
  });

  it("falls back to env OPENAI_API_KEY when config.apiKey is omitted", async () => {
    restoreEnv();
    restoreEnv = withTestApiKey("sk-env-key");

    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "ok" },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await adapter.transcribe({ audio: new Uint8Array([0]) });
    expect(captured[0]!.headers["authorization"]).toBe("Bearer sk-env-key");
  });

  it("re-reads OPENAI_API_KEY on each call so a key set after construction still works", async () => {
    restoreEnv();
    restoreEnv = withTestApiKey(undefined);

    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "ok" },
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });
    // No key yet — first call should reject.
    await expect(adapter.transcribe({ audio: new Uint8Array([0]) })).rejects.toThrow(
      /no API key/i,
    );

    // Now set the key and the same adapter instance should succeed.
    process.env["OPENAI_API_KEY"] = "sk-late-key";
    await adapter.transcribe({ audio: new Uint8Array([0]) });
    expect(captured).toHaveLength(1);
    expect(captured[0]!.headers["authorization"]).toBe("Bearer sk-late-key");
  });
});

describe("openai-audio-adapter — synthesize()", () => {
  let restoreEnv: () => void;

  beforeEach(() => {
    restoreEnv = withTestApiKey("sk-test-key");
  });

  afterEach(() => {
    restoreEnv();
  });

  it("POSTs to <baseUrl>/audio/speech with a JSON body and returns the raw bytes", async () => {
    const fakeMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x44, 0x00, 0x00]);
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyBytes: fakeMp3,
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    const input: AudioSynthesizeInput = {
      text: "hello world",
      voice: "nova",
      model: "tts-1-hd",
      format: "mp3",
    };
    const bytes = await adapter.synthesize(input);

    expect(captured).toHaveLength(1);
    const req = captured[0]!;
    const expectedBase = PROVIDER_DEFAULTS["openai"]?.baseUrl ?? "https://api.openai.com/v1";
    expect(req.url).toBe(`${expectedBase}/audio/speech`);
    expect(req.method).toBe("POST");
    expect(req.headers["authorization"]).toBe("Bearer sk-test-key");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.bodyKind).toBe("json");
    expect(req.bodyJson).toMatchObject({
      model: "tts-1-hd",
      input: "hello world",
      voice: "nova",
      response_format: "mp3",
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual(Array.from(fakeMp3));
  });

  it("defaults model=tts-1, voice=alloy, format=mp3 when caller omits them", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyBytes: new Uint8Array([0]),
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await adapter.synthesize({ text: "hi" });

    expect(captured[0]!.bodyJson).toMatchObject({
      model: "tts-1",
      input: "hi",
      voice: "alloy",
      response_format: "mp3",
    });
  });

  it("honours a custom baseUrl on synthesize() as well as transcribe()", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyBytes: new Uint8Array([0]),
    }));
    const adapter = createOpenAIAudioAdapter({
      fetchImpl,
      baseUrl: "https://gateway.example.com/proxy",
    });

    await adapter.synthesize({ text: "hi" });

    expect(captured[0]!.url).toBe("https://gateway.example.com/proxy/audio/speech");
  });

  it("throws when no API key is reachable", async () => {
    restoreEnv();
    restoreEnv = withTestApiKey(undefined);
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyBytes: new Uint8Array([0]),
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await expect(adapter.synthesize({ text: "hi" })).rejects.toThrow(/no API key/i);
    expect(captured).toHaveLength(0);
  });

  it("surfaces non-OK upstream status with the status code", async () => {
    const { fetchImpl } = makeFetchCapture(() => ({
      status: 503,
      bodyText: "Service unavailable",
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    await expect(adapter.synthesize({ text: "hi" })).rejects.toThrow(/503/);
  });

  it("includes optional speed param only when caller passes one (no spurious default)", async () => {
    const { fetchImpl, captured } = makeFetchCapture(() => ({
      status: 200,
      bodyBytes: new Uint8Array([0]),
    }));
    const adapter = createOpenAIAudioAdapter({ fetchImpl });

    // No speed -> field absent.
    await adapter.synthesize({ text: "default-speed" });
    expect(Object.keys(captured[0]!.bodyJson!)).not.toContain("speed");

    // Explicit speed -> field present.
    await adapter.synthesize({ text: "fast", speed: 1.25 });
    expect(captured[1]!.bodyJson).toMatchObject({ speed: 1.25 });
  });
});

describe("openai-audio-adapter — config isolation (QB#7)", () => {
  let restoreEnv: () => void;
  beforeEach(() => {
    restoreEnv = withTestApiKey("sk-test-key");
  });
  afterEach(() => {
    restoreEnv();
  });

  it("two adapters with different baseUrls do not leak config across each other", async () => {
    const { fetchImpl: f1, captured: c1 } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "a" },
    }));
    const { fetchImpl: f2, captured: c2 } = makeFetchCapture(() => ({
      status: 200,
      bodyJson: { text: "b" },
    }));
    const a = createOpenAIAudioAdapter({ fetchImpl: f1, baseUrl: "https://a.example/v1" });
    const b = createOpenAIAudioAdapter({ fetchImpl: f2, baseUrl: "https://b.example/v1" });

    await a.transcribe({ audio: new Uint8Array([0]) });
    await b.transcribe({ audio: new Uint8Array([0]) });

    expect(c1[0]!.url).toBe("https://a.example/v1/audio/transcriptions");
    expect(c2[0]!.url).toBe("https://b.example/v1/audio/transcriptions");
  });
});
