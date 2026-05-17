/**
 * OpenAI Audio Adapter — provider-agnostic STT / TTS over the OpenAI
 * REST audio API.
 *
 * Why this file exists
 * ────────────────────
 * Before this adapter landed, five voice-subsystem call-sites
 * (voice-pipeline.ts, voice-mode.ts × 2, tts-engine.ts, stt-detector.ts)
 * each opened a hardcoded `fetch("https://api.openai.com/v1/audio/...")`
 * with their own bespoke Bearer-auth wiring and their own bespoke
 * "no key? sorry, here's a confusing empty response" pseudo-fallback.
 *
 * That violated WOTANN's One Rule from soul.md: "the harness amplifies,
 * never degrades" — corollary: no model/vendor hardcoding outside the
 * provider registry. It also meant that pointing the voice subsystem at
 * an OpenAI-compatible audio gateway (Azure OpenAI, Together, Cloudflare
 * AI Gateway, an internal proxy) required 5 simultaneous edits across
 * the voice tree — exactly the kind of "many places to break" pattern
 * the provider registry exists to prevent.
 *
 * Design
 * ──────
 * - One typed factory `createOpenAIAudioAdapter(config?)` returns an
 *   object exposing `transcribe()` and `synthesize()`. Per-call state
 *   only — no module-globals — so two callers can hold two adapters
 *   pointed at two endpoints without leaking config (QB#7).
 * - Base URL resolves in this priority order:
 *     1. config.baseUrl explicitly passed by caller
 *     2. PROVIDER_DEFAULTS["openai"]?.baseUrl  (single source of truth)
 *     3. "https://api.openai.com/v1"           (last-resort literal)
 *   Step (3) is the ONLY legal hardcode of the OpenAI audio host in
 *   the entire repo. A grep for `api.openai.com/v1/audio` under src/
 *   must return zero hits outside this file.
 * - Honest failure (QB#6): if no API key is reachable (neither passed
 *   nor in `process.env.OPENAI_API_KEY`), `transcribe()` and
 *   `synthesize()` reject with a clear, user-actionable message
 *   ("OpenAI audio adapter: no API key (pass config.apiKey or set
 *   OPENAI_API_KEY)"). They never silently 401, never return an
 *   empty-string transcript that looks like success.
 * - All inputs and outputs are `readonly` (QB#1 immutability).
 * - `fetchImpl` is a constructor-time shim hook used by tests; runtime
 *   defaults to `globalThis.fetch`.
 */

import { PROVIDER_DEFAULTS } from "./model-defaults.js";

// ── Public types ─────────────────────────────────────────────────────────

/**
 * Audio body for transcription. The existing voice files all wrap a
 * `Buffer`/`Uint8Array` into a `Blob` before POSTing; either accepts a
 * fresh Blob from a browser MediaRecorder, so both inputs are supported
 * here. We resolve to a Blob internally before composing the FormData.
 */
export interface AudioTranscribeInput {
  readonly audio: Blob | Uint8Array;
  /** Whisper model id. Defaults to the canonical `whisper-1`. */
  readonly model?: string;
  /** ISO 639-1 language hint (e.g. `"en"`). Optional — Whisper auto-detects. */
  readonly language?: string;
  /** MIME type for the audio. Defaults to `audio/wav`. */
  readonly mimeType?: string;
  /** Filename Whisper sees in the multipart upload. Defaults to `audio.wav`. */
  readonly filename?: string;
}

export interface AudioTranscribeResult {
  readonly text: string;
  /** Duration in milliseconds when the API reports `verbose_json.duration`. */
  readonly durationMs?: number;
  /** Detected language code when the API reports it. */
  readonly language?: string;
}

export interface AudioSynthesizeInput {
  readonly text: string;
  /** Voice id. OpenAI ships `alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`. */
  readonly voice?: string;
  /** Model id. Defaults to `tts-1`. */
  readonly model?: string;
  /** Output container. Defaults to `mp3`. */
  readonly format?: "mp3" | "wav" | "opus" | "aac" | "flac";
  /** Playback speed 0.25–4.0. Defaults to 1.0 (OpenAI's own default). */
  readonly speed?: number;
}

export interface OpenAIAudioConfig {
  /** Base URL — defaults to PROVIDER_DEFAULTS["openai"]?.baseUrl, then
   *  the canonical literal `https://api.openai.com/v1`. The literal
   *  exists once, here, as a last-resort fallback for a malformed
   *  PROVIDER_DEFAULTS table — every other site reads through this
   *  adapter and ultimately through PROVIDER_DEFAULTS. */
  readonly baseUrl?: string;
  /** API key. Falls back to `process.env.OPENAI_API_KEY`. */
  readonly apiKey?: string;
  /** Fetch implementation override. Defaults to `globalThis.fetch`.
   *  Tests pass a stub so we can assert URLs/headers/bodies without
   *  hitting the live API. */
  readonly fetchImpl?: typeof fetch;
}

export interface OpenAIAudioAdapter {
  transcribe(input: AudioTranscribeInput): Promise<AudioTranscribeResult>;
  synthesize(input: AudioSynthesizeInput): Promise<Uint8Array>;
}

// ── Internal helpers ─────────────────────────────────────────────────────

/**
 * Canonical fallback base URL — only consulted when both `config.baseUrl`
 * and `PROVIDER_DEFAULTS["openai"]?.baseUrl` are missing. This is the
 * single legal occurrence of the literal in the repo's runtime code paths
 * outside the provider registry itself; the grep gate in CI enforces it.
 */
const FALLBACK_BASE_URL = "https://api.openai.com/v1";

