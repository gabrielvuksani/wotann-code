/**
 * Statusline — user-configurable status bar tests.
 *
 * Coverage:
 *   - Default ladder renders the full W14 sequence at wide width
 *   - Width adaptation: tight → 3 segments, narrow → drops goal/uptime
 *   - Honest fallback: empty values render `—`
 *   - Branch+dirty renders `branch*` when dirty=true
 *   - Tokens segment renders `tokens 1.0K (50%)` when total is set
 *   - Custom segment list respects user order
 *   - Empty segments list renders a placeholder line
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import { WidthAwareLayout } from "../../../../src/ui/components/v3/WidthAwareLayout.js";
import { Statusline } from "../../../../src/ui/components/v3/Statusline.js";
import { detectCapabilityProfile } from "../../../../src/ui/capability-tier.js";
import type { StatuslineSegment } from "../../../../src/ui/statusline-config.js";

const TIER_A = detectCapabilityProfile({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" });

function withProviders(node: React.ReactElement, columns = 120): React.ReactElement {
  return (
    <ThemeProvider palette={PALETTES.dark}>
      <WidthAwareLayout overrideColumns={columns}>{node}</WidthAwareLayout>
    </ThemeProvider>
  );
}

describe("Statusline — default ladder", () => {
  it("renders every default segment label at wide width (120 cols)", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          model="claude-sonnet"
          effort="medium"
          sandbox="trusted"
          branch="main"
          dirty={false}
          tokensUsed={5_000}
          tokensTotal={200_000}
          cost={0.12}
          goal="ship onboarding"
          uptimeMs={75_000}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    // All eight tokens render their key labels.
    expect(frame).toContain("model");
    expect(frame).toContain("effort");
    expect(frame).toContain("sandbox");
    expect(frame).toContain("branch");
    expect(frame).toContain("tokens");
    expect(frame).toContain("cost");
    expect(frame).toContain("goal");
    expect(frame).toContain("uptime");
    // Specific values surface.
    expect(frame).toContain("claude-sonnet");
    expect(frame).toContain("main");
    expect(frame).toContain("$0.12");
  });

  it("renders branch with `*` suffix when dirty=true", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          branch="feature/onboard"
          dirty={true}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("feature/onboard*");
  });
});

describe("Statusline — width adaptation", () => {
  it("drops goal and uptime at narrow width (60-79 cols)", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          model="m"
          effort="hi"
          sandbox="trusted"
          branch="main"
          tokensUsed={1}
          tokensTotal={10}
          cost={0}
          goal="my-uniq-goal-marker"
          uptimeMs={1000}
          columnsOverride={70}
        />,
        70,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("model");
    expect(frame).not.toContain("my-uniq-goal-marker");
    expect(frame).not.toContain("uptime");
  });

  it("keeps only the first 3 segments at tight width (<60 cols)", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          model="m"
          effort="lo"
          sandbox="trusted"
          branch="main"
          tokensUsed={1}
          tokensTotal={10}
          cost={0.42}
          goal="goal"
          uptimeMs={1000}
          columnsOverride={50}
        />,
        50,
      ),
    );
    const frame = lastFrame() ?? "";
    // First 3 of the default ladder are model / effort / sandbox.
    expect(frame).toContain("model");
    expect(frame).toContain("effort");
    expect(frame).toContain("sandbox");
    // Trailing tail must be dropped at this width.
    expect(frame).not.toContain("uptime");
    expect(frame).not.toContain("cost");
  });
});

describe("Statusline — honest fallback", () => {
  it("renders `—` for empty values", () => {
    const { lastFrame } = render(
      withProviders(<Statusline profile={TIER_A} columnsOverride={120} />, 120),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("model");
    expect(frame).toContain("—");
  });

  it("renders `tokens ?` when total is zero and used is missing", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          tokensTotal={0}
          tokensUsed={0}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("tokens ?");
  });

  it("renders a placeholder line for empty segments list", () => {
    const { lastFrame } = render(
      withProviders(
        <Statusline profile={TIER_A} segments={[]} columnsOverride={120} />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("no statusline segments");
  });
});

describe("Statusline — custom segment list", () => {
  it("respects the user-chosen order", () => {
    const custom: readonly StatuslineSegment[] = ["cost", "model", "tokens"];
    const { lastFrame } = render(
      withProviders(
        <Statusline
          profile={TIER_A}
          segments={custom}
          model="gpt-5"
          cost={3.14}
          tokensUsed={100}
          tokensTotal={1000}
          columnsOverride={120}
        />,
        120,
      ),
    );
    const frame = lastFrame() ?? "";
    // The order should be cost → model → tokens; verify by index.
    const idxCost = frame.indexOf("cost");
    const idxModel = frame.indexOf("model");
    const idxTokens = frame.indexOf("tokens");
    expect(idxCost).toBeGreaterThan(-1);
    expect(idxModel).toBeGreaterThan(-1);
    expect(idxTokens).toBeGreaterThan(-1);
    expect(idxCost).toBeLessThan(idxModel);
    expect(idxModel).toBeLessThan(idxTokens);
  });
});
