import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";

import { PromptInput } from "../../../src/ui/components/PromptInput.js";
import { ThemeProvider } from "../../../src/ui/theme/context.js";
import { PALETTES } from "../../../src/ui/themes.js";

const tick = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function withTheme(node: React.ReactElement): React.ReactElement {
  return <ThemeProvider palette={PALETTES.dark}>{node}</ThemeProvider>;
}

describe("PromptInput Vim mode", () => {
  it("supports insert, normal-mode movement, x deletion, append, and submit", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      withTheme(<PromptInput onSubmit={onSubmit} vimMode placeholder="Ask" />),
    );

    stdin.write("abc");
    await tick();
    expect(lastFrame()).toContain("abc");

    stdin.write("\u001B"); // Esc -> NORMAL
    await tick();
    expect(lastFrame()).toContain("NORMAL");

    stdin.write("h"); // move to b
    await tick();
    stdin.write("x"); // delete b => ac
    await tick();
    expect(lastFrame()).toContain("ac");
    expect(lastFrame()).not.toContain("abc");

    stdin.write("A");
    await tick();
    stdin.write("!");
    await tick();
    expect(lastFrame()).toContain("INSERT");
    expect(lastFrame()).toContain("ac!");

    stdin.write("\r");
    await tick();
    expect(onSubmit).toHaveBeenCalledWith("ac!");
  });
});

describe("PromptInput history search", () => {
  it("recalls the newest history entry matching the current draft with Ctrl+R", async () => {
    const { stdin, lastFrame } = render(
      withTheme(
        <PromptInput
          onSubmit={vi.fn()}
          history={["fix auth race", "write docs for plugin loader"]}
          placeholder="Ask"
        />,
      ),
    );

    stdin.write("docs");
    await tick();
    expect(lastFrame()).toContain("docs");

    stdin.write("\x12");
    await tick();
    expect(lastFrame()).toContain("write docs for plugin loader");
  });

  describe("PromptInput terminal newline handling", () => {
    it("submits when a pseudo-terminal emits raw linefeed instead of Ink key.return", async () => {
      const onSubmit = vi.fn();
      const { stdin } = render(withTheme(<PromptInput onSubmit={onSubmit} placeholder="Ask" />));

      stdin.write("status check");
      await tick();
      stdin.write("\n");
      await tick();

      expect(onSubmit).toHaveBeenCalledWith("status check");
    });
  });
});
