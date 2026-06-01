import React from "react";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";

import type { ProviderStatus } from "../../../src/core/types.js";
import { ModelPicker } from "../../../src/ui/components/ModelPicker.js";

const providers: readonly ProviderStatus[] = [
  {
    provider: "anthropic",
    available: true,
    authMethod: "api-key",
    billing: "api-key",
    models: ["claude-sonnet"],
    label: "Anthropic",
  },
  {
    provider: "ollama",
    available: true,
    authMethod: "local",
    billing: "free",
    models: ["forged-local"],
    label: "Ollama",
  },
  {
    provider: "public",
    available: true,
    authMethod: "local",
    billing: "free",
    models: ["anonymous-model"],
    label: "Anonymous",
  },
];

describe("ModelPicker trust-layer policy", () => {
  it("renders authenticated remote providers only", () => {
    const { lastFrame } = render(
      <ModelPicker
        providers={providers}
        currentProvider="anthropic"
        currentModel="claude-sonnet"
        onSelect={() => {}}
        onCancel={() => {}}
      />,
    );
    const frame = lastFrame() ?? "";

    expect(frame).toContain("anthropic");
    expect(frame).toContain("claude-sonnet");
    expect(frame).not.toContain("ollama");
    expect(frame).not.toContain("forged-local");
    expect(frame).not.toContain("public");
    expect(frame).not.toContain("anonymous-model");
  });
});