/**
 * Default Whisper STT model. OpenAI has not deprecated `whisper-1` and
 * it remains the only audio transcription model on the public API as of
 * 2026-05. Centralised here so a future bump (e.g. whisper-2) lands in
 * one place.
 */
const DEFAULT_STT_MODEL = "whisper-1";

/**
 * Default TTS model. `tts-1` is the realtime tier; `tts-1-hd` is higher
 * quality but slower. We pick the realtime tier so voice mode feels
 * snappy by default — callers wanting HD pass `model: "tts-1-hd"`.
 */
const DEFAULT_TTS_MODEL = "tts-1";

/**
 * Resolve the base URL. Caller-supplied value wins; then the provider
 * registry; then the canonical literal. Trailing slashes are normalised
 * so concatenations never produce `//audio/...`.
 */
function resolveBaseUrl(configured?: string): string {
  const fromRegistry = PROVIDER_DEFAULTS["openai"]?.baseUrl;
  const raw = configured ?? fromRegistry ?? FALLBACK_BASE_URL;
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

/**
 * Resolve the API key. Caller-supplied value wins; otherwise read
 * `OPENAI_API_KEY` from the per-call process.env snapshot (NOT cached
 * at module load — that would defeat tests that set the env right
 * before instantiating the adapter, and QB#7 says no module-globals).
 */
function resolveApiKey(configured?: string): string | undefined {
  if (configured && configured.length > 0) return configured;
  const envKey = process.env["OPENAI_API_KEY"];
  return envKey && envKey.length > 0 ? envKey : undefined;
}

/**
 * Normalise the audio payload to a `Blob`. The OpenAI multipart upload
 * accepts a Blob with a sensible MIME so Whisper sniffs the container
 * correctly; passing a raw `Uint8Array` would lose the type hint.
 *
 * The `Buffer.from(audio)` re-wrap is intentional. Node's `Blob`
 * constructor's `BlobPart` requires `Uint8Array<ArrayBuffer>` (not
 * `ArrayBufferLike`); a bare `Uint8Array` produced upstream may be
 * backed by `SharedArrayBuffer` which the strict DOM signature rejects.
 * Buffer.from() guarantees a freshly-typed Buffer<ArrayBuffer> view over
 * the same bytes — semantically a no-op for the wire, type-safe at the
 * boundary.
 */
function toBlob(audio: Blob | Uint8Array, mimeType: string): Blob {
  if (audio instanceof Blob) return audio;
  return new Blob([Buffer.from(audio)], { type: mimeType });
}

/**
 * Compose a clear, copy-pasteable error message that tells the user
 * exactly what's missing. Surfaced verbatim to the UI by call-sites.
 */
function noApiKeyError(): Error {
  return new Error("OpenAI audio adapter: no API key (pass config.apiKey or set OPENAI_API_KEY)");
}

// ── Factory ──────────────────────────────────────────────────────────────

/**
 * Build an adapter bound to a particular base URL + API key + fetch impl.
 * The returned object's methods close over the resolved config — no
 * mutation, no shared module state.
 */
export function createOpenAIAudioAdapter(config?: OpenAIAudioConfig): OpenAIAudioAdapter {
  const baseUrl = resolveBaseUrl(config?.baseUrl);
  const fetchImpl: typeof fetch = config?.fetchImpl ?? globalThis.fetch;
  // Don't resolve apiKey eagerly — re-read on each call so a key set
  // AFTER adapter construction (e.g. by a credential pool) still works.
  const configuredKey = config?.apiKey;

  return {
    async transcribe(input: AudioTranscribeInput): Promise<AudioTranscribeResult> {
      const apiKey = resolveApiKey(configuredKey);
      if (!apiKey) throw noApiKeyError();

      const mimeType = input.mimeType ?? "audio/wav";
      const filename = input.filename ?? "audio.wav";
      const blob = toBlob(input.audio, mimeType);

      const form = new FormData();
      form.append("file", blob, filename);
      form.append("model", input.model ?? DEFAULT_STT_MODEL);
      if (input.language) form.append("language", input.language);
      form.append("response_format", "verbose_json");

      const response = await fetchImpl(`${baseUrl}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });

      if (!response.ok) {
        // Surface the upstream status as part of the error so the UI
        // can show "OpenAI audio: 429 Too Many Requests" instead of a
        // mute empty string.
        const detail = await response.text().catch(() => "");
        throw new Error(
          `OpenAI audio transcribe failed: ${response.status}${detail ? ` ${detail}` : ""}`,
        );
      }

      const data = (await response.json()) as {
        text?: string;
        language?: string;
        duration?: number;
      };

      const result: AudioTranscribeResult = {
        text: data.text ?? "",
        ...(typeof data.duration === "number"
          ? { durationMs: Math.round(data.duration * 1000) }
          : {}),
        ...(typeof data.language === "string" ? { language: data.language } : {}),
      };
      return result;
    },

    async synthesize(input: AudioSynthesizeInput): Promise<Uint8Array> {
      const apiKey = resolveApiKey(configuredKey);
      if (!apiKey) throw noApiKeyError();

      const body = {
        model: input.model ?? DEFAULT_TTS_MODEL,
        input: input.text,
        voice: input.voice ?? "alloy",
        response_format: input.format ?? "mp3",
        ...(typeof input.speed === "number" ? { speed: input.speed } : {}),
      } as const;

      const response = await fetchImpl(`${baseUrl}/audio/speech`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `OpenAI audio synthesize failed: ${response.status}${detail ? ` ${detail}` : ""}`,
        );
      }

      const arrayBuffer = await response.arrayBuffer();
      return new Uint8Array(arrayBuffer);
    },
  };
}
