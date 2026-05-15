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

/**
 * Streaming-renderer integration pattern.
 *
 * These tests pin the contract used by src/ui/App.tsx around line 5110
 * — the streamed-token write path that pushes LLM deltas through a
 * per-stream MarkdownStreamState. The pattern:
 *
 *   for each delta:
 *     fullContent += delta                      // raw concat for commits
 *     const { readyToFlush } = state.push(d)
 *     if (readyToFlush) {
 *       safeFlushedContent += readyToFlush
 *       setStreamingContent(safeFlushedContent) // UI render
 *     }
 *   // stream end:
 *   safeFlushedContent += state.flush()
 *
 * The behavior the integration must guarantee:
 *
 *   1. Mid-fence deltas DO NOT trigger renderer updates — partial
 *      ```` ```ts\nconst x  ```` never reaches setStreamingContent and
 *      therefore never flashes unstyled through ChatView's
 *      `(```[\\s\\S]*?```)` segmenter.
 *   2. A code block delivered across many deltas flushes exactly once,
 *      after the closing ```` ``` ```` arrives.
 *   3. fullContent (the raw accumulator) stays the unbuffered concat
 *      because downstream consumers — message commit, codex round-trip,
 *      voice TTS — need the full text.
 *   4. The post-stream flush() drains any tail content.
 */
