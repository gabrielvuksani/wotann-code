/**
 * Tests for multimodal-extract.
 *
 * Coverage:
 *  1. createMultimodalRegistry registers and lists extractors.
 *  2. extractMultimodal routes a .txt file through markitdown-bridge.
 *  3. registry falls through to a custom extractor when bridge says
 *     "unsupported" (skipMarkitdown=true to force the path).
 *  4. honest failure: empty path → typed error.
 *  5. honest failure: unmatched extension with no extractors registered.
 *  6. extractor throw is captured into hint, not propagated.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, beforeEach, afterEach } from "vitest";

import {
  createDefaultRegistry,
  createMultimodalRegistry,
  extractMultimodal,
  type MultimodalExtractor,
  type MultimodalResult,
} from "../../src/intelligence/multimodal-extract.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "wotann-multimodal-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("multimodal-extract registry", () => {
  it("createMultimodalRegistry registers and lists extractors", () => {
    const reg = createMultimodalRegistry();
    expect(reg.list().length).toBe(0);
    const ex: MultimodalExtractor = {
      name: "noop",
      match: () => true,
      run: () => ({ ok: true, records: [], extractor: "noop" }),
    };
    reg.register(ex);
    expect(reg.list().length).toBe(1);
    expect(reg.list()[0]?.name).toBe("noop");
  });

  it("registered extractor is invoked when skipMarkitdown=true", async () => {
    const filePath = join(tempDir, "weird.zzz"); // no markitdown extension
    writeFileSync(filePath, "stuff");
    const reg = createMultimodalRegistry();
    let called = false;
    const ex: MultimodalExtractor = {
      name: "zzz",
      match: (p) => p.endsWith(".zzz"),
      run: (p) => {
        called = true;
        return {
          ok: true,
          records: [{ type: "text", content: "stuff", sourcePath: p }],
          extractor: "zzz",
        };
      },
    };
    reg.register(ex);
    const result = await reg.extract(filePath, { skipMarkitdown: true });
    expect(called).toBe(true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extractor).toBe("zzz");
    expect(result.records[0]?.content).toBe("stuff");
  });
});

describe("multimodal-extract markitdown bridge", () => {
  it("routes a .txt file through markitdown-bridge", async () => {
    const filePath = join(tempDir, "hello.txt");
    writeFileSync(filePath, "hello world");
    const result = await extractMultimodal(filePath);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extractor).toBe("markitdown-bridge");
    expect(result.records.length).toBeGreaterThan(0);
    expect(result.records[0]?.content).toContain("hello world");
  });
});

describe("multimodal-extract honest failures", () => {
  it("rejects empty path with typed error", async () => {
    const result = await extractMultimodal("");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("filePath is required");
  });

  it("returns typed failure with hint when no extractor matches", async () => {
    const filePath = join(tempDir, "weird.zzz");
    writeFileSync(filePath, "stuff");
    const reg = createMultimodalRegistry();
    const result = await reg.extract(filePath, { skipMarkitdown: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("no extractor matched");
    expect(result.hint).toBeDefined();
  });

  it("captures throwing extractor into the failure hint", async () => {
    const filePath = join(tempDir, "boom.xxx");
    writeFileSync(filePath, "x");
    const reg = createMultimodalRegistry();
    reg.register({
      name: "throws",
      match: () => true,
      run: () => {
        throw new Error("kaboom");
      },
    });
    const result = (await reg.extract(filePath, { skipMarkitdown: true })) as MultimodalResult;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.hint).toContain("kaboom");
  });
});

describe("createDefaultRegistry — opt-in MinerU wiring", () => {
  it("returns a registry with no extractors when MinerU is not detected", async () => {
    const reg = await createDefaultRegistry({
      detect: async () => ({
        available: false,
        mode: null,
        reason: "test: MinerU forced unavailable",
      }),
    });
    expect(reg.list().length).toBe(0);
  });

  it("registers the MinerU extractor when detection reports server mode", async () => {
    const reg = await createDefaultRegistry({
      outputDir: join(tempDir, "mineru-out"),
      detect: async () => ({
        available: true,
        mode: "server",
        serverUrl: "http://localhost:9999",
      }),
    });
    const extractors = reg.list();
    expect(extractors.length).toBe(1);
    expect(extractors[0]?.name).toBe("mineru");
    // The MinerU extractor must match .pdf and ignore others — sanity-check
    // the registry has the real adapter rather than a stub.
    expect(extractors[0]?.match("/tmp/sample.pdf")).toBe(true);
    expect(extractors[0]?.match("/tmp/sample.txt")).toBe(false);
  });

  it("registers MinerU when detection reports CLI mode", async () => {
    const reg = await createDefaultRegistry({
      outputDir: join(tempDir, "mineru-out"),
      detect: async () => ({
        available: true,
        mode: "cli",
        binPath: "/usr/local/bin/magic-pdf",
      }),
    });
    expect(reg.list().length).toBe(1);
    expect(reg.list()[0]?.name).toBe("mineru");
  });
});
