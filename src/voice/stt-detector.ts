/**
 * STT Detector — Speech-to-Text with explicit user credentials.
 *
 * Provider cascade (in priority order):
 *   1. OpenAI Whisper API (cloud, requires OPENAI_API_KEY)
 *   2. Deepgram API (cloud, requires DEEPGRAM_API_KEY)
 *
 * Historical local and anonymous backends remain as compatibility type names
 * until the subtraction milestone, but executable selection fails closed.
 */

import { readFileSync } from "node:fs";
import { createOpenAIAudioAdapter } from "../providers/openai-audio-adapter.js";

// ── Types ───────────────────────────────────────────────

export type STTProviderType =
  | "web-speech-api"
  | "system"
  | "whisper-local"
  | "whisper-cloud"
  | "deepgram";

export interface STTDetectorConfig {
  readonly language: string;
  readonly continuous: boolean;
  readonly interimResults: boolean;
  readonly maxAlternatives: number;
  readonly silenceTimeoutMs: number;
  readonly maxRecordingMs: number;
  readonly whisperModelSize: "tiny" | "base" | "small" | "medium" | "large";
}

export interface STTTranscription {
  readonly text: string;
  readonly confidence: number;
  readonly language: string;
  readonly isFinal: boolean;
  readonly alternatives: readonly string[];
  readonly durationMs: number;
  readonly provider: STTProviderType;
}

export interface STTCapabilities {
  readonly provider: STTProviderType;
  readonly available: boolean;
  readonly requiresApiKey: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsInterim: boolean;
  readonly offline: boolean;
}

export type STTEventType = "start" | "result" | "interim" | "end" | "error" | "silence";

export interface STTEvent {
  readonly type: STTEventType;
  readonly transcription?: STTTranscription;
  readonly error?: string;
  readonly timestamp: number;
}

type STTEventListener = (event: STTEvent) => void;

// ── Constants ───────────────────────────────────────────

const DEFAULT_CONFIG: STTDetectorConfig = {
  language: "en-US",
  continuous: false,
  interimResults: true,
  maxAlternatives: 3,
  silenceTimeoutMs: 1500,
  maxRecordingMs: 60_000,
  whisperModelSize: "base",
};

// ── STT Detector ────────────────────────────────────────

export class STTDetector {
  private readonly config: STTDetectorConfig;
  private activeProvider: STTProviderType | null = null;
  private listening = false;
  private readonly listeners: Map<STTEventType, STTEventListener[]> = new Map();

  // Web Speech API state (lives in the webview/browser context)
  private recognition: unknown | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config?: Partial<STTDetectorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  // ── Provider Detection ──────────────────────────────────

  /**
   * Detect the best available STT provider.
   * Uses only remote processors authenticated by the user.
   */
  detectProvider(): STTProviderType | null {
    if (this.activeProvider) return this.activeProvider;

    // Remote inference only: the user pays the lab.
    if (process.env["OPENAI_API_KEY"]) {
      this.activeProvider = "whisper-cloud";
      return "whisper-cloud";
    }

    if (process.env["DEEPGRAM_API_KEY"]) {
      this.activeProvider = "deepgram";
      return "deepgram";
    }

    return null;
  }

  /**
   * List all available providers and their capabilities.
   */
  listCapabilities(): readonly STTCapabilities[] {
    const caps: STTCapabilities[] = [];

    caps.push({
      provider: "web-speech-api",
      available: false,
      requiresApiKey: false,
      supportsStreaming: true,
      supportsInterim: true,
      offline: false, // Chrome requires network; some browsers work offline
    });

    caps.push({
      provider: "system",
      available: false,
      requiresApiKey: false,
      supportsStreaming: false,
      supportsInterim: false,
      offline: true,
    });

    caps.push({
      provider: "whisper-local",
      available: false,
      requiresApiKey: false,
      supportsStreaming: false,
      supportsInterim: false,
      offline: true,
    });

    caps.push({
      provider: "whisper-cloud",
      available: !!process.env["OPENAI_API_KEY"],
      requiresApiKey: true,
      supportsStreaming: false,
      supportsInterim: false,
      offline: false,
    });

    caps.push({
      provider: "deepgram",
      available: !!process.env["DEEPGRAM_API_KEY"],
      requiresApiKey: true,
      supportsStreaming: true,
      supportsInterim: true,
      offline: false,
    });

    return caps;
  }

  // ── Listening Control ───────────────────────────────────

