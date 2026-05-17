/**
 * markitdown-youtube — YouTube URL → transcript markdown.
 *
 * Port of microsoft/markitdown's `_youtube_converter.py`. Upstream uses
 * BeautifulSoup + the `youtube-transcript-api` Python package. We do the
 * same logic native:
 *   1. Fetch the watch page HTML.
 *   2. Pull title + description + view-count metadata from meta tags.
 *   3. Find the captions track listing in the inlined `ytInitialPlayerResponse`
 *      JSON and fetch the timed-text XML for the first available track.
 *   4. Emit markdown: title heading, metadata block, transcript body.
 *
 * Graceful degradation: if the YouTube page omits captions (which it
 * does for most short videos), or the network fails, return
 * `{ok:false, error}` so callers can decide what to do. We never invent
 * transcript content.
 *
 * QB#6 honest: every failure path returns the result discriminated union.
 * QB#7 stateless: no module globals.
 * No external dependencies — built-in fetch + zip util only.
 */

import { decodeXmlEntities } from "./markitdown-zip-util.js";

// ── Public types ───────────────────────────────────────────────

export interface YoutubeMetadata {
  readonly title?: string;
  readonly description?: string;
  readonly author?: string;
  readonly duration?: string;
  readonly videoId?: string;
  readonly viewCount?: string;
}

export interface YoutubeConvertOk {
  readonly ok: true;
  readonly markdown: string;
  readonly metadata: YoutubeMetadata;
  readonly hasTranscript: boolean;
  readonly transcriptLineCount: number;
}

export interface YoutubeConvertErr {
  readonly ok: false;
  readonly error: string;
}

export type YoutubeConvertResult = YoutubeConvertOk | YoutubeConvertErr;

// ── Dependency injection seam (tests pass a stub fetch) ────────

export type FetchImpl = typeof fetch;

export interface YoutubeDeps {
  readonly fetch?: FetchImpl;
}

// ── Regex helpers (wrapped to keep the `.exec` call site narrow) ──

function runGlobal(re: RegExp, input: string): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  for (;;) {
    m = re.exec(input);
    if (m === null) break;
    out.push(m);
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return out;
}

function runOnce(re: RegExp, input: string): RegExpExecArray | null {
  return re.exec(input);
}

// ── URL recognition ───────────────────────────────────────────

/** Return true if the input string looks like a YouTube watch URL. */
export function isYoutubeUrl(url: string): boolean {
  if (typeof url !== "string" || url.length === 0) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be") return u.pathname.length > 1;
    return (
      (host === "www.youtube.com" || host === "youtube.com" || host === "m.youtube.com") &&
      (u.pathname === "/watch" || u.pathname.startsWith("/shorts/")) &&
      (u.pathname.startsWith("/shorts/") || u.searchParams.has("v"))
    );
  } catch {
    return false;
  }
}

/** Extract the 11-char video id from a watch / shorts / youtu.be URL. */
export function extractVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] ?? null;
    if (u.pathname.startsWith("/shorts/")) {
      return u.pathname.split("/")[2] ?? null;
    }
    return u.searchParams.get("v");
  } catch {
    return null;
  }
}

// ── Helpers ────────────────────────────────────────────────────

function escapeForRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Pull the content attribute of a meta tag matching the property/itemprop/name. */
function pullMeta(html: string, key: string): string | undefined {
  for (const attr of ["property", "itemprop", "name"]) {
    const re = new RegExp(
      `<meta\\b[^>]*\\b${attr}="${escapeForRegex(key)}"[^>]*\\bcontent="([^"]*)"`,
      "i",
    );
    const m = runOnce(re, html);
    if (m && m[1] !== undefined) return decodeXmlEntities(m[1]);
    const reFlip = new RegExp(
      `<meta\\b[^>]*\\bcontent="([^"]*)"[^>]*\\b${attr}="${escapeForRegex(key)}"`,
      "i",
    );
    const m2 = runOnce(reFlip, html);
    if (m2 && m2[1] !== undefined) return decodeXmlEntities(m2[1]);
  }
  return undefined;
}

/**
 * Find the captionTracks JSON inside `ytInitialPlayerResponse`. The
 * watch page injects a script like:
 *   var ytInitialPlayerResponse = {...};
 * We grab the JSON, parse it, and walk to captions
 * playerCaptionsTracklistRenderer captionTracks.
 */
