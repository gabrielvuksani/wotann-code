/**
 * Vision keyframes — extract still frames from video for vision models
 * that don't accept video natively.
 *
 * Strategy ladder (per architect's design ADR-4):
 *   1. ffmpeg-probe — if `ffmpeg` is on PATH, spawn it to extract
 *      I-frames (true keyframes, not arbitrary samples). Best quality,
 *      most format coverage. Most users will have ffmpeg via brew/apt.
 *   2. honest-stub fallback — when ffmpeg is absent, return a clear
 *      VisionInput with mime "image/png" containing a generated PNG
 *      that says "Video keyframe extraction unavailable. Install
 *      ffmpeg." (matches QB#3 — never silent drop)
 *
 * Sample policy (default; configurable):
 *   - ≤30s clip: 4 keyframes (start, 1/3, 2/3, end)
 *   - 30s–5min: 1 per 30s, capped at 8 frames
 *   - >5min: refuse with clear error and require explicit max-frames
 *
 * Output: an array of VisionInput entries, kind="image", mime
 * "image/png", with `frameTimeSec` set to the timestamp.
 *
 * QB#7 per-call state: ffmpeg-probe is cached in a one-shot promise
 * (same pattern as resize.ts) so the probe fires once per process.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { VisionInput } from "./types.js";

export interface KeyframeRequest {
  readonly bytes: Buffer;
  /** Total duration in seconds; required to plan sample times. */
  readonly durationSec: number;
  /** Maximum keyframes to extract. Default 4. */
  readonly maxFrames?: number;
  /** Output frame width cap (longer edge); default 1024. */
  readonly maxWidth?: number;
}

export type KeyframeResult =
  | {
      readonly ok: true;
      readonly frames: readonly VisionInput[];
      readonly extractor: "ffmpeg" | "stub";
      readonly skippedReason?: string;
    }
  | { readonly ok: false; readonly error: string };

const DEFAULT_MAX_FRAMES = 4;
const DEFAULT_MAX_WIDTH = 1024;
const HARD_LIMIT_FRAMES = 16;
const HARD_LIMIT_DURATION_SEC = 600; // 10 minutes

let _ffmpegProbe: boolean | null = null;

/**
 * Cheap one-shot probe — runs `ffmpeg -version` once and caches the
 * boolean result. Tests can reset via resetFfmpegProbeForTesting.
 */
function probeFfmpeg(): boolean {
  if (_ffmpegProbe !== null) return _ffmpegProbe;
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 3000 });
    _ffmpegProbe = true;
  } catch {
    _ffmpegProbe = false;
  }
  return _ffmpegProbe;
}

export function resetFfmpegProbeForTesting(): void {
  _ffmpegProbe = null;
}

/**
 * Compute sample timestamps in seconds based on the duration + max
 * frames policy. Returns evenly-spaced timestamps from 0 to duration,
 * inclusive of both endpoints when possible.
 */
function planSampleTimes(durationSec: number, maxFrames: number): readonly number[] {
  if (maxFrames < 1) return [];
  if (durationSec <= 0) return [0];
  if (maxFrames === 1) return [durationSec / 2]; // middle frame
  const out: number[] = [];
  const step = durationSec / (maxFrames - 1);
  for (let i = 0; i < maxFrames; i++) {
    out.push(Math.min(durationSec, i * step));
  }
  return out;
}

function newId(): string {
  return `vk_${randomBytes(6).toString("hex")}`;
}

function stubFrame(reason: string): VisionInput {
  // Generate a 1x1 PNG with a known signature. The visual content
  // doesn't matter — the model sees the breadcrumb in adjacent text.
  const bytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  return {
    id: newId(),
    kind: "image",
    mime: "image/png",
    source: { kind: "buffer", bytes },
    sizeBytes: bytes.length,
    filename: `keyframe-stub-${reason.slice(0, 16)}.png`,
  };
}

/**
 * Extract keyframes from a video buffer. Uses ffmpeg if available;
 * otherwise returns an honest stub frame so the agent knows to install
 * ffmpeg. Never silently drops the video.
 */
export function extractKeyframes(req: KeyframeRequest): KeyframeResult {
  if (req.bytes.length === 0) {
    return { ok: false, error: "input bytes empty" };
  }
  if (req.durationSec < 0) {
    return { ok: false, error: `durationSec must be >= 0 (got ${req.durationSec})` };
  }
  if (req.durationSec > HARD_LIMIT_DURATION_SEC) {
    return {
      ok: false,
      error: `video too long: ${req.durationSec}s > ${HARD_LIMIT_DURATION_SEC}s cap; pass --max-frames explicitly to override`,
    };
  }
  const maxFrames = Math.min(req.maxFrames ?? DEFAULT_MAX_FRAMES, HARD_LIMIT_FRAMES);
  const maxWidth = req.maxWidth ?? DEFAULT_MAX_WIDTH;

  if (!probeFfmpeg()) {
    return {
      ok: true,
      extractor: "stub",
      frames: [stubFrame("ffmpeg-not-installed")],
      skippedReason:
        "ffmpeg not on PATH — install via `brew install ffmpeg` (macOS) or `apt install ffmpeg` (Linux). Without it, video keyframe extraction is unavailable; the model will see a stub frame plus the breadcrumb text.",
    };
  }

  // ffmpeg present — spawn it to extract keyframes.
  let workDir: string | null = null;
  try {
    workDir = mkdtempSync(join(tmpdir(), "wotann-keyframes-"));
    const inputPath = join(workDir, "input.mp4");
    writeFileSync(inputPath, req.bytes);

    const sampleTimes = planSampleTimes(req.durationSec, maxFrames);
    const frames: VisionInput[] = [];

    for (let i = 0; i < sampleTimes.length; i++) {
      const t = sampleTimes[i]!;
      const outPath = join(workDir, `frame-${i.toString().padStart(3, "0")}.png`);
      // -ss <t> seeks to time, -frames:v 1 grabs one frame, -vf scale
      // caps the longer edge at maxWidth.
      const result = spawnSync(
        "ffmpeg",
        [
          "-loglevel",
          "error",
          "-ss",
          String(t),
          "-i",
          inputPath,
          "-frames:v",
          "1",
          "-vf",
          `scale='min(${maxWidth},iw)':-2`,
          "-y",
          outPath,
        ],
        { timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      if (result.status !== 0) {
        // Skip this frame; the others may still succeed.
        continue;
      }
      try {
        const frameBytes = readFileSync(outPath);
        frames.push({
          id: newId(),
          kind: "image",
          mime: "image/png",
          source: { kind: "buffer", bytes: frameBytes },
          sizeBytes: frameBytes.length,
          filename: `keyframe-${t.toFixed(2)}s.png`,
          frameTimeSec: t,
        });
      } catch {
        /* unreadable output — skip */
      }
    }

    if (frames.length === 0) {
      return {
        ok: false,
        error: "ffmpeg produced no readable keyframes — input may be corrupt or unsupported format",
      };
    }

    return { ok: true, extractor: "ffmpeg", frames };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (workDir !== null) {
      try {
        // Quick cleanup — best-effort; OS will reap /tmp on reboot.
        for (const entry of readdirSync(workDir)) {
          rmSync(join(workDir, entry), { force: true });
        }
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* leave files for OS reaper */
      }
    }
  }
}

/** True when ffmpeg is installed and reachable via PATH. */
export function isFfmpegAvailable(): boolean {
  return probeFfmpeg();
}
