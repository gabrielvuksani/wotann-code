/**
 * Sanity tests for the TUI v2 components (composer-frame redesign).
 *
 * These verify each v2 surface renders without crashing under
 * representative props. Detailed width-collapse + snapshot tests are
 * a Phase 3 follow-up.
 *
 * Design lineage: docs/audit-2026-05-15/tui-revamp-design.md.
 */

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render } from "ink-testing-library";
import { Text } from "ink";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import {
  HeroSplash,
  ComposerFrame,
  StatusRow,
  FooterHintLine,
  TranscriptRow,
  ToolCallRow,
  CommandPaletteV2,
} from "../../../../src/ui/components/v2/index.js";

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

describe("TUI v2 — sanity", () => {
  describe("HeroSplash", () => {
    it("renders the wordmark with version + provider count", () => {
      const { lastFrame } = render(
        withTheme(<HeroSplash version="0.6.0" providerTotal={7} providerReady={5} />),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("v0.6.0");
      expect(frame).toContain("5/7 providers");
    });
  });

  describe("ComposerFrame", () => {
    it("renders status + child", () => {
      const { lastFrame } = render(
        withTheme(
          <ComposerFrame status={<Text>STATUS_HERE</Text>} isStreaming={false}>
            <Text>CHILD_HERE</Text>
          </ComposerFrame>,
        ),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("STATUS_HERE");
      expect(frame).toContain("CHILD_HERE");
    });
  });

  describe("StatusRow", () => {
    it("renders gauge + percent at full width", () => {
      const { lastFrame } = render(
        withTheme(
          <StatusRow
            model="gpt-5"
            provider="openai"
            mode="plan"
            usedTokens={8200}
            maxTokens={131000}
            costUsd={0.003}
            reads={3}
            edits={1}
            bashCalls={0}
            columns={120}
          />,
        ),
      );
      const frame = lastFrame() ?? "";
      // Universal: gauge + percent always present
      expect(frame).toMatch(/%/);
      expect(frame.length).toBeGreaterThan(0);
    });

    it("renders without crashing at narrow width", () => {
      const { lastFrame } = render(
        withTheme(
          <StatusRow
            model="gpt-5"
            provider="openai"
            mode="plan"
            usedTokens={8200}
            maxTokens={131000}
            costUsd={0.003}
            reads={0}
            edits={0}
            bashCalls={0}
            columns={50}
          />,
        ),
      );
      expect((lastFrame() ?? "").length).toBeGreaterThan(0);
    });
  });

  describe("FooterHintLine", () => {
    it("renders idle state", () => {
      const { lastFrame } = render(
        withTheme(<FooterHintLine state="idle" columns={80} />),
      );
      const frame = lastFrame() ?? "";
      // idle hints mention `?` shortcuts per design spec §4.4
      expect(frame).toContain("?");
    });

    it("renders streaming state", () => {
      const { lastFrame } = render(
        withTheme(
          <FooterHintLine
            state="streaming"
            columns={80}
            streamingStartedAt={Date.now() - 4000}
          />,
        ),
      );
      expect((lastFrame() ?? "").length).toBeGreaterThan(0);
    });
  });

  describe("TranscriptRow", () => {
    it("renders user message", () => {
      const { lastFrame } = render(
        withTheme(<TranscriptRow role="user" content="hello world" />),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("hello world");
    });

    it("renders assistant message", () => {
      const { lastFrame } = render(
        withTheme(<TranscriptRow role="assistant" content="reading file" />),
      );
      expect((lastFrame() ?? "").length).toBeGreaterThan(0);
    });
  });

  describe("ToolCallRow", () => {
    it("renders tool call name + arg + meta", () => {
      const { lastFrame } = render(
        withTheme(
          <ToolCallRow name="Read" arg="src/foo.ts" state="ok" meta="6087 lines" />,
        ),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("Read");
      expect(frame).toContain("src/foo.ts");
      expect(frame).toContain("6087 lines");
    });
  });

  describe("CommandPaletteV2", () => {
    it("renders entries", () => {
      const { lastFrame } = render(
        withTheme(
          <CommandPaletteV2
            sections={[
              {
                header: "built-in",
                entries: [
                  { id: "/help", label: "/help", description: "Show all commands" },
                  { id: "/cost", label: "/cost", description: "Predict cost" },
                ],
              },
            ]}
            query=""
            onSelect={vi.fn()}
            onClose={vi.fn()}
          />,
        ),
      );
      const frame = lastFrame() ?? "";
      expect(frame).toContain("/help");
      expect(frame).toContain("/cost");
    });
  });
});
