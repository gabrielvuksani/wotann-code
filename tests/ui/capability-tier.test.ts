/**
 * capability-tier.ts — TIER-A/B/C classification tests.
 *
 * These tests pin the env→tier mapping that every v3 component
 * branches on. Off-by-one bugs in the classifier silently produce
 * wrong-tier renders (e.g. kitty rendering as Tier C and dropping
 * to ASCII), so the matrix below is deliberately exhaustive — one
 * test per supported TerminalKind plus the boundary-condition cases.
 */

import { describe, it, expect } from "vitest";
import {
  classifyTier,
  classifyWidth,
  borderStyleFor,
  detectCapabilityProfile,
  tierFromProfile,
  WIDTH_BREAKPOINTS,
} from "../../src/ui/capability-tier.js";
import type { TerminalProfile } from "../../src/ui/terminal-setup.js";

describe("classifyTier", () => {
  it("kitty is TIER A", () => {
    expect(classifyTier("kitty")).toBe("A");
  });

  it("wezterm is TIER A", () => {
    expect(classifyTier("wezterm")).toBe("A");
  });

  it("ghostty is TIER A", () => {
    expect(classifyTier("ghostty")).toBe("A");
  });

  it("alacritty is TIER A", () => {
    expect(classifyTier("alacritty")).toBe("A");
  });

  it("iterm2 is TIER B", () => {
    expect(classifyTier("iterm2")).toBe("B");
  });

  it("windows-terminal is TIER B", () => {
    expect(classifyTier("windows-terminal")).toBe("B");
  });

  it("gnome-terminal is TIER B", () => {
    expect(classifyTier("gnome-terminal")).toBe("B");
  });

  it("konsole is TIER B", () => {
    expect(classifyTier("konsole")).toBe("B");
  });

  it("tmux is TIER C (multiplexer always wins)", () => {
    expect(classifyTier("tmux")).toBe("C");
  });

  it("zellij is TIER C (multiplexer always wins)", () => {
    expect(classifyTier("zellij")).toBe("C");
  });

  it("screen is TIER C (multiplexer always wins)", () => {
    expect(classifyTier("screen")).toBe("C");
  });

  it("vscode is TIER C", () => {
    expect(classifyTier("vscode")).toBe("C");
  });

  it("apple-terminal is TIER C", () => {
    expect(classifyTier("apple-terminal")).toBe("C");
  });

  it("unknown is TIER C (conservative fallback)", () => {
    expect(classifyTier("unknown")).toBe("C");
  });
});

describe("detectCapabilityProfile — env-driven", () => {
  it("KITTY_WINDOW_ID env produces TIER A profile", () => {
    const profile = detectCapabilityProfile({
      KITTY_WINDOW_ID: "123",
      TERM: "xterm-kitty",
    });
    expect(profile.tier).toBe("A");
    expect(profile.kind).toBe("kitty");
    expect(profile.tierGlyph).toBe("▲");
  });

  it("TERM_PROGRAM=iTerm.app produces TIER B profile", () => {
    const profile = detectCapabilityProfile({
      TERM_PROGRAM: "iTerm.app",
    });
    expect(profile.tier).toBe("B");
    expect(profile.kind).toBe("iterm2");
    expect(profile.tierGlyph).toBe("■");
  });

  it("TMUX=1 produces TIER C profile (multiplexer beats inner)", () => {
    const profile = detectCapabilityProfile({
      TMUX: "/tmp/tmux-1000/default,1,0",
      TERM_PROGRAM: "iTerm.app",
      KITTY_WINDOW_ID: "123",
    });
    expect(profile.tier).toBe("C");
    expect(profile.kind).toBe("tmux");
    expect(profile.tierGlyph).toBe("▢");
    expect(profile.multiplexed).toBe(true);
  });

  it("unknown env produces TIER C profile with conservative defaults", () => {
    const profile = detectCapabilityProfile({});
    expect(profile.tier).toBe("C");
    expect(profile.multiplexed).toBe(false);
    expect(profile.sixel).toBe(false);
  });

  it("kitty profile has sixel enabled (Tier A subset)", () => {
    const profile = detectCapabilityProfile({
      KITTY_WINDOW_ID: "123",
      TERM: "xterm-kitty",
    });
    // kitty is in SIXEL_KINDS and Tier A and unmultiplexed.
    expect(profile.sixel).toBe(true);
  });

  it("iterm2 profile has sixel disabled (Tier B excluded from sixel)", () => {
    const profile = detectCapabilityProfile({
      TERM_PROGRAM: "iTerm.app",
    });
    expect(profile.sixel).toBe(false);
  });
});

describe("tierFromProfile — persisted-profile path", () => {
  it("re-tiers a kitty TerminalProfile to TIER A", () => {
    const profile: TerminalProfile = {
      kind: "kitty",
      trueColor: true,
      kittyKeyboard: true,
      osc133: true,
      kittyGraphics: true,
      altScreen: true,
    };
    const cap = tierFromProfile(profile);
    expect(cap.tier).toBe("A");
    expect(cap.sixel).toBe(true);
  });

  it("re-tiers a tmux TerminalProfile to TIER C", () => {
    const profile: TerminalProfile = {
      kind: "tmux",
      trueColor: true,
      kittyKeyboard: false,
      osc133: false,
      kittyGraphics: false,
      altScreen: true,
    };
    const cap = tierFromProfile(profile);
    expect(cap.tier).toBe("C");
    expect(cap.multiplexed).toBe(true);
  });
});

describe("classifyWidth", () => {
  it("≥120 cols is wide", () => {
    expect(classifyWidth(120)).toBe("wide");
    expect(classifyWidth(200)).toBe("wide");
  });

  it("80-119 cols is standard", () => {
    expect(classifyWidth(80)).toBe("standard");
    expect(classifyWidth(119)).toBe("standard");
  });

  it("60-79 cols is narrow", () => {
    expect(classifyWidth(60)).toBe("narrow");
    expect(classifyWidth(79)).toBe("narrow");
  });

  it("<60 cols is tight", () => {
    expect(classifyWidth(0)).toBe("tight");
    expect(classifyWidth(59)).toBe("tight");
  });

  it("breakpoint table is sorted descending", () => {
    const widths = WIDTH_BREAKPOINTS.map(([, w]) => w);
    const sorted = [...widths].sort((a, b) => b - a);
    expect(widths).toEqual(sorted);
  });
});

describe("borderStyleFor", () => {
  it("Tier A wide gets round", () => {
    expect(borderStyleFor("A", "wide")).toBe("round");
  });

  it("Tier A tight drops to single", () => {
    expect(borderStyleFor("A", "tight")).toBe("single");
  });

  it("Tier B standard gets round", () => {
    expect(borderStyleFor("B", "standard")).toBe("round");
  });

  it("Tier C wide drops to single (tier wins over width)", () => {
    expect(borderStyleFor("C", "wide")).toBe("single");
  });

  it("Tier C tight stays single", () => {
    expect(borderStyleFor("C", "tight")).toBe("single");
  });
});
