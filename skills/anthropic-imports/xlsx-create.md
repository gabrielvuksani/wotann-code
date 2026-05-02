---
name: xlsx-create
description: Create Microsoft Excel (.xlsx) workbooks from structured tabular data. Imported scaffold from anthropics/skills.
type: anthropic-import
status: scaffold
context: fork
paths: []
category: document-creation
triggers:
  - create an excel
  - generate a xlsx
  - export to excel
  - build a spreadsheet
  - save as xlsx
---

# xlsx-create (scaffold)

> **Status: scaffold.** Reference implementation lives at
> [`anthropics/skills/document-skills/xlsx`](https://github.com/anthropics/skills/tree/main/document-skills/xlsx).
> Requires shared-strings encoding logic, formula compiler, and styling
> templates that are NOT vendored into WOTANN at this time. HONEST stub.

## Intended capability

Generate a `.xlsx` (Office Open XML Spreadsheet) workbook from a
structured cell matrix:

- Multiple sheets with names
- Cell types: number, string, boolean, date, formula
- Cell formatting: font, color, alignment, number format
- Merged cells, frozen panes
- Conditional formatting (basic rules)
- Tables with headers and auto-filter
- Workbook metadata (title, author, last-modified)

## Wiring pointer

When promoted to a runtime skill:

1. Pair with `src/tools/xlsx-processor.ts` (already implemented) — read
   path already exists; this skill is the write path.
2. Implementation: build `xl/sharedStrings.xml`, `xl/worksheets/sheet*.xml`,
   `xl/styles.xml` via pure TS, ZIP with boilerplate. Node `zlib` only;
   no NPM dep.
3. Formulas: emit as Excel formula strings (e.g. `=SUM(A1:A10)`); leave
   evaluation to Excel itself rather than implementing a formula engine.
4. Tool surface: `create_xlsx(outputPath, workbook)` registered in the
   middleware tool registry.

## Why this is a scaffold (not stub-only)

WOTANN Quality Bar #6 forbids "silent success" — a half-built XLSX that
opens with a "file is corrupt" dialog in Excel would be worse than
nothing. Honest scaffold + clear error is the right v0.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/xlsx
