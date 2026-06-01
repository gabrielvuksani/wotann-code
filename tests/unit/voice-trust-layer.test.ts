import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { STTDetector } from "../../src/voice/stt-detector.js";
import { TTSEngine } from "../../src/voice/tts-engine.js";
import { runTtsSpeak } from "../../src/cli/voice-cmds.js";
import {
  edgeTTSSynthesize,
  isEdgeTTSAvailable,
} from "../../src/voice/edge-tts-backend.js";

const credentialKeys = ["OPENAI_API_KEY", "DEEPGRAM_API_KEY", "ELEVENLABS_API_KEY"] as const;
const savedCredentials = new Map<string, string | undefined>();

describe("voice trust-layer quarantine", () => {
  beforeEach(() => {
    for (const key of credentialKeys) {
      savedCredentials.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of credentialKeys) {
      const value = savedCredentials.get(key);
      if (value) process.env[key] = value;
      else delete process.env[key];
    }
    savedCredentials.clear();
  });

  it("does not select anonymous or local STT processors", () => {
    const detector = new STTDetector();
    expect(detector.detectProvider()).toBeNull();
    expect(
      detector
        .listCapabilities()
        .filter((cap) => ["web-speech-api", "system", "whisper-local"].includes(cap.provider))
        .every((cap) => !cap.available),
    ).toBe(true);
  });

  it("does not select anonymous or local TTS processors", () => {
    const engine = new TTSEngine();
    expect(engine.detectProvider()).toBeNull();
    expect(
      engine
        .listCapabilities()
        .filter((cap) => ["web-speech-api", "system", "piper", "edge-tts"].includes(cap.provider))
        .every((cap) => !cap.available),
    ).toBe(true);
  });

  it("hard-disables direct anonymous Edge TTS synthesis", async () => {
    expect(isEdgeTTSAvailable()).toBe(false);
    await expect(edgeTTSSynthesize("private repository context")).resolves.toBeNull();
  });

  it("requires authenticated remote TTS at the CLI boundary", async () => {
    await expect(runTtsSpeak("private repository context")).rejects.toThrow(
      "No authenticated remote TTS provider available",
    );

    process.env["OPENAI_API_KEY"] = "sk-test";
    await expect(runTtsSpeak("configured remote processor")).resolves.toBeUndefined();
  });
});
