/**
 * markitdown-bridge — unified `convertToMarkdown` (Port D).
 *
 * Routes by file extension to the appropriate WOTANN utility:
 *   .pdf -> processPDF, .docx -> processDocx, .xlsx -> processXlsx,
 *   .png/.jpg -> ocrImage, .mp3/.wav -> hosted Whisper (HONEST error),
 *   .pptx -> python:markitdown (HONEST error), .txt/.md/.html -> verbatim.
 *
 * QB#6 honest stubs: every fallback that requires external infra returns
 *   `{ ok: false, kind, error, hint }` — never silent empty success.
 * QB#7 per-call state: stateless. No caches.
 * QB#19 zombie check: wired as `wotann tools markitdown <file>` and tested.
 * SECURITY: argv-only spawn (execFileNoThrow). No shell interpolation.
 */

import { existsSync, statSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { processPDF } from "./pdf-processor.js";
import { processDocx } from "./docx-processor.js";
import { processXlsx } from "./xlsx-processor.js";
import { ocrImage } from "../utils/vision-ocr.js";
import { execFileNoThrow } from "../utils/execFileNoThrow.js";

// ── Public types ────────────────────────────────────────────────────────

export type MarkitdownKind =
  | "pdf"
  | "docx"
  | "xlsx"
  | "image"
  | "audio"
  | "pptx"
  | "text"
  | "unsupported"
  | "missing-tooling";

export interface MarkitdownSuccess {
  readonly ok: true;
  readonly kind: MarkitdownKind;
  readonly markdown: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}
export interface MarkitdownFailure {
  readonly ok: false;
  readonly kind: MarkitdownKind;
  readonly error: string;
  readonly hint?: string;
}
export type MarkitdownResult = MarkitdownSuccess | MarkitdownFailure;

export interface MarkitdownOptions {
  readonly maxChars?: number;
  readonly audioProvider?: "deepgram" | "openai" | "auto";
}

// ── Extension routing ──────────────────────────────────────────────────

const EXT_KIND: Readonly<Record<string, MarkitdownKind>> = (() => {
  const m: Record<string, MarkitdownKind> = {};
  for (const e of [".pdf"]) m[e] = "pdf";
  for (const e of [".docx"]) m[e] = "docx";
  for (const e of [".xlsx"]) m[e] = "xlsx";
  for (const e of [".pptx"]) m[e] = "pptx";
  for (const e of [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"]) m[e] = "image";
  for (const e of [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"]) m[e] = "audio";
  for (const e of [".txt", ".md", ".markdown", ".html", ".htm", ".csv", ".json"]) m[e] = "text";
  return m;
})();

function classify(filePath: string): MarkitdownKind {
  return EXT_KIND[extname(filePath).toLowerCase()] ?? "unsupported";
}

// ── Per-format converters ──────────────────────────────────────────────

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fail = (kind: MarkitdownKind, error: string, hint?: string): MarkitdownFailure =>
  hint ? { ok: false, kind, error, hint } : { ok: false, kind, error };

function pdfToMarkdown(filePath: string, maxChars: number): MarkitdownResult {
  try {
    const content = processPDF(filePath, { maxChars });
    const md: string[] = [];
    if (content.metadata.title) md.push(`# ${content.metadata.title}`, "");
    if (content.outline.length > 0) {
      md.push("## Outline", "");
      for (const h of content.outline) md.push(`- ${h}`);
      md.push("");
    }
    md.push(content.text);
    const md_ = content.metadata;
    return {
      ok: true,
      kind: "pdf",
      markdown: md.join("\n"),
      metadata: {
        pageCount: content.pageCount,
        truncated: md_.truncated,
        fileSizeBytes: md_.fileSizeBytes,
      },
    };
  } catch (err) {
    return fail("pdf", errMsg(err));
  }
}

async function docxToMarkdown(filePath: string, maxChars: number): Promise<MarkitdownResult> {
  try {
    const c = await processDocx(filePath, { maxChars });
    const md: string[] = [];
    if (c.metadata.title) md.push(`# ${c.metadata.title}`, "");
    for (const h of c.headings) md.push(`${"#".repeat(Math.min(h.level, 6))} ${h.text}`);
    if (c.headings.length > 0) md.push("");
    md.push(c.text);
    return {
      ok: true,
      kind: "docx",
      markdown: md.join("\n"),
      metadata: {
        paragraphCount: c.paragraphCount,
        truncated: c.metadata.truncated,
        fileSizeBytes: c.metadata.fileSizeBytes,
      },
    };
  } catch (err) {
    return fail("docx", errMsg(err));
  }
}

async function xlsxToMarkdown(filePath: string): Promise<MarkitdownResult> {
  try {
    const c = await processXlsx(filePath);
    const md: string[] = [];
    if (c.metadata.title) md.push(`# ${c.metadata.title}`, "");
    for (const sheet of c.sheets) {
      md.push(`## Sheet: ${sheet.name}`);
      md.push(`_${sheet.rowCount} row(s) x ${sheet.colCount} col(s)_`, "");
      if (sheet.rows.length > 0) {
        const head = sheet.rows[0] ?? [];
        if (head.length > 0) {
          md.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
          for (const row of sheet.rows.slice(1)) md.push(`| ${row.join(" | ")} |`);
        }
        md.push("");
      }
    }
    return {
      ok: true,
      kind: "xlsx",
      markdown: md.join("\n"),
      metadata: { sheetCount: c.sheets.length, fileSizeBytes: c.metadata.fileSizeBytes },
    };
  } catch (err) {
    return fail("xlsx", errMsg(err));
  }
}

function imageToMarkdown(filePath: string): MarkitdownResult {
  try {
    const r = ocrImage(filePath);
    if (r.backend === "unavailable") {
      return fail(
        "image",
        "OCR backend unavailable on this platform",
        "Install `tesseract` (Linux/Windows) or use macOS (built-in Vision.framework). Cloud-vision OCR is not yet wired into markitdown-bridge.",
      );
    }
    return {
      ok: true,
      kind: "image",
      markdown: r.text,
      metadata: {
        backend: r.backend,
        durationMs: r.durationMs,
        ...(typeof r.confidence === "number" ? { confidence: r.confidence } : {}),
      },
    };
  } catch (err) {
    return fail("image", errMsg(err));
  }
}

async function audioToMarkdown(
  _filePath: string,
  preferred: NonNullable<MarkitdownOptions["audioProvider"]>,
): Promise<MarkitdownResult> {
  // Honest error: hosted Whisper needs an API key. No silent no-op.
  const e = process.env;
  const hasOA = typeof e["OPENAI_API_KEY"] === "string" && e["OPENAI_API_KEY"].length > 0;
  const hasDG = typeof e["DEEPGRAM_API_KEY"] === "string" && e["DEEPGRAM_API_KEY"].length > 0;
  const want = preferred === "auto" ? (hasDG ? "deepgram" : hasOA ? "openai" : null) : preferred;
  if (!want) {
    return fail(
      "audio",
      "Audio transcription requires a hosted Whisper API key (no local Whisper bundled).",
      "Set DEEPGRAM_API_KEY or OPENAI_API_KEY. Anthropic does not currently expose a Whisper-compatible audio endpoint.",
    );
  }
  if (want === "openai" && !hasOA) {
    return fail(
      "audio",
      "audioProvider=openai but OPENAI_API_KEY is not set",
      "Export OPENAI_API_KEY=... in your shell before retrying.",
    );
  }
  if (want === "deepgram" && !hasDG) {
    return fail(
      "audio",
      "audioProvider=deepgram but DEEPGRAM_API_KEY is not set",
      "Export DEEPGRAM_API_KEY=... in your shell before retrying.",
    );
  }
  return fail(
    "missing-tooling",
    `audio transcription via ${want} is detected but not yet wired into markitdown-bridge`,
    "Implementation hook: audioToMarkdown — POST the file to the chosen provider's transcription endpoint and return the text.",
  );
}

async function pptxToMarkdown(filePath: string): Promise<MarkitdownResult> {
  const probe = await execFileNoThrow("python3", ["-c", "import markitdown; print('ok')"]);
  if (probe.exitCode !== 0) {
    return fail(
      "missing-tooling",
      ".pptx conversion requires the `markitdown` Python package",
      "Install with: pip install markitdown   (or: pipx install markitdown)",
    );
  }
  const run = await execFileNoThrow("python3", [
    "-c",
    "import sys, markitdown; print(markitdown.MarkItDown().convert(sys.argv[1]).text_content)",
    filePath,
  ]);
  if (run.exitCode !== 0) {
    return fail("pptx", `markitdown failed: ${run.stderr.trim().slice(0, 500)}`);
  }
  return {
    ok: true,
    kind: "pptx",
    markdown: run.stdout,
    metadata: { backend: "python:markitdown" },
  };
}

function textToMarkdown(filePath: string, maxChars: number): MarkitdownResult {
  try {
    const raw = readFileSync(filePath, "utf-8");
    const truncated = raw.length > maxChars;
    return {
      ok: true,
      kind: "text",
      markdown: truncated ? raw.slice(0, maxChars) : raw,
      metadata: { truncated, byteLength: Buffer.byteLength(raw, "utf-8") },
    };
  } catch (err) {
    return fail("text", errMsg(err));
  }
}

// ── Main entry point ───────────────────────────────────────────────────

/**
 * Convert a file to markdown. Detects the type by extension and routes to
 * the appropriate utility. Returns a discriminated union (`{ok: true, ...}`
 * or `{ok: false, error, hint?}`) so callers can handle failures explicitly
 * rather than catching exceptions.
 */
export async function convertToMarkdown(
  filePath: string,
  options: MarkitdownOptions = {},
): Promise<MarkitdownResult> {
  const maxChars = options.maxChars ?? 100_000;
  const audioProvider = options.audioProvider ?? "auto";

  if (!existsSync(filePath)) return fail("unsupported", `file not found: ${filePath}`);
  try {
    if (!statSync(filePath).isFile()) {
      return fail("unsupported", `not a regular file: ${filePath}`);
    }
  } catch (err) {
    return fail("unsupported", errMsg(err));
  }

  const kind = classify(filePath);
  switch (kind) {
    case "pdf":
      return pdfToMarkdown(filePath, maxChars);
    case "docx":
      return await docxToMarkdown(filePath, maxChars);
    case "xlsx":
      return await xlsxToMarkdown(filePath);
    case "image":
      return imageToMarkdown(filePath);
    case "audio":
      return await audioToMarkdown(filePath, audioProvider);
    case "pptx":
      return await pptxToMarkdown(filePath);
    case "text":
      return textToMarkdown(filePath, maxChars);
    default:
      return fail(
        "unsupported",
        `unsupported file type: ${extname(filePath)}`,
        "Supported: .pdf .docx .xlsx .pptx .png .jpg .jpeg .mp3 .wav .m4a .txt .md .html",
      );
  }
}

/** Test seam: classify-by-extension. Exposed for unit tests. */
export function classifyForTest(filePath: string): MarkitdownKind {
  return classify(filePath);
}
