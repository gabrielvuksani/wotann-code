import { describe, it, expect } from "vitest";
import {
  ALL_HELP_ENTRIES,
  HELP_CATEGORIES,
  HELP_ENTRY_COUNT,
  getHelpByCategory,
  searchHelp,
} from "../../src/ui/help-registry.js";

describe("help-registry — invariants", () => {
  it("has at least 60 entries (drift guard — fail if commands deleted without updating test)", () => {
    expect(HELP_ENTRY_COUNT).toBeGreaterThanOrEqual(60);
    expect(ALL_HELP_ENTRIES.length).toBe(HELP_ENTRY_COUNT);
  });

  it("every entry has a /-prefixed command and a non-empty description", () => {
    for (const entry of ALL_HELP_ENTRIES) {
      expect(entry.command.startsWith("/")).toBe(true);
      expect(entry.description.length).toBeGreaterThan(0);
      expect(HELP_CATEGORIES).toContain(entry.category);
    }
  });

  it("commands are unique by id (no double-registration)", () => {
    const ids = ALL_HELP_ENTRIES.map((e) => e.command.split(/\s+/)[0]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("registry array is frozen (mutation throws in strict mode)", () => {
    expect(Object.isFrozen(ALL_HELP_ENTRIES)).toBe(true);
  });
});

describe("getHelpByCategory", () => {
  it("returns entries only from the requested category", () => {
    for (const cat of HELP_CATEGORIES) {
      const entries = getHelpByCategory(cat);
      for (const entry of entries) {
        expect(entry.category).toBe(cat);
      }
    }
  });

  it("Session category contains canonical commands (/help, /exit, /clear)", () => {
    const session = getHelpByCategory("Session");
    const cmds = session.map((e) => e.command);
    expect(cmds).toContain("/help");
    expect(cmds).toContain("/exit");
    expect(cmds).toContain("/clear");
  });

  it("Terminal category contains the codex-parity /tui and Claude-parity /terminal-setup", () => {
    const terminal = getHelpByCategory("Terminal");
    const cmds = terminal.map((e) => e.command);
    expect(cmds.some((c) => c.startsWith("/tui"))).toBe(true);
    expect(cmds.some((c) => c.startsWith("/terminal-setup"))).toBe(true);
  });

  it("returned arrays are frozen so callers cannot mutate the registry", () => {
    const entries = getHelpByCategory("Session");
    expect(Object.isFrozen(entries)).toBe(true);
  });
});

describe("searchHelp", () => {
  it("empty query returns the full registry", () => {
    expect(searchHelp("").length).toBe(ALL_HELP_ENTRIES.length);
    expect(searchHelp("   ").length).toBe(ALL_HELP_ENTRIES.length);
  });

  it("strips a leading slash from the query (so /co matches /copy)", () => {
    const a = searchHelp("/co");
    const b = searchHelp("co");
    expect(a.length).toBe(b.length);
  });

  it("ranks command-prefix matches above description-substring matches", () => {
    const results = searchHelp("copy");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.command).toBe("/copy");
  });

  it("matches inside description when no command-prefix match exists", () => {
    const results = searchHelp("clipboard");
    const cmds = results.map((r) => r.command);
    // /copy mentions clipboard; /share mentions clipboard
    expect(cmds.some((c) => c === "/copy")).toBe(true);
  });

  it("returns an empty array for unknown queries", () => {
    expect(searchHelp("zzz-no-such-command-xyz").length).toBe(0);
  });
});
