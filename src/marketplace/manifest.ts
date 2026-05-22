/**
 * Marketplace JSON manifest for plugin/skill discovery.
 *
 * Generates a standardized manifest from existing skills in .wotann/skills/
 * and plugins in .wotann/plugins/ for marketplace browsing and installation.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { basename, extname, join } from "node:path";
import { dirname } from "node:path";
import { parseGitSource, type GitMarketplaceSource } from "./marketplace-source-git.js";

// ── Types ──────────────────────────────────────────────────────

export interface MarketplaceManifest {
  readonly version: string;
  readonly plugins: readonly PluginEntry[];
  readonly skills: readonly SkillEntry[];
  readonly lastUpdated: string;
}

export interface PluginEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly author: string;
  readonly tags: readonly string[];
  readonly installCommand: string;
  readonly homepage?: string;
  readonly source?: string;
  readonly gitSubdir?: string;
  readonly ref?: string;
  readonly sha?: string;
  readonly zip?: string;
}

export interface SkillEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly author: string;
  readonly tags: readonly string[];
  readonly installCommand: string;
  readonly homepage?: string;
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Load an existing manifest from disk. Returns null if the file
 * does not exist or cannot be parsed.
 */
export function loadManifest(path: string): MarketplaceManifest | null {
  if (!existsSync(path)) return null;

  try {
    const raw = readFileSync(path, "utf-8");
    return parseMarketplaceManifest(raw);
  } catch {
    return null;
  }
}

export function parseMarketplaceManifest(raw: string): MarketplaceManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const version = typeof obj["version"] === "string" ? obj["version"] : undefined;
  const rawPlugins = Array.isArray(obj["plugins"]) ? obj["plugins"] : undefined;
  const rawSkills = Array.isArray(obj["skills"]) ? obj["skills"] : undefined;
  if (!version || !rawPlugins || !rawSkills) return null;

  const plugins = rawPlugins.map(toPluginEntry).filter((entry): entry is PluginEntry => entry !== null);
  const skills = rawSkills.map(toSkillEntry).filter((entry): entry is SkillEntry => entry !== null);
  return {
    version,
    plugins,
    skills,
    lastUpdated:
      typeof obj["lastUpdated"] === "string" ? obj["lastUpdated"] : new Date(0).toISOString(),
  };
}

export function pluginGitSource(entry: PluginEntry): GitMarketplaceSource | { readonly error: string } {
  if (!entry.source) return { error: `plugin ${entry.id} has no git source` };
  const suffix = entry.sha ? `#${entry.sha}` : entry.ref ? `@${entry.ref}` : "";
  const parsed = parseGitSource(`${entry.source}${entry.source.includes("@") || entry.source.includes("#") ? "" : suffix}`);
  if ("error" in parsed) return parsed;
  return entry.gitSubdir ? { ...parsed, sparsePaths: [entry.gitSubdir] } : parsed;
}

/**
 * Generate a manifest by scanning the skills and plugins directories.
 * Reads package.json for plugins and SKILL.md/frontmatter for skills.
 */
export function generateManifest(skillsDir: string, pluginsDir: string): MarketplaceManifest {
  const skills = scanSkills(skillsDir);
  const plugins = scanPlugins(pluginsDir);

  return {
    version: "1.0.0",
    plugins,
    skills,
    lastUpdated: new Date().toISOString(),
  };
}

/**
 * Write a manifest to disk as formatted JSON.
 */
export function writeManifest(manifest: MarketplaceManifest, path: string): void {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  // Wave 6.5-UU (H-22) — marketplace manifest (skill/plugin index).
  // Atomic write so a crash mid-save can't truncate it and break discovery.
  writeFileAtomic(path, JSON.stringify(manifest, null, 2));
}

// ── Internal Scanners ──────────────────────────────────────────

interface PluginPackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: string | { name?: string };
  readonly keywords?: readonly string[];
  readonly homepage?: string;
}

function toPluginEntry(value: unknown): PluginEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const id = readString(obj, "id", "name");
  const name = readString(obj, "name", "id");
  if (!id || !name) return null;
  const source = readString(obj, "source");
  const gitSubdir = readString(obj, "gitSubdir", "git-subdir", "subdir", "path");
  const ref = readString(obj, "ref");
  const sha = readString(obj, "sha");
  const zip = readString(obj, "zip");
  const installCommand =
    readString(obj, "installCommand", "install-command") ??
    (zip ? `wotann plugins install ${zip}` : source ? `wotann marketplace add-git ${source}` : "");
  return {
    id,
    name,
    description: readString(obj, "description") ?? "",
    version: readString(obj, "version") ?? "0.0.0",
    author: readAuthor(obj["author"]),
    tags: readStringArray(obj["tags"], obj["keywords"]) ?? [],
    installCommand,
    homepage: readString(obj, "homepage"),
    ...(source ? { source } : {}),
    ...(gitSubdir ? { gitSubdir } : {}),
    ...(ref ? { ref } : {}),
    ...(sha ? { sha } : {}),
    ...(zip ? { zip } : {}),
  };
}

