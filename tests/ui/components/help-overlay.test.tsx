import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink-testing-library";
import { HelpOverlay, type HelpEntry } from "../../../src/ui/components/HelpOverlay.js";

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

const ENTRIES: readonly HelpEntry[] = [
  { command: "/copy", description: "Copy last assistant message", category: "Session" },
  { command: "/diff", description: "Show diff of last edited file", category: "Tools" },
  { command: "/keymap", description: "Open keybindings editor", category: "Config" },
  { command: "/fork", description: "Fork session", category: "Session" },
  { command: "/fast", description: "Toggle fast mode", category: "Config" },
];

describe("HelpOverlay", () => {
  it("renders without crashing and shows the first category", () => {
    const onClose = vi.fn();
    const { lastFrame } = render(<HelpOverlay entries={ENTRIES} onClose={onClose} />);
    const frame = lastFrame() ?? "";
    expect(frame.length).toBeGreaterThan(0);
    // Should show at least one of the registered commands
    const hasAny = ["/copy", "/diff", "/keymap", "/fork", "/fast"].some((c) => frame.includes(c));
    expect(hasAny).toBe(true);
  });

  it("Esc calls onClose", async () => {
    const onClose = vi.fn();
    const { stdin } = render(<HelpOverlay entries={ENTRIES} onClose={onClose} />);
    stdin.write("\x1b");
    await tick(30);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles empty-entries gracefully (honest empty-state)", () => {
    const onClose = vi.fn();
    const { lastFrame } = render(<HelpOverlay entries={[]} onClose={onClose} />);
    const frame = lastFrame() ?? "";
    expect(frame.length).toBeGreaterThan(0);
    // Should not crash — Ink rendered something even with no entries.
  });

  it("honors initialCategory prop when supplied", () => {
    const onClose = vi.fn();
    const { lastFrame } = render(
      <HelpOverlay entries={ENTRIES} onClose={onClose} initialCategory="Tools" />,
    );
    const frame = lastFrame() ?? "";
    // The /diff command is the only Tools entry — it should be visible.
    expect(frame).toContain("/diff");
  });
});
