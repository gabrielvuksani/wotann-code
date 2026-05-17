/**
 * OSC-8 hyperlink helper — unit tests.
 *
 * Verifies the wrapper produces a well-formed OSC 8 escape sequence,
 * that ESC/BEL injection is neutralised, and that capability detection
 * returns the expected verdict for the broad set of terminal env
 * combinations we see in the wild.
 *
 * Why we test the raw byte sequence: the WHOLE point of OSC 8 is that
 * the terminal parses the literal `\x1b]8;;<url>\x07<label>\x1b]8;;\x07`
 * bytes. If a future refactor changes the format string we want to
 * catch it here, not in user-facing flakiness ("clicks don't work
 * anymore").
 */

import { describe, it, expect } from "vitest";
import { osc8Hyperlink, supportsOsc8 } from "../../../src/ui/theme/osc8-hyperlink.js";

describe("osc8Hyperlink", () => {
  it("wraps url + label in the canonical OSC 8 format", () => {
    const wrapped = osc8Hyperlink("https://wotann.com", "wotann.com");
    expect(wrapped).toBe("\x1b]8;;https://wotann.com\x07wotann.com\x1b]8;;\x07");
  });

  it("returns the empty string when label is empty (no invisible-clickable trap)", () => {
    // An empty label would render no glyphs yet still be clickable —
    // dangerous because the user can't see what they're clicking on.
    expect(osc8Hyperlink("https://wotann.com", "")).toBe("");
  });

  it("strips ESC bytes from the url", () => {
    // ESC inside the url would let an attacker close the OSC sequence
    // early and inject a new control code.
    const malicious = "https://wotann.com\x1b]0;evil-title\x07";
    const wrapped = osc8Hyperlink(malicious, "click me");
    expect(wrapped).not.toContain("\x1b]0");
    // ESC byte should be entirely absent from the url payload region
    // (the only \x1b chars in the output should be the two OSC 8 opens).
    const escCount = wrapped.split("\x1b").length - 1;
    expect(escCount).toBe(2); // exactly: open + close
  });

  it("strips BEL bytes from the url", () => {
    // BEL inside the url would terminate the OSC string early, letting
    // the rest of the "url" leak into the visible label region.
    const malicious = "https://wotann.com\x07phishing-text";
    const wrapped = osc8Hyperlink(malicious, "click me");
    // After the strip, the only BEL bytes left should be the two
    // structural ones (one after the canonical url, one closing the
    // OSC). The injected BEL is gone — so the early-terminator attack
    // is neutralised.
    const belCount = wrapped.split("\x07").length - 1;
    expect(belCount).toBe(2); // BEL after url, BEL after closing OSC
    // The url payload should now be the bare original string with the
    // BEL removed; the "phishing-text" suffix is no longer separated
    // from the genuine url, which makes the smuggling visible in
    // logs (auditors can see the mangled url and reject the source).
    expect(wrapped).toContain("https://wotann.comphishing-text");
  });

  it("strips ESC bytes from the label", () => {
    const malicious = "click\x1b]0;evil\x07 me";
    const wrapped = osc8Hyperlink("https://wotann.com", malicious);
    // The OSC 8 close sequence itself uses ESC, so the count must be
    // exactly 2 (open + close) — the label-injected ESC is gone.
    const escCount = wrapped.split("\x1b").length - 1;
    expect(escCount).toBe(2);
  });

  it("strips BEL bytes from the label", () => {
    const malicious = "click\x07 me";
    const wrapped = osc8Hyperlink("https://wotann.com", malicious);
    // The OSC 8 close sequence uses BEL twice (after url, after empty
    // close-payload). The label-injected BEL is gone.
    const belCount = wrapped.split("\x07").length - 1;
    expect(belCount).toBe(2);
  });

  it("preserves percent-encoded URL components untouched", () => {
    const wrapped = osc8Hyperlink("https://wotann.com/auth?code=abc%20def", "Authenticate");
    expect(wrapped).toContain("abc%20def");
  });

  it("preserves multi-byte UTF-8 characters in the label", () => {
    // Norse runic glyphs are part of WOTANN's identity; the wrapper
    // must not mangle them.
    const wrapped = osc8Hyperlink("https://wotann.com", "ᚠ Wotann");
    expect(wrapped).toContain("ᚠ Wotann");
  });

  it("is pure (calling twice with the same input returns identical output)", () => {
    // QB#1 immutability — no internal mutation. Stable identity matters
    // because callers may compose this into memoised render trees.
    const a = osc8Hyperlink("https://wotann.com", "click");
    const b = osc8Hyperlink("https://wotann.com", "click");
    expect(a).toBe(b);
  });
});

describe("supportsOsc8", () => {
  it("returns true for iTerm.app", () => {
    expect(supportsOsc8({ TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" })).toBe(true);
  });

  it("returns true for WezTerm", () => {
    expect(supportsOsc8({ TERM_PROGRAM: "WezTerm", TERM: "xterm-256color" })).toBe(true);
  });

  it("returns true for Kitty (via KITTY_WINDOW_ID)", () => {
    expect(supportsOsc8({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" })).toBe(true);
  });

  it("returns true for Windows Terminal (via WT_SESSION)", () => {
    expect(supportsOsc8({ WT_SESSION: "abc-123", TERM: "xterm-256color" })).toBe(true);
  });

  it("returns true for VTE-based terminals (via VTE_VERSION)", () => {
    expect(supportsOsc8({ VTE_VERSION: "6800", TERM: "xterm-256color" })).toBe(true);
  });

  it("returns false for plain `dumb` TERM", () => {
    // A `dumb` terminal is the canonical "no escape codes" marker; we
    // must refuse to advertise OSC 8 support there.
    expect(supportsOsc8({ TERM: "dumb" })).toBe(false);
  });

  it("returns false for an empty TERM", () => {
    expect(supportsOsc8({ TERM: "" })).toBe(false);
  });

  it("returns false when no relevant env vars are set", () => {
    // Stripped env — no TERM, no TERM_PROGRAM, no known capability
    // signals. Conservative path returns false so callers emit a
    // bare-URL fallback.
    expect(supportsOsc8({})).toBe(false);
  });

  it("returns true for xterm-256color (modern default)", () => {
    // The broad modern-terminal default — we trust it. Even on broken
    // emulators that don't render OSC 8, they silently ignore the
    // bytes (the wrapped escape sequence is invisible noise, not a
    // visible mangling).
    expect(supportsOsc8({ TERM: "xterm-256color" })).toBe(true);
  });

  it("returns true for Alacritty (via ALACRITTY_LOG)", () => {
    expect(supportsOsc8({ ALACRITTY_LOG: "/tmp/alacritty.log", TERM: "alacritty" })).toBe(true);
  });
});
