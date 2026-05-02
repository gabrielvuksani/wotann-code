/**
 * Daemon `chat.send` vision extraction — closes the iOS multimodal
 * round-trip (round 63 turn-24).
 *
 * Validates that `extractImageCandidatesFromParams` pulls images out of
 * the three supported shapes (`images: string[]`, `images: {base64}[]`,
 * `attachments: {type, data}[]`, plain `image: string`) consistent with
 * what the iOS `RPCClient.sendMessage(images:)` overload sends and what
 * `validateImageParams` already enforces.
 *
 * The actual base64 -> Buffer -> VisionInput conversion happens inside
 * `handleChatSend` and is integration-tested via the streaming path;
 * this unit test pins the extraction contract.
 */

import { describe, it, expect } from "vitest";
import { extractImageCandidatesFromParams } from "../../src/daemon/kairos-rpc.js";

describe("extractImageCandidatesFromParams", () => {
  it("returns empty for params with no media", () => {
    expect(extractImageCandidatesFromParams({})).toEqual([]);
    expect(extractImageCandidatesFromParams({ prompt: "hi" })).toEqual([]);
  });

  it("extracts string entries from images array (iOS RPCClient shape)", () => {
    const params = { images: ["base64-A", "base64-B"] };
    expect(extractImageCandidatesFromParams(params)).toEqual(["base64-A", "base64-B"]);
  });

  it("extracts {base64} object entries from images array", () => {
    const params = { images: [{ base64: "first" }, { base64: "second" }] };
    expect(extractImageCandidatesFromParams(params)).toEqual(["first", "second"]);
  });

  it("extracts {data} object entries from images array (alternate shape)", () => {
    const params = { images: [{ data: "alt-encoded" }] };
    expect(extractImageCandidatesFromParams(params)).toEqual(["alt-encoded"]);
  });

  it("extracts the singular `image` field (legacy shape)", () => {
    expect(extractImageCandidatesFromParams({ image: "single-image" })).toEqual([
      "single-image",
    ]);
  });

  it("extracts image-typed attachments", () => {
    const params = {
      attachments: [
        { type: "image/png", data: "att-png" },
        { type: "text/plain", data: "att-text-ignored" },
        { type: "image/jpeg", data: "att-jpeg" },
      ],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual(["att-png", "att-jpeg"]);
  });

  it("merges multiple sources in deterministic order", () => {
    const params = {
      images: ["I1", { base64: "I2" }],
      image: "I3",
      attachments: [{ type: "image/png", data: "A1" }],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual(["I1", "I2", "I3", "A1"]);
  });

  it("ignores malformed objects silently (does not throw)", () => {
    const params = {
      images: [42, null, { unrelated: "field" }, { base64: "ok" }],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual(["ok"]);
  });

  // ── Round 63 turn-25 (Lane C) — multi-image / camera / video keyframes ──
  //
  // The iOS surface's new flow may send up to 4 images per turn
  // (PhotosPicker maxSelectionCount: 4, or 1-4 keyframes from a single
  // video extracted on-device by KeyframeExtractor.swift, or an
  // image captured via CameraSheet). The daemon's wire contract is
  // unchanged: still `images: [base64-string]`. These tests pin that
  // contract for the new payload shapes so a future change to the
  // extraction logic can't silently break the iOS side.

  it("extracts a multi-image PhotosPicker selection (up to 4 entries)", () => {
    // Mirrors what RPCClient.sendMessage(images:) sends after the user
    // picks 4 photos in the system gallery.
    const params = {
      images: ["photo-1-b64", "photo-2-b64", "photo-3-b64", "photo-4-b64"],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual([
      "photo-1-b64",
      "photo-2-b64",
      "photo-3-b64",
      "photo-4-b64",
    ]);
  });

  it("extracts iOS-side video keyframes as a 4-image array", () => {
    // KeyframeExtractor.swift extracts 1-4 JPEG frames per video and
    // hands them to RPCClient.sendMessage(images:) — at the wire level
    // they're indistinguishable from PhotosPicker images, which is
    // exactly the simplification we want.
    const params = {
      images: [
        "video-frame-0s-b64",
        "video-frame-10s-b64",
        "video-frame-20s-b64",
        "video-frame-30s-b64",
      ],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual([
      "video-frame-0s-b64",
      "video-frame-10s-b64",
      "video-frame-20s-b64",
      "video-frame-30s-b64",
    ]);
  });

  it("extracts a single camera-captured JPEG (CameraSheet shape)", () => {
    // CameraSheet.swift JPEG-encodes one capture and forwards it as a
    // 1-element images array. Same wire shape as a 1-photo gallery
    // selection — there's no special "camera" flag.
    const params = { images: ["camera-jpeg-b64"] };
    expect(extractImageCandidatesFromParams(params)).toEqual(["camera-jpeg-b64"]);
  });

  it("extracts a mixed multi-source bundle in deterministic order", () => {
    // Hypothetical: 1 camera capture, 2 PhotosPicker images, 1 keyframe
    // from a short video — all forwarded in one turn through the same
    // images: [] field. The extractor preserves array order, which is
    // the contract iOS callers depend on so the user's mental ordering
    // matches what the model sees.
    const params = {
      images: [
        "camera-shot-b64",
        "library-photo-1-b64",
        "library-photo-2-b64",
        "video-keyframe-b64",
      ],
    };
    expect(extractImageCandidatesFromParams(params)).toEqual([
      "camera-shot-b64",
      "library-photo-1-b64",
      "library-photo-2-b64",
      "video-keyframe-b64",
    ]);
  });
});
