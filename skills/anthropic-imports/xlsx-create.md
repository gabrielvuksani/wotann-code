---
name: xlsx-create
description: Create Microsoft Excel (.xlsx) workbooks from structured tabular data. Pure-Node implementation.
type: anthropic-import
status: runtime
context: fork
paths:
  - src/skills/anthropic-imports/xlsx-writer.ts
category: document-creation
triggers:
  - create an excel
  - generate a xlsx
  - export to excel
  - build a spreadsheet
  - save as xlsx
---

# xlsx-create (runtime)

> **Status: runtime.** Implementation lives at
> [`src/skills/anthropic-imports/xlsx-writer.ts`](../../src/skills/anthropic-imports/xlsx-writer.ts).
> Pure-Node — no NPM dep. Inline-strings encoding (no shared-strings
> table required) keeps the implementation simple while remaining
> spec-compliant.

## Capability (current)

- Multiple named sheets in one workbook
- Cell types: number, string, boolean, formula (formulas are emitted as
  strings; Excel evaluates them itself)
- Workbook metadata (title, author, creator)

## Capability (NOT yet implemented)

Cell styling/colors, conditional formatting, merged cells, frozen panes,
tables, charts, pivots, dates as native Excel serial numbers. Add
incrementally on top of the pure-Node ZIP + Open XML base.

## How to use

```ts
import { createXlsxBuffer, type XlsxWorkbook } from "wotann/skills/anthropic-imports/xlsx-writer";

const wb: XlsxWorkbook = {
  metadata: { title: "Sales", author: "Gabriel" },
  sheets: [
    {
      name: "Q3",
      rows: [
        [{ kind: "string", value: "Region" }, { kind: "string", value: "Total" }],
        [{ kind: "string", value: "EU" }, { kind: "number", value: 12345 }],
      ],
    },
  ],
};
fs.writeFileSync("sales.xlsx", createXlsxBuffer(wb));
```

The function throws on duplicate sheet names, forbidden chars, or
non-finite numbers (Quality Bar #6).

## Wiring

Pairs with `src/tools/xlsx-processor.ts` (read path); `xlsx-writer.ts`
is the write path. Tool surface: `create_xlsx(outputPath, workbook)`.

Authoring source: github.com/anthropics/skills/tree/main/document-skills/xlsx
