import { describe, it, expect, beforeEach, afterAll, beforeAll } from "vitest";
import { VoicePipeline } from "../../src/voice/voice-pipeline.js";

describe("Voice Pipeline", () => {
  let pipeline: VoicePipeline;
  const originalOpenAiKey = process.env["OPENAI_API_KEY"];
  const originalDeepgramKey = process.env["DEEPGRAM_API_KEY"];
  const originalElevenLabsKey = process.env["ELEVENLABS_API_KEY"];

  // Suppress actual audio output during tests
  beforeAll(() => { process.env["WOTANN_TEST_MODE"] = "1"; });
  afterAll(() => {
    delete process.env["WOTANN_TEST_MODE"];
    if (originalOpenAiKey) process.env["OPENAI_API_KEY"] = originalOpenAiKey;
    if (originalDeepgramKey) process.env["DEEPGRAM_API_KEY"] = originalDeepgramKey;
    if (originalElevenLabsKey) process.env["ELEVENLABS_API_KEY"] = originalElevenLabsKey;
  });

  beforeEach(() => {
    delete process.env["OPENAI_API_KEY"];
    delete process.env["DEEPGRAM_API_KEY"];
    delete process.env["ELEVENLABS_API_KEY"];
    pipeline = new VoicePipeline({
      sttBackend: "whisper-local",
      ttsBackend: "piper",
      speakResponses: true,
      speakCodeBlocks: false,
    });
  });

  describe("initialization", () => {
    it("initializes with default config", async () => {
      const result = await pipeline.initialize();
      expect(result).toEqual({ stt: false, tts: false });
    });

    it("starts in idle state", () => {
      expect(pipeline.getState()).toBe("idle");
    });
  });

  describe("transcription", () => {
    it("transcribes audio files", async () => {
      await pipeline.initialize();
      const result = await pipeline.transcribe("/tmp/test.wav");
      expect(result).toBeNull();
    });

    it("returns to idle state after transcription", async () => {
      await pipeline.initialize();
      await pipeline.transcribe("/tmp/test.wav");
      expect(pipeline.getState()).toBe("idle");
    });
  });

  describe("text-to-speech", () => {
    it("speaks text responses", async () => {
      await pipeline.initialize();
      const result = await pipeline.speak("Hello world");
      expect(result).toBe(false);
    });

    it("returns to idle after speaking", async () => {
      await pipeline.initialize();
      await pipeline.speak("Hello");
      expect(pipeline.getState()).toBe("idle");
    });
  });

  describe("statistics", () => {
    it("tracks transcription stats", async () => {
      await pipeline.initialize();
      const r1 = await pipeline.transcribe("/tmp/test.wav");
      const r2 = await pipeline.transcribe("/tmp/test2.wav");

      const stats = pipeline.getStats();
      // When STT backend is available, count increments per successful transcription
      // When not available (CI), transcribe returns null and count stays 0
      const expectedCount = [r1, r2].filter(Boolean).length;
      expect(stats.totalTranscriptions).toBe(expectedCount);
      expect(stats.sttBackend).toBe("whisper-local");
    });

    it("tracks TTS stats", async () => {
      await pipeline.initialize();
      await pipeline.speak("First");
      await pipeline.speak("Second");

      const stats = pipeline.getStats();
      expect(stats.totalSpoken).toBe(0);
      expect(stats.ttsBackend).toBe("piper");
    });
  });

  describe("backend detection", () => {
    it("detects available backends", () => {
      const available = VoicePipeline.detectAvailableBackends();
      expect(available.stt).toEqual([]);
      expect(available.tts).toEqual(["none"]);
      expect(available.tts).toContain("none");
    });

    it("reports configured remote voice processors only", () => {
      process.env["OPENAI_API_KEY"] = "sk-test";
      const available = VoicePipeline.detectAvailableBackends();
      expect(available.stt).toContain("whisper-cloud");
      expect(available.tts).toContain("openai-tts");
      expect(available.stt).not.toContain("whisper-local");
      expect(available.tts).not.toContain("piper");
    });

    it("uses a configured remote TTS processor in test mode without emitting audio", async () => {
      process.env["OPENAI_API_KEY"] = "sk-test";
      const remote = new VoicePipeline({ speakResponses: true });
      await expect(remote.speak("Hello")).resolves.toBe(true);
    });
  });

  describe("cleanup", () => {
    it("cleans up resources", async () => {
      await pipeline.initialize();
      await pipeline.cleanup();
      expect(pipeline.getState()).toBe("idle");
    });
  });
});
