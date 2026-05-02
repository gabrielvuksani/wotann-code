---
name: pdf-create
description: Create PDF documents from structured content. Imported scaffold from anthropics/skills.
type: anthropic-import
status: scaffold
context: fork
paths: []
category: document-creation
triggers:
  - create a pdf
  - generate a pdf
  - export to pdf
  - render a pdf report
  - save as pdf
---

# pdf-create (scaffold)

> **Status: scaffold.** Reference implementation lives at
> [`anthropics/skills/document-skills/pdf`](https://github.com/anthropics/skills/tree/main/document-skills/pdf).
> The reference relies on a Python toolchain (reportlab / weasyprint) and
> font assets that are NOT vendored into WOTANN at this time. This file
> is an HONEST stub.

## Intended capability

Render a structured document to a `.pdf`:

- Typeset paragraphs with line-breaking and pagination
- Headings, lists, tables, images
- Embedded fonts (TTF/OTF) for predictable rendering
- Page numbering, headers, footers
- Document metadata (title, author, keywords)
- Optional: digital signature stub, form fields, hyperlinks

## Wiring pointer

When promoted to a runtime skill:

1. Pair with `src/tools/pdf-processor.ts` (already implemented) — read path
   already exists; this skill is the write path.
2. Implementation options:
   a. Native: emit raw PDF (a small subset is feasible — see
      `pdfkit` algorithm; ~1.5K LOC for headings + paragraphs).
   b. Bridged: shell out to `pandoc` if installed (HTML → PDF).
   c. Bridged: shell out to `wkhtmltopdf` or headless Chromium.
   The honest path is to detect what's available at runtime and fail
   loudly with installation guidance when nothing is.
3. Tool surface: `create_pdf(outputPath, document)` registered in the
   middleware tool registry.

## Why this is a scaffold (not stub-only)

WOTANN Quality Bar #6 ("honest stubs over silent success"). Returning a
plausible-looking PDF byte stream when the toolchain isn't present would
violate the "no silent vendor-biased fallback" rule.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/pdf
