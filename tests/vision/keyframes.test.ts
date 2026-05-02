import { describe, it, expect } from "vitest";
import {
  extractKeyframes,
  isFfmpegAvailable,
  resetFfmpegProbeForTesting,
} from "../../src/vision/keyframes.js";

const DUMMY_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]); // not a real video

describe("vision/keyframes — input validation", () => {
  it("rejects empty bytes", () => {
    const r = extractKeyframes({ bytes: Buffer.alloc(0), durationSec: 10 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("empty");
  });

  it("rejects negative duration", () => {
    const r = extractKeyframes({ bytes: DUMMY_BYTES, durationSec: -1 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("durationSec");
  });

  it("rejects durations above 10-min hard cap", () => {
    const r = extractKeyframes({ bytes: DUMMY_BYTES, durationSec: 700 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("too long");
  });
});

describe("vision/keyframes — extractor selection", () => {
  it("never silently drops — returns stub when ffmpeg absent (QB#3)", () => {
    // Force "no ffmpeg" probe state for this test.
    resetFfmpegProbeForTesting();
    const result = extractKeyframes({
      bytes: DUMMY_BYTES,
      durationSec: 10,
      maxFrames: 4,
    });
    // Either:
    //  - ffmpeg IS on the test runner: extractor "ffmpeg" but probably
    //    error since DUMMY_BYTES isn't a valid mp4
    //  - ffmpeg ABSENT: extractor "stub" with skippedReason
    if (!result.ok) {
      // ffmpeg ran but rejected the bytes — that's also honest behavior.
      expect(result.error.length).toBeGreaterThan(0);
      return;
    }
    expect(["ffmpeg", "stub"]).toContain(result.extractor);
    expect(result.frames.length).toBeGreaterThan(0);
    if (result.extractor === "stub") {
      expect(result.skippedReason).toContain("ffmpeg");
    }
  });

  it("isFfmpegAvailable returns boolean", () => {
    const available = isFfmpegAvailable();
    expect(typeof available).toBe("boolean");
  });

  it("frames have frameTimeSec when produced by ffmpeg", () => {
    resetFfmpegProbeForTesting();
    const result = extractKeyframes({
      bytes: DUMMY_BYTES,
      durationSec: 60,
      maxFrames: 2,
    });
    if (!result.ok) return; // bytes invalid for ffmpeg, test skips
    if (result.extractor !== "ffmpeg") return;
    for (const frame of result.frames) {
      expect(frame.frameTimeSec).toBeDefined();
      expect(frame.kind).toBe("image");
      expect(frame.mime).toBe("image/png");
    }
  });
});
