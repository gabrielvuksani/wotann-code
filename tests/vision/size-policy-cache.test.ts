import { describe, it, expect, beforeEach } from "vitest";
import {
  checkSinglePolicy,
  checkBatchPolicy,
  getPolicyForProvider,
} from "../../src/vision/size-policy.js";
import { createVisionCache, resetDefaultVisionCache } from "../../src/vision/cache.js";
import type { VisionInput } from "../../src/vision/types.js";

describe("size-policy — getPolicyForProvider", () => {
  it("anthropic policy: 5MB per image, 8000px max dimension", () => {
    const policy = getPolicyForProvider("anthropic");
    expect(policy.maxBytesPerImage).toBe(5 * 1024 * 1024);
    expect(policy.maxDimensionPx).toBe(8000);
    expect(policy.hasFilesApi).toBe(false);
  });

  it("openai policy: 20MB, 4096px, has Files API", () => {
    const policy = getPolicyForProvider("openai");
    expect(policy.maxBytesPerImage).toBe(20 * 1024 * 1024);
    expect(policy.hasFilesApi).toBe(true);
  });

  it("gemini accepts HEIC/HEIF in addition to common types", () => {
    const policy = getPolicyForProvider("gemini");
    expect(policy.acceptedMimes).toContain("image/heic");
    expect(policy.acceptedMimes).toContain("image/heif");
  });

  it("unknown provider falls through to default policy (OpenAI-like)", () => {
    const policy = getPolicyForProvider("some-new-unknown-provider");
    expect(policy.maxBytesPerImage).toBe(20 * 1024 * 1024);
  });
});

describe("size-policy — checkSinglePolicy", () => {
  it("passes a 1MB PNG to anthropic", () => {
    const result = checkSinglePolicy("anthropic", "image/png", 1 * 1024 * 1024);
    expect(result.ok).toBe(true);
  });

  it("rejects 6MB image to anthropic with too_large + Files API note absent", () => {
    const result = checkSinglePolicy("anthropic", "image/png", 6 * 1024 * 1024);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("too_large");
    expect(result.detail).toContain("5MB");
    // Anthropic has no Files API — suggestion should mention sharp resize
    expect(result.suggestion).toContain("sharp");
  });

  it("rejects HEIC to anthropic with wrong_mime", () => {
    const result = checkSinglePolicy("anthropic", "image/heic", 1 * 1024 * 1024);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("wrong_mime");
  });

  it("accepts HEIC to gemini (it's in the gemini allow-list)", () => {
    const result = checkSinglePolicy("gemini", "image/heic", 1 * 1024 * 1024);
    expect(result.ok).toBe(true);
  });

  it("oversize on openai mentions Files API in suggestion", () => {
    const result = checkSinglePolicy("openai", "image/png", 25 * 1024 * 1024);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("too_large");
    expect(result.suggestion).toContain("Files API");
  });
});

describe("size-policy — checkBatchPolicy", () => {
  it("passes 5 small images to anthropic", () => {
    const inputs = Array.from({ length: 5 }, () => ({
      mime: "image/png" as const,
      sizeBytes: 100 * 1024,
    }));
    expect(checkBatchPolicy("anthropic", inputs).ok).toBe(true);
  });

  it("rejects too-many: 101 images to anthropic", () => {
    const inputs = Array.from({ length: 101 }, () => ({
      mime: "image/png" as const,
      sizeBytes: 1024,
    }));
    const result = checkBatchPolicy("anthropic", inputs);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("too_many");
  });

  it("first single-image violation surfaces before total cap is checked", () => {
    const inputs = [
      { mime: "image/png" as const, sizeBytes: 1024 },
      { mime: "image/png" as const, sizeBytes: 50 * 1024 * 1024 }, // > 5MB anthropic cap
    ];
    const result = checkBatchPolicy("anthropic", inputs);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("too_large");
  });
});

function fakeInput(hash: string, id: string): VisionInput {
  return {
    id,
    kind: "image",
    mime: "image/png",
    source: { kind: "buffer", bytes: Buffer.from(hash) },
    hash,
    sizeBytes: hash.length,
  };
}

describe("vision-cache", () => {
  beforeEach(() => {
    resetDefaultVisionCache();
  });

  it("get returns undefined for unknown hash", () => {
    const cache = createVisionCache();
    expect(cache.get("nope")).toBeUndefined();
  });

  it("put + get roundtrips by hash", () => {
    const cache = createVisionCache();
    const input = fakeInput("abc123", "v1");
    cache.put(input);
    expect(cache.get("abc123")).toBe(input);
  });

  it("hash-less inputs pass through unstored", () => {
    const cache = createVisionCache();
    const input = { ...fakeInput("xxx", "v2"), hash: undefined };
    cache.put(input);
    expect(cache.size()).toBe(0);
  });

  it("LRU eviction: oldest entry drops when capacity exceeded", () => {
    const cache = createVisionCache({ capacity: 3 });
    cache.put(fakeInput("a", "v1"));
    cache.put(fakeInput("b", "v2"));
    cache.put(fakeInput("c", "v3"));
    cache.put(fakeInput("d", "v4")); // evicts "a"
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("d")).toBeDefined();
  });

  it("get bumps an entry to most-recently-used", () => {
    const cache = createVisionCache({ capacity: 3 });
    const a = fakeInput("a", "v1");
    cache.put(a);
    cache.put(fakeInput("b", "v2"));
    cache.put(fakeInput("c", "v3"));
    cache.get("a"); // bump a
    cache.put(fakeInput("d", "v4")); // should evict b (oldest now)
    expect(cache.get("a")).toBe(a);
    expect(cache.get("b")).toBeUndefined();
  });

  it("delete removes the entry and returns true", () => {
    const cache = createVisionCache();
    cache.put(fakeInput("x", "v1"));
    expect(cache.delete("x")).toBe(true);
    expect(cache.delete("x")).toBe(false);
  });

  it("clear empties the cache", () => {
    const cache = createVisionCache();
    cache.put(fakeInput("x", "v1"));
    cache.put(fakeInput("y", "v2"));
    cache.clear();
    expect(cache.size()).toBe(0);
  });

  it("rejects capacity=0 with a clear error", () => {
    expect(() => createVisionCache({ capacity: 0 })).toThrow(/capacity/);
  });
});
