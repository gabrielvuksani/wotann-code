/**
 * Unit tests for markdown-stream — fence-aware streaming boundary
 * detector + nested-fence normaliser (claw-code render.rs port).
 *
 * Coverage mirrors the 6 streaming tests in claw's render.rs:982-1053
 * plus extra edge cases for the TypeScript port.
 *
 *   - empty input -> no flush
 *   - single completed fence -> flushes whole thing
 *   - half-open fence at end -> kept buffered
 *   - nested triple-backticks in outer fence -> normalised to quadruple
 *   - tilde fence + backtick fence interleaved
 *   - many small deltas reconstructing one fence
 *   - blank-line outside fence is a safe boundary
 *   - text-only stream -> flushes on newlines
 *   - findStreamSafeBoundary primitive checks
 *   - normalizeNestedFences primitive checks
 */

import { describe, expect, it } from "vitest";
import {
  MarkdownStreamState,
  findStreamSafeBoundary,
  normalizeNestedFences,
} from "../../src/ui/markdown-stream.js";

describe("MarkdownStreamState.push — basic boundary behaviour", () => {
  it("does not flush on empty input", () => {
    const state = new MarkdownStreamState();
    const result = state.push("");
    expect(result.readyToFlush).toBe("");
    expect(result.pending).toBe("");
  });

  it("does not flush an in-progress heading without a blank line", () => {
    const state = new MarkdownStreamState();
    const result = state.push("# Heading");
    expect(result.readyToFlush).toBe("");
    expect(result.pending).toBe("# Heading");
  });

  it("flushes a heading + paragraph after a blank line", () => {
    const state = new MarkdownStreamState();
    expect(state.push("# Heading").readyToFlush).toBe("");
    const flushed = state.push("\n\nParagraph\n\n").readyToFlush;
    expect(flushed).toContain("# Heading");
    expect(flushed).toContain("Paragraph");
    // The two blank-line boundaries should consume everything we
    // streamed in — pending must be empty.
    expect(state.pending).toBe("");
  });

  it("flushes only after a code fence closes", () => {
    const state = new MarkdownStreamState();
    expect(state.push("```rust\nfn main() {}\n").readyToFlush).toBe("");
    const flushed = state.push("```\n").readyToFlush;
    expect(flushed).toContain("```rust");
    expect(flushed).toContain("fn main()");
    expect(flushed).toContain("```\n");
    expect(state.pending).toBe("");
  });

  it("keeps a half-open fence buffered at the end of stream", () => {
    const state = new MarkdownStreamState();
    const result = state.push("```ts\nconst x = 1;\n");
    expect(result.readyToFlush).toBe("");
    expect(state.pending).toContain("const x = 1;");
  });
});

describe("MarkdownStreamState.push — nested fences", () => {
  it("does not let an inner ``` close an outer ```` fence", () => {
    const state = new MarkdownStreamState();
    expect(
      state.push("````markdown\n```rust\nfn inner() {}\n").readyToFlush,
    ).toBe("");
    expect(state.push("```\n").readyToFlush).toBe("");
    const flushed = state.push("````\n").readyToFlush;
    expect(flushed).toContain("fn inner()");
    expect(flushed).toContain("```rust");
    expect(state.pending).toBe("");
  });

  it("distinguishes backtick fences from tilde fences", () => {
    const state = new MarkdownStreamState();
    expect(state.push("~~~text\n").readyToFlush).toBe("");
    // A backtick fence inside a tilde fence is just content; it
    // must not flush.
    expect(
      state.push("```\nstill inside tilde fence\n").readyToFlush,
    ).toBe("");
    expect(state.push("```\n").readyToFlush).toBe("");
    const flushed = state.push("~~~\n").readyToFlush;
    expect(flushed).toContain("still inside tilde fence");
    expect(flushed).toContain("~~~text");
    expect(flushed).toContain("~~~\n");
    expect(state.pending).toBe("");
  });
});

describe("MarkdownStreamState.push — fine-grained streaming", () => {
  it("reconstructs a fence from many small deltas", () => {
    const state = new MarkdownStreamState();
    const chunks = [
      "``",
      "`p",
      "y",
      "thon\n",
      "def ",
      "f(): ",
      "pass\n",
      "``",
      "`\n",
    ];
    let totalFlushed = "";
    for (const c of chunks) {
      totalFlushed += state.push(c).readyToFlush;
    }
    expect(totalFlushed).toContain("```python");
    expect(totalFlushed).toContain("def f(): pass");
    expect(totalFlushed.trim().endsWith("```")).toBe(true);
    expect(state.pending).toBe("");
  });

  it("flushes a text-only stream at blank-line boundaries", () => {
    const state = new MarkdownStreamState();
    expect(state.push("First paragraph.").readyToFlush).toBe("");
    const r1 = state.push("\n\n").readyToFlush;
    expect(r1).toContain("First paragraph.");

    expect(state.push("Second line").readyToFlush).toBe("");
    const r2 = state.push("\n\nThird\n\n").readyToFlush;
    expect(r2).toContain("Second line");
    expect(r2).toContain("Third");
    expect(state.pending).toBe("");
  });

  it("does not flush a single-newline boundary (CommonMark blank-line rule)", () => {
    const state = new MarkdownStreamState();
    // Single `\n` between content is NOT a blank line — content
    // could still merge into a paragraph.
    expect(state.push("Line one\nLine two").readyToFlush).toBe("");
    const flushed = state.push("\n\n").readyToFlush;
    expect(flushed).toContain("Line one");
    expect(flushed).toContain("Line two");
  });
});