  /**
   * Start listening for speech.
   * In the webview context, this uses the Web Speech API with real-time
   * interim results and silence detection.
   * In the Node.js context, this records audio and transcribes with the
   * best available backend.
   */
  startListening(): boolean {
    const provider = this.detectProvider();
    if (!provider) return false;

    this.listening = true;
    this.emit({ type: "start", timestamp: Date.now() });

    if (provider === "web-speech-api") {
      return this.startWebSpeechAPI();
    }

    // For non-streaming providers, the actual transcription happens
    // when transcribeAudio() is called with a recorded audio file.
    return true;
  }

  /**
   * Stop listening and finalize any pending transcription.
   */
  stopListening(): void {
    this.listening = false;

    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }

    if (
      this.recognition &&
      typeof (this.recognition as { stop?: () => void }).stop === "function"
    ) {
      (this.recognition as { stop: () => void }).stop();
    }

    this.emit({ type: "end", timestamp: Date.now() });
  }

  isListening(): boolean {
    return this.listening;
  }

  getActiveProvider(): STTProviderType | null {
    return this.activeProvider;
  }

  // ── Transcription ───────────────────────────────────────

  /**
   * Transcribe an audio file using the best available provider.
   * For push-to-talk: record audio first, then call this method.
   */
  async transcribeAudio(audioPath: string): Promise<STTTranscription> {
    const provider = this.detectProvider();
    if (!provider) {
      return emptyTranscription("No STT provider available", "web-speech-api");
    }

    switch (provider) {
      case "whisper-local":
        return this.transcribeWhisperLocal();
      case "whisper-cloud":
        return this.transcribeWhisperCloud(audioPath);
      case "deepgram":
        return this.transcribeDeepgram(audioPath);
      case "system":
        return this.transcribeSystem(audioPath);
      case "web-speech-api":
        return emptyTranscription(
          "Anonymous Web Speech API inference is disabled in the WOTANN trust layer",
          "web-speech-api",
        );
    }
  }

  // ── Event System ────────────────────────────────────────

  on(eventType: STTEventType, listener: STTEventListener): void {
    const existing = this.listeners.get(eventType) ?? [];
    this.listeners.set(eventType, [...existing, listener]);
  }

  off(eventType: STTEventType, listener: STTEventListener): void {
    const existing = this.listeners.get(eventType) ?? [];
    this.listeners.set(
      eventType,
      existing.filter((l) => l !== listener),
    );
  }

  // ── Web Speech API (Primary — Free, Built-In) ──────────

  private startWebSpeechAPI(): boolean {
    // This runs in a browser/webview context where window.SpeechRecognition exists.
    const global = globalThis as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };

    const SpeechRecognitionCtor = global.SpeechRecognition ?? global.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor) return false;

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = this.config.language;
    recognition.continuous = this.config.continuous;
    recognition.interimResults = this.config.interimResults;
    recognition.maxAlternatives = this.config.maxAlternatives;

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      this.resetSilenceTimer();

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;

        const primary = result[0];
        if (!primary) continue;

        const alternatives: string[] = [];
        for (let j = 1; j < result.length; j++) {
          const alt = result[j];
          if (alt?.transcript) alternatives.push(alt.transcript);
        }

        const transcription: STTTranscription = {
          text: primary.transcript,
          confidence: primary.confidence,
          language: this.config.language,
          isFinal: result.isFinal,
          alternatives,
          durationMs: 0,
          provider: "web-speech-api",
        };

        if (result.isFinal) {
          this.emit({ type: "result", transcription, timestamp: Date.now() });
        } else {
          this.emit({ type: "interim", transcription, timestamp: Date.now() });
        }
      }
    };

    recognition.onerror = (event: { error: string }) => {
      this.emit({
        type: "error",
        error: `Web Speech API error: ${event.error}`,
        timestamp: Date.now(),
      });

      // "no-speech" is not fatal; keep listening
      if (event.error !== "no-speech" && event.error !== "aborted") {
        this.listening = false;
      }
    };

    recognition.onend = () => {
      // If continuous mode and still supposed to be listening, restart
      if (this.listening && this.config.continuous) {
        try {
          recognition.start();
        } catch {
          this.listening = false;
          this.emit({ type: "end", timestamp: Date.now() });
        }
        return;
      }
      this.listening = false;
      this.emit({ type: "end", timestamp: Date.now() });
    };

    try {
      recognition.start();
      this.recognition = recognition;
      this.resetSilenceTimer();
      return true;
    } catch {
      return false;
    }
  }

  private resetSilenceTimer(): void {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
    }

    if (!this.config.continuous && this.listening) {
      this.silenceTimer = setTimeout(() => {
        this.emit({ type: "silence", timestamp: Date.now() });
        // In push-to-talk mode, silence triggers stop
        if (!this.config.continuous) {
          this.stopListening();
        }
      }, this.config.silenceTimeoutMs);
    }
  }

  // ── Whisper Local ───────────────────────────────────────

  private transcribeWhisperLocal(): STTTranscription {
    return emptyTranscription(
      "Local Whisper inference is disabled in the WOTANN trust layer",
      "whisper-local",
    );
  }

  // ── Whisper Cloud ───────────────────────────────────────

  private async transcribeWhisperCloud(audioPath: string): Promise<STTTranscription> {
    const apiKey = process.env["OPENAI_API_KEY"];
    if (!apiKey) {
      return emptyTranscription("OPENAI_API_KEY not set", "whisper-cloud");
    }

    try {
      const audioData = readFileSync(audioPath);
      // Route through the provider-agnostic adapter so the OpenAI host
      // is resolved through PROVIDER_DEFAULTS; this site no longer pins
      // api.openai.com inline. Honest-error semantics preserved — the
      // adapter throws on non-OK status, we surface it as
      // emptyTranscription with the upstream detail.
      const adapter = createOpenAIAudioAdapter({ apiKey });
      const result = await adapter.transcribe({
        audio: audioData,
        model: "whisper-1",
        language: this.config.language.split("-")[0] ?? "en",
        mimeType: "audio/wav",
      });
      return {
        text: result.text,
        confidence: 0.95,
        language: result.language ?? this.config.language,
        isFinal: true,
        alternatives: [],
        durationMs: result.durationMs ?? 0,
        provider: "whisper-cloud",
      };
    } catch (error) {
      return emptyTranscription(
        `Whisper API error: ${error instanceof Error ? error.message : "unknown"}`,
        "whisper-cloud",
      );
    }
  }

  // ── Deepgram ────────────────────────────────────────────

  private async transcribeDeepgram(audioPath: string): Promise<STTTranscription> {
    const apiKey = process.env["DEEPGRAM_API_KEY"];
    if (!apiKey) {
      return emptyTranscription("DEEPGRAM_API_KEY not set", "deepgram");
    }

    try {
      const audioData = readFileSync(audioPath);
      const lang = this.config.language.split("-")[0] ?? "en";

      const response = await fetch(
        `https://api.deepgram.com/v1/listen?model=nova-2&language=${lang}`,
        {
          method: "POST",
          headers: {
            Authorization: `Token ${apiKey}`,
            "Content-Type": "audio/wav",
          },
          body: audioData,
        },
      );

      if (!response.ok) {
        return emptyTranscription(`Deepgram error: ${response.status}`, "deepgram");
      }

      const data = (await response.json()) as {
        results?: {
          channels?: readonly {
            alternatives?: readonly { transcript?: string; confidence?: number }[];
          }[];
        };
        metadata?: { duration?: number };
      };

      const alt = data.results?.channels?.[0]?.alternatives?.[0];
      return {
        text: alt?.transcript ?? "",
        confidence: alt?.confidence ?? 0,
        language: this.config.language,
        isFinal: true,
        alternatives: [],
        durationMs: Math.round((data.metadata?.duration ?? 0) * 1000),
        provider: "deepgram",
      };
    } catch (error) {
      return emptyTranscription(
        `Deepgram error: ${error instanceof Error ? error.message : "unknown"}`,
        "deepgram",
      );
    }
  }

  // ── System (macOS) ──────────────────────────────────────

  private transcribeSystem(_audioPath: string): STTTranscription {
    return emptyTranscription(
      "Unauthenticated system STT is disabled in the WOTANN trust layer",
      "system",
    );
  }

  // ── Helpers ─────────────────────────────────────────────

  private emit(event: STTEvent): void {
    const listeners = this.listeners.get(event.type) ?? [];
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Listener errors should not break the pipeline
      }
    }
  }
}

// ── Web Speech API Type Definitions ─────────────────────
// Minimal type declarations for SpeechRecognition (DOM API).
// These exist in the browser/webview runtime but not in Node.js types.

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

interface SpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult | undefined;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternative | undefined;
}

interface SpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

// ── Utility ─────────────────────────────────────────────

function emptyTranscription(message: string, provider: STTProviderType): STTTranscription {
  return {
    text: `[${message}]`,
    confidence: 0,
    language: "en-US",
    isFinal: true,
    alternatives: [],
    durationMs: 0,
    provider,
  };
}
