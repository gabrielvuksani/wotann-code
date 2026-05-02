/**
 * page-comprehension — pure analyzer that turns a DOM snapshot string
 * into a structured page summary.
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  ChatGPT Atlas — sidebar interprets the current webpage:
 *    https://openai.com/index/introducing-chatgpt-atlas/
 *    "ChatGPT can interpret and respond to questions about the
 *     current webpage, summarize content, or explain complex
 *     information directly in the browsing window."
 *  Comet by Perplexity — cross-tab synthesis depends on
 *    per-page comprehension first:
 *    https://www.perplexity.ai/comet
 *  browser-use atomic actions — a `done()` action emits a structured
 *    extraction, modeled after these elements:
 *    https://github.com/browser-use/browser-use
 *
 * This module is pure: caller supplies an HTML/text snapshot, we
 * return a typed summary. No I/O, no LLM calls — deterministic so the
 * planner can unit-test against fixture pages.
 *
 * QUALITY BARS
 *   - QB#1 immutable: result + sub-shapes are `readonly`
 *   - QB#6 honest stub: returns a typed `PageSummary` even on empty
 *     input — never throws
 *   - QB#7 stateless: pure function
 *   - QB#13 no env reads, no globals
 *   - QB#19 every helper is reachable from `comprehendPage`
 */

// ── Types ────────────────────────────────────────────────────────────

export interface FormSummary {
  readonly action?: string;
  readonly method?: string;
  readonly fields: readonly {
    readonly name: string;
    readonly type: string;
    readonly required: boolean;
  }[];
}

export interface NavItem {
  readonly text: string;
  readonly href?: string;
}

export interface CallToAction {
  readonly text: string;
  readonly kind: "button" | "link";
  readonly href?: string;
}

export interface PageSummary {
  readonly title: string;
  readonly mainContent: string;
  readonly navItems: readonly NavItem[];
  readonly callToActions: readonly CallToAction[];
  readonly forms: readonly FormSummary[];
  /** Approximate word count of mainContent. Useful for scoring. */
  readonly wordCount: number;
}

// ── Helpers ──────────────────────────────────────────────────────────

/** Strip HTML tags, decode common entities. Conservative — does not
 *  attempt full DOM parsing (we want zero deps + stability). */
export function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract <title>. Returns "" if not found. */
export function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m && m[1] ? stripTags(m[1]) : "";
}

/** Extract elements by tag — returns the inner HTML of every match. */
export function extractTagBlocks(html: string, tag: string): readonly string[] {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  const out: string[] = [];
  for (const m of html.matchAll(re)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

/** Extract anchor tags — returns text + href pairs. */
export function extractLinks(html: string): readonly NavItem[] {
  const re = /<a\b[^>]*?href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  const out: NavItem[] = [];
  for (const m of html.matchAll(re)) {
    const href = m[1];
    const inner = m[2];
    if (!href || !inner) continue;
    const text = stripTags(inner);
    if (text.length === 0) continue;
    out.push({ text, href });
  }
  return out;
}

/** Extract form blocks (very lightweight). */
export function extractForms(html: string): readonly FormSummary[] {
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  const out: FormSummary[] = [];
  for (const m of html.matchAll(formRe)) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const action = attrs.match(/\baction\s*=\s*"([^"]*)"/i)?.[1];
    const method = attrs.match(/\bmethod\s*=\s*"([^"]*)"/i)?.[1];
    const fields: FormSummary["fields"] = extractInputs(body);
    out.push({
      ...(action !== undefined ? { action } : {}),
      ...(method !== undefined ? { method } : {}),
      fields,
    });
  }
  return out;
}

function extractInputs(
  body: string,
): readonly { readonly name: string; readonly type: string; readonly required: boolean }[] {
  const re = /<input\b([^>]*)\/?>/gi;
  const out: { name: string; type: string; required: boolean }[] = [];
  for (const m of body.matchAll(re)) {
    const attrs = m[1] ?? "";
    const name = attrs.match(/\bname\s*=\s*"([^"]*)"/i)?.[1] ?? "";
    const type = attrs.match(/\btype\s*=\s*"([^"]*)"/i)?.[1] ?? "text";
    const required = /\brequired\b/i.test(attrs);
    if (name) out.push({ name, type, required });
  }
  return out;
}

/** Heuristic main-content extractor — first <main>, else <article>,
 *  else stripped body. */
export function extractMainContent(html: string): string {
  const main = extractTagBlocks(html, "main");
  if (main.length > 0 && main[0]) return stripTags(main[0]);
  const article = extractTagBlocks(html, "article");
  if (article.length > 0 && article[0]) return stripTags(article[0]);
  const body = extractTagBlocks(html, "body");
  if (body.length > 0 && body[0]) return stripTags(body[0]);
  return stripTags(html);
}

const CTA_VERBS = new Set<string>([
  "buy",
  "subscribe",
  "sign",
  "signup",
  "log",
  "login",
  "submit",
  "register",
  "join",
  "start",
  "get",
  "download",
  "checkout",
]);

/** Detect call-to-action buttons + links by verb dictionary. */
export function detectCallToActions(html: string): readonly CallToAction[] {
  const out: CallToAction[] = [];
  const buttonRe = /<button\b[^>]*>([\s\S]*?)<\/button>/gi;
  for (const m of html.matchAll(buttonRe)) {
    const text = stripTags(m[1] ?? "");
    if (text && isCta(text)) out.push({ text, kind: "button" });
  }
  for (const link of extractLinks(html)) {
    if (isCta(link.text)) {
      const cta: CallToAction =
        link.href !== undefined
          ? { text: link.text, kind: "link", href: link.href }
          : { text: link.text, kind: "link" };
      out.push(cta);
    }
  }
  return out;
}

function isCta(text: string): boolean {
  const first = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return CTA_VERBS.has(first);
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Comprehend a DOM snapshot into a structured summary. Pure: no I/O.
 */
export function comprehendPage(snapshot: string): PageSummary {
  if (!snapshot || snapshot.trim().length === 0) {
    return {
      title: "",
      mainContent: "",
      navItems: [],
      callToActions: [],
      forms: [],
      wordCount: 0,
    };
  }
  const title = extractTitle(snapshot);
  const main = extractMainContent(snapshot);
  const navItems = extractLinks(snapshot).slice(0, 20);
  const ctas = detectCallToActions(snapshot);
  const forms = extractForms(snapshot);
  const wordCount = main.split(/\s+/).filter((w) => w.length > 0).length;

  return Object.freeze({
    title,
    mainContent: main,
    navItems,
    callToActions: ctas,
    forms,
    wordCount,
  });
}
