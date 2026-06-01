import { describe, expect, it } from "vitest";

import {
  scoreHardwareModel,
  selectBestHardwareModel,
} from "../../src/providers/hardware-tier.js";
import {
  manifestSupportsGpuBackend,
  parseServiceManifestV1,
} from "../../src/plugins/service-manifest.js";
import {
  isLocalInferenceProvider,
  scrubPiiForProvider,
} from "../../src/security/pii-scrubber.js";
import { createTokenSpy } from "../../src/observability/token-spy.js";

describe("DreamServer tier-1 primitives", () => {
  it("selects the best local model for the detected hardware tier", () => {
    const profile = { gpuBackends: ["apple", "cpu"] as const, memoryGb: 36, cpuCores: 12 };
    const small = { id: "small", provider: "ollama", minMemoryGb: 4, compatibility: { gpuBackends: ["cpu"] as const } };
    const local = { id: "gemma-local", provider: "lmstudio", minMemoryGb: 16, compatibility: { gpuBackends: ["apple"] as const } };

    expect(scoreHardwareModel(local, profile)?.score).toBeGreaterThan(scoreHardwareModel(small, profile)!.score);
    expect(selectBestHardwareModel([small, local], profile)?.model.id).toBe("gemma-local");
  });

  it("parses service manifest v1 compatibility metadata", () => {
    const parsed = parseServiceManifestV1({
      schemaVersion: 1,
      id: "local-gemma",
      name: "Local Gemma",
      version: "1.0.0",
      command: "ollama",
      args: ["serve"],
      compatibility: { gpuBackends: ["apple", "cpu"], minMemoryGb: 16 },
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.manifest).toBeDefined();
    expect(manifestSupportsGpuBackend(parsed.manifest!, "apple")).toBe(true);
    expect(parseServiceManifestV1({ schemaVersion: 2 }).ok).toBe(false);
  });

  it("scrubs PII even when a disabled local-provider identifier is supplied", () => {
    const text = "email me at gabriel@example.com with SSN 123-45-6789";
    expect(isLocalInferenceProvider("ollama")).toBe(true);
    expect(scrubPiiForProvider(text, "ollama")).toMatchObject({
      localProvider: true,
      redacted: true,
    });
    expect(scrubPiiForProvider(text, "ollama").content).not.toContain("gabriel@example.com");
    const cloud = scrubPiiForProvider(text, "openai");
    expect(cloud.localProvider).toBe(false);
    expect(cloud.redacted).toBe(true);
    expect(cloud.content).toContain("[EMAIL_REDACTED]");
    expect(cloud.content).toContain("[SSN_REDACTED]");
  });

  it("tracks token usage from provider done chunks and alerts on thresholds", () => {
    const alerts: string[] = [];
    const spy = createTokenSpy({
      now: () => 123,
      alertThresholdTokens: 10,
      onAlert: (message) => alerts.push(message),
    });
    spy.recordChunk({
      type: "done",
      content: "",
      provider: "openai",
      model: "gpt-test",
      usage: { inputTokens: 7, outputTokens: 5 },
    });
    spy.recordChunk({
      type: "done",
      content: "",
      provider: "ollama",
      model: "gemma",
      tokensUsed: 8,
    });

    expect(spy.summary()).toMatchObject({
      events: 2,
      inputTokens: 11,
      outputTokens: 9,
      totalTokens: 20,
    });
    expect(spy.summary().byProvider.openai).toBe(12);
    expect(alerts).toHaveLength(1);
  });
});
