/**
 * Preview loop — deterministic artifact validation before publish.
 *
 * Re-implements CLI-Anything's preview_bundle pattern as a general WOTANN
 * primitive: collect generated files into a small bundle, hash them, and
 * run explicit checks before a generator claims success.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface PreviewArtifact {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly kind: "text" | "binary";
  readonly preview: string;
}

export interface PreviewBundle {
  readonly root: string;
  readonly artifacts: readonly PreviewArtifact[];
}

export interface PreviewCheck {
  readonly path: string;
  readonly mustContain?: string;
  readonly maxBytes?: number;
  readonly nonEmpty?: boolean;
}

export interface PreviewIssue {
  readonly path: string;
  readonly message: string;
}

export interface PreviewValidationResult {
  readonly ok: boolean;
  readonly issues: readonly PreviewIssue[];
}

export function buildPreviewBundle(root: string, paths: readonly string[]): PreviewBundle {
  const artifacts = paths.map((path) => readPreviewArtifact(root, path));
  return Object.freeze({
    root,
    artifacts: Object.freeze(artifacts),
  });
}

export function validatePreviewBundle(
  bundle: PreviewBundle,
  checks: readonly PreviewCheck[],
): PreviewValidationResult {
  const byPath = new Map(bundle.artifacts.map((artifact) => [artifact.path, artifact]));
  const issues: PreviewIssue[] = [];
  for (const check of checks) {
    const artifact = byPath.get(normalizePath(check.path));
    if (!artifact) {
      issues.push({ path: check.path, message: "artifact missing from preview bundle" });
      continue;
    }
    if (check.nonEmpty === true && artifact.bytes === 0) {
      issues.push({ path: check.path, message: "artifact is empty" });
    }
    if (check.maxBytes !== undefined && artifact.bytes > check.maxBytes) {
      issues.push({
        path: check.path,
        message: `artifact has ${artifact.bytes} bytes, exceeds max ${check.maxBytes}`,
      });
    }
    if (check.mustContain !== undefined && !artifact.preview.includes(check.mustContain)) {
      issues.push({ path: check.path, message: `artifact preview is missing "${check.mustContain}"` });
    }
  }
  return { ok: issues.length === 0, issues };
}

function readPreviewArtifact(root: string, path: string): PreviewArtifact {
  const abs = join(root, path);
  if (!existsSync(abs)) {
    throw new Error(`preview artifact not found: ${abs}`);
  }
  const data = readFileSync(abs);
  const rel = normalizePath(relative(root, abs));
  return {
    path: rel,
    bytes: statSync(abs).size,
    sha256: createHash("sha256").update(data).digest("hex"),
    kind: isProbablyText(data) ? "text" : "binary",
    preview: isProbablyText(data) ? data.toString("utf-8").slice(0, 4096) : `[binary ${data.length} bytes]`,
  };
}

function isProbablyText(data: Buffer): boolean {
  if (data.length === 0) return true;
  return !data.subarray(0, Math.min(data.length, 512)).includes(0);
}

function normalizePath(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}
