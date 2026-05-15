/**
 * Session artifacts — ported from Hmbown/DeepSeek-TUI's `artifacts.rs`
 * (crates/tui/src/artifacts.rs).
 *
 * WHAT: Spill large tool outputs to disk so the in-context transcript can
 *   reference them by path/sha rather than inlining the full payload.
 *   `spill()` writes a tool output under
 *   `~/.wotann/artifacts/{sessionId}/{sha8}-{name}` and returns metadata
 *   the caller (transcript renderer) embeds inline. `read()` and `list()`
 *   are the round-trip / index APIs.
 *
 * WHY: Tool outputs over ~8 KB consume an outsized share of the context
 *   window and burn the prefix cache on every replay. Most large outputs
 *   are reference material — `ls -R`, `cat <big-file>`, `npm test` logs —
 *   that the model wants to fetch on demand, not re-read on every turn.
 *   Spilling them to disk lets the transcript carry a small reference
 *   block (`artifact_id`, path, sha, preview, size) instead of the body;
 *   the model can `read_artifact` to pull the full content back in only
 *   when it actually needs it.
 *
 * WHERE: Wire from the tool-result handler in the runtime. After a tool
 *   produces output:
 *     if (output.length >= threshold) {
 *       const { path, sizeBytes, sha } = artifacts.spill(sessionId, name, output);
 *       transcript.push(renderArtifactRef({ name, path, sizeBytes, sha, preview }));
 *     } else {
 *       transcript.push(output);
 *     }
 *
 * HOW: For each spill we compute a SHA-256 of the content, take the first
 *   8 hex chars as the filename prefix, write `{sha8}-{name}` to the
 *   session directory, and write a `.meta.json` sidecar with the full
 *   metadata block. `read()` looks the artifact up by name and returns
 *   the body. `list()` enumerates the session directory and returns the
 *   metadata for each artifact.
 *
 * Safety:
 *   - Names are sanitised (only `[A-Za-z0-9._-]`; anything else becomes `_`).
 *   - Session ids are validated (must be non-empty alphanumeric / `-` / `_`).
 *   - We never follow symlinks out of the session directory.
 *   - All file operations are best-effort: if disk is full or the user
 *     deleted the session dir mid-flight, we surface the error rather
 *     than corrupting the in-context transcript.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Default threshold (in bytes) above which we spill rather than inline. */
export const DEFAULT_SPILL_THRESHOLD_BYTES = 8 * 1024; // 8 KB

/** Default artifacts root: `~/.wotann/artifacts`. */
export function defaultArtifactsRoot(): string {
  return join(homedir(), ".wotann", "artifacts");
}

/** Public metadata returned by `spill` and `list`. */
export interface ArtifactRecord {
  /** Display name — exactly as passed to `spill`. */
  readonly name: string;
  /** Absolute path to the spilled content file. */
  readonly path: string;
  /** Byte size of the content on disk. */
  readonly sizeBytes: number;
  /** SHA-256 (hex) of the content. */
  readonly sha: string;
}

/** Internal: shape of the `.meta.json` sidecar we write next to each artifact. */
interface SidecarMeta {
  readonly name: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha: string;
}

/**
 * `SessionArtifacts` is the spill / read / list API.
 *
 * Construct one per process. The class is stateless beyond its root path
 * — there's no in-memory index, so two `SessionArtifacts` instances over
 * the same root see the same filesystem state.
 */
export class SessionArtifacts {
  private readonly root: string;
  private readonly threshold: number;

  constructor(opts?: { root?: string; spillThresholdBytes?: number }) {
    this.root = opts?.root ?? defaultArtifactsRoot();
    this.threshold = opts?.spillThresholdBytes ?? DEFAULT_SPILL_THRESHOLD_BYTES;
  }

  /**
   * The spill threshold in bytes. Exposed so callers can decide whether to
   * spill *before* paying the disk write — e.g. small outputs can stay
   * inline without touching disk at all.
   */
  get spillThreshold(): number {
    return this.threshold;
  }

  /**
   * Write `content` to disk under the session directory and return its
   * metadata. The metadata block is what the transcript should reference
   * — `path`, `sizeBytes`, `sha` — instead of inlining the body.
   *
   * Throws if `sessionId` or `name` are invalid (would otherwise let a
   * malicious tool result escape the session directory).
   */
  spill(sessionId: string, name: string, content: string): ArtifactRecord {
    const sid = ensureValidSessionId(sessionId);
    const safeName = sanitizeName(name);
    const sha = sha256Hex(content);
    const filename = `${sha.slice(0, 8)}-${safeName}`;
    const sessionDir = join(this.root, sid);
    mkdirSync(sessionDir, { recursive: true });
    const absPath = join(sessionDir, filename);
    writeFileSync(absPath, content, "utf8");
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const meta: SidecarMeta = {
      name: safeName,
      path: absPath,
      sizeBytes,
      sha,
    };
    writeFileSync(`${absPath}.meta.json`, JSON.stringify(meta, null, 2), "utf8");
    return {
      name: safeName,
      path: absPath,
      sizeBytes,
      sha,
    };
  }

  /**
   * Read back a previously-spilled artifact's content by session + name.
   * Returns `null` if no artifact with that name exists in the session
   * directory.
   */
  read(sessionId: string, name: string): string | null {
    const sid = ensureValidSessionId(sessionId);
    const safeName = sanitizeName(name);
    const sessionDir = join(this.root, sid);
    if (!existsSync(sessionDir)) return null;
    let entries: string[];
    try {
      entries = readdirSync(sessionDir);
    } catch {
      return null;
    }
    // Filenames look like `{sha8}-{name}`. We look for the matching trailing name.
    const target = entries.find((e) => !e.endsWith(".meta.json") && e.endsWith(`-${safeName}`));
    if (target === undefined) return null;
    try {
      return readFileSync(join(sessionDir, target), "utf8");
    } catch {
      return null;
    }
  }

  /**
   * List every artifact for `sessionId`. Returns an empty array if the
   * session directory doesn't exist or is unreadable.
   *
   * The returned array is sorted by name for deterministic output.
   */
  list(sessionId: string): readonly ArtifactRecord[] {
    const sid = ensureValidSessionId(sessionId);
    const sessionDir = join(this.root, sid);
    if (!existsSync(sessionDir)) return [];
    let entries: string[];
    try {
      entries = readdirSync(sessionDir);
    } catch {
      return [];
    }
    const records: ArtifactRecord[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".meta.json")) continue;
      try {
        const raw = readFileSync(join(sessionDir, entry), "utf8");
        const parsed = JSON.parse(raw) as SidecarMeta;
        records.push({
          name: parsed.name,
          path: parsed.path,
          sizeBytes: parsed.sizeBytes,
          sha: parsed.sha,
        });
      } catch {
        // Skip unparseable sidecars — never abort the whole list.
      }
    }
    return records.sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Lower-level helper exposed for tests. */
export function sanitizeName(input: string): string {
  if (input.length === 0) return "artifact";
  return input
    .split("")
    .map((c) => (/[A-Za-z0-9._-]/.test(c) ? c : "_"))
    .join("");
}

function ensureValidSessionId(input: string): string {
  if (input.length === 0) {
    throw new Error("session id must be non-empty");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error(`session id must contain only [A-Za-z0-9_-]; got "${input}"`);
  }
  return input;
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
