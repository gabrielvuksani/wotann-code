import { describe, expect, it, vi } from "vitest";
import React from "react";
import { render } from "ink-testing-library";
import { ProviderSetupOverlay } from "../../src/ui/components/ProviderSetupOverlay.js";
import type { ProviderStatus } from "../../src/core/types.js";

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const waitForFrame = async (
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  timeoutMs = 500,
  stepMs = 10,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = lastFrame() ?? "";
    if (predicate(frame)) return;
    await tick(stepMs);
  }
};

const providers: readonly ProviderStatus[] = [
  {
    provider: "nvidia",
    available: false,
    authMethod: "api-key",
    billing: "api-key",
    models: [],
    label: "NVIDIA",
  },
  {
    provider: "openrouter",
    available: false,
    authMethod: "api-key",
    billing: "api-key",
    models: [],
    label: "OpenRouter",
  },
  {
    provider: "ollama",
    available: true,
    authMethod: "local",
    billing: "free",
    models: ["llama3.2"],
    label: "Ollama",
  },
];

describe("ProviderSetupOverlay", () => {
  it("renders provider setup guidance and masks typed credentials", async () => {
    const { stdin, lastFrame } = render(
      <ProviderSetupOverlay providers={providers} onSave={() => {}} onCancel={() => {}} />,
    );

    expect(lastFrame()).toContain("Provider Forge");
    expect(lastFrame()).toContain("NVIDIA");
    expect(lastFrame()).not.toContain("Ollama");
    stdin.write("nvapi-test");
    await tick();

    const frame = lastFrame() ?? "";
    expect(frame).toContain("••••••••••");
    expect(frame).not.toContain("nvapi-test");
  });

  it("saves the selected provider on Enter", async () => {
    const onSave = vi.fn();
    const { stdin } = render(
      <ProviderSetupOverlay providers={providers} onSave={onSave} onCancel={() => {}} />,
    );

    // Pre-warm: give Ink time to mount + register stdin handler. Under
    // heavy CI load (parallel test workers, slow vitest cold-start)
    // a single tick() doesn't always reach the keyboard-input effect.
    await tick(40);
    stdin.write("nvapi-test");
    await tick(40);
    stdin.write("\r");
    // Poll up to ~400ms for the onSave to fire — defends against
    // CI sched-jitter without slowing the happy path.
    for (let i = 0; i < 10; i++) {
      if (onSave.mock.calls.length > 0) break;
      await tick(40);
    }

    expect(onSave).toHaveBeenCalledWith("nvidia", "nvapi-test");
  });

  it("moves provider selection between remote providers", async () => {
    const onSave = vi.fn();
    const { stdin, lastFrame } = render(
      <ProviderSetupOverlay providers={providers} onSave={onSave} onCancel={() => {}} />,
    );

    // Pre-warm: Ink mount + stdin handler. Under CI parallel-worker
    // load the first arrow-down sometimes lands before the input
    // effect is registered, leaving the selection at index 0.
    await tick(40);
    stdin.write("\u001B[B");
    await waitForFrame(lastFrame, (frame) => /▸\s+OpenRouter/.test(frame));
    stdin.write("sk-or-test");
    await tick(40);
    stdin.write("\r");
    // Poll for onSave call up to ~400ms (CI sched-jitter defence).
    for (let i = 0; i < 10; i++) {
      if (onSave.mock.calls.length > 0) break;
      await tick(40);
    }

    expect(onSave).toHaveBeenCalledWith("openrouter", "sk-or-test");
  });

  it("opens model picker shortcut without saving", async () => {
    const onSave = vi.fn();
    const onOpenModelPicker = vi.fn();
    const { stdin } = render(
      <ProviderSetupOverlay
        providers={providers}
        onSave={onSave}
        onCancel={() => {}}
        onOpenModelPicker={onOpenModelPicker}
      />,
    );

    stdin.write("\u000f"); // Ctrl+O
    await tick();

    expect(onOpenModelPicker).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });
});
