import { parse as parseYaml } from "yaml";
import type { PromptCorpusImport, SnippetUpsert } from "./snippet-store.js";

export interface PromptCorpusParseOptions {
  readonly source?: string;
  readonly version?: string | null;
  readonly sourceUrl?: string | null;
  readonly category?: string | null;
  readonly tags?: readonly string[];
}

interface ParsedFrontmatter {
  readonly body: string;
  readonly metadata: Record<string, unknown>;
}

export function parsePromptCorpusText(
  text: string,
  options: PromptCorpusParseOptions = {},
): PromptCorpusImport {
  const trimmed = text.trim();
  if (!trimmed) {
    return buildCorpus([], options);
  }

  const structured = parseStructuredCorpus(trimmed, options);
  if (structured) return structured;

  const { body, metadata } = splitFrontmatter(trimmed);
  const snippets = parseMarkdownSections(body);
  return buildCorpus(snippets, {
    ...options,
    source: stringOption(metadata["source"], options.source),
    version: stringOr(metadata["version"], options.version),
    sourceUrl: stringOr(metadata["sourceUrl"] ?? metadata["source_url"], options.sourceUrl),
    category: stringOr(metadata["category"], options.category),
    tags: stringArray(metadata["tags"], options.tags),
  });
}

function parseStructuredCorpus(
  text: string,
  options: PromptCorpusParseOptions,
): PromptCorpusImport | null {
  let parsed: unknown;
  try {
    parsed = text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : parseYaml(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const rawItems = Array.isArray(record["snippets"])
    ? record["snippets"]
    : Array.isArray(record["prompts"])
      ? record["prompts"]
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : null;
  if (!rawItems) return null;
  const snippets = rawItems
    .map((item) => snippetFromRecord(item))
    .filter((item): item is SnippetUpsert => item !== null);
  return buildCorpus(snippets, {
    ...options,
    source: stringOption(record["source"], options.source),
    version: stringOr(record["version"], options.version),
    sourceUrl: stringOr(record["sourceUrl"] ?? record["source_url"], options.sourceUrl),
    category: stringOr(record["category"], options.category),
    tags: stringArray(record["tags"], options.tags),
  });
}

function snippetFromRecord(item: unknown): SnippetUpsert | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  const title = stringOr(record["title"] ?? record["name"], null)?.trim();
  const body = stringOr(record["body"] ?? record["prompt"] ?? record["content"], null)?.trim();
  if (!title || !body) return null;
  const externalId = stringOr(record["externalId"] ?? record["external_id"] ?? record["id"], null);
  return {
    title,
    body,
    ...(stringOr(record["category"], null) ? { category: stringOr(record["category"], null) } : {}),
    ...(stringArray(record["tags"], []).length > 0 ? { tags: stringArray(record["tags"], []) } : {}),
    ...(stringOr(record["source"], null) ? { source: stringOr(record["source"], null) } : {}),
    ...(externalId ? { externalId } : {}),
    ...(stringOr(record["sourceUrl"] ?? record["source_url"], null)
      ? { sourceUrl: stringOr(record["sourceUrl"] ?? record["source_url"], null) }
      : {}),
    ...(stringOr(record["version"], null) ? { version: stringOr(record["version"], null) } : {}),
  };
}

function parseMarkdownSections(markdown: string): readonly SnippetUpsert[] {
  const lines = markdown.split(/\r?\n/);
  const snippets: SnippetUpsert[] = [];
  let currentTitle: string | null = null;
  let currentBody: string[] = [];
  const flush = (): void => {
    if (!currentTitle) return;
    const body = currentBody.join("\n").trim();
    if (body) {
      snippets.push({ title: currentTitle, body, externalId: slug(currentTitle) });
    }
  };

  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (heading) {
      flush();
      currentTitle = heading[1]?.trim() ?? null;
      currentBody = [];
    } else if (currentTitle) {
      currentBody.push(line);
    }
  }
  flush();

  if (snippets.length > 0) return snippets;
  return [{ title: "Imported Prompt", body: markdown.trim(), externalId: "imported-prompt" }];
}

function splitFrontmatter(text: string): ParsedFrontmatter {
  if (!text.startsWith("---\n")) return { body: text, metadata: {} };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { body: text, metadata: {} };
  const raw = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\s*\n/, "");
  try {
    const parsed = parseYaml(raw);
    return {
      body,
      metadata: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {},
    };
  } catch {
    return { body: text, metadata: {} };
  }
}

function buildCorpus(
  snippets: readonly SnippetUpsert[],
  options: PromptCorpusParseOptions,
): PromptCorpusImport {
  const source = options.source?.trim() || "manual-import";
  return {
    source,
    snippets,
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.sourceUrl !== undefined ? { sourceUrl: options.sourceUrl } : {}),
    ...(options.category !== undefined ? { category: options.category } : {}),
    ...(options.tags !== undefined ? { tags: options.tags } : {}),
  };
}

function stringOr(value: unknown, fallback: string | null | undefined): string | null | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function stringOption(value: unknown, fallback: string | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function stringArray(value: unknown, fallback: readonly string[] | undefined): readonly string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return fallback ?? [];
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "prompt"
  );
}
