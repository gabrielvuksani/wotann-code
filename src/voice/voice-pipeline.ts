/**
 * Voice Pipeline — full duplex voice interaction for WOTANN.
 *
 * Provides push-to-talk, continuous listening, and voice response.
 * Voice inference uses explicit user credentials. Historical local and
 * anonymous backend names remain for persisted-config compatibility only.
 *
 * Architecture:
 * 1. Audio capture → STT backend → text
 * 2. Text → WOTANN agent loop → response text
 * 3. Response text → TTS backend → audio playback
 *
 * Provider cascade (STT): whisper-cloud → deepgram
 * Provider cascade (TTS): elevenlabs → openai-tts
 */

import { STTDetector } from "./stt-detector.js";
import { TTSEngine } from "./tts-engine.js";
import type { STTTranscription } from "./stt-detector.js";
import type { TTSResult } from "./tts-engine.js";
import { createOpenAIAudioAdapter } from "../providers/openai-audio-adapter.js";

// ── Types ───────────────────────────────────────────────

// Compatibility names remain until the subtraction milestone. Selectors below
// fail closed for local and anonymous processors.
export type STTBackend =
  | "web-speech-api"
  | "whisper-local"
  | "whisper-cloud"
  | "whisperkit"
  | "deepgram"
  | "system"
  | "vibevoice";
export type TTSBackend =
  | "web-speech-api"
  | "elevenlabs"
  | "openai-tts"
  | "piper"
  | "system"
  | "none";
export type VoiceState = "idle" | "listening" | "processing" | "speaking" | "error";

export interface VoiceConfig {
  readonly sttBackend: STTBackend;
  readonly ttsBackend: TTSBackend;
  readonly language: string;
  readonly pushToTalk: boolean;
  readonly continuous: boolean;
  readonly silenceTimeoutMs: number;
  readonly maxRecordingMs: number;
  readonly speakResponses: boolean;
  readonly speakCodeBlocks: boolean;
  readonly voiceId: string;
  readonly sttModelSize: "tiny" | "base" | "small" | "medium" | "large";
  readonly ttsRate: number;
  readonly ttsPitch: number;
  readonly ttsVolume: number;
}

export interface TranscriptionResult {
  readonly text: string;
  readonly language: string;
  readonly confidence: number;
  readonly durationMs: number;
  readonly segments: readonly TranscriptionSegment[];
}

export interface TranscriptionSegment {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly confidence: number;
}

export interface VoicePipelineStats {
  readonly state: VoiceState;
  readonly totalTranscriptions: number;
  readonly totalSpoken: number;
  readonly avgTranscriptionLatencyMs: number;
  readonly avgTTSLatencyMs: number;
  readonly sttBackend: STTBackend;
  readonly ttsBackend: TTSBackend;
}

// ── STT Backend Abstraction ─────────────────────────────

interface STTProvider {
  readonly name: STTBackend;
  initialize(): Promise<boolean>;
  transcribe(audioPath: string): Promise<TranscriptionResult>;
  isAvailable(): boolean;
  cleanup(): Promise<void>;
}

function createDisabledSTTProvider(name: STTBackend): STTProvider {
  return {
    name,
    async initialize(): Promise<boolean> {
      return false;
    },
    async transcribe(_audioPath: string): Promise<TranscriptionResult> {
      return {
        text: `[${name} is disabled in the WOTANN trust layer]`,
        language: "en",
        confidence: 0,
        durationMs: 0,
        segments: [],
      };
    },
    isAvailable(): boolean {
      return false;
    },
    async cleanup(): Promise<void> {
      /* no-op */
    },
  };
}

