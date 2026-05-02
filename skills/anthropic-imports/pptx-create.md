---
name: pptx-create
description: Create Microsoft PowerPoint (.pptx) presentations from structured content. Imported scaffold from anthropics/skills.
type: anthropic-import
status: scaffold
context: fork
paths: []
category: document-creation
triggers:
  - create a powerpoint
  - generate a pptx
  - build slides
  - render a presentation
  - export to powerpoint
---

# pptx-create (scaffold)

> **Status: scaffold.** Reference implementation lives at
> [`anthropics/skills/document-skills/pptx`](https://github.com/anthropics/skills/tree/main/document-skills/pptx).
> Requires slide-master XML templates and a layout-engine that are NOT
> vendored into WOTANN at this time. HONEST stub only.

## Intended capability

Generate a `.pptx` (Office Open XML Presentation) file from a structured
slide list:

- Title slide, content slides, section dividers
- Bulleted lists with nested levels
- Inline images (PNG/JPG)
- Tables with simple styling
- Notes pane per slide
- Slide masters / themes (basic palette swap)
- Chart placeholders (data → bar/line/pie)

## Wiring pointer

When promoted to a runtime skill:

1. Implementation: build `ppt/slides/slide{N}.xml` via pure TS, ZIP with
   the boilerplate (`[Content_Types].xml`, `_rels/.rels`, `ppt/_rels`,
   `ppt/slideLayouts/`, minimal `ppt/theme/theme1.xml`). Same approach as
   `docx-create` — Node `zlib` for deflate; no NPM dep.
2. Optional bridge to `python-scripts/markitdown` for the inverse flow
   (PDF → PPTX) which we can already partially read but cannot write.
3. Tool surface: `create_pptx(outputPath, presentation)` registered in
   the middleware tool registry.

## Why this is a scaffold (not stub-only)

WOTANN Quality Bar #6. Pretending to render a deck without the layout
engine in place would silently produce a corrupt file or, worse, an
empty deck. Honest scaffold + clear error is the correct first step.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/pptx
