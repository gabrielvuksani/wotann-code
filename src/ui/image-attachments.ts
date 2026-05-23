import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fromBuffer, fromDataUrl } from "../vision/ingest.js";

export interface TuiImageAttachment {
  readonly kind: "image";
  readonly path: string;
  readonly dataUri: string;
  readonly mime: string;
  readonly bytes: number;
}

export interface ImagePasteExtraction {
  readonly attachments: readonly TuiImageAttachment[];
  readonly rejected: readonly string[];
  readonly remainingText: string;
}

const DATA_IMAGE_RE = /data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\r\n]+/gi;
const IMAGE_PATH_RE = /\.(png|jpe?g|webp|gif)$/i;

function stripWrapping(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
}

function dataUriAttachment(dataUri: string, label: string): TuiImageAttachment | string {
  const compact = dataUri.replace(/\s+/g, "");
  const result = fromDataUrl(compact);
  if (!result.ok) {
    return `${label}: ${result.error}${result.detail ? ` (${result.detail})` : ""}`;
  }
  return {
    kind: "image",
    path: label,
    dataUri: compact,
    mime: result.input.mime,
    bytes: result.input.sizeBytes ?? Buffer.from(compact.split(",", 2)[1] ?? "", "base64").length,
  };
}

function pathAttachment(rawPath: string, cwd: string): TuiImageAttachment | string | null {
  const candidate = stripWrapping(rawPath);
  if (!IMAGE_PATH_RE.test(candidate)) return null;
  const absolute = resolve(cwd, candidate);
  if (!existsSync(absolute)) return `${candidate}: file does not exist`;
  let stat;
  try {
    stat = statSync(absolute);
  } catch (err) {
    return `${candidate}: stat failed (${err instanceof Error ? err.message : String(err)})`;
  }
  if (!stat.isFile()) return `${candidate}: not a file`;
  let bytes;
  try {
    bytes = readFileSync(absolute);
  } catch (err) {
    return `${candidate}: read failed (${err instanceof Error ? err.message : String(err)})`;
  }
  const result = fromBuffer(bytes, { filename: basename(absolute) });
  if (!result.ok) {
    return `${candidate}: ${result.error}${result.detail ? ` (${result.detail})` : ""}`;
  }
  return {
    kind: "image",
    path: absolute,
    dataUri: `data:${result.input.mime};base64,${bytes.toString("base64")}`,
    mime: result.input.mime,
    bytes: result.input.sizeBytes ?? bytes.length,
  };
}

export function extractImageAttachmentsFromPaste(
  input: string,
  cwd = process.cwd(),
): ImagePasteExtraction {
  const attachments: TuiImageAttachment[] = [];
  const rejected: string[] = [];
  let remainingText = input;

  for (const match of input.matchAll(DATA_IMAGE_RE)) {
    const raw = match[0];
    const parsed = dataUriAttachment(raw, `pasted-image-${attachments.length + 1}`);
    if (typeof parsed === "string") rejected.push(parsed);
    else attachments.push(parsed);
    remainingText = remainingText.replace(raw, "");
  }

  const lines = remainingText.split(/\r?\n/);
  const keptLines: string[] = [];
  for (const line of lines) {
    const parsed = pathAttachment(line, cwd);
    if (parsed === null) {
      keptLines.push(line);
    } else if (typeof parsed === "string") {
      rejected.push(parsed);
    } else {
      attachments.push(parsed);
    }
  }

  return Object.freeze({
    attachments: Object.freeze(attachments),
    rejected: Object.freeze(rejected),
    remainingText: keptLines.join("\n").trim(),
  });
}