function createWhisperCloudProvider(): STTProvider {
  return {
    name: "whisper-cloud",
    async initialize(): Promise<boolean> {
      return !!process.env["OPENAI_API_KEY"];
    },
    async transcribe(audioPath: string): Promise<TranscriptionResult> {
      // Route through the provider-agnostic adapter — base URL and key
      // resolution live in src/providers/openai-audio-adapter.ts, so
      // pointing this site at a compatible audio gateway is a one-line
      // PROVIDER_DEFAULTS bump rather than a five-file edit.
      if (!process.env["OPENAI_API_KEY"]) {
        return {
          text: "[OPENAI_API_KEY not set]",
          language: "en",
          confidence: 0,
          durationMs: 0,
          segments: [],
        };
      }
      try {
        const { readFileSync } = await import("node:fs");
        const audioData = readFileSync(audioPath);
        const adapter = createOpenAIAudioAdapter();
        const result = await adapter.transcribe({
          audio: audioData,
          model: "whisper-1",
          mimeType: "audio/wav",
        });
        return {
          text: result.text,
          language: result.language ?? "en",
          confidence: 0.95,
          durationMs: result.durationMs ?? 0,
          segments: [],
        };
      } catch (error) {
        return {
          text: `[Whisper API error: ${error instanceof Error ? error.message : "unknown"}]`,
          language: "en",
          confidence: 0,
          durationMs: 0,
          segments: [],
        };
      }
    },
    isAvailable(): boolean {
      return !!process.env["OPENAI_API_KEY"];
    },
    async cleanup(): Promise<void> {
      /* no-op */
    },
  };
}

// ── TTS Backend Abstraction ─────────────────────────────

interface TTSProvider {
  readonly name: TTSBackend;
  initialize(): Promise<boolean>;
  speak(text: string, voiceId: string): Promise<{ audioPath: string; durationMs: number }>;
  isAvailable(): boolean;
  cleanup(): Promise<void>;
}

function createDisabledTTSProvider(name: TTSBackend): TTSProvider {
  return {
    name,
    async initialize(): Promise<boolean> {
      return false;
    },
    async speak(
      _text: string,
      _voiceId: string,
    ): Promise<{ audioPath: string; durationMs: number }> {
      return { audioPath: "", durationMs: 0 };
    },
    isAvailable(): boolean {
      return false;
    },
    async cleanup(): Promise<void> {
      /* no-op */
    },
  };
}

