/**
 * TypedSlashPanel — inline auto-suggest tests.
 *
 * The panel is purely render — no keyboard handlers, no state mutation.
 * Tests just verify the right rows appear for representative draft
 * strings, the empty-state message renders honestly, and the exact-
 * match border-colour cue flips when the typed command is registered.
 *
 * Mounting wraps the component in ThemeProvider so tone tokens resolve.
 * No WidthAwareLayout needed — TypedSlashPanel doesn't read width.
 */

import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { ThemeProvider } from "../../../../src/ui/theme/context.js";
import { PALETTES } from "../../../../src/ui/themes.js";
import {
  TypedSlashPanel,
  draftIsExactSlashMatch,
} from "../../../../src/ui/components/v3/TypedSlashPanel.js";
import type { SlashCommand } from "../../../../src/ui/slash-commands/index.js";

function makeCmd(partial: Partial<SlashCommand> & { id: string }): SlashCommand {
  return {
    id: partial.id,
    description: partial.description ?? `desc for ${partial.id}`,
    category: partial.category ?? "Misc",
    aliases: partial.aliases,
    handler: partial.handler ?? (() => ({ ok: true })),
  };
}

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

describe("TypedSlashPanel", () => {
  it("renders nothing when the draft does not start with /", () => {
    const commands = [makeCmd({ id: "/help" })];
    const { lastFrame } = render(
      withTheme(<TypedSlashPanel draft="hello" commands={commands} />),
    );
    const frame = lastFrame() ?? "";
    // Empty frame — nothing rendered.
    expect(frame).toBe("");
  });

  it("renders all commands when draft is a bare slash", () => {
    const commands = [makeCmd({ id: "/help" }), makeCmd({ id: "/cost" })];
    const { lastFrame } = render(
      withTheme(<TypedSlashPanel draft="/" commands={commands} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/help");
    expect(frame).toContain("/cost");
  });

  it("filters by prefix when draft has more chars", () => {
    const commands = [
      makeCmd({ id: "/help" }),
      makeCmd({ id: "/cost" }),
      makeCmd({ id: "/model" }),
    ];
    const { lastFrame } = render(
      withTheme(<TypedSlashPanel draft="/co" commands={commands} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/cost");
    expect(frame).not.toContain("/help");
  });

  it("renders honest empty-state when nothing matches", () => {
    const commands = [makeCmd({ id: "/help" })];
    const { lastFrame } = render(
      withTheme(<TypedSlashPanel draft="/zzzz" commands={commands} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("No matching commands");
  });

  it("shows the `Enter dispatches` hint when draft exactly matches a command", () => {
    const commands = [makeCmd({ id: "/model" })];
    const { lastFrame } = render(
      withTheme(<TypedSlashPanel draft="/model" commands={commands} />),
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("/model");
    expect(frame).toContain("Enter dispatches");
  });

  it("treats `/model claude-opus` as an exact match against `/model`", () => {
    const commands = [makeCmd({ id: "/model" })];
    expect(draftIsExactSlashMatch(commands, "/model claude-opus")).toBe(true);
  });

  it("treats `/quit` as exact-match when registered as an alias of /exit", () => {
    const commands = [makeCmd({ id: "/exit", aliases: ["/quit"] })];
    expect(draftIsExactSlashMatch(commands, "/quit")).toBe(true);
    expect(draftIsExactSlashMatch(commands, "/exit")).toBe(true);
    expect(draftIsExactSlashMatch(commands, "/quack")).toBe(false);
  });
});
