/**
 * comment-watcher — Aider-style "// AI:" comment markers.
 *
 * Aider's watch-mode looks for special comments in source files and
 * treats them as instructions for the next agent run. WOTANN's flavour
 * extracts the markers — the watcher loop itself (file polling,
 * triggering an autopilot run) is OUT of this module's scope by design.
 *
 * Pure function: same source string in → same marker array out. Three
 * comment styles supported: `// AI:`, `# AI:`, `<!-- AI: ... -->`. The
 * marker is case-insensitive (`AI:` / `ai:`) but normalised to upper
 * case in the output for stable downstream comparison.
 */

// ── Public types ────────────────────────────────────────────

export interface AiMarker {
  /** 1-indexed line number where the marker was found. */
  readonly line: number;
  /** Comment style detected: 'slash', 'hash', or 'html'. */
  readonly marker: "slash" | "hash" | "html";
  /** Instruction text after the marker (trimmed, never empty). */
  readonly instruction: string;
}

// ── Pure extractor ─────────────────────────────────────────

/**
 * Match `AI:` (case-insensitive). The leading boundary is enforced by
 * the comment-style pattern that precedes the AI: token, so we will
 * not match a bare `ai` substring inside an identifier.
 */
const TRAIL_RE = /\bAI\s*:\s*(.+?)\s*$/i;
const TRAIL_HTML_RE = /\bAI\s*:\s*(.+?)\s*-->/i;

function pickFromSlash(line: string): string | null {
  const slashAt = line.indexOf("//");
  if (slashAt === -1) return null;
  const after = line.slice(slashAt + 2);
  const m = TRAIL_RE.exec(after);
  return m && m[1] !== undefined ? m[1] : null;
}

function pickFromHash(line: string): string | null {
  const hashAt = line.indexOf("#");
  if (hashAt === -1) return null;
  // Reject shebangs (#!) so the first line of scripts isn't a marker.
  if (line[hashAt + 1] === "!") return null;
  const after = line.slice(hashAt + 1);
  const m = TRAIL_RE.exec(after);
  return m && m[1] !== undefined ? m[1] : null;
}

function pickFromHtml(line: string): string | null {
  const openAt = line.indexOf("<!--");
  if (openAt === -1) return null;
  const after = line.slice(openAt + 4);
  const m = TRAIL_HTML_RE.exec(after);
  return m && m[1] !== undefined ? m[1] : null;
}

/**
 * Pull all AI markers from a source string. Lines that are blank or
 * have no comment producer the empty array. Order is preserved by
 * line number ascending.
 */
export function extractMarkers(fileContent: string): readonly AiMarker[] {
  const lines = fileContent.split("\n");
  const out: AiMarker[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    // HTML first because <!-- AI: ... --> may CONTAIN a "//" that is
    // not actually a slash-style marker.
    const html = pickFromHtml(line);
    if (html !== null && html.length > 0) {
      out.push({ line: i + 1, marker: "html", instruction: html });
      continue;
    }
    const slash = pickFromSlash(line);
    if (slash !== null && slash.length > 0) {
      out.push({ line: i + 1, marker: "slash", instruction: slash });
      continue;
    }
    const hash = pickFromHash(line);
    if (hash !== null && hash.length > 0) {
      out.push({ line: i + 1, marker: "hash", instruction: hash });
      continue;
    }
  }
  return Object.freeze(out);
}