describe("App.tsx streaming-renderer integration (markdown-stream wire)", () => {
  /**
   * Mirror the App.tsx loop. Each "render" entry is a snapshot the UI
   * would have seen after one delta — i.e. an argument actually passed
   * to setStreamingContent(). The integration MUST suppress renders
   * while mid-fence.
   */
  function simulateStream(deltas: readonly string[]): {
    readonly renders: readonly string[];
    readonly finalRendered: string;
    readonly fullContent: string;
  } {
    const state = new MarkdownStreamState();
    let safeFlushedContent = "";
    let fullContent = "";
    const renders: string[] = [];

    for (const delta of deltas) {
      fullContent = fullContent + delta;
      const released = state.push(delta);
      if (released.readyToFlush.length > 0) {
        safeFlushedContent = safeFlushedContent + released.readyToFlush;
        renders.push(safeFlushedContent);
      }
    }

    // Stream end — drain remainder.
    const tail = state.flush();
    if (tail.length > 0) {
      safeFlushedContent = safeFlushedContent + tail;
      renders.push(safeFlushedContent);
    }

    return { renders, finalRendered: safeFlushedContent, fullContent };
  }

  it("flushes a partial fence delivered in 5 deltas exactly once, at the end", () => {
    // Five deltas reconstructing one closed code block. The opener
    // arrives in delta 0, body splits across 1-3, closer in delta 4.
    // The renderer must NOT see anything until the closer lands.
    const deltas = [
      "```ts\n",
      "const x = ",
      "1;\n",
      "const y = 2;\n",
      "```\n",
    ];

    const { renders, finalRendered, fullContent } = simulateStream(deltas);

    // Renderer received exactly ONE update — the closed-fence flush.
    expect(renders).toHaveLength(1);

    // That single render contains the full closed code block.
    expect(renders[0]).toContain("```ts");
    expect(renders[0]).toContain("const x = 1;");
    expect(renders[0]).toContain("const y = 2;");
    expect(renders[0]).toMatch(/```\s*$/);

    // Mid-fence partials were NEVER passed to setStreamingContent —
    // none of the intermediate states leak through.
    for (const r of renders) {
      // No render contains an unclosed fence (opener count == closer count).
      const openers = (r.match(/^```/gm) ?? []).length;
      expect(openers % 2).toBe(0);
    }

    // The raw concat accumulator (used for message commit + voice TTS)
    // is the unbuffered, untruncated text — fullContent must equal the
    // concatenation of every delta.
    expect(fullContent).toBe(deltas.join(""));
    // And finalRendered must equal fullContent once the fence closed
    // (no characters lost).
    expect(finalRendered).toBe(fullContent);
  });

  it("never paints mid-fence: every render snapshot has balanced fences", () => {
    // Pathological splitting — opener, language tag, body, and closer
    // each split across multiple tiny deltas. The classic flicker case.
    const deltas = [
      "Some prose.\n\n",
      "``",
      "`",
      "py",
      "thon\n",
      "def f",
      "():\n",
      "    return ",
      "42\n",
      "``",
      "`\n",
      "\nMore prose.\n\n",
    ];

    const { renders, finalRendered, fullContent } = simulateStream(deltas);

    // No mid-fence render should ever reach the UI.
    for (const r of renders) {
      const openers = (r.match(/^```/gm) ?? []).length;
      expect(openers % 2).toBe(0);
    }

    // The final rendered output preserves the closed fence and the
    // surrounding prose.
    expect(finalRendered).toContain("Some prose.");
    expect(finalRendered).toContain("```python");
    expect(finalRendered).toContain("def f():");
    expect(finalRendered).toContain("return 42");
    expect(finalRendered).toContain("More prose.");

    // fullContent is untouched.
    expect(fullContent).toBe(deltas.join(""));
  });

  it("releases prose before a fence promptly, but holds the fence until close", () => {
    // The renderer SHOULD see prose-only progress (the blank-line
    // boundary releases it). It should NOT see the half-open fence.
    const deltas = [
      "Here is some code:\n",
      "\n", // blank-line boundary → safe flush
      "```js\n",
      "console.",
      "log('hi');\n",
      "```\n",
    ];

    const { renders, fullContent } = simulateStream(deltas);

    // At least one render before the fence closes (the prose flushed
    // after the blank line). And at least one render at fence close.
    expect(renders.length).toBeGreaterThanOrEqual(2);

    // Find the FIRST render — it must be prose only, no fence chars.
    const firstRender = renders[0]!;
    expect(firstRender).toContain("Here is some code:");
    expect(firstRender).not.toContain("```");

    // Find the LAST render — it must include the closed fence.
    const lastRender = renders[renders.length - 1]!;
    expect(lastRender).toContain("```js");
    expect(lastRender).toContain("console.log('hi');");
    const lastOpeners = (lastRender.match(/^```/gm) ?? []).length;
    expect(lastOpeners % 2).toBe(0);

    // No intermediate render exposed a half-open fence.
    for (const r of renders) {
      const openers = (r.match(/^```/gm) ?? []).length;
      expect(openers % 2).toBe(0);
    }

    // fullContent equals raw concat.
    expect(fullContent).toBe(deltas.join(""));
  });

  it("post-stream flush() drains a half-open fence so no text is lost", () => {
    // Pathological case — provider abruptly ends mid-fence (rate-limit,
    // network blip). The wire must still surface what was buffered so
    // the user sees something rather than a silently-eaten code block.
    const deltas = [
      "```ts\n",
      "const x = 1;\n",
      // Stream ends here — no closer.
    ];

    const { renders, finalRendered, fullContent } = simulateStream(deltas);

    // Push-time renders: zero — the fence never closed mid-stream.
    // Flush-time render: one — the orphaned content surfaces so it is
    // not silently dropped.
    expect(renders).toHaveLength(1);
    expect(finalRendered).toContain("```ts");
    expect(finalRendered).toContain("const x = 1;");

    // fullContent still has the raw deltas verbatim.
    expect(fullContent).toBe(deltas.join(""));
  });

  it("renders single-fence stream (no preceding prose) once, post-close", () => {
    // The canonical example from the task description: a single code
    // block delivered in 5 deltas, opener through closer. Renderer
    // must flush exactly once, at the end.
    const deltas = [
      "```",
      "python\n",
      "x = ",
      "42",
      "\n```\n",
    ];

    const { renders, finalRendered } = simulateStream(deltas);

    expect(renders).toHaveLength(1);
    expect(renders[0]).toBe(finalRendered);
    expect(finalRendered).toContain("```python");
    expect(finalRendered).toContain("x = 42");
    // Trailing closer must be present.
    expect(finalRendered).toMatch(/```\s*$/);
  });
});
