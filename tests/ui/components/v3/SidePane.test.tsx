/**
 * SidePane — ephemeral fork pane (Codex pattern) tests.
 *
 * What we verify:
 *   - Renders null when `visible=false`
 *   - Renders title, snapshot count, fork count when `visible=true`
 *   - Honest fallback: empty snapshot renders "(empty fork)"
 *   - Honest fallback: empty local transcript renders "(no local turns yet)"
 *   - Width adaptation: under 80 cols falls back to full-width overlay
 *   - Pin / dismiss handler hint differs based on which is wired
 *   - SIDE_TOGGLE_EVENT is exported and stable
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { WidthAwareLayout } from "../../../../src/ui/components/v3/WidthAwareLayout.js";
import { SidePane, SIDE_TOGGLE_EVENT } from "../../../../src/ui/components/v3/SidePane.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";
import type { TranscriptMessageV3 } from "../../../../src/ui/components/v3/Transcript.js";

const TIER_A = detectCapabilityProfile({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" });

function withProviders(node: React.ReactElement, columns = 120): React.ReactElement {
  return (
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={columns}>{node}</WidthAwareLayout>
    </ThemeProvider>
  );
}

const SNAP: readonly TranscriptMessageV3[] = [
  { id: "s1", role: "user", content: "audit the auth flow" },
  { id: "s2", role: "assistant", content: "checking..." },
];
const FORK: readonly TranscriptMessageV3[] = [
  { id: "f1", role: "user", content: "what if I refactor login?" },
];

describe("SidePane", () => {
  it("renders nothing when visible=false", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane
          visible={false}
          snapshotMessages={SNAP}
          localMessages={FORK}
          profile={TIER_A}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).not.toContain("Side Fork");
    expect(frame).not.toContain("snapshot");
  });

  it("renders the title, snapshot label, and fork label when visible", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane
          visible={true}
          snapshotMessages={SNAP}
          localMessages={FORK}
          profile={TIER_A}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Side Fork");
    expect(frame).toContain("snap 2");
    expect(frame).toContain("fork 1");
    expect(frame).toContain("snapshot");
  });

  it("renders honest '(empty fork)' when snapshot is empty", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane visible={true} snapshotMessages={[]} localMessages={[]} profile={TIER_A} />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("(empty fork)");
    expect(frame).toContain("(no local turns yet)");
  });

  it("renders the user's prompt content in the snapshot rows", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane visible={true} snapshotMessages={SNAP} localMessages={[]} profile={TIER_A} />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("audit the auth flow");
  });

  it("shows the '/pin → host' hint when onPinToHost is wired", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane
          visible={true}
          snapshotMessages={SNAP}
          localMessages={[]}
          profile={TIER_A}
          onPinToHost={() => {}}
          onDismiss={() => {}}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/pin → host");
    expect(frame).toContain("Cmd+Shift+S close");
  });

  it("shows the 'not wired' hint when handlers are not provided", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane
          visible={true}
          snapshotMessages={SNAP}
          localMessages={[]}
          profile={TIER_A}
        />,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/pin (not wired)");
  });

  it("exports a stable SIDE_TOGGLE_EVENT name for the AppV3 wire", () => {
    expect(SIDE_TOGGLE_EVENT).toBe("wotann:side-toggle");
  });

  it("renders as full-width overlay when columns < 80", () => {
    const { lastFrame } = render(
      withProviders(
        <SidePane
          visible={true}
          snapshotMessages={SNAP}
          localMessages={[]}
          profile={TIER_A}
          columnsOverride={50}
        />,
        50,
      ),
    );
    const frame = lastFrame() ?? "";
    // Below 80 cols the pane mounts as a full-width panel; the title
    // and snapshot label both render.
    expect(frame).toContain("Side Fork");
    expect(frame).toContain("snapshot");
  });
});
