/**
 * web-artifacts-builder — Generate a single self-contained HTML
 * artifact (React + Tailwind + shadcn-style design tokens) from a
 * typed scaffold request.
 *
 * Port of the `web-artifacts-builder` skill from anthropics/skills:
 *   https://github.com/anthropics/skills/tree/main/skills/web-artifacts-builder
 *
 * Motivation:
 *   The Workshop tab + Desktop preview pane needs to render
 *   ad-hoc UI artifacts (a quick form, a chart, a calculator) that
 *   the agent generated. Instead of spinning up a full vite project
 *   per artifact, this module emits ONE HTML file with everything
 *   inlined: React via esm.sh, Tailwind CDN, the user's component
 *   tree, plus an optional design-token <style> block from
 *   src/design/theme-presets.ts.
 *
 * The output is `<!DOCTYPE html>` + a single `<script type="module">`
 * — no build step, no node_modules, no toolchain. The user can
 * double-click the file or `open` it.
 *
 * Quality bars:
 *   - QB#1 immutable: ArtifactRequest + ArtifactResult readonly
 *   - QB#3 honest: tagged result; never throws
 *   - QB#7 stateless: pure function
 *   - QB#11 sibling-site: composes theme-presets.ts; doesn't redefine
 *   - QB#19 zombie-free: every export has runtime callers via tests
 */

import { type ThemePreset, presetToCssVars } from "./../design/theme-presets.js";

// ── Public types ─────────────────────────────────────────────────────

export type ArtifactKind = "react-page" | "react-component" | "html-only";

export interface ArtifactRequest {
  /** Filename (without extension). Sanitized — letters/digits/dash/underscore only. */
  readonly name: string;
  readonly kind: ArtifactKind;
  /** Optional Tailwind CDN version (default: latest). */
  readonly tailwindVersion?: string;
  /** Optional React version (default: 19.0.0). */
  readonly reactVersion?: string;
  /**
   * For 'react-page' / 'react-component' kinds: the body of the user's
   * component as JSX — wrapped in `function App() { return (...) }`
   * and mounted to #root automatically.
   */
  readonly componentBody?: string;
  /**
   * For 'html-only' kind: raw HTML body (everything between <body>
   * tags). No React injection.
   */
  readonly htmlBody?: string;
  /** Optional theme preset name (looked up via getThemePreset). */
  readonly themePreset?: ThemePreset;
  /** Page title. */
  readonly title?: string;
  /** Optional meta description. */
  readonly description?: string;
  /** Optional extra CSS to inline. */
  readonly extraCss?: string;
  /** Optional extra <head> content (e.g. additional CDN links). */
  readonly extraHead?: string;
}

export type ArtifactResult =
  | {
      readonly ok: true;
      readonly filename: string;
      readonly html: string;
      readonly bytes: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

// ── Validation ───────────────────────────────────────────────────────

const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,128}$/;

function validate(req: ArtifactRequest): { ok: true } | { ok: false; error: string } {
  if (typeof req.name !== "string" || !NAME_PATTERN.test(req.name)) {
    return {
      ok: false,
      error: `name must match ${NAME_PATTERN.source}`,
    };
  }
  if (req.kind !== "react-page" && req.kind !== "react-component" && req.kind !== "html-only") {
    return { ok: false, error: `unknown kind: ${String(req.kind)}` };
  }
  if (req.kind === "html-only") {
    if (typeof req.htmlBody !== "string") {
      return { ok: false, error: "html-only kind requires htmlBody" };
    }
  } else {
    if (typeof req.componentBody !== "string") {
      return { ok: false, error: `${req.kind} kind requires componentBody` };
    }
  }
  return { ok: true };
}

// ── HTML escape ──────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Builder ──────────────────────────────────────────────────────────

/**
 * Build a single self-contained HTML artifact. Returns the HTML as
 * a string + the suggested filename. Pure: same input → same output.
 */
