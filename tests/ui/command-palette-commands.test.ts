import { describe, expect, it, vi } from "vitest";
import { buildR09Commands } from "../../src/ui/components/CommandPaletteCommands.js";

describe("buildR09Commands", () => {
  it("does not advertise the settings command as a navigational settings overlay", () => {
    const messages: string[] = [];
    const commands = buildR09Commands({
      appendSystemMessage: (content) => messages.push(content),
      onVoiceCapture: vi.fn(),
      onCycleMode: vi.fn(),
      onOpenMagic: vi.fn(),
      onOpenProviderSetup: vi.fn(),
    });

    const settings = commands.find((command) => command.id === "r09.settings");
    expect(settings).toBeDefined();
    expect(settings?.description).not.toMatch(/^Open /);

    settings?.handler();
    expect(messages.join("\n")).toContain("TUI settings shortcuts");
  });
});
