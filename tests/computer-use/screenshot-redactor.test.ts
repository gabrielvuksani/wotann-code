import { describe, expect, it } from "vitest";
import { PerceptionAdapter } from "../../src/computer-use/perception-adapter.js";
import {
  buildRedactionOverlaySvg,
  redactComputerUseText,
  redactPerceptionForModel,
  redactScreenElements,
  scaleRedactionZones,
  type ScreenshotRedactionRenderer,
} from "../../src/computer-use/screenshot-redactor.js";
import type { ActiveWindow, Perception, ScreenElement } from "../../src/computer-use/types.js";

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==",
  "base64",
);

const WINDOW: ActiveWindow = Object.freeze({
  name: "Secrets",
  app: "TestApp",
  pid: 123,
  bounds: Object.freeze({ x: 0, y: 0, width: 100, height: 50 }),
});

function element(overrides: Partial<ScreenElement> = {}): ScreenElement {
  return Object.freeze({
    index: 0,
    type: "input",
    label: "API Key",
    x: 10,
    y: 5,
    width: 30,
    height: 10,
    focused: false,
    disabled: false,
    value: "sk-testsecret12345",
    ...overrides,
  });
}

function perception(elements: readonly ScreenElement[], screenshot: Buffer | null = PNG_BYTES): Perception {
  return Object.freeze({
    screenshot,
    a11yTree: null,
    elements,
    activeWindow: WINDOW,
    timestamp: 1,
  });
}

describe("screenshot-redactor", () => {
  it("redacts sensitive element text without mutating inputs", () => {
    const original = element();
    const result = redactScreenElements([original]);

    expect(result.sensitiveDetected).toBe(true);
    expect(result.elementTextRedacted).toBe(1);
    expect(result.elements[0]).not.toBe(original);
    expect(result.elements[0]?.value).toBe("[REDACTED]");
    expect(original.value).toBe("sk-testsecret12345");
    expect(result.zones).toHaveLength(1);
    expect(result.categoryCounts.secret_pattern).toBeGreaterThan(0);
  });

  it("detects Luhn-valid card numbers and shared secret patterns in text", () => {
    const text = "card 4111 1111 1111 1111 token ghp_1234567890abcdef AKIAABCDEFGHIJKLMNOP";
    const redacted = redactComputerUseText(text);

    expect(redacted).not.toContain("4111 1111 1111 1111");
    expect(redacted).not.toContain("ghp_1234567890abcdef");
    expect(redacted).not.toContain("AKIAABCDEFGHIJKLMNOP");
  });

  it("scales logical a11y zones to retina/image coordinates with margin", () => {
    const zones = [{ x: 10, y: 5, width: 30, height: 10, category: "password_field" as const }];
    const scaled = scaleRedactionZones(zones, WINDOW, { width: 200, height: 100 });

    expect(scaled[0]).toMatchObject({
      x: 14,
      y: 4,
      width: 72,
      height: 32,
      category: "password_field",
    });
  });

  it("omits screenshots instead of sending raw bytes when renderer cannot redact", async () => {
    const renderer: ScreenshotRedactionRenderer = {
      async redact() {
        return {
          bytes: null,
          redacted: false,
          width: 1,
          height: 1,
          skippedReason: "renderer unavailable in test",
        };
      },
    };

    const source = Buffer.from(PNG_BYTES);
    const result = await redactPerceptionForModel(perception([element()], source), { renderer });

    expect(result.screenshot).toBeNull();
    expect(result.redaction?.imageOmitted).toBe(true);
    expect(result.redaction?.skippedReason).toContain("renderer unavailable");
    expect(source.equals(PNG_BYTES)).toBe(true);
  });

  it("omits screenshots and reports renderer errors instead of leaking raw bytes", async () => {
    const renderer: ScreenshotRedactionRenderer = {
      async redact() {
        throw new Error("bad png");
      },
    };

    const result = await redactPerceptionForModel(perception([element()]), { renderer });

    expect(result.screenshot).toBeNull();
    expect(result.redaction?.imageOmitted).toBe(true);
    expect(result.redaction?.skippedReason).toContain("bad png");
  });

  it("returns a fresh redacted screenshot when the renderer succeeds", async () => {
    const redacted = Buffer.from("redacted-image");
    const renderer: ScreenshotRedactionRenderer = {
      async redact(_source, zones) {
        expect(zones).toHaveLength(1);
        return { bytes: redacted, redacted: true, width: 10, height: 10 };
      },
    };

    const result = await redactPerceptionForModel(perception([element()]), { renderer });

    expect(result.screenshot).toBe(redacted);
    expect(result.screenshot).not.toBe(PNG_BYTES);
    expect(result.redaction?.imageRedacted).toBe(true);
    expect(result.redaction?.imageOmitted).toBe(false);
  });

  it("omits screenshots when sensitive elements have no usable geometry", async () => {
    const result = await redactPerceptionForModel(
      perception([element({ x: 0, y: 0, width: 0, height: 0 })]),
    );

    expect(result.screenshot).toBeNull();
    expect(result.redaction?.unredactableRegionCount).toBe(1);
    expect(result.redaction?.skippedReason).toContain("no usable geometry");
  });

  it("keeps non-sensitive screenshots unchanged", async () => {
    const result = await redactPerceptionForModel(
      perception([element({ type: "button", label: "Submit", value: undefined })]),
    );

    expect(result.screenshot).toBe(PNG_BYTES);
    expect(result.redaction?.sensitiveDetected).toBe(false);
  });

  it("adapter defense-in-depth never forwards raw screenshots for sensitive unredacted perception", () => {
    const adapter = new PerceptionAdapter();
    const raw = perception([element()]);

    const frontier = adapter.adapt(raw, "frontier-vision");
    const small = adapter.adapt(raw, "small-vision");
    const text = adapter.adapt(raw, "text-only");

    expect(frontier.screenshot).toBeUndefined();
    expect(small.annotatedScreenshot).toBeUndefined();
    expect(JSON.stringify(frontier)).not.toContain("sk-testsecret12345");
    expect(JSON.stringify(small)).not.toContain("sk-testsecret12345");
    expect(JSON.stringify(text)).not.toContain("sk-testsecret12345");
  });

  it("builds SVG overlays without leaking categories or values", () => {
    const svg = buildRedactionOverlaySvg(100, 50, [
      { x: 10, y: 10, width: 20, height: 10, category: "secret_pattern" },
    ]);

    expect(svg).toContain("<rect");
    expect(svg).not.toContain("secret_pattern");
    expect(svg).not.toContain("sk-");
  });
});
