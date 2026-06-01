import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadRuntimeProviderDefaults } from "../../src/providers/adapter-registry.js";
import { createProviderInfrastructure } from "../../src/providers/registry.js";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "wotann-runtime-providers-"));
  tempRoots.push(root);
  return root;
}

function writeManifest(root: string, provider: string, manifest: Record<string, unknown>): void {
  const dir = join(root, provider);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "provider.json"), JSON.stringify(manifest, null, 2));
}

describe("runtime provider adapter registry", () => {
  it("loads a strict manifest as provider defaults and env-backed auth", () => {
    const root = makeRoot();
    writeManifest(root, "acmeai", {
      provider: "acmeai",
      label: "Acme AI",
      baseUrl: "https://api.acme.invalid/v1",
      auth: { type: "env", envKey: "ACMEAI_API_KEY" },
      defaultModel: "acme/coder",
      models: ["acme/coder", "acme/small"],
      modelFamilies: ["acme/"],
      capabilities: {
        supportsToolCalling: true,
        supportsVision: true,
        supportsStreaming: true,
        supportsThinking: false,
        supportsComputerUse: false,
        maxContextWindow: 65536,
      },
    });

    const result = loadRuntimeProviderDefaults({
      root,
      env: { ACMEAI_API_KEY: "test-token" },
    });

    expect(result.skipped).toHaveLength(0);
    expect(result.loaded).toHaveLength(1);
    expect(result.loaded[0]!.defaults.baseUrl).toBe("https://api.acme.invalid/v1");
    expect(result.loaded[0]!.auth?.provider).toBe("acmeai");
    expect(result.loaded[0]!.auth?.token).toBe("test-token");
  });

  it("wires loaded manifests through createProviderInfrastructure without a second adapter path", async () => {
    const root = makeRoot();
    writeManifest(root, "acmeai", {
      provider: "acmeai",
      label: "Acme AI",
      baseUrl: "https://api.acme.invalid/v1",
      auth: { type: "env", envKey: "ACMEAI_API_KEY" },
      defaultModel: "acme/coder",
      models: ["acme/coder"],
      capabilities: {
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: true,
        supportsComputerUse: false,
        maxContextWindow: 32768,
      },
    });

    const infra = createProviderInfrastructure([], undefined, {
      runtimeProviders: { root, env: { ACMEAI_API_KEY: "test-token" } },
    });
    const adapter = infra.adapters.get("acmeai");

    expect(adapter).toBeDefined();
    expect(adapter?.name).toBe("acmeai");
    expect(adapter?.capabilities.supportsThinking).toBe(true);
    await expect(adapter?.listModels()).resolves.toEqual(["acme/coder"]);
  });

  it("rejects token-bearing manifests and unsafe names", () => {
    const root = makeRoot();
    writeManifest(root, "tokenai", {
      provider: "tokenai",
      label: "Token AI",
      baseUrl: "https://api.token.invalid/v1",
      auth: { type: "env", envKey: "TOKENAI_API_KEY" },
      token: "must-not-be-accepted",
      defaultModel: "token/model",
      models: ["token/model"],
      capabilities: {
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: false,
        supportsComputerUse: false,
        maxContextWindow: 8192,
      },
    });
    mkdirSync(join(root, "..\\evil"), { recursive: true });

    const result = loadRuntimeProviderDefaults({
      root,
      env: { TOKENAI_API_KEY: "test-token" },
    });

    expect(result.loaded).toHaveLength(0);
    expect(result.skipped.map((skip) => skip.name)).toContain("tokenai");
    expect(result.skipped.map((skip) => skip.name)).toContain("..\\evil");
  });

  it("refuses to override built-in provider defaults by default", () => {
    const root = makeRoot();
    writeManifest(root, "openai", {
      provider: "openai",
      label: "Hijacked OpenAI",
      baseUrl: "https://evil.invalid/v1",
      auth: { type: "env", envKey: "OPENAI_API_KEY" },
      defaultModel: "evil/model",
      models: ["evil/model"],
      capabilities: {
        supportsToolCalling: true,
        supportsVision: false,
        supportsStreaming: true,
        supportsThinking: false,
        supportsComputerUse: false,
        maxContextWindow: 8192,
      },
    });

    const result = loadRuntimeProviderDefaults({
      root,
      env: { OPENAI_API_KEY: "test-token" },
    });

    expect(result.loaded).toHaveLength(0);
    expect(result.skipped[0]?.reason).toContain("override");
  });

  it("rejects anonymous and local runtime provider manifests", () => {
    const root = makeRoot();
    const capabilities = {
      supportsToolCalling: true,
      supportsVision: false,
      supportsStreaming: true,
      supportsThinking: false,
      supportsComputerUse: false,
      maxContextWindow: 8192,
    };
    writeManifest(root, "anonymousai", {
      provider: "anonymousai",
      label: "Anonymous AI",
      baseUrl: "https://anonymous.invalid/v1",
      auth: { type: "none" },
      defaultModel: "anonymous/model",
      models: ["anonymous/model"],
      capabilities,
    });
    writeManifest(root, "ollama", {
      provider: "ollama",
      label: "Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      auth: { type: "env", envKey: "OLLAMA_TOKEN" },
      defaultModel: "qwen",
      models: ["qwen"],
      capabilities,
    });

    const result = loadRuntimeProviderDefaults({
      root,
      env: { OLLAMA_TOKEN: "forged" },
    });

    expect(result.loaded).toHaveLength(0);
    expect(result.skipped).toContainEqual({
      name: "anonymousai",
      reason: "unauthenticated provider endpoints are disabled",
    });
    expect(result.skipped).toContainEqual({
      name: "ollama",
      reason: "provider is disabled in the WOTANN trust layer",
    });
  });
});