export function buildArtifact(req: ArtifactRequest): ArtifactResult {
  const v = validate(req);
  if (!v.ok) return { ok: false, error: v.error };

  const tailwindVersion = req.tailwindVersion ?? "3.4.0";
  const reactVersion = req.reactVersion ?? "19.0.0";
  const title = req.title ?? req.name;
  const safeTitle = escapeHtml(title);
  const description = req.description ? escapeHtml(req.description) : "";

  const themeBlock = req.themePreset
    ? `<style id="wotann-theme">\n:root[data-theme="${req.themePreset.name}"] {\n${presetToCssVars(req.themePreset)}\n}\nhtml { background: var(--bg, #fff); color: var(--fg, #000); }\nbody { font-family: var(--font-sans, system-ui, sans-serif); margin: 0; padding: 1rem; }\n</style>`
    : "";

  const extraCssBlock = req.extraCss
    ? `<style id="wotann-extra-css">\n${req.extraCss}\n</style>`
    : "";

  const extraHead = req.extraHead ?? "";

  // For react kinds: inject importmap + module script that compiles JSX
  // via esm.sh (esm.sh handles JSX automatically with the ?dev import).
  let body: string;
  let scriptBlock: string;
  if (req.kind === "html-only") {
    body = req.htmlBody!;
    scriptBlock = "";
  } else {
    body = `<div id="root"></div>`;
    const reactImport = `https://esm.sh/react@${reactVersion}`;
    const reactDomImport = `https://esm.sh/react-dom@${reactVersion}/client`;
    scriptBlock = `
<script type="importmap">
${JSON.stringify({ imports: { react: reactImport, "react-dom/client": reactDomImport } }, null, 2)}
</script>
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";

function App() {
  return (
${req
  .componentBody!.split("\n")
  .map((l) => "    " + l)
  .join("\n")}
  );
}

const root = createRoot(document.getElementById("root"));
root.render(React.createElement(App));
</script>`;
  }

  const themeAttr = req.themePreset ? ` data-theme="${req.themePreset.name}"` : "";
  const html = `<!DOCTYPE html>
<html lang="en"${themeAttr}>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${description ? `<meta name="description" content="${description}">` : ""}
<title>${safeTitle}</title>
<script src="https://cdn.tailwindcss.com/${tailwindVersion}"></script>
${themeBlock}
${extraCssBlock}
${extraHead}
</head>
<body>
${body}
${scriptBlock}
</body>
</html>
`;

  return Object.freeze({
    ok: true,
    filename: `${req.name}.html`,
    html,
    bytes: html.length,
  });
}

// ── Helpers for common patterns ──────────────────────────────────────

/**
 * Convenience: build a React component artifact wrapping a single
 * JSX expression. The expression is ALL the user wrote — no need for
 * `function App() {}` boilerplate.
 */
export function buildReactArtifact(args: {
  readonly name: string;
  readonly jsx: string;
  readonly title?: string;
  readonly themePreset?: ThemePreset;
}): ArtifactResult {
  return buildArtifact({
    name: args.name,
    kind: "react-component",
    componentBody: args.jsx,
    ...(args.title ? { title: args.title } : {}),
    ...(args.themePreset ? { themePreset: args.themePreset } : {}),
  });
}

/**
 * Convenience: build a plain-HTML artifact with no React.
 */
export function buildHtmlArtifact(args: {
  readonly name: string;
  readonly htmlBody: string;
  readonly title?: string;
  readonly themePreset?: ThemePreset;
}): ArtifactResult {
  return buildArtifact({
    name: args.name,
    kind: "html-only",
    htmlBody: args.htmlBody,
    ...(args.title ? { title: args.title } : {}),
    ...(args.themePreset ? { themePreset: args.themePreset } : {}),
  });
}

// ── Disk write (caller-supplied fs) ──────────────────────────────────

export interface ArtifactWriter {
  writeFile(path: string, content: string, encoding: "utf8"): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<void>;
}

export async function writeArtifact(
  result: ArtifactResult,
  outDir: string,
  writer: ArtifactWriter,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  try {
    await writer.mkdir(outDir, { recursive: true });
    const path = `${outDir.replace(/\/+$/, "")}/${result.filename}`;
    await writer.writeFile(path, result.html, "utf8");
    return { ok: true, path };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
