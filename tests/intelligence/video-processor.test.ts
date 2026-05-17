/**
 * Tests for video-processor (resurrected from sprint-2 deletion).
 *
 * Coverage (≥6 cases):
 *  1. Construction without an explicit workDir creates a tmpdir-rooted
 *     workspace (QB#7 per-instance state).
 *  2. Construction with an explicit workDir uses that directory.
 *  3. validateVideoPath rejects unsupported extensions.
 *  4. validateVideoPath rejects missing files.
 *  5. extractFramesSafe with no ffmpeg returns honest {ok:false, error}
 *     payload (QB#6 honest fallback).
 *  6. transcribeAudioSafe with no ffmpeg returns honest failure (QB#6).
 *  7. VideoProcessorError is a typed Error subclass.
 *  8. The honest-fallback payload is frozen (QB#1).
 *
 * Tests deliberately avoid spawning ffmpeg so they run on CI without
 * external binaries — the safe wrappers do the dependency check and
 * surface the honest fallback before reaching execFile.
 */

import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  VideoProcessor,
  VideoProcessorError,
} from "../../src/intelligence/video-processor.js";

describe("VideoProcessor — frame extraction & transcription", () => {
  it("creates a unique workDir when none is provided (QB#7)", () => {
    const vp1 = new VideoProcessor();
    const vp2 = new VideoProcessor();
    expect(vp1.getWorkDir()).not.toBe(vp2.getWorkDir());
    expect(existsSync(vp1.getWorkDir())).toBe(true);
  });

  it("honors an explicit workDir", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-test-"));
    const vp = new VideoProcessor(dir);
    expect(vp.getWorkDir()).toBe(dir);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects unsupported video extensions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-bad-ext-"));
    const fakeVid = join(dir, "not-a-video.txt");
    writeFileSync(fakeVid, "hello");
    const vp = new VideoProcessor(dir);
    await expect(vp.getMetadata(fakeVid)).rejects.toThrow(VideoProcessorError);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects missing video files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-missing-"));
    const missing = join(dir, "nope.mp4");
    const vp = new VideoProcessor(dir);
    await expect(vp.getMetadata(missing)).rejects.toThrow(VideoProcessorError);
    rmSync(dir, { recursive: true, force: true });
  });

  it("extractFramesSafe surfaces honest fallback when ffmpeg is absent (QB#6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-safe-"));
    const vp = new VideoProcessor(dir);

    // Force "ffmpeg not available" by stubbing isAvailable.
    const stubVp = vp as VideoProcessor & { isAvailable: () => Promise<boolean> };
    stubVp.isAvailable = async () => false;

    const fakeVid = join(dir, "x.mp4");
    writeFileSync(fakeVid, "fake");
    const result = await vp.extractFramesSafe(fakeVid);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.error).toBe("ffmpeg required for video processing");
    }
    expect(Object.isFrozen(result)).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });

  it("transcribeAudioSafe surfaces honest fallback when ffmpeg is absent (QB#6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-tx-"));
    const vp = new VideoProcessor(dir);

    const stubVp = vp as VideoProcessor & { isAvailable: () => Promise<boolean> };
    stubVp.isAvailable = async () => false;

    const fakeVid = join(dir, "x.mp4");
    writeFileSync(fakeVid, "fake");
    const result = await vp.transcribeAudioSafe(fakeVid);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.error).toBe("ffmpeg required for video processing");
    }

    rmSync(dir, { recursive: true, force: true });
  });

  it("VideoProcessorError is a typed Error subclass", () => {
    const err = new VideoProcessorError("boom");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("VideoProcessorError");
    expect(err.message).toBe("boom");
  });

  it("safe results are frozen (QB#1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-vp-frozen-"));
    const vp = new VideoProcessor(dir);
    const stubVp = vp as VideoProcessor & { isAvailable: () => Promise<boolean> };
    stubVp.isAvailable = async () => false;

    const fakeVid = join(dir, "x.mp4");
    writeFileSync(fakeVid, "fake");
    const r1 = await vp.extractFramesSafe(fakeVid);
    const r2 = await vp.transcribeAudioSafe(fakeVid);
    expect(Object.isFrozen(r1)).toBe(true);
    expect(Object.isFrozen(r2)).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  });
});
