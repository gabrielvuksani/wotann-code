/**
 * TranscriptRow — extracted, memoized conversation row (AppV4 P1).
 *
 * Two things matter here:
 *   1. Rendering parity — a row still emits its content + role marker
 *      exactly as the prior inline Transcript map did.
 *   2. The memo comparator (`transcriptRowsEqual`) — the streaming
 *      hot-path depends on it returning TRUE (skip re-render) for an
 *      unchanged sibling row while the assistant row streams, and FALSE
 *      the moment content/identity/attachments change. `toTranscriptMessages`
 *      mints fresh objects every render, so a by-reference memo would be a
 *      no-op; this comparator is what makes the memo real.
 */
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { TranscriptRow, transcriptRowsEqual } from "../../../../src/ui/components/v3/TranscriptRow.js";
import type { TranscriptMessageV3 } from "../../../../src/ui/components/v3/Transcript.js";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";
import { detectTerminalCapabilities } from "../../../../src/ui/terminal-capabilities.js";

const TIER_C = detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });
const CAPS = detectTerminalCapabilities({});

function renderRow(msg: TranscriptMessageV3) {
  return render(
    <ThemeProvider palette={PALETTES.dark}>
      <TranscriptRow msg={msg} profile={TIER_C} terminalCapabilities={CAPS} />
    </ThemeProvider>,
  );
}

function msg(over: Partial<TranscriptMessageV3>): TranscriptMessageV3 {
  return { id: "m1", role: "assistant", content: "hello", ...over };
}

describe("TranscriptRow rendering", () => {
  it("renders user content with the prompt marker", () => {
    const { lastFrame } = renderRow(msg({ id: "u1", role: "user", content: "ping" }));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("ping");
    expect(frame).toContain(">"); // Tier C user badge
  });

  it("renders assistant content as pure text (no role label)", () => {
    const { lastFrame } = renderRow(msg({ id: "a1", role: "assistant", content: "pong" }));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("pong");
    expect(frame).not.toContain("system");
    expect(frame).not.toContain("tool");
  });

  it("labels a plain system message", () => {
    const { lastFrame } = renderRow(msg({ id: "s1", role: "system", content: "heads up" }));
    const frame = lastFrame() ?? "";
    expect(frame).toContain("heads up");
    expect(frame).toContain("system");
  });

  it("renders empty content without crashing", () => {
    const { lastFrame } = renderRow(msg({ id: "e1", role: "assistant", content: "" }));
    expect(lastFrame()).toBeDefined();
  });
});

describe("transcriptRowsEqual — memo comparator", () => {
  const base = { msg: msg({}), profile: TIER_C, terminalCapabilities: CAPS } as const;

  it("treats identical field values as equal (skip re-render) even across fresh objects", () => {
    // Simulate toTranscriptMessages minting a NEW object with the same values.
    const next = { ...base, msg: { ...base.msg } };
    expect(transcriptRowsEqual(base, next)).toBe(true);
  });

  it("detects a content change (the streaming assistant row)", () => {
    const next = { ...base, msg: msg({ content: "hello world" }) };
    expect(transcriptRowsEqual(base, next)).toBe(false);
  });

  it("detects an id change", () => {
    const next = { ...base, msg: msg({ id: "m2" }) };
    expect(transcriptRowsEqual(base, next)).toBe(false);
  });

  it("detects a role change", () => {
    const next = { ...base, msg: msg({ role: "system" }) };
    expect(transcriptRowsEqual(base, next)).toBe(false);
  });

  it("detects a timestamp change", () => {
    const a = { ...base, msg: msg({ timestamp: 1 }) };
    const b = { ...base, msg: msg({ timestamp: 2 }) };
    expect(transcriptRowsEqual(a, b)).toBe(false);
  });

  it("detects a new attachments array reference", () => {
    const atts = [{ kind: "image" as const, path: "/x.png" }];
    const a = { ...base, msg: msg({ attachments: atts }) };
    const b = { ...base, msg: msg({ attachments: [...atts] }) };
    expect(transcriptRowsEqual(a, b)).toBe(false);
    // Same reference threaded through (the toTranscriptMessages contract) → equal.
    const c = { ...base, msg: msg({ attachments: atts }) };
    expect(transcriptRowsEqual(a, c)).toBe(true);
  });
});
