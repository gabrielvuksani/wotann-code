import { describe, it, expect } from "vitest";
import {
  createXlsxBuffer,
  smokeXlsxWorkbook,
  type XlsxWorkbook,
} from "../../src/skills/anthropic-imports/xlsx-writer.js";

describe("xlsx-writer", () => {
  it("emits a buffer that begins with the ZIP magic bytes", () => {
    const buf = createXlsxBuffer(smokeXlsxWorkbook());
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  it("ends with the EOCD signature", () => {
    const buf = createXlsxBuffer(smokeXlsxWorkbook());
    const eocdOffset = buf.length - 22;
    expect(buf[eocdOffset]).toBe(0x50);
    expect(buf[eocdOffset + 1]).toBe(0x4b);
    expect(buf[eocdOffset + 2]).toBe(0x05);
    expect(buf[eocdOffset + 3]).toBe(0x06);
  });

  it("contains all required Open XML parts", () => {
    const buf = createXlsxBuffer(smokeXlsxWorkbook());
    const ascii = buf.toString("binary");
    expect(ascii).toContain("[Content_Types].xml");
    expect(ascii).toContain("_rels/.rels");
    expect(ascii).toContain("xl/workbook.xml");
    expect(ascii).toContain("xl/_rels/workbook.xml.rels");
    expect(ascii).toContain("xl/worksheets/sheet1.xml");
    expect(ascii).toContain("docProps/core.xml");
  });

  it("rejects an empty workbook (no sheets)", () => {
    const bad: XlsxWorkbook = { metadata: {}, sheets: [] };
    expect(() => createXlsxBuffer(bad)).toThrow(/at least one sheet/);
  });

  it("rejects sheet names with forbidden chars", () => {
    const bad: XlsxWorkbook = {
      metadata: {},
      sheets: [{ name: "bad/name", rows: [] }],
    };
    expect(() => createXlsxBuffer(bad)).toThrow(/forbidden chars/);
  });

  it("rejects sheet names longer than 31 chars", () => {
    const bad: XlsxWorkbook = {
      metadata: {},
      sheets: [{ name: "a".repeat(40), rows: [] }],
    };
    expect(() => createXlsxBuffer(bad)).toThrow(/1\.\.31 chars/);
  });

  it("rejects duplicate sheet names", () => {
    const bad: XlsxWorkbook = {
      metadata: {},
      sheets: [
        { name: "Sheet1", rows: [] },
        { name: "Sheet1", rows: [] },
      ],
    };
    expect(() => createXlsxBuffer(bad)).toThrow(/duplicate/);
  });

  it("rejects non-finite numbers", () => {
    const bad: XlsxWorkbook = {
      metadata: {},
      sheets: [
        {
          name: "Sheet1",
          rows: [[{ kind: "number", value: NaN }]],
        },
      ],
    };
    expect(() => createXlsxBuffer(bad)).toThrow(/non-finite/);
  });

  it("supports number, string, boolean, formula cells", () => {
    const wb: XlsxWorkbook = {
      metadata: {},
      sheets: [
        {
          name: "Mixed",
          rows: [
            [
              { kind: "string", value: "n" },
              { kind: "number", value: 3 },
              { kind: "boolean", value: true },
              { kind: "formula", formula: "B1*2" },
            ],
          ],
        },
      ],
    };
    const buf = createXlsxBuffer(wb);
    expect(buf.length).toBeGreaterThan(500);
  });

  it("emits multiple sheets when requested", () => {
    const wb: XlsxWorkbook = {
      metadata: {},
      sheets: [
        { name: "S1", rows: [[{ kind: "string", value: "a" }]] },
        { name: "S2", rows: [[{ kind: "string", value: "b" }]] },
      ],
    };
    const buf = createXlsxBuffer(wb);
    const ascii = buf.toString("binary");
    expect(ascii).toContain("xl/worksheets/sheet1.xml");
    expect(ascii).toContain("xl/worksheets/sheet2.xml");
  });

  it("smoke workbook produces a non-trivial-sized output", () => {
    const buf = createXlsxBuffer(smokeXlsxWorkbook());
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.length).toBeLessThan(50_000);
  });
});
