/**
 * Tests for the ComposerHistory wire into the TUI PromptInput (V9 ZW-2).
 *
 * Rather than render the React component (Ink requires a TTY), this suite
 * verifies the contract that the wire relies on:
 *
 *   - `ComposerHistory` constructs with a custom path and persists adds
 *     across instances (cross-session persistence).
 *   - `add()` filters slash-commands and whitespace (so / commands never
 *     pollute the up-arrow recall).
 *   - `add()` dedupes consecutive duplicates (so repeated identical submits
 *     don't bloat the file).
 *   - `previous()` returns the newest entry first; `next()` walks back.
 *   - `getAll()` returns a sorted (oldest-first) snapshot — used by the
 *     PromptInput's `useMemo` snapshot for the up-arrow walk.
 *
 * The PromptInput wire is asserted by reading the file and confirming the
 * required import and call sites are present — a compile-time assertion
 * without spinning a React tree.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ComposerHistory } from "../../src/tui/composer-history.js";

describe("ComposerHistory — TUI wire contract", () => {
  let dir: string;
  let histPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-composer-"));
    histPath = join(dir, "composer-history.txt");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("persists adds across instances (cross-session persistence)", () => {
    const a = new ComposerHistory(histPath);
    a.add("first prompt");
    a.add("second prompt");

    const b = new ComposerHistory(histPath);
    expect(b.getAll()).toEqual(["first prompt", "second prompt"]);
  });

  it("skips slash commands and whitespace-only entries", () => {
    const h = new ComposerHistory(histPath);
    h.add("/help");
    h.add("   ");
    h.add("real prompt");
    expect(h.getAll()).toEqual(["real prompt"]);
  });

  it("dedupes consecutive identical submissions", () => {
    const h = new ComposerHistory(histPath);
    h.add("same");
    h.add("same");
    h.add("same");
    h.add("different");
    h.add("different");
    expect(h.getAll()).toEqual(["same", "different"]);
  });

  it("previous() walks oldest-ward, next() walks newest-ward", () => {
    const h = new ComposerHistory(histPath);
    h.add("a");
    h.add("b");
    h.add("c");
    // Cursor starts just past newest; first previous() returns newest.
    expect(h.previous()).toBe("c");
    expect(h.previous()).toBe("b");
    expect(h.previous()).toBe("a");
    // At oldest, previous() clamps.
    expect(h.previous()).toBe("a");
    // next() walks forward.
    expect(h.next()).toBe("b");
    expect(h.next()).toBe("c");
    // Past newest, next() returns undefined (composer clears buffer).
    expect(h.next()).toBeUndefined();
  });
});

describe("PromptInput.tsx — wires ComposerHistory", () => {
  it("imports ComposerHistory and calls add() on submit", () => {
    const src = readFileSync(
      join(
        process.cwd(),
        "src",
        "ui",
        "components",
        "PromptInput.tsx",
      ),
      "utf8",
    );
    // ESM import of the ComposerHistory module.
    expect(src).toContain('from "../../tui/composer-history.js"');
    // Singleton accessor.
    expect(src).toContain("getPersistentHistory");
    // add() is called on submit.
    expect(src).toContain("persistentHistory?.add(trimmed)");
    // combinedHistory is used by both up/down arrow nav.
    expect(src).toContain("combinedHistory");
  });
});