function createElevenLabsTTSProvider(): TTSProvider {
  return {
    name: "elevenlabs",
    async initialize(): Promise<boolean> {
      return !!process.env["ELEVENLABS_API_KEY"];
    },
    async speak(text: string, voiceId: string): Promise<{ audioPath: string; durationMs: number }> {
      const apiKey = process.env["ELEVENLABS_API_KEY"];
      if (!apiKey) return { audioPath: "", durationMs: 0 };
      const { join } = await import("node:path");
      const { tmpdir } = await import("node:os");
      const { writeFileSync } = await import("node:fs");
      const outputPath = join(tmpdir(), `wotann-elevenlabs-${Date.now()}.mp3`);
      try {
        const effectiveVoiceId = voiceId || "21m00Tcm4TlvDq8ikWAM"; // Rachel default
        const response = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${effectiveVoiceId}`,
          {
            method: "POST",
            headers: {
              "xi-api-key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              text,
              model_id: "eleven_monolingual_v1",
              voice_settings: { stability: 0.5, similarity_boost: 0.75 },
            }),
          },
        );
        if (!response.ok) return { audioPath: "", durationMs: 0 };
        const buffer = Buffer.from(await response.arrayBuffer());
        writeFileSync(outputPath, buffer);
        return { audioPath: outputPath, durationMs: text.length * 50 };
      } catch {
        return { audioPath: "", durationMs: 0 };
      }
    },
    isAvailable(): boolean {
      return !!process.env["ELEVENLABS_API_KEY"];
    },
    async cleanup(): Promise<void> {
      /* no-op */
    },
  };
}

// ── Voice Pipeline ──────────────────────────────────────

export class VoicePipeline {
  private state: VoiceState = "idle";
  private readonly config: VoiceConfig;
  private legacySttProvider: STTProvider | null = null;
  private legacyTtsProvider: TTSProvider | null = null;
  private transcriptionCount = 0;
  private spokenCount = 0;
  private totalSTTLatency = 0;
  private totalTTSLatency = 0;

  // Unified STT/TTS modules enforce configured remote credentials.
  private readonly sttDetector: STTDetector;
  private readonly ttsEngine: TTSEngine;

  constructor(config?: Partial<VoiceConfig>) {
    this.config = {
      sttBackend: "whisper-cloud",
      ttsBackend: "openai-tts",
      language: "en",
      pushToTalk: true,
      continuous: false,
      silenceTimeoutMs: 1500,
      maxRecordingMs: 60_000,
      speakResponses: true,
      speakCodeBlocks: false,
      voiceId: "default",
      sttModelSize: "base",
      ttsRate: 1.0,
      ttsPitch: 1.0,
      ttsVolume: 1.0,
      ...config,
    };

    this.sttDetector = new STTDetector({
      language: this.config.language,
      continuous: this.config.continuous,
      interimResults: true,
      silenceTimeoutMs: this.config.silenceTimeoutMs,
      maxRecordingMs: this.config.maxRecordingMs,
      whisperModelSize: this.config.sttModelSize,
    });

    this.ttsEngine = new TTSEngine({
      language: this.config.language,
      voice: this.config.voiceId,
      rate: this.config.ttsRate,
      pitch: this.config.ttsPitch,
      volume: this.config.ttsVolume,
      stripCodeBlocks: !this.config.speakCodeBlocks,
    });
  }

  /**
   * Initialize voice backends.
   * Tries the remote-only unified modules first, then compatibility providers.
   */
  async initialize(): Promise<{ stt: boolean; tts: boolean }> {
    // Try the remote-only unified STT/TTS selectors first.
    const sttProvider = this.sttDetector.detectProvider();
    const ttsProvider = this.ttsEngine.detectProvider();

    if (sttProvider && ttsProvider) {
      return { stt: true, tts: true };
    }

    // Fall back to legacy providers for any missing capability
    let sttReady = !!sttProvider;
    let ttsReady = !!ttsProvider;

    if (!sttReady) {
      this.legacySttProvider = this.createLegacySTTProvider();
      sttReady = await this.legacySttProvider.initialize();
    }

    if (!ttsReady) {
      this.legacyTtsProvider = this.createLegacyTTSProvider();
      ttsReady = await this.legacyTtsProvider.initialize();
    }

    return { stt: sttReady, tts: ttsReady };
  }

  /**
   * Get the current voice state.
   */
  getState(): VoiceState {
    return this.state;
  }

  /**
   * Start real-time listening (push-to-talk activation).
   * Starts the selected authenticated remote STT provider.
   */
  startListening(): boolean {
    const started = this.sttDetector.startListening();
    if (started) {
      this.state = "listening";
    }
    return started;
  }

  /**
   * Stop listening and finalize transcription.
   */
  stopListening(): void {
    this.sttDetector.stopListening();
    this.state = "idle";
  }

  /**
   * Register a callback for real-time transcription events.
   * Receives interim or final results from the selected remote STT provider.
   */
  onTranscription(callback: (text: string, isFinal: boolean, confidence: number) => void): void {
    this.sttDetector.on("result", (event) => {
      if (event.transcription) {
        callback(event.transcription.text, true, event.transcription.confidence);
      }
    });

    this.sttDetector.on("interim", (event) => {
      if (event.transcription) {
        callback(event.transcription.text, false, event.transcription.confidence);
      }
    });
  }

  /**
   * Transcribe an audio file to text.
   * Uses the unified remote-only STT detector.
   */
  async transcribe(audioPath: string): Promise<TranscriptionResult | null> {
    this.state = "processing";
    const start = Date.now();

    try {
      // Try new unified STT first
      const sttResult: STTTranscription = await this.sttDetector.transcribeAudio(audioPath);

      if (sttResult.confidence > 0) {
        const latency = Date.now() - start;
        this.transcriptionCount++;
        this.totalSTTLatency += latency;
        this.state = "idle";

        return {
          text: sttResult.text,
          language: sttResult.language,
          confidence: sttResult.confidence,
          durationMs: latency,
          segments: [],
        };
      }

      // Fall back to legacy provider
      if (this.legacySttProvider) {
        const result = await this.legacySttProvider.transcribe(audioPath);
        if (result.confidence <= 0) {
          this.state = "idle";
          return null;
        }
        const latency = Date.now() - start;
        this.transcriptionCount++;
        this.totalSTTLatency += latency;
        this.state = "idle";
        return { ...result, durationMs: latency };
      }

      this.state = "idle";
      return null;
    } catch {
      this.state = "error";
      return null;
    }
  }

  /**
   * Speak a text response.
   * Uses the unified remote-only TTS engine.
   */
  async speak(text: string): Promise<boolean> {
    if (!this.config.speakResponses) return false;

    this.state = "speaking";
    const start = Date.now();

    try {
      // Try new unified TTS first
      const ttsResult: TTSResult = await this.ttsEngine.speak({ text });

      if (ttsResult.success) {
        const latency = Date.now() - start;
        this.spokenCount++;
        this.totalTTSLatency += latency;
        this.state = "idle";
        return true;
      }

      // Fall back to legacy provider
      if (this.legacyTtsProvider) {
        const result = await this.legacyTtsProvider.speak(text, this.config.voiceId);
        if (!result.audioPath) {
          this.state = "idle";
          return false;
        }
        const latency = Date.now() - start;
        this.spokenCount++;
        this.totalTTSLatency += latency;
        this.state = "idle";
        return true;
      }

      this.state = "idle";
      return false;
    } catch {
      this.state = "error";
      return false;
    }
  }

  /**
   * Stop any active speech playback.
   */
  stopSpeaking(): void {
    this.ttsEngine.stop();
    this.state = "idle";
  }

  /**
   * Get the STT Detector instance for direct access.
   */
  getSTTDetector(): STTDetector {
    return this.sttDetector;
  }

  /**
   * Get the TTS Engine instance for direct access.
   */
  getTTSEngine(): TTSEngine {
    return this.ttsEngine;
  }

  /**
   * Get pipeline statistics.
   */
  getStats(): VoicePipelineStats {
    return {
      state: this.state,
      totalTranscriptions: this.transcriptionCount,
      totalSpoken: this.spokenCount,
      avgTranscriptionLatencyMs:
        this.transcriptionCount > 0
          ? Math.round(this.totalSTTLatency / this.transcriptionCount)
          : 0,
      avgTTSLatencyMs:
        this.spokenCount > 0 ? Math.round(this.totalTTSLatency / this.spokenCount) : 0,
      sttBackend: this.config.sttBackend,
      ttsBackend: this.config.ttsBackend,
    };
  }

  /**
   * Detect which STT/TTS backends are available on this system.
   * Returns only configured remote processors plus the explicit no-TTS option.
   */
  static detectAvailableBackends(): {
    stt: readonly STTBackend[];
    tts: readonly TTSBackend[];
  } {
    const stt: STTBackend[] = [];
    const tts: TTSBackend[] = [];

    const detector = new STTDetector();
    const engine = new TTSEngine();

    const sttCaps = detector.listCapabilities();
    const ttsCaps = engine.listCapabilities();

    for (const cap of sttCaps) {
      if (cap.available) {
        stt.push(cap.provider as STTBackend);
      }
    }

    for (const cap of ttsCaps) {
      if (cap.available) {
        tts.push(cap.provider as STTBackend as TTSBackend);
      }
    }

    tts.push("none");

    return { stt, tts };
  }

  /**
   * Clean up resources.
   */
  async cleanup(): Promise<void> {
    this.sttDetector.stopListening();
    this.ttsEngine.stop();
    await this.legacySttProvider?.cleanup();
    await this.legacyTtsProvider?.cleanup();
    this.state = "idle";
  }

  // ── Legacy Provider Factories (backwards compatibility) ─

  private createLegacySTTProvider(): STTProvider {
    switch (this.config.sttBackend) {
      case "whisperkit":
        return createDisabledSTTProvider("whisperkit");
      case "whisper-cloud":
        return createWhisperCloudProvider();
      case "whisper-local":
        return createDisabledSTTProvider("whisper-local");
      case "vibevoice":
        return createDisabledSTTProvider("vibevoice");
      default:
        return createDisabledSTTProvider(this.config.sttBackend);
    }
  }

  private createLegacyTTSProvider(): TTSProvider {
    switch (this.config.ttsBackend) {
      case "elevenlabs":
        return createElevenLabsTTSProvider();
      case "piper":
        return createDisabledTTSProvider("piper");
      default:
        return createDisabledTTSProvider(this.config.ttsBackend);
    }
  }
}
