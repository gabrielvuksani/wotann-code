/**
 * HuggingFace honest-stub tests — verifies the adapter is a documented
 * no-op (no fake endpoints, no fabricated success).
 */

import { describe, it, expect } from "vitest";
import {
  createHuggingFaceFreeAdapter,
  isHuggingFaceAnonymouslyAvailable,
  HUGGINGFACE_DOCS_URL,
} from "../../../src/providers/public-tier/huggingface-free.js";

describe("HuggingFace free-tier honest stub", () => {
  it("reports that HuggingFace has NO anonymous tier (per 2026-05-01 docs)", () => {
    expect(isHuggingFaceAnonymouslyAvailable()).toBe(false);
  });

  it("constructs with id, lowest priority, and zero context window", () => {
    const adapter = createHuggingFaceFreeAdapter();
    expect(adapter.id).toBe("huggingface-free");
    expect(adapter.priority).toBe(100);
    expect(adapter.capabilities.maxContextWindow).toBe(0);
    expect(adapter.capabilities.supportsStreaming).toBe(false);
  });

  it("returns an empty model list (no models accessible without HF_TOKEN)", async () => {
    const adapter = createHuggingFaceFreeAdapter();
    const models = await adapter.listModels();
    expect(models).toEqual([]);
  });

  it("immediately yields a single error chunk explaining the no-anon-tier policy", async () => {
    const adapter = createHuggingFaceFreeAdapter();
    const chunks = [];
    for await (const c of adapter.query({ prompt: "hi" })) chunks.push(c);
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.type).toBe("error");
    expect(String(chunks[0]?.content)).toContain("HF_TOKEN");
    expect(String(chunks[0]?.content)).toContain("no anonymous tier");
  });

  it("flags its error as rate_limited so the chain falls through cleanly", async () => {
    const adapter = createHuggingFaceFreeAdapter();
    const chunks = [];
    for await (const c of adapter.query({ prompt: "hi" })) chunks.push(c);
    // rate_limited is the chain's "skip-me" code; auth_expired would
    // surface the error to the user, which we don't want for a
    // documented no-anon situation.
    expect(chunks[0]?.code).toBe("rate_limited");
  });

  it("documents the canonical HuggingFace docs URL for future PRs", () => {
    expect(HUGGINGFACE_DOCS_URL).toBe("https://huggingface.co/docs/api-inference/quicktour");
  });
});
