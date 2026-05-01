import { describe, expect, it } from "vitest";

import { createAnthropicAdapter } from "../../src/providers/anthropic-adapter.js";

// Round 28 — Anthropic subscription-direct adapter mode.
// The mode flips the Anthropic SDK client from `apiKey` (x-api-key)
// to `authToken` (Authorization: Bearer) and adds the four
// Claude-Code subscription betas to every request.

describe("createAnthropicAdapter mode option", () => {
  it("constructs an adapter in default api-key mode", () => {
    const a = createAnthropicAdapter("sk-ant-api03-test");
    expect(a).toBeDefined();
    expect(a.capabilities.supportsToolCalling).toBe(true);
    expect(a.capabilities.supportsStreaming).toBe(true);
  });

  it("constructs an adapter in subscription-direct mode", () => {
    const a = createAnthropicAdapter("sk-ant-oat01-test-token-with-sufficient-length-for-validation-checks", {
      mode: "subscription-direct",
    });
    expect(a).toBeDefined();
    // Same capability surface — the mode swaps wire format only,
    // not which features the model supports.
    expect(a.capabilities.supportsToolCalling).toBe(true);
    expect(a.capabilities.supportsStreaming).toBe(true);
  });

  it("can be set explicitly to api-key mode", () => {
    const a = createAnthropicAdapter("sk-ant-api03-test", { mode: "api-key" });
    expect(a).toBeDefined();
  });
});
