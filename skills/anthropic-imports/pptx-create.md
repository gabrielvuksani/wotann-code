---
name: pptx-create
description: Create Microsoft PowerPoint (.pptx) presentations from structured content. Pure-Node implementation.
type: anthropic-import
status: runtime
context: fork
paths:
  - src/skills/anthropic-imports/pptx-writer.ts
category: document-creation
triggers:
  - create a powerpoint
  - generate a pptx
  - build slides
  - render a presentation
  - export to powerpoint
---

# pptx-create (runtime)

> **Status: runtime.** Implementation lives at
> [`src/skills/anthropic-imports/pptx-writer.ts`](../../src/skills/anthropic-imports/pptx-writer.ts).
> Pure-Node — no NPM dep. Minimal slide-layout + slide-master + theme
> are emitted inline so PowerPoint and Keynote both recognize the file.

## Capability (current)

- N slides, each with a title + bullet list
- One slide layout (title + content)
- Single default theme (Calibri + standard Office accent colors)
- Document metadata (title, author, creator)

## Capability (NOT yet implemented)

Inline images, tables, charts, animations, notes pane, multi-layout
themes, nested bullet levels. Extensions can plug in alongside the
existing slide layout / master scaffolding.

## How to use

```ts
import { createPptxBuffer, type PptxPresentation } from "wotann/skills/anthropic-imports/pptx-writer";

const deck: PptxPresentation = {
  metadata: { title: "Kickoff", author: "Gabriel" },
  slides: [
    { title: "Welcome", bullets: ["agenda", "team", "milestones"] },
    { title: "Q4 plan", bullets: ["ship feature X", "harden feature Y"] },
  ],
};
fs.writeFileSync("kickoff.pptx", createPptxBuffer(deck));
```

The function throws when the slide list is empty or any slide is
malformed (Quality Bar #6).

## Wiring

Tool surface: `create_pptx(outputPath, presentation)` registered in the
middleware tool registry.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/pptx
