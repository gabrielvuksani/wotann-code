/**
 * Tests for src/ui/alt-buffer-mode.ts — codex-style alt-screen resolver.
 *
 * Coverage matrix:
 *   - Explicit env override (each of "always" / "never" / "auto") returns
 *     verbatim, case-insensitive, with whitespace trimmed.
 *   - Bad env values fall back to "auto" rather than throwing — typo
 *     resilience.
 *   - Zellij detection wins regardless of which ZELLIJ_* var is set.
 *   - tmux detection on TMUX and TMUX_PANE.
 *   - "auto" with no multiplexer present → alt-screen ON.
 *   - shouldEnterAltBuffer: always/never short-circuit before
 *     multiplexer detection so the boolean is deterministic.
 *
 * These tests pass a Readonly<NodeJS.ProcessEnv> directly instead of
 * mutating process.env — the resolver is pure-of-env so the test is
 * pure-of-env too. No setup/teardown needed.
 */

import { describe, it, expect } from "vitest";
import {
  resolveAlternateScreenMode,
  shouldEnterAltBuffer,
  type AltScreenMode,
} from "../../src/ui/alt-buffer-mode.js";

describe("resolveAlternateScreenMode — explicit env override", () => {
  it("returns 'always' when WOTANN_TUI_ALT_SCREEN=always", () => {
    expect(resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "always" })).toBe(
      "always",
    );
  });

  it("returns 'never' when WOTANN_TUI_ALT_SCREEN=never", () => {
    expect(resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "never" })).toBe(
      "never",
    );
  });

  it("returns 'auto' when WOTANN_TUI_ALT_SCREEN=auto", () => {
    expect(resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "auto" })).toBe(
      "auto",
    );
  });

  it("normalizes case and trims whitespace on the env value", () => {
    expect(
      resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "  NEVER  " }),
    ).toBe("never");
    expect(
      resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "Always" }),
    ).toBe("always");
  });

  it("falls back to 'auto' for unset, empty, or unknown env values", () => {
    expect(resolveAlternateScreenMode({})).toBe("auto");
    expect(resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "" })).toBe(
      "auto",
    );
    expect(
      resolveAlternateScreenMode({ WOTANN_TUI_ALT_SCREEN: "fullscreen" }),
    ).toBe("auto");
  });

  it("env override beats multiplexer presence", () => {
    // Even inside tmux, an explicit 'always' wins. The point of the env
    // var is to give power users a way back to the codex-style "always".
    const insideTmuxButForcedAlways = {
      WOTANN_TUI_ALT_SCREEN: "always",
      TMUX: "/tmp/tmux-1000/default,1234,0",
    } as const;
    expect(resolveAlternateScreenMode(insideTmuxButForcedAlways)).toBe(
      "always",
    );
  });
});

describe("shouldEnterAltBuffer — explicit modes short-circuit", () => {
  it("'always' returns true regardless of env", () => {
    expect(shouldEnterAltBuffer("always", {})).toBe(true);
    expect(shouldEnterAltBuffer("always", { TMUX: "1", ZELLIJ: "1" })).toBe(
      true,
    );
  });

  it("'never' returns false regardless of env", () => {
    expect(shouldEnterAltBuffer("never", {})).toBe(false);
    expect(shouldEnterAltBuffer("never", { TMUX: "1" })).toBe(false);
  });
});

describe("shouldEnterAltBuffer — 'auto' multiplexer detection", () => {
  const auto: AltScreenMode = "auto";

  it("enters alt-buffer outside any multiplexer", () => {
    expect(shouldEnterAltBuffer(auto, {})).toBe(true);
    // Unrelated env vars must not trip detection.
    expect(
      shouldEnterAltBuffer(auto, { TERM: "xterm-256color", LANG: "C" }),
    ).toBe(true);
  });

  it("disables alt-buffer inside Zellij (ZELLIJ set)", () => {
    expect(shouldEnterAltBuffer(auto, { ZELLIJ: "0" })).toBe(false);
  });

  it("disables alt-buffer inside Zellij (ZELLIJ_SESSION_NAME set)", () => {
    expect(
      shouldEnterAltBuffer(auto, { ZELLIJ_SESSION_NAME: "my-session" }),
    ).toBe(false);
  });

  it("disables alt-buffer inside Zellij (ZELLIJ_VERSION set)", () => {
    expect(shouldEnterAltBuffer(auto, { ZELLIJ_VERSION: "0.40.1" })).toBe(
      false,
    );
  });

  it("disables alt-buffer inside tmux (TMUX set)", () => {
    expect(
      shouldEnterAltBuffer(auto, { TMUX: "/tmp/tmux-1000/default,123,0" }),
    ).toBe(false);
  });

  it("disables alt-buffer inside tmux (TMUX_PANE set)", () => {
    expect(shouldEnterAltBuffer(auto, { TMUX_PANE: "%0" })).toBe(false);
  });

  it("ignores empty-string multiplexer vars (unset semantics)", () => {
    // Some shells export TMUX="" when not actually in tmux; treat that
    // as "not in tmux" to avoid disabling alt-screen for users who never
    // wanted to opt out.
    expect(shouldEnterAltBuffer(auto, { TMUX: "", ZELLIJ: "" })).toBe(true);
  });
});

describe("resolveAlternateScreenMode + shouldEnterAltBuffer composition", () => {
  it("default path: no env, no multiplexer → alt-buffer ON", () => {
    const env = {};
    const mode = resolveAlternateScreenMode(env);
    expect(mode).toBe("auto");
    expect(shouldEnterAltBuffer(mode, env)).toBe(true);
  });

  it("default path: no env, inside tmux → alt-buffer OFF (the whole point of this port)", () => {
    const env = { TMUX: "1" };
    const mode = resolveAlternateScreenMode(env);
    expect(mode).toBe("auto");
    expect(shouldEnterAltBuffer(mode, env)).toBe(false);
  });

  it("override path: never inside tmux → alt-buffer OFF (env redundantly confirms)", () => {
    const env = { WOTANN_TUI_ALT_SCREEN: "never", TMUX: "1" };
    const mode = resolveAlternateScreenMode(env);
    expect(mode).toBe("never");
    expect(shouldEnterAltBuffer(mode, env)).toBe(false);
  });

  it("override path: always inside Zellij → alt-buffer ON (user explicitly opted in)", () => {
    const env = { WOTANN_TUI_ALT_SCREEN: "always", ZELLIJ: "1" };
    const mode = resolveAlternateScreenMode(env);
    expect(mode).toBe("always");
    expect(shouldEnterAltBuffer(mode, env)).toBe(true);
  });
});
