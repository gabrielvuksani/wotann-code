/**
 * prompt-file-loader — Continue.dev-style prompt-file-as-slash-command.
 *
 * Continue lets users drop a `.prompt` file into a folder and it shows
 * up as a slash command, with frontmatter controlling the metadata.
 * WOTANN's flavour scans `~/.wotann/prompts/*.md` (or any directory the
 * caller supplies) and registers each as a slash-command-shaped record.
 *
 * Pure data layer: parsing is a pure function over the raw file string;
 * directory scanning is a thin glue function whose IO is injected via
 * an abstract filesystem interface. No env reads, no globals.
 */

// ── Public types ────────────────────────────────────────────

export interface PromptFile {
  /** Slash command name, derived from filename or frontmatter `name`. */
  readonly name: string;
  /** Short description shown in the slash-command picker. */
  readonly description: string;
  /** The body of the prompt, with frontmatter stripped. */
  readonly body: string;
  /** Source path (informational). */
  readonly source: string;
  /** Frontmatter key-value pairs the loader didn't consume. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Prompt-local assets/images referenced by frontmatter. */
  readonly assets: readonly string[];
}

export interface PromptFileFs {
  readDir(path: string): readonly string[];
  readFile(path: string): string | null;
}

export interface PromptRegistry {
  readonly files: readonly PromptFile[];
  readonly byName: ReadonlyMap<string, PromptFile>;
}

// ── Pure parser ─────────────────────────────────────────

interface ParsedFrontmatter {
  readonly fields: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * Parse a YAML-ish frontmatter block (`---\nkey: value\n---`). We
 * support only flat key:value pairs because that's what slash-command
 * metadata needs — anything fancier (lists, nested) is out of scope.
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const lines = raw.split("\n");
  if (lines[0] !== "---") return { fields: {}, body: raw };

  const fields: Record<string, string> = {};
  let i = 1;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) break;
    if (line === "---") {
      i += 1;
      break;
    }
    const colonAt = line.indexOf(":");
    if (colonAt === -1) continue;
    const key = line.slice(0, colonAt).trim();
    const value = line
      .slice(colonAt + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .replace(/^'(.*)'$/, "$1");
    if (key.length > 0) fields[key] = value;
  }

  const body = lines.slice(i).join("\n").trimStart();
  return { fields: Object.freeze(fields), body };
}

/**
 * Convert a parsed file into a PromptFile record. `defaultName` is the
 * filename-derived fallback when the frontmatter doesn't supply one.
 */
export function buildPromptFile(source: string, defaultName: string, raw: string): PromptFile {
  const { fields, body } = parseFrontmatter(raw);
  const name = fields["name"] ?? defaultName;
  const description = fields["description"] ?? `Run the ${name} prompt`;
  // Strip name + description from the metadata bag — they're hoisted.
  const assets = readAssetList(fields);
  const { name: _n, description: _d, asset: _a, assets: _as, image: _i, images: _is, ...rest } = fields;
  return Object.freeze({
    name,
    description,
    body,
    source,
    metadata: Object.freeze({ ...rest }),
    assets: Object.freeze(assets),
  });
}

// ── Directory scan (IO via injected fs) ───────────────────

function deriveName(filename: string): string {
  return filename.replace(/\.(md|prompt|txt)$/i, "");
}

function readAssetList(fields: Readonly<Record<string, string>>): readonly string[] {
  const raw = fields["assets"] ?? fields["asset"] ?? fields["images"] ?? fields["image"];
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Scan `dir` for *.md / *.prompt / *.txt files and return a typed
 * registry. Files that fail to read are silently skipped — the scan
 * is best-effort because a malformed prompt should never crash startup.
 */
export function loadPromptRegistry(dir: string, fs: PromptFileFs): PromptRegistry {
  const entries = fs.readDir(dir);
  const files: PromptFile[] = [];
  const byName = new Map<string, PromptFile>();

  for (const entry of entries) {
    if (!/\.(md|prompt|txt)$/i.test(entry)) continue;
    const path = dir.endsWith("/") ? `${dir}${entry}` : `${dir}/${entry}`;
    const raw = fs.readFile(path);
    if (raw === null) continue;
    const promptFile = buildPromptFile(path, deriveName(entry), raw);
    files.push(promptFile);
    byName.set(promptFile.name, promptFile);
  }

  return Object.freeze({
    files: Object.freeze(files),
    byName: byName as ReadonlyMap<string, PromptFile>,
  });
}
