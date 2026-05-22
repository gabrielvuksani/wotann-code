/**
 * Screenshot redactor for Computer Use.
 *
 * Security boundary: model-facing perception must never include raw
 * screenshots or element values when the a11y/OCR metadata identifies
 * passwords, credentials, cards, PII, notifications, clipboard previews,
 * or user-configured private zones.
 */

import type {
  ActiveWindow,
  Perception,
  ScreenElement,
  ScreenshotRedactionCategory,
  ScreenshotRedactionReport,
} from "./types.js";
import { SECRET_NAME_PATTERN, SECRET_VALUE_PATTERN, redactSecretText } from "../security/secret-redactor.js";
import { PIIRedactor, type PIICategory } from "../security/pii-redactor.js";

export interface UserRedactionZone {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly category?: ScreenshotRedactionCategory;
}

export interface ScreenshotRedactionZone extends UserRedactionZone {
  readonly category: ScreenshotRedactionCategory;
}

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface ScaledRedactionZone extends ScreenshotRedactionZone {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenshotRedactionRenderer {
  redact(
    source: Buffer,
    zones: readonly ScreenshotRedactionZone[],
    activeWindow: ActiveWindow,
  ): Promise<{
    readonly bytes: Buffer | null;
    readonly redacted: boolean;
    readonly width: number;
    readonly height: number;
    readonly skippedReason?: string;
  }>;
}

export interface ScreenshotRedactionOptions {
  readonly enabled?: boolean;
  readonly userZones?: readonly UserRedactionZone[];
  readonly renderer?: ScreenshotRedactionRenderer;
}

interface SensitiveTextResult {
  readonly text: string;
  readonly categories: readonly ScreenshotRedactionCategory[];
}

interface ElementRedactionResult {
  readonly elements: readonly ScreenElement[];
  readonly zones: readonly ScreenshotRedactionZone[];
  readonly elementTextRedacted: number;
  readonly categoryCounts: Partial<Record<ScreenshotRedactionCategory, number>>;
  readonly unredactableRegionCount: number;
  readonly sensitiveDetected: boolean;
}

const REDACTED_VALUE = "[REDACTED]";
const IMAGE_REDACTION_MARGIN_PX = 6;

const FIELD_NAME_CATEGORY_PATTERNS: readonly {
  readonly category: ScreenshotRedactionCategory;
  readonly pattern: RegExp;
}[] = Object.freeze([
  { category: "password_field", pattern: /\b(password|passwd|passcode|pin|otp|2fa|mfa|cvv|cvc)\b/i },
  {
    category: "secret_pattern",
    pattern: /\b(api[-_\s]?key|token|secret|private[-_\s]?key|access[-_\s]?key|bearer|credential)\b/i,
  },
  { category: "credit_card", pattern: /\b(card|credit|debit|cc-number|cardholder)\b/i },
  { category: "clipboard", pattern: /\b(clipboard|copied|pasteboard)\b/i },
  { category: "notification", pattern: /\b(notification|banner|toast|alert)\b/i },
]);

const EXTRA_SECRET_VALUE_PATTERNS: readonly {
  readonly category: ScreenshotRedactionCategory;
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = Object.freeze([
  { category: "secret_pattern", pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: REDACTED_VALUE },
  { category: "secret_pattern", pattern: /\bASIA[0-9A-Z]{16}\b/g, replacement: REDACTED_VALUE },
  {
    category: "secret_pattern",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: REDACTED_VALUE,
  },
]);

function createPIIRedactor(): PIIRedactor {
  return new PIIRedactor({
    categories: new Set<PIICategory>([
      "email",
      "phone",
      "ssn",
      "credit_card",
      "auth_url",
      "date_of_birth",
      "passport",
    ]),
    redactionStyle: "placeholder",
  });
}

export async function redactPerceptionForModel(
  perception: Perception,
  options: ScreenshotRedactionOptions = {},
): Promise<Perception> {
  if (options.enabled === false) return perception;

  const elementResult = redactScreenElements(perception.elements, options.userZones);
  const reportBase = buildReportBase(elementResult);
  const screenshot = perception.screenshot;

  if (!screenshot || screenshot.length === 0) {
    return Object.freeze({
      ...perception,
      screenshot,
      elements: elementResult.elements,
      redaction: Object.freeze({
        ...reportBase,
        imageRedacted: false,
        imageOmitted: false,
        skippedReason: screenshot ? "empty screenshot buffer" : "no screenshot captured",
      }),
    });
  }

  const needsImageProtection =
    elementResult.zones.length > 0 || elementResult.unredactableRegionCount > 0;

  if (!needsImageProtection) {
    return Object.freeze({
      ...perception,
      elements: elementResult.elements,
      redaction: Object.freeze({
        ...reportBase,
        imageRedacted: false,
        imageOmitted: false,
      }),
    });
  }

  if (elementResult.unredactableRegionCount > 0 && elementResult.zones.length === 0) {
    return Object.freeze({
      ...perception,
      screenshot: null,
      elements: elementResult.elements,
      redaction: Object.freeze({
        ...reportBase,
        imageRedacted: false,
        imageOmitted: true,
        skippedReason: "sensitive elements had no usable geometry; screenshot omitted before model send",
      }),
    });
  }

  const renderer = options.renderer ?? defaultSharpScreenshotRenderer;
  const metadata = await renderer.redact(screenshot, elementResult.zones, perception.activeWindow).catch((error) => ({
    bytes: null,
    redacted: false,
    width: 0,
    height: 0,
    skippedReason: `screenshot redaction renderer failed: ${error instanceof Error ? error.message : String(error)}`,
  }));

  if (!metadata.redacted || !metadata.bytes) {
    return Object.freeze({
      ...perception,
      screenshot: null,
      elements: elementResult.elements,
      redaction: Object.freeze({
        ...reportBase,
        imageRedacted: false,
        imageOmitted: true,
        skippedReason:
          metadata.skippedReason ??
          "screenshot redaction renderer unavailable; screenshot omitted before model send",
      }),
    });
  }

  return Object.freeze({
    ...perception,
    screenshot: metadata.bytes,
    elements: elementResult.elements,
    redaction: Object.freeze({
      ...reportBase,
      imageRedacted: true,
      imageOmitted: false,
    }),
  });
}

export function sanitizePerceptionForModelSync(perception: Perception): Perception {
  const elementResult = redactScreenElements(perception.elements);
  const alreadySafe =
    perception.redaction?.imageRedacted === true ||
    perception.redaction?.imageOmitted === true ||
    !elementResult.sensitiveDetected;
  const screenshot = alreadySafe ? perception.screenshot : null;
  const omittedByAdapter = !alreadySafe && perception.screenshot !== null;

  return Object.freeze({
    ...perception,
    screenshot,
    elements: elementResult.elements,
    redaction: Object.freeze({
      ...(perception.redaction ?? buildReportBase(elementResult)),
      sensitiveDetected: (perception.redaction?.sensitiveDetected ?? false) || elementResult.sensitiveDetected,
      elementTextRedacted:
        (perception.redaction?.elementTextRedacted ?? 0) + elementResult.elementTextRedacted,
      imageOmitted: (perception.redaction?.imageOmitted ?? false) || omittedByAdapter,
      skippedReason: omittedByAdapter
        ? "adapter received sensitive unredacted perception; screenshot omitted before model send"
        : perception.redaction?.skippedReason,
    }),
  });
}

export function redactScreenElements(
  elements: readonly ScreenElement[],
  userZones: readonly UserRedactionZone[] = [],
): ElementRedactionResult {
  const zones: ScreenshotRedactionZone[] = userZones
    .filter((zone) => isUsableZone(zone))
    .map((zone) => ({
      x: zone.x,
      y: zone.y,
      width: zone.width,
      height: zone.height,
      category: zone.category ?? "user_zone",
    }));
  const categoryCounts: Partial<Record<ScreenshotRedactionCategory, number>> = {};
  let elementTextRedacted = 0;
  let unredactableRegionCount = 0;
  let sensitiveDetected = zones.length > 0;

  for (const zone of zones) increment(categoryCounts, zone.category);

  const redactedElements = elements.map((element) => {
    const fieldCategories = detectSensitiveFieldCategories(element);
    const label = redactComputerUseText(element.label);
    const valueResult = element.value ? redactSensitiveElementValue(element, fieldCategories) : null;
    const labelChanged = label !== element.label;
    const valueChanged = valueResult !== null && valueResult.text !== element.value;
    const allCategories = new Set<ScreenshotRedactionCategory>([
      ...fieldCategories,
      ...detectSensitiveTextCategories(element.label),
      ...(valueResult?.categories ?? []),
    ]);

    if (labelChanged || valueChanged) elementTextRedacted++;
    if (allCategories.size > 0) {
      sensitiveDetected = true;
      for (const category of allCategories) increment(categoryCounts, category);
      if (isUsableZone(element)) {
        zones.push({
          x: element.x,
          y: element.y,
          width: element.width,
          height: element.height,
          category: highestPriorityCategory([...allCategories]),
        });
      } else {
        unredactableRegionCount++;
      }
    }

    return Object.freeze({
      ...element,
      label,
      ...(element.value !== undefined ? { value: valueResult?.text ?? element.value } : {}),
    });
  });

  return Object.freeze({
    elements: Object.freeze(redactedElements),
    zones: Object.freeze(zones),
    elementTextRedacted,
    categoryCounts: Object.freeze(categoryCounts),
    unredactableRegionCount,
    sensitiveDetected,
  });
}

export function redactComputerUseText(text: string): string {
  let redacted = redactSecretText(text);
  for (const pattern of EXTRA_SECRET_VALUE_PATTERNS) {
    redacted = redacted.replace(pattern.pattern, pattern.replacement);
  }
  redacted = createPIIRedactor().redact(redacted).redactedText;
  return redacted;
}

export function scaleRedactionZones(
  zones: readonly ScreenshotRedactionZone[],
  activeWindow: ActiveWindow,
  image: ImageDimensions,
): readonly ScaledRedactionZone[] {
  const logicalWidth = activeWindow.bounds.width > 0 ? activeWindow.bounds.width : image.width;
  const logicalHeight = activeWindow.bounds.height > 0 ? activeWindow.bounds.height : image.height;
  const scaleX = image.width / logicalWidth;
  const scaleY = image.height / logicalHeight;

  return Object.freeze(
    zones
      .map((zone) => {
        const x = Math.floor(Math.max(0, (zone.x - activeWindow.bounds.x) * scaleX - IMAGE_REDACTION_MARGIN_PX));
        const y = Math.floor(Math.max(0, (zone.y - activeWindow.bounds.y) * scaleY - IMAGE_REDACTION_MARGIN_PX));
        const right = Math.ceil(
          Math.min(image.width, (zone.x - activeWindow.bounds.x + zone.width) * scaleX + IMAGE_REDACTION_MARGIN_PX),
        );
        const bottom = Math.ceil(
          Math.min(image.height, (zone.y - activeWindow.bounds.y + zone.height) * scaleY + IMAGE_REDACTION_MARGIN_PX),
        );
        return Object.freeze({
          ...zone,
          x,
          y,
          width: Math.max(1, right - x),
          height: Math.max(1, bottom - y),
        });
      })
      .filter((zone) => zone.width > 0 && zone.height > 0),
  );
}

export function buildRedactionOverlaySvg(
  width: number,
  height: number,
  zones: readonly ScaledRedactionZone[],
): string {
  const rects = zones
    .map((zone) => {
      const x = Math.max(0, Math.floor(zone.x));
      const y = Math.max(0, Math.floor(zone.y));
      const w = Math.max(1, Math.floor(zone.width));
      const h = Math.max(1, Math.floor(zone.height));
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgb(0,0,0)"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rects}</svg>`;
}

const defaultSharpScreenshotRenderer: ScreenshotRedactionRenderer = Object.freeze({
  async redact(source: Buffer, zones: readonly ScreenshotRedactionZone[], activeWindow: ActiveWindow) {
    const sharpModule = await import("sharp" as string).catch(() => null);
    if (!sharpModule) {
      return {
        bytes: null,
        redacted: false,
        width: 0,
        height: 0,
        skippedReason: "sharp is unavailable; sensitive screenshot omitted instead of sent raw",
      };
    }

    const sharp = (sharpModule as { default?: (input: Buffer) => SharpLike }).default ?? (sharpModule as unknown as (input: Buffer) => SharpLike);
    const image = sharp(source);
    const metadata = await image.metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width <= 0 || height <= 0) {
      return {
        bytes: null,
        redacted: false,
        width,
        height,
        skippedReason: "sharp could not read screenshot dimensions; screenshot omitted",
      };
    }

    const scaledZones = scaleRedactionZones(zones, activeWindow, { width, height });
    if (scaledZones.length === 0) {
      return {
        bytes: null,
        redacted: false,
        width,
        height,
        skippedReason: "no redaction zones remained after scaling; screenshot omitted",
      };
    }

    const overlay = Buffer.from(buildRedactionOverlaySvg(width, height, scaledZones), "utf8");
    const out = await image
      .composite([{ input: overlay, top: 0, left: 0 }])
      .png()
      .toBuffer({ resolveWithObject: true });

    return {
      bytes: out.data,
      redacted: true,
      width: out.info.width,
      height: out.info.height,
    };
  },
});

interface SharpLike {
  metadata(): Promise<{ readonly width?: number; readonly height?: number }>;
  composite(layers: ReadonlyArray<{ readonly input: Buffer; readonly top: number; readonly left: number }>): SharpLike;
  png(): SharpLike;
  toBuffer(opts: { readonly resolveWithObject: true }): Promise<{
    readonly data: Buffer;
    readonly info: { readonly width: number; readonly height: number };
  }>;
}

function redactSensitiveElementValue(
  element: ScreenElement,
  fieldCategories: readonly ScreenshotRedactionCategory[],
): SensitiveTextResult {
  const categories = new Set<ScreenshotRedactionCategory>([
    ...fieldCategories,
    ...detectSensitiveTextCategories(element.value ?? ""),
  ]);

  if (element.type === "input" && element.value && fieldCategories.length > 0) {
    return { text: REDACTED_VALUE, categories: [...categories] };
  }

  const text = redactComputerUseText(element.value ?? "");
  if (text !== element.value) {
    for (const category of detectSensitiveTextCategories(element.value ?? "")) {
      categories.add(category);
    }
  }
  return { text, categories: [...categories] };
}

function detectSensitiveFieldCategories(element: ScreenElement): readonly ScreenshotRedactionCategory[] {
  const haystack = `${element.type} ${element.label}`.toLowerCase();
  const categories = new Set<ScreenshotRedactionCategory>();
  for (const entry of FIELD_NAME_CATEGORY_PATTERNS) {
    if (entry.pattern.test(haystack)) categories.add(entry.category);
  }
  if (element.type === "input" && SECRET_NAME_PATTERN.test(element.label)) {
    categories.add("secret_pattern");
  }
  return [...categories];
}

function detectSensitiveTextCategories(text: string): readonly ScreenshotRedactionCategory[] {
  if (text.length === 0) return [];
  const categories = new Set<ScreenshotRedactionCategory>();
  const secretRegex = new RegExp(SECRET_VALUE_PATTERN.source, SECRET_VALUE_PATTERN.flags);
  if (secretRegex.test(text)) categories.add("secret_pattern");
  for (const pattern of EXTRA_SECRET_VALUE_PATTERNS) {
    if (new RegExp(pattern.pattern.source, pattern.pattern.flags).test(text)) {
      categories.add(pattern.category);
    }
  }
  const pii = createPIIRedactor().redact(text);
  if (pii.totalRedacted > 0) {
    for (const finding of pii.findings) {
      categories.add(finding.category === "credit_card" ? "credit_card" : "pii");
    }
  }
  return [...categories];
}

function highestPriorityCategory(
  categories: readonly ScreenshotRedactionCategory[],
): ScreenshotRedactionCategory {
  const priority: readonly ScreenshotRedactionCategory[] = [
    "password_field",
    "secret_pattern",
    "credit_card",
    "pii",
    "clipboard",
    "notification",
    "user_zone",
  ];
  return priority.find((category) => categories.includes(category)) ?? "user_zone";
}

function buildReportBase(result: ElementRedactionResult): ScreenshotRedactionReport {
  return Object.freeze({
    sensitiveDetected: result.sensitiveDetected,
    imageRedacted: false,
    imageOmitted: false,
    elementTextRedacted: result.elementTextRedacted,
    regionCount: result.zones.length,
    unredactableRegionCount: result.unredactableRegionCount,
    categoryCounts: result.categoryCounts,
  });
}

function isUsableZone(zone: UserRedactionZone): boolean {
  return Number.isFinite(zone.x) && Number.isFinite(zone.y) && zone.width > 0 && zone.height > 0;
}

function increment(
  counts: Partial<Record<ScreenshotRedactionCategory, number>>,
  category: ScreenshotRedactionCategory,
): void {
  counts[category] = (counts[category] ?? 0) + 1;
}