function findCaptionTrackUrl(
  html: string,
): { readonly url: string; readonly lang?: string } | null {
  const re = /ytInitialPlayerResponse\s*=\s*(\{[\s\S]+?\});/;
  const m = runOnce(re, html);
  if (!m || m[1] === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[1]);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const captions = (parsed as Record<string, unknown>)["captions"];
  if (!captions || typeof captions !== "object") return null;
  const tracklist = (captions as Record<string, unknown>)["playerCaptionsTracklistRenderer"];
  if (!tracklist || typeof tracklist !== "object") return null;
  const tracks = (tracklist as Record<string, unknown>)["captionTracks"];
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const en = tracks.find((t) => {
    if (!t || typeof t !== "object") return false;
    const langCode = (t as Record<string, unknown>)["languageCode"];
    return typeof langCode === "string" && langCode.startsWith("en");
  });
  const chosen = (en ?? tracks[0]) as Record<string, unknown>;
  const baseUrl = chosen["baseUrl"];
  const lang = chosen["languageCode"];
  if (typeof baseUrl !== "string") return null;
  return {
    url: baseUrl,
    ...(typeof lang === "string" ? { lang } : {}),
  };
}

/** Parse YouTube's timed-text XML into transcript lines. */
function parseTranscriptXml(
  xml: string,
): readonly { readonly start: number; readonly text: string }[] {
  const out: { start: number; text: string }[] = [];
  const re = /<text\b[^>]*\bstart="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g;
  const matches = runGlobal(re, xml);
  for (const m of matches) {
    const start = Number.parseFloat(m[1] ?? "0");
    const text = decodeXmlEntities(m[2] ?? "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text.length > 0) out.push({ start, text });
  }
  return out;
}

function formatTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

// ── Public API ─────────────────────────────────────────────────

/**
 * Fetch a YouTube watch URL and render a markdown document containing
 * the title, description, and (when available) the transcript.
 *
 * Honest failure modes:
 *   - URL is not a YouTube URL → result discriminated union with error.
 *   - HTTP fetch fails → result discriminated union with error.
 *   - Page loads but no caption track is exposed → still emits the
 *     metadata block, but `hasTranscript=false`.
 */
export async function convertYoutubeUrlToMarkdown(
  url: string,
  deps: YoutubeDeps = {},
): Promise<YoutubeConvertResult> {
  if (!url || url.length === 0) return { ok: false, error: "url is required" };
  if (!isYoutubeUrl(url)) {
    return { ok: false, error: `not a YouTube URL: ${url}` };
  }
  const videoId = extractVideoId(url);
  const doFetch: FetchImpl = deps.fetch ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    return { ok: false, error: "fetch is not available in this runtime" };
  }

  let html: string;
  try {
    const res = await doFetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `YouTube returned ${res.status} ${res.statusText}`,
      };
    }
    html = await res.text();
  } catch (err) {
    return {
      ok: false,
      error: `YouTube fetch failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const metadata: YoutubeMetadata = {
    ...(videoId ? { videoId } : {}),
    title: pullMeta(html, "og:title") ?? pullMeta(html, "title"),
    description: pullMeta(html, "og:description") ?? pullMeta(html, "description"),
    author: pullMeta(html, "author") ?? pullMeta(html, "name"),
    duration: pullMeta(html, "duration"),
    viewCount: pullMeta(html, "interactionCount"),
  };

  let transcriptLines: readonly {
    readonly start: number;
    readonly text: string;
  }[] = [];
  const track = findCaptionTrackUrl(html);
  if (track) {
    try {
      const tres = await doFetch(track.url, {
        headers: { "User-Agent": "Mozilla/5.0 wotann" },
      });
      if (tres.ok) {
        const xml = await tres.text();
        transcriptLines = parseTranscriptXml(xml);
      }
    } catch {
      transcriptLines = [];
    }
  }

  const out: string[] = [];
  if (metadata.title) out.push(`# ${metadata.title}`, "");
  if (metadata.author) out.push(`**Channel:** ${metadata.author}`);
  if (videoId) out.push(`**Video ID:** ${videoId}`);
  if (metadata.duration) out.push(`**Duration:** ${metadata.duration}`);
  if (metadata.viewCount) out.push(`**Views:** ${metadata.viewCount}`);
  if (metadata.description) {
    out.push("", "## Description", "", metadata.description);
  }
  if (transcriptLines.length > 0) {
    out.push("", "## Transcript", "");
    for (const line of transcriptLines) {
      out.push(`- [${formatTimestamp(line.start)}] ${line.text}`);
    }
  } else {
    out.push("", "_(no transcript available)_");
  }

  return {
    ok: true,
    markdown: out.join("\n").trim(),
    metadata,
    hasTranscript: transcriptLines.length > 0,
    transcriptLineCount: transcriptLines.length,
  };
}
