/**
 * markdown-stream — fence-aware streaming markdown boundary detector
 * + nested-fence normalizer.
 *
 * Ported from claw-code rusty-claude-cli render.rs lines 600-814.
 *
 * Why it exists
 * -------------
 * When LLM tokens stream in incrementally, partial code fences (an
 * opening ``` without a closer yet) cause a markdown renderer to
 * mis-render half-finished fences as inline content, then redraw them
 * once the closer arrives. This module buffers tokens until a
 * "fence-safe boundary" — a fully closed fence run, or a blank line
 * outside any open fence — and only then releases a chunk ready to be
 * rendered.
 *
 * `normalizeNestedFences` is a pre-pass that upgrades an outer ```
 * fence to ```` (or longer) when the body contains triple-backtick
 * runs of equal or greater length. CommonMark would otherwise treat
 * the inner marker as the closer; this is the LLM-quoting-markdown
 * case where the model writes a code block that itself contains a
 * code block.
 *
 * Contract
 * --------
 * - Pure module — no side effects, no I/O. The caller owns rendering.
 * - Methods on MarkdownStreamState are minimal and immutable in
 *   spirit: each call returns the slice that became ready, plus the
 *   updated pending buffer.
 * - Tilde fences (`~~~`) and backtick fences (` ``` `) are tracked
 *   independently — a backtick run cannot close a tilde-opened fence
 *   and vice versa.
 *
 * API
 * ---
 *   class MarkdownStreamState
 *     push(delta: string): { readyToFlush: string; pending: string }
 *     flush(): string
 *   findStreamSafeBoundary(buf: string): number  // 0 = not safe yet
 *   normalizeNestedFences(markdown: string): string
 */

interface FenceLine {
  readonly char: "`" | "~";
  readonly len: number;
  readonly hasInfo: boolean;
  readonly indent: number;
}

interface FenceMarker {
  readonly character: "`" | "~";
  readonly length: number;
}

/**
 * Streaming buffer that releases chunks only at fence-safe boundaries.
 *
 * Although the buffer itself is mutable (a single internal string),
 * `push` and `flush` always return fresh primitives — there is no
 * shared object the caller can accidentally mutate.
 */
export class MarkdownStreamState {
  #pending: string = "";

