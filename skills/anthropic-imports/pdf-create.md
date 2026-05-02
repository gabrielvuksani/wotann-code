---
name: pdf-create
description: Create PDF documents from structured content. Pure-Node implementation; no external toolchain.
type: anthropic-import
status: runtime
context: fork
paths:
  - src/skills/anthropic-imports/pdf-writer.ts
category: document-creation
triggers:
  - create a pdf
  - generate a pdf
  - export to pdf
  - render a pdf report
  - save as pdf
---

# pdf-create (runtime)

> **Status: runtime.** Implementation lives at
> [`src/skills/anthropic-imports/pdf-writer.ts`](../../src/skills/anthropic-imports/pdf-writer.ts).
> Pure-Node — no NPM dep, no Python, no embedded TTF fonts. Uses the
> 14 built-in PDF base fonts (Helvetica + Helvetica-Bold).

## Capability (current)

- Title-style heading (Helvetica-Bold, 18pt)
- Plain paragraph text (Helvetica, 12pt) with word-wrap and pagination
- Multi-page output (US Letter, 1-inch margins)
- Document metadata (title, author, subject, creator)

## Capability (NOT yet implemented)

Lists, tables, images, hyperlinks, embedded TTF fonts, page numbering,
headers/footers, form fields, digital signatures. The pure-Node base set
is intentionally tight — extensions can be added incrementally.

## How to use

```ts
import { createPdfBuffer, type PdfDocument } from "wotann/skills/anthropic-imports/pdf-writer";

const doc: PdfDocument = {
  metadata: { title: "Q3 Report", author: "Gabriel" },
  body: [
    { kind: "heading", text: "Quarterly Report" },
    { kind: "paragraph", text: "Revenue grew 12% YoY..." },
  ],
};
const buffer = createPdfBuffer(doc);
fs.writeFileSync("report.pdf", buffer);
```

The function throws on invalid input rather than emitting a corrupt
file (Quality Bar #6).

## Wiring

Pairs with `src/tools/pdf-processor.ts` (read path); `pdf-writer.ts` is
the write path. The middleware tool registry can expose
`create_pdf(outputPath, document)` as a callable tool.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/pdf
