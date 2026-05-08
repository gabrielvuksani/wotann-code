import { describe, expect, it } from "vitest";

import {
  buildCloudOffloadAdapters,
  loadCloudOffloadAdaptersFromYaml,
} from "../../../src/providers/cloud-offload/config-loader.js";

describe("cloud-offload config loader", () => {
  it("loads configured providers from cloud-offload.yaml shape", () => {
    const result = loadCloudOffloadAdaptersFromYaml({
      yamlText: `
providers:
  anthropic-managed:
    apiKey: \${ANTHROPIC_API_KEY}
  fly-sprites:
    apiToken: fly-token
    orgSlug: wotann-fly
  cloudflare-agents:
    apiToken: cf-token
    accountId: acct
    namespaceId: ns
`,
      env: { ANTHROPIC_API_KEY: "anthropic-token" },
    });

    expect(result.warnings).toEqual([]);
    expect(result.adapters.map((adapter) => adapter.provider)).toEqual([
      "anthropic-managed",
      "fly-sprites",
      "cloudflare-agents",
    ]);
  });

  it("uses env fallback without requiring a yaml section for Anthropic managed agents", () => {
    const result = buildCloudOffloadAdapters({
      config: {},
      env: { ANTHROPIC_API_KEY: "anthropic-token" },
    });

    expect(result.adapters.map((adapter) => adapter.provider)).toEqual(["anthropic-managed"]);
  });

  it("warns instead of registering partial provider config", () => {
    const result = loadCloudOffloadAdaptersFromYaml({
      yamlText: `
providers:
  fly-sprites:
    apiToken: fly-token
`,
      env: {},
    });

    expect(result.adapters).toEqual([]);
    expect(result.warnings).toEqual(["fly-sprites skipped: apiToken and orgSlug are required"]);
  });
});
