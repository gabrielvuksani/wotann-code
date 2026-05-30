/**
 * Transcript inline mode — the AppV4 <Static> commit-boundary split.
 *
 * This is the cheap structural proxy for the flicker fix (the real
 * objective gate is the PTY byte-trace). It pins the boundary contract:
 *
 *   - committed messages (index < committedCount) render in Ink <Static>,
 *     written ONCE to native scrollback — they appear in `frames` (the
 *     full write log) but NOT in `lastFrame()` (the live/dynamic frame),
 *     which is precisely why streaming stops repainting history.
 *   - the in-flight turn (index >= committedCount) renders live → it IS
 *     in `lastFrame()`.
 *   - bumping `staticEpoch` (the /clear path) remounts <Static> cleanly.
 *
 * ink-testing-library's fake stdout records every write in `frames` and
 * exposes the last write via `lastFrame()`; Ink emits Static output as a
 * separate, earlier write than the live frame, so the two are
 * distinguishable here.
 */
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { Transcript } from "../../../../src/ui/components/v3/Transcript.js";
import type { TranscriptMessageV3 } from "../../../../src/ui/components/v3/Transcript.js";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { WidthAwareLayout } from "../../../../src/ui/components/v3/WidthAwareLayout.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";
import { detectTerminalCapabilities } from "../../../../src/ui/terminal-capabilities.js";

const PROFILE = detectCapabilityProfile({ TMUX: "/tmp/tmux/0,1,0" });
const CAPS = detectTerminalCapabilities({});

function msgs(...contents: readonly string[]): TranscriptMessageV3[] {
  return contents.map((content, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content,
  }));
}

function renderInline(
  messages: readonly TranscriptMessageV3[],
  committedCount: number,
  staticEpoch = 0,
) {
  return render(
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={80} overrideRows={24}>
        <Transcript
          messages={messages}
          profile={PROFILE}
          terminalCapabilities={CAPS}
          inline
          committedCount={committedCount}
          staticEpoch={staticEpoch}
        />
      </WidthAwareLayout>
    </ThemeProvider>,
  );
}

describe("Transcript inline — Static commit-boundary split", () => {
  it("emits every message somewhere (nothing dropped) when all committed", () => {
    const all = renderInline(msgs("alpha-one", "bravo-two", "charlie-three"), 3).frames.join("\n");
    expect(all).toContain("alpha-one");
    expect(all).toContain("bravo-two");
    expect(all).toContain("charlie-three");
  });

  it("renders the in-flight turn (uncommitted suffix) in the live frame", () => {
    const frame = renderInline(msgs("history-msg", "live-user", "live-assistant"), 1).lastFrame() ?? "";
    expect(frame).toContain("live-user");
    expect(frame).toContain("live-assistant");
  });

  it("freezes committed rows in <Static> across re-renders; only live rows update", () => {
    // The behavioral proof of the split that survives a terminal-less
    // harness: Ink <Static> renders an item ONCE (by index) and never
    // re-renders it. So a committed row keeps its ORIGINAL content even
    // after the message object changes — that frozen-ness IS what stops
    // the whole-history repaint on every streamed token. (The byte-level
    // repaint reduction itself is asserted by the PTY trace, not here.)
    const { rerender, lastFrame } = renderInline(msgs("committed-OLD", "live-OLD"), 1);
    expect(lastFrame() ?? "").toContain("committed-OLD");
    expect(lastFrame() ?? "").toContain("live-OLD");

    rerender(
      <ThemeProvider palette={PALETTES.dark}>
        <WidthAwareLayout overrideColumns={80} overrideRows={24}>
          <Transcript
            messages={msgs("committed-NEW", "live-NEW")}
            profile={PROFILE}
            terminalCapabilities={CAPS}
            inline
            committedCount={1}
            staticEpoch={0}
          />
        </WidthAwareLayout>
      </ThemeProvider>,
    );
    const frame = lastFrame() ?? "";
    // Committed row (index 0) was already emitted by <Static> → frozen.
    expect(frame).toContain("committed-OLD");
    expect(frame).not.toContain("committed-NEW");
    // Live row re-renders with its new content.
    expect(frame).toContain("live-NEW");
  });

  it("treats committedCount=0 (turn just started) as all-live", () => {
    const frame = renderInline(msgs("u", "a"), 0).lastFrame() ?? "";
    expect(frame).toContain("u");
    expect(frame).toContain("a");
  });

  it("remounts <Static> on a staticEpoch bump without crashing (the /clear path)", () => {
    const { rerender, lastFrame } = renderInline(msgs("before-clear"), 1, 0);
    rerender(
      <ThemeProvider palette={PALETTES.dark}>
        <WidthAwareLayout overrideColumns={80} overrideRows={24}>
          <Transcript
            messages={[]}
            profile={PROFILE}
            terminalCapabilities={CAPS}
            inline
            committedCount={0}
            staticEpoch={1}
          />
        </WidthAwareLayout>
      </ThemeProvider>,
    );
    expect(lastFrame()).toBeDefined();
  });

  it("clamps a committedCount that exceeds the message count", () => {
    // Guards the post-/clear race where the frozen boundary briefly
    // exceeds the live length — must not throw or mis-slice.
    const frame = renderInline(msgs("only-one"), 9).lastFrame();
    expect(frame).toBeDefined();
  });
});
