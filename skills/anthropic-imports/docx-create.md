---
name: docx-create
description: Create Microsoft Word (.docx) documents from structured content. Imported scaffold from anthropics/skills.
type: anthropic-import
status: scaffold
context: fork
paths: []
category: document-creation
triggers:
  - create a word doc
  - create a docx
  - generate a word document
  - export to .docx
  - write a microsoft word document
---

# docx-create (scaffold)

> **Status: scaffold.** Reference implementation lives at
> [`anthropics/skills/document-skills/docx`](https://github.com/anthropics/skills/tree/main/document-skills/docx).
> The full library requires external assets (XML templates, font metrics,
> theme bundles) that are NOT vendored into WOTANN at this time. This file
> is an HONEST stub — it documents the contract and the wiring intent, but
> the runtime path is not yet enabled.

## Intended capability

Generate a `.docx` (Office Open XML) file from a structured document tree:

- Headings (H1-H6) with style mapping
- Paragraphs with inline runs (bold/italic/underline/code)
- Bulleted and numbered lists (nested)
- Tables with header row and cell styling
- Inline images (PNG/JPG) by path or base64
- Page breaks, section breaks, headers/footers
- Document metadata (title, author, subject)

## Wiring pointer

When this scaffold is promoted to a runtime skill:

1. Pair with `src/tools/docx-processor.ts` (already implemented) which is
   the *read* path — this skill is the *write* path. They share the same
   Office Open XML conventions.
2. Implementation strategy: build a `<word/document.xml>` body via a
   pure-TS DOM, then ZIP it together with the standard boilerplate
   (`[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`,
   minimal `word/styles.xml`). Use Node's `zlib` for deflate; no NPM
   dependency required.
3. Expose as a tool named `create_docx(outputPath, document)` in the
   middleware tool registry.

## Why this is a scaffold (not stub-only)

Per WOTANN Quality Bar #6 ("honest stubs over silent success"), this skill
must NOT be marked production-ready. Until the wiring is real, prompts
that match the triggers should be told the feature is not yet available
rather than returning a fake "OK" response.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/docx
