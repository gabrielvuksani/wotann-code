---
name: docx-create
description: Create Microsoft Word (.docx) documents from structured content. Wired runtime path; pure-Node OOXML emission.
type: anthropic-import
status: runtime
context: fork
paths:
  - src/skills/anthropic-imports/docx-writer.ts
category: document-creation
triggers:
  - create a word doc
  - create a docx
  - generate a word document
  - export to .docx
  - write a microsoft word document
---

# docx-create (runtime)

> **Status: runtime.** Implementation at
> [`src/skills/anthropic-imports/docx-writer.ts`](../../src/skills/anthropic-imports/docx-writer.ts).
> Inspired by the reference at
> [`anthropics/skills/document-skills/docx`](https://github.com/anthropics/skills/tree/main/document-skills/docx),
> ported as a minimal pure-Node Office Open XML emitter.

## Intended capability

Generate a `.docx` (Office Open XML) file from a structured document tree:

- Headings (H1-H6) with style mapping
- Paragraphs with inline runs (bold/italic/underline/code)
- Bulleted and numbered lists (nested)
- Tables with header row and cell styling
- Inline images (PNG/JPG) by path or base64
- Page breaks, section breaks, headers/footers
- Document metadata (title, author, subject)

## Implemented

Headings (H1-H6), plain paragraphs, bulleted/numbered lists, and core
metadata (title/author/subject/creator). The writer emits a valid ZIP
archive with the standard Office Open XML parts: `[Content_Types].xml`,
`_rels/.rels`, `word/_rels/document.xml.rels`, `word/document.xml`,
`word/styles.xml`, `word/numbering.xml`, `docProps/core.xml`.

Pairs with `src/tools/docx-processor.ts` (the read path).

## Not yet implemented

Tables, inline images, headers/footers, page breaks, themes, custom
fonts. Add incrementally — the ZIP + Open XML scaffolding is the hard
part and is now in place.

## Public API

- `createDocxBuffer(doc: DocxDocument): Buffer` — returns a valid
  `.docx` byte stream, ready to write to disk.
- `smokeDocument(): DocxDocument` — small reference document used by
  tests and quick smoke checks.

Reference source: github.com/anthropics/skills/tree/main/document-skills/docx
