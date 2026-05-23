import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  DEFAULT_LOCAL_EMBEDDING_DEVICE,
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  clearLocalEmbeddingPipelineCache,
  createLocalEmbeddingMetadata,
  createLocalEmbeddingModel,
  resolveLocalEmbeddingOptions,
} from "../../src/memory/local-embedding.js";

describe("local embedding model configuration", () => {
  afterEach(() => {
    delete process.env.WOTANN_LOCAL_EMBEDDING_MODEL;
    delete process.env.WOTANN_LOCAL_EMBEDDING_CACHE_DIR;
    delete process.env.WOTANN_LOCAL_EMBEDDINGS_OFFLINE;
    clearLocalEmbeddingPipelineCache();
  });

  it("exposes the bundled offline-capable embedding defaults without network I/O", () => {
    const metadata = createLocalEmbeddingMetadata();
    expect(metadata.model).toBe(DEFAULT_LOCAL_EMBEDDING_MODEL);
    expect(metadata.device).toBe(DEFAULT_LOCAL_EMBEDDING_DEVICE);
    expect(metadata.dtype).toBe("q8");
    expect(metadata.pooling).toBe("mean");
    expect(metadata.normalize).toBe(true);
    expect(metadata.dimensions).toBe(DEFAULT_LOCAL_EMBEDDING_DIMENSIONS);
  });

  it("honors environment overrides per call", () => {
    process.env.WOTANN_LOCAL_EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";
    process.env.WOTANN_LOCAL_EMBEDDING_CACHE_DIR = "/tmp/wotann-embeddings";
    process.env.WOTANN_LOCAL_EMBEDDINGS_OFFLINE = "1";
    const resolved = resolveLocalEmbeddingOptions();
    expect(resolved.model).toBe("Xenova/all-MiniLM-L6-v2");
    expect(resolved.cacheDir).toBe("/tmp/wotann-embeddings");
    expect(resolved.localFilesOnly).toBe(true);
  });

  it("does not claim readiness when offline model files are absent", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "wotann-embedding-empty-"));
    try {
      const model = createLocalEmbeddingModel({ cacheDir, localFilesOnly: true });
      await expect(model.ready()).resolves.toBe(false);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("rejects empty text instead of fabricating an embedding", async () => {
    const model = createLocalEmbeddingModel({ localFilesOnly: true });
    await expect(model.embed("   ")).rejects.toThrow("Cannot embed empty text");
  });
});

describe("local embedding model real inference", () => {
  it.skipIf(process.env.WOTANN_RUN_LOCAL_EMBEDDING_TESTS !== "1")(
    "embeds text with the bundled WASM model",
    async () => {
      const cacheDir = process.env.WOTANN_LOCAL_EMBEDDING_CACHE_DIR;
      const model = createLocalEmbeddingModel({
        ...(cacheDir ? { cacheDir } : {}),
        localFilesOnly: process.env.WOTANN_LOCAL_EMBEDDINGS_OFFLINE === "1",
      });
      const vector = await model.embed("WOTANN stores private project memories locally.");
      expect(vector).toHaveLength(DEFAULT_LOCAL_EMBEDDING_DIMENSIONS);
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      expect(norm).toBeGreaterThan(0.99);
      expect(norm).toBeLessThan(1.01);
    },
    120_000,
  );
});
