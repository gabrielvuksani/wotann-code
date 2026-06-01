import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OnboardingWizard, type WizardResult } from "../../../src/ui/components/OnboardingWizard.js";

// Ink keypress dispatch is async — give the reducer one frame to settle.
const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("OnboardingWizard", () => {
  let tmpRoot: string;
  let persistPath: string;
  let onComplete: ReturnType<typeof vi.fn<(r: WizardResult) => void>>;
  let onCancel: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "wotann-wizard-test-"));
    persistPath = join(tmpRoot, "bridge-opt-in.json");
    onComplete = vi.fn();
    onCancel = vi.fn();
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("renders the provider-pick step on first frame", () => {
    const { lastFrame } = render(
      <OnboardingWizard
        onComplete={onComplete}
        onCancel={onCancel}
        persistPathOverride={persistPath}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toMatch(/anthropic|claude|provider/i);
    expect(frame.length).toBeGreaterThan(0);
  });

  it("Esc on the provider step calls onCancel", async () => {
    const { stdin } = render(
      <OnboardingWizard
        onComplete={onComplete}
        onCancel={onCancel}
        persistPathOverride={persistPath}
      />,
    );
    stdin.write("\x1b"); // ESC
    await tick(30);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not expose local model setup", () => {
    const { lastFrame } = render(
      <OnboardingWizard
        onComplete={onComplete}
        onCancel={onCancel}
        persistPathOverride={persistPath}
      />,
    );
    expect(lastFrame()).not.toContain("Ollama");
  });

  it("does not log the raw token — wizard accepts paste but masks display", async () => {
    const { stdin, lastFrame } = render(
      <OnboardingWizard
        onComplete={onComplete}
        onCancel={onCancel}
        persistPathOverride={persistPath}
      />,
    );
    // Pick anthropic (index 0) — needsToken=true
    stdin.write("\r"); // Enter on anthropic
    await tick(30);
    // Type a fake token; frame should not contain the literal token
    const secret = "sk-ant-FAKE-NOT-REAL-1234567890";
    stdin.write(secret);
    await tick(30);
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain(secret);
  });
});