  /**
   * Append a streamed delta and return whatever is now safe to render.
   *
   * - `readyToFlush` is empty when no safe boundary has been crossed
   *   yet (e.g. while inside an open fence). The caller should hold
   *   the chunk back until the next push that crosses a boundary.
   * - `pending` is what is still being buffered. It is returned for
   *   visibility / debugging; the caller does not need to feed it
   *   back.
   */
  push(delta: string): { readyToFlush: string; pending: string } {
    this.#pending = this.#pending + delta;
    const split = findStreamSafeBoundary(this.#pending);
    if (split === 0) {
      return { readyToFlush: "", pending: this.#pending };
    }
    const ready = this.#pending.slice(0, split);
    this.#pending = this.#pending.slice(split);
    return { readyToFlush: ready, pending: this.#pending };
  }

  /**
   * Release any buffered content at the end of the stream. Returns
   * "" when only whitespace was held (we don't want to emit pure
   * whitespace as a final chunk).
   */
  flush(): string {
    const remaining = this.#pending;
    if (remaining.trim().length === 0) {
      this.#pending = "";
      return "";
    }
    this.#pending = "";
    return remaining;
  }

  /** Visible for tests — current internal buffer. */
  get pending(): string {
    return this.#pending;
  }
}

/**
 * Find the byte index up to which the buffer can safely be sliced and
 * emitted. Returns `0` when no safe boundary exists yet (the whole
 * buffer must stay pending).
 *
 * A boundary is:
 *   - the end of a line that closes a previously opened fence, OR
 *   - the end of a blank line, when no fence is open.
 *
 * The buffer must be split by `\n`-inclusive lines so that the
 * returned index points just past a newline — slicing there never
 * cuts a line in half.
 *
 * Note: a value > 0 is always at a line boundary. A value of 0 means
 * either the buffer is empty or no safe boundary has been observed.
 */
export function findStreamSafeBoundary(buf: string): number {
  if (buf.length === 0) {
    return 0;
  }

  let openFence: FenceMarker | null = null;
  let lastBoundary = 0;

  let cursor = 0;
  while (cursor < buf.length) {
    const nl = buf.indexOf("\n", cursor);
    const lineEnd = nl === -1 ? buf.length : nl + 1;
    const line = buf.slice(cursor, lineEnd);
    const lineWithoutNewline = stripTrailingNewline(line);

    if (openFence !== null) {
      if (lineClosesFence(lineWithoutNewline, openFence)) {
        openFence = null;
        lastBoundary = lineEnd;
      }
      cursor = lineEnd;
      continue;
    }

    const opener = parseFenceOpener(lineWithoutNewline);
    if (opener !== null) {
      openFence = opener;
      cursor = lineEnd;
      continue;
    }

    if (lineWithoutNewline.trim().length === 0) {
      lastBoundary = lineEnd;
    }

    cursor = lineEnd;
  }

  return lastBoundary;
}

/**
 * Upgrade outer fences whose bodies contain fences of equal or
 * greater length. The rewrite makes the inner markers ordinary
 * content so a CommonMark parser won't see them as the closer.
 *
 * Returns the original string when no rewrite is needed.
 */
export function normalizeNestedFences(markdown: string): string {
  if (markdown.length === 0) {
    return markdown;
  }

  const lines = splitInclusive(markdown, "\n");
  const fenceInfo: ReadonlyArray<FenceLine | null> = lines.map((l) => parseFenceLine(l));

  interface StackEntry {
    readonly lineIdx: number;
    readonly fence: FenceLine;
  }

  const stack: StackEntry[] = [];
  const pairs: Array<{ opener: number; closer: number; innerMax: number }> = [];

  for (let i = 0; i < fenceInfo.length; i++) {
    const fl = fenceInfo[i];
    if (fl === null || fl === undefined) {
      continue;
    }

    if (fl.hasInfo) {
      stack.push({ lineIdx: i, fence: fl });
      continue;
    }

    const top = stack[stack.length - 1];
    const closesTop = top !== undefined && top.fence.char === fl.char && fl.len >= top.fence.len;

    if (closesTop) {
      const opener = stack.pop()!;
      let innerMax = 0;
      for (let j = opener.lineIdx + 1; j < i; j++) {
        const inner = fenceInfo[j];
        if (inner !== null && inner !== undefined && inner.len > innerMax) {
          innerMax = inner.len;
        }
      }
      pairs.push({ opener: opener.lineIdx, closer: i, innerMax });
    } else {
      stack.push({ lineIdx: i, fence: fl });
    }
  }

  interface Rewrite {
    readonly char: "`" | "~";
    readonly newLen: number;
    readonly indent: number;
  }
  const rewrites = new Map<number, Rewrite>();

  for (const { opener, closer, innerMax } of pairs) {
    const openerFl = fenceInfo[opener];
    const closerFl = fenceInfo[closer];
    if (openerFl === null || openerFl === undefined) continue;
    if (closerFl === null || closerFl === undefined) continue;
    if (openerFl.len > innerMax) continue;

    const newLen = innerMax + 1;
    rewrites.set(opener, { char: openerFl.char, newLen, indent: openerFl.indent });
    rewrites.set(closer, { char: closerFl.char, newLen, indent: closerFl.indent });
  }

  if (rewrites.size === 0) {
    return markdown;
  }

  let out = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const rw = rewrites.get(i);
    if (rw === undefined) {
      out += line;
      continue;
    }
    const fi = fenceInfo[i]!;
    const trimmed = stripTrailingNewline(line);
    const info = trimmed.slice(fi.indent + fi.len);
    const trailing = line.slice(trimmed.length);
    const indentStr = " ".repeat(rw.indent);
    const fenceStr = rw.char.repeat(rw.newLen);
    out += indentStr + fenceStr + info + trailing;
  }
  return out;
}

// ---------- internals ----------

function parseFenceOpener(line: string): FenceMarker | null {
  const indent = countLeading(line, " ");
  if (indent > 3) {
    return null;
  }
  const rest = line.slice(indent);
  const ch = rest.charAt(0);
  if (ch !== "`" && ch !== "~") {
    return null;
  }
  const length = countLeading(rest, ch);
  if (length < 3) {
    return null;
  }
  const infoString = rest.slice(length);
  // Per CommonMark, a backtick fence's info string may not itself
  // contain a backtick. Tilde fences are unrestricted.
  if (ch === "`" && infoString.includes("`")) {
    return null;
  }
  return { character: ch, length };
}

function lineClosesFence(line: string, opener: FenceMarker): boolean {
  const indent = countLeading(line, " ");
  if (indent > 3) {
    return false;
  }
  const rest = line.slice(indent);
  const length = countLeading(rest, opener.character);
  if (length < opener.length) {
    return false;
  }
  const tail = rest.slice(length);
  for (let i = 0; i < tail.length; i++) {
    const c = tail.charAt(i);
    if (c !== " " && c !== "\t") {
      return false;
    }
  }
  return true;
}

function parseFenceLine(line: string): FenceLine | null {
  const trimmed = stripTrailingNewline(line).replace(/\r$/, "");
  const indent = countLeading(trimmed, " ");
  if (indent > 3) {
    return null;
  }
  const rest = trimmed.slice(indent);
  const ch = rest.charAt(0);
  if (ch !== "`" && ch !== "~") {
    return null;
  }
  const len = countLeading(rest, ch);
  if (len < 3) {
    return null;
  }
  const after = rest.slice(len);
  if (ch === "`" && after.includes("`")) {
    return null;
  }
  const hasInfo = after.trim().length > 0;
  return { char: ch, len, hasInfo, indent };
}

function countLeading(s: string, ch: string): number {
  let n = 0;
  while (n < s.length && s.charAt(n) === ch) {
    n++;
  }
  return n;
}

function stripTrailingNewline(line: string): string {
  if (line.endsWith("\n")) {
    return line.slice(0, -1);
  }
  return line;
}

/**
 * Equivalent to Rust's `str::split_inclusive('\n')` — returns lines
 * with their trailing newline preserved, and a final entry without a
 * newline if the input does not end in one.
 */
function splitInclusive(s: string, sep: string): string[] {
  if (s.length === 0) {
    return [];
  }
  const out: string[] = [];
  let cursor = 0;
  while (cursor < s.length) {
    const idx = s.indexOf(sep, cursor);
    if (idx === -1) {
      out.push(s.slice(cursor));
      break;
    }
    out.push(s.slice(cursor, idx + sep.length));
    cursor = idx + sep.length;
  }
  return out;
}
