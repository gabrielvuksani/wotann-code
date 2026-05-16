import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render } from "ink-testing-library";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeybindingsEditor } from "../../../src/ui/components/KeybindingsEditor.js";
import type { Keybinding } from "../../../src/ui/keybindings.js";

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

const BINDINGS: readonly Keybinding[] = [
  { action: "command-palette", description: "Open command palette", key: "p", ctrl: true },
  { action: "cycle-model", description: "Cycle model", key: "o", ctrl: true },
  { action: "abort-stream", description: "Abort streaming response", key: "c", ctrl: true },
];

describe("KeybindingsEditor", () => {
  let tmp: string;
  let persistPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-keymap-test-"));
    persistPath = join(tmp, "keymap.json");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("renders all bindings on first frame", () => {
    const { lastFrame } = render(
      <KeybindingsEditor
        bindings={BINDINGS}
        onClose={vi.fn()}
        persistPathOverride={persistPath}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame.length).toBeGreaterThan(0);
    // Every binding should appear by action name OR description.
    const allListed = BINDINGS.every((b) => frame.includes(b.action) || frame.includes(b.description));
    expect(allListed).toBe(true);
  });

  it("Esc outside capture mode closes via onClose", async () => {
    const onClose = vi.fn();
    const { stdin } = render(
      <KeybindingsEditor
        bindings={BINDINGS}
        onClose={onClose}
        persistPathOverride={persistPath}
      />,
    );
    stdin.write("\x1b");
    await tick(30);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("'w' write with no overrides emits an honest error (no silent success)", async () => {
    const onError = vi.fn();
    const { stdin } = render(
      <KeybindingsEditor
        bindings={BINDINGS}
        onClose={vi.fn()}
        onError={onError}
        persistPathOverride={persistPath}
      />,
    );
    stdin.write("w");
    await tick(30);
    expect(onError).toHaveBeenCalled();
    const msg = onError.mock.calls[0]?.[0] as string;
    expect(msg).toMatch(/nothing to write/i);
    // Persist file should NOT exist when there are no overrides.
    expect(existsSync(persistPath)).toBe(false);
  });

  it("handles empty bindings list without crashing", () => {
    const { lastFrame } = render(
      <KeybindingsEditor
        bindings={[]}
        onClose={vi.fn()}
        persistPathOverride={persistPath}
      />,
    );
    const frame = lastFrame() ?? "";
    // Should render some chrome even with no bindings (honest empty state).
    expect(frame.length).toBeGreaterThan(0);
  });
});

// Suppress unused-var diagnostic for readFileSync (kept for symmetry).
void readFileSync;