function toSkillEntry(value: unknown): SkillEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const id = readString(obj, "id", "name");
  const name = readString(obj, "name", "id");
  if (!id || !name) return null;
  return {
    id,
    name,
    description: readString(obj, "description") ?? "",
    version: readString(obj, "version") ?? "0.0.0",
    author: readAuthor(obj["author"]),
    tags: readStringArray(obj["tags"], obj["keywords"]) ?? [],
    installCommand: readString(obj, "installCommand", "install-command") ?? "",
    homepage: readString(obj, "homepage"),
  };
}

function readString(obj: Readonly<Record<string, unknown>>, ...keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function readStringArray(...values: readonly unknown[]): readonly string[] | undefined {
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    const out = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
    if (out.length > 0) return out;
  }
  return undefined;
}

function readAuthor(value: unknown): string {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const name = (value as Record<string, unknown>)["name"];
    if (typeof name === "string" && name.trim().length > 0) return name.trim();
  }
  return "unknown";
}

function scanPlugins(pluginsDir: string): readonly PluginEntry[] {
  if (!existsSync(pluginsDir)) return [];

  const entries: PluginEntry[] = [];

  try {
    const dirs = readdirSync(pluginsDir, { withFileTypes: true });
    for (const dirent of dirs) {
      if (!dirent.isDirectory()) continue;

      const pkgPath = join(pluginsDir, dirent.name, "package.json");
      if (!existsSync(pkgPath)) continue;

      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as PluginPackageJson;
        const authorName =
          typeof pkg.author === "string" ? pkg.author : (pkg.author?.name ?? "unknown");

        entries.push({
          id: dirent.name,
          name: pkg.name ?? dirent.name,
          description: pkg.description ?? "",
          version: pkg.version ?? "0.0.0",
          author: authorName,
          tags: pkg.keywords ? [...pkg.keywords] : [],
          installCommand: `wotann install ${pkg.name ?? dirent.name}`,
          homepage: pkg.homepage,
        });
      } catch {
        // Skip malformed plugin directories
      }
    }
  } catch {
    // pluginsDir unreadable
  }

  return entries;
}

function scanSkills(skillsDir: string): readonly SkillEntry[] {
  if (!existsSync(skillsDir)) return [];

  const entries: SkillEntry[] = [];

  try {
    const files = readdirSync(skillsDir, { withFileTypes: true });
    for (const dirent of files) {
      const isMarkdown = !dirent.isDirectory() && extname(dirent.name) === ".md";
      const isDirectory = dirent.isDirectory();

      if (!isMarkdown && !isDirectory) continue;

      const skillId = isMarkdown ? basename(dirent.name, ".md") : dirent.name;

      const contentPath = isDirectory
        ? join(skillsDir, dirent.name, "SKILL.md")
        : join(skillsDir, dirent.name);

      if (!existsSync(contentPath)) continue;

      try {
        const content = readFileSync(contentPath, "utf-8");
        const meta = extractSkillFrontmatter(content);

        entries.push({
          id: skillId,
          name: meta.name ?? skillId,
          description: meta.description ?? "",
          version: meta.version ?? "1.0.0",
          author: meta.author ?? "unknown",
          tags: meta.tags ?? [],
          installCommand: `wotann skills install ${skillId}`,
        });
      } catch {
        // Skip unreadable skill files
      }
    }
  } catch {
    // skillsDir unreadable
  }

  return entries;
}

// ── Frontmatter Parser ─────────────────────────────────────────

interface SkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly author?: string;
  readonly tags?: readonly string[];
}

function extractSkillFrontmatter(content: string): SkillFrontmatter {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fmMatch) {
    // Fall back to first heading as name, first paragraph as description
    const headingMatch = content.match(/^#\s+(.+)/m);
    const paraMatch = content.match(/^[^#\n].{10,}/m);
    return {
      name: headingMatch?.[1]?.trim(),
      description: paraMatch?.[0]?.trim()?.slice(0, 200),
    };
  }

  const frontmatter = fmMatch[1] ?? "";
  const lines = frontmatter.split("\n");
  const result: Record<string, string | string[]> = {};

  for (const line of lines) {
    const kv = line.match(/^(\w+):\s*(.+)/);
    if (kv) {
      const key = kv[1]!;
      const value = kv[2]!.trim();
      // Handle array values like "tags: [a, b, c]"
      if (value.startsWith("[") && value.endsWith("]")) {
        result[key] = value
          .slice(1, -1)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
      } else {
        result[key] = value.replace(/^["']|["']$/g, "");
      }
    }
  }

  return {
    name: typeof result["name"] === "string" ? result["name"] : undefined,
    description: typeof result["description"] === "string" ? result["description"] : undefined,
    version: typeof result["version"] === "string" ? result["version"] : undefined,
    author: typeof result["author"] === "string" ? result["author"] : undefined,
    tags: Array.isArray(result["tags"]) ? result["tags"] : undefined,
  };
}