describe("MarkdownStreamState.flush — terminal release", () => {
  it("returns empty string when only whitespace is pending", () => {
    const state = new MarkdownStreamState();
    state.push("   \n\t");
    expect(state.flush()).toBe("");
    expect(state.pending).toBe("");
  });

  it("returns the remaining buffer when content is pending", () => {
    const state = new MarkdownStreamState();
    state.push("# Unflushable heading");
    expect(state.flush()).toContain("# Unflushable heading");
    expect(state.pending).toBe("");
  });

  it("returns empty after a fully consumed stream", () => {
    const state = new MarkdownStreamState();
    state.push("text\n\n");
    expect(state.flush()).toBe("");
  });
});

describe("findStreamSafeBoundary — primitive", () => {
  it("returns 0 on empty input", () => {
    expect(findStreamSafeBoundary("")).toBe(0);
  });

  it("returns 0 inside an open fence", () => {
    expect(findStreamSafeBoundary("```js\nconst x = 1;\n")).toBe(0);
  });

  it("returns end-of-input when fence is closed", () => {
    const buf = "```js\nconst x = 1;\n```\n";
    expect(findStreamSafeBoundary(buf)).toBe(buf.length);
  });

  it("returns a blank-line boundary outside fences", () => {
    const buf = "para one\n\npara two";
    // safe boundary is at end of the blank line (index of `\n\n` + 2).
    const idx = findStreamSafeBoundary(buf);
    expect(idx).toBe("para one\n\n".length);
  });

  it("treats a backtick fence inside a tilde fence as content", () => {
    const buf = "~~~\n```\ninside\n```\n";
    // tilde fence still open — no safe boundary yet.
    expect(findStreamSafeBoundary(buf)).toBe(0);
  });
});

describe("normalizeNestedFences", () => {
  it("returns input unchanged when there are no nested fences", () => {
    const input = "```rust\nfn x() {}\n```\n";
    expect(normalizeNestedFences(input)).toBe(input);
  });

  it("upgrades outer ``` to ```` when inner contains ```", () => {
    // The model wrote a triple-backtick block whose body shows another
    // triple-backtick block — we expect the outer pair to grow to 4.
    const input = "```markdown\n```rust\nfn inner() {}\n```\n```\n";
    const out = normalizeNestedFences(input);
    // First and last fence lines must now be 4 backticks long.
    const lines = out.split("\n");
    expect(lines[0]).toBe("````markdown");
    // Inner triple-backticks must still be present as content.
    expect(out).toContain("```rust");
    expect(out).toContain("fn inner()");
    // The outer closer should also be 4 backticks.
    expect(out).toMatch(/````\n[\s\S]*$/);
  });

  it("upgrades to length innerMax+1 when inner is a labeled ```` block", () => {
    // Both outer and inner are labeled (info string forces opener).
    // The inner ````rust ... ```` pair sits inside the outer ```md
    // ... ``` pair, so innerMax = 4 and the outer must grow to 5.
    const input = "```md\n````rust\nfn x() {}\n````\n```\n";
    const out = normalizeNestedFences(input);
    const lines = out.split("\n");
    expect(lines[0]).toBe("`````md");
    // Inner ```` markers must survive as content.
    expect(out).toContain("````rust");
    expect(out).toContain("fn x() {}");
  });

  it("upgrades a tilde outer when backtick fence lines appear between it and its closer", () => {
    // The Rust algorithm computes max inner fence length across ALL
    // fence chars (it doesn't separate `` ` `` from `~`). So an inner
    // ```js ... ``` pair forces the outer tilde to grow.
    const input = "~~~md\n```js\nx\n```\n~~~\n";
    const out = normalizeNestedFences(input);
    expect(out.split("\n")[0]).toBe("~~~~md");
    // Inner ```js content survives.
    expect(out).toContain("```js");
    expect(out).toContain("\nx\n");
  });

  it("does not touch unbalanced fences", () => {
    // A bare ``` with no closer is treated as an opener; we just
    // leave it alone.
    const input = "```rust\nfn x() {}\n";
    expect(normalizeNestedFences(input)).toBe(input);
  });

  it("handles empty input", () => {
    expect(normalizeNestedFences("")).toBe("");
  });
});

describe("end-to-end: normalize -> stream", () => {
  it("normalises a nested fence then streams the whole block out", () => {
    const raw = "```markdown\n```rust\nfn x() {}\n```\n```\n";
    const normalised = normalizeNestedFences(raw);

    // The whole normalised document streams out as one chunk once the
    // outer fence closes. We feed it in two halves to exercise the
    // boundary detector — the outer fence closes only on the second
    // push.
    const state = new MarkdownStreamState();
    const mid = "```rust\nfn x() {}\n";
    const head = normalised.slice(0, normalised.indexOf(mid) + mid.length);
    const tail = normalised.slice(head.length);

    const beforeClose = state.push(head);
    // Outer `````markdown` fence still open — nothing should flush.
    expect(beforeClose.readyToFlush).toBe("");

    const afterClose = state.push(tail);
    const total = afterClose.readyToFlush;
    expect(total).toContain("fn x()");
    expect(total).toContain("```rust");
    expect(state.pending).toBe("");
  });
});
