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
});
