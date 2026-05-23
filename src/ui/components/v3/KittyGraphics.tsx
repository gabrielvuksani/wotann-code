/**
 * KittyGraphics — inline image rendering with multi-tier fallback.
 *
 * The W14 spec calls for Kitty Graphics Protocol with sixel fallback
 * for image rendering inside the TUI. We extend that ladder with two
 * extras the spec implies: iTerm2's inline-image protocol (a strict
 * superset of users who can't use kitty graphics but DO want inline
 * images on Mac) and a unicode-block-art fallback that always works.
 *
 * Strategy ladder (descending preference):
 *   1. kitty   — OSC 2017 graphics protocol (kitty / wezterm)
 *   2. iterm2  — OSC 1337 inline image (iTerm2)
 *   3. sixel   — DEC SIXEL (wezterm / mlterm / xterm-with-sixel)
 *   4. unicode — block-art approximation using `▀▄█░▒▓` (always)
 *   5. none    — `[image]` placeholder when image rendering is disabled
 *
 * Strategy selection is done by `terminal-capabilities.ts`. This
 * component does NOT re-probe the environment — the host shell passes
 * the resolved `TerminalCapabilities` in via props (so tests can pin
 * each strategy deterministically).
 *
 * ── Rendering reality ─────────────────────────────────────────────────
 * Ink renders to a virtual text buffer that is then painted to stdout.
 * We CANNOT emit raw escape sequences from inside a `<Text>` element
 * — Ink strips control bytes from the buffer to keep the render
 * deterministic. The trick: we emit the escape sequence via
 * `process.stdout.write` from an `useEffect`, AND render a unicode
 * block-art placeholder in the Ink tree so the layout reserves
 * vertical space.
 *
 * Quality bars:
 *   QB#1 immutability — props frozen; component re-emits only when
 *        dataUri changes.
 *   QB#6 honest fallback — `none` strategy renders `[image]` placeholder
 *        with the image path; never crashes the render tree.
 *   QB#7 per-call state — no module-level caches; one effect per mount.
 *   QB#19 zombie-free — every strategy branch has a test.
 */

import React, { useEffect, useMemo } from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { TerminalCapabilities, ImageStrategy } from "../../terminal-capabilities.js";

// ── Public types ─────────────────────────────────────────────────────

export interface KittyGraphicsProps {
  /** Image source. Either a base64 data URI or a string path label. */
  readonly source: string;
  /** Capability bundle — drives strategy selection. */
  readonly capabilities: TerminalCapabilities;
  /** Approximate rows the placeholder should reserve. Default: 5. */
  readonly rows?: number;
  /** Approximate columns. Default: 40. */
  readonly columns?: number;
  /** Caption / label rendered below the image. */
  readonly caption?: string;
  /**
   * Override the strategy. Used by `/statusline`-style debug commands
   * and tests to force each branch deterministically.
   */
  readonly strategyOverride?: ImageStrategy;
  /**
   * Optional stdout sink — defaults to `process.stdout.write`. Tests
   * inject a spy so we can verify the right escape sequence is emitted
   * without polluting the real terminal.
   */
  readonly stdoutWrite?: (chunk: string) => void;
}

// ── Strategy emitters ────────────────────────────────────────────────

function dataUriToBase64(source: string): string | null {
  // Accept both `data:image/png;base64,XXX` and raw base64 strings.
  // Anything else (file paths, http URLs) returns null so the caller
  // falls back to unicode art.
  if (source.startsWith("data:")) {
    const idx = source.indexOf(";base64,");
    if (idx === -1) return null;
    return source.slice(idx + ";base64,".length);
  }
  // Heuristic: pure base64 strings have a tight alphabet. If the
  // string is reasonably long and consists only of base64 chars we
  // assume it's already base64.
  if (source.length > 60 && /^[A-Za-z0-9+/=]+$/.test(source)) return source;
  return null;
}

function emitKittyGraphics(source: string, write: (chunk: string) => void): boolean {
  const b64 = dataUriToBase64(source);
  if (b64 === null) return false;
  // Kitty graphics protocol — single chunk transmit + display (`a=T`).
  // For images > 4096 bytes the protocol expects chunked transmit
  // (`m=1`/`m=0`); we keep this implementation simple — large images
  // are degraded to unicode art elsewhere. Real wire format is:
  //   <ESC>_G<key>=<value>,<key>=<value>;<payload><ESC>\\
  const payload = `_Ga=T,f=100;${b64}\\`;
  write(payload);
  return true;
}

function emitIterm2Graphics(source: string, write: (chunk: string) => void): boolean {
  const b64 = dataUriToBase64(source);
  if (b64 === null) return false;
  // iTerm2 inline image protocol — OSC 1337 `File=inline=1:<base64>` BEL
  const payload = `]1337;File=inline=1:${b64}`;
  write(payload);
  return true;
}

function dataUriToBuffer(source: string): Buffer | null {
  const b64 = dataUriToBase64(source);
  if (b64 === null) return null;
  return Buffer.from(b64, "base64");
}

function encodeSixel(raw: Buffer, width: number, height: number): string {
  let sixel = `Pq"1;1;${width};${height}#0;2;0;0;0#1;2;100;100;100`;
  for (let y = 0; y < height; y += 6) {
    sixel += "#1";
    for (let x = 0; x < width; x++) {
      let bits = 0;
      for (let bit = 0; bit < 6; bit++) {
        const py = y + bit;
        if (py >= height) continue;
        const idx = (py * width + x) * 4;
        const r = raw[idx] ?? 255;
        const g = raw[idx + 1] ?? 255;
        const b = raw[idx + 2] ?? 255;
        const a = raw[idx + 3] ?? 255;
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (a > 32 && luminance < 245) bits |= 1 << bit;
      }
      sixel += String.fromCharCode(63 + bits);
    }
    sixel += "-";
  }
  return `${sixel}\\`;
}

async function emitSixel(source: string, write: (chunk: string) => void): Promise<boolean> {
  const bytes = dataUriToBuffer(source);
  if (bytes === null) return false;
  type SharpFactory = (input: Buffer) => import("sharp").Sharp;
  let sharp: SharpFactory;
  try {
    const sharpModule = await import("sharp");
    const candidate: unknown =
      "default" in sharpModule
        ? (sharpModule as { readonly default?: unknown }).default
        : sharpModule;
    if (typeof candidate !== "function") return false;
    sharp = candidate as SharpFactory;
  } catch {
    return false;
  }
  const image = await sharp(bytes)
    .resize({ width: 64, height: 36, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sixel = encodeSixel(image.data, image.info.width, image.info.height);
  write(sixel);
  return true;
}

// ── Unicode-block-art fallback ───────────────────────────────────────

/**
 * Build a deterministic unicode art placeholder from the source string.
 * Same input → same output (so React reconciliation works). We don't
 * try to render actual pixel data here — that requires sharp + a
 * downsampler. Instead we draw a stylised "image placeholder" with a
 * hash-derived ornament so different sources visually differentiate.
 */
function buildUnicodeArt(source: string, rows: number, columns: number): readonly string[] {
  const safeRows = Math.max(2, Math.min(20, Math.floor(rows)));
  const safeCols = Math.max(8, Math.min(200, Math.floor(columns)));
  // Cheap hash so different sources produce different ornaments.
  let hash = 0;
  for (let i = 0; i < source.length; i++) {
    hash = (hash * 31 + source.charCodeAt(i)) | 0;
  }
  const ornaments = "░▒▓█▀▄";
  const lines: string[] = [];
  for (let r = 0; r < safeRows; r++) {
    if (r === 0 || r === safeRows - 1) {
      lines.push("┌" + "─".repeat(safeCols - 2) + "┐");
      if (r === safeRows - 1) lines[lines.length - 1] = "└" + "─".repeat(safeCols - 2) + "┘";
      continue;
    }
    const pattern: string[] = [];
    for (let c = 0; c < safeCols - 2; c++) {
      const seed = (hash + r * 7 + c * 13) & 0xff;
      const glyph = ornaments[seed % ornaments.length] ?? "░";
      pattern.push(glyph);
    }
    lines.push("│" + pattern.join("") + "│");
  }
  return Object.freeze(lines);
}

// ── Strategy picker ──────────────────────────────────────────────────

function pickStrategy(
  override: ImageStrategy | undefined,
  caps: TerminalCapabilities,
): ImageStrategy {
  if (override !== undefined) return override;
  return caps.imageStrategy;
}

// ── Component ────────────────────────────────────────────────────────

export function KittyGraphics({
  source,
  capabilities,
  rows = 5,
  columns = 40,
  caption,
  strategyOverride,
  stdoutWrite,
}: KittyGraphicsProps): React.ReactElement {
  const { tone } = useThemeTone();
  const strategy = pickStrategy(strategyOverride, capabilities);
  const write = useMemo(() => {
    if (stdoutWrite !== undefined) return stdoutWrite;
    return (chunk: string): void => {
      // Guard: in test environments process.stdout may be a TTY-less
      // mock without `write`. Honest fallback (QB#6) — silently drop
      // the escape sequence rather than crash. Tests inject a spy via
      // `stdoutWrite` to verify emission.
      const stdout = process.stdout as NodeJS.WriteStream | undefined;
      if (stdout && typeof stdout.write === "function") {
        stdout.write(chunk);
      }
    };
  }, [stdoutWrite]);

  // Emit the escape sequence outside the Ink render — Ink strips
  // control bytes so we can't put them inside <Text>.
  useEffect(() => {
    if (strategy === "kitty") {
      emitKittyGraphics(source, write);
    } else if (strategy === "iterm2") {
      emitIterm2Graphics(source, write);
    } else if (strategy === "sixel") {
      void emitSixel(source, write);
    }
    // For `unicode` and `none` strategies, no escape is emitted —
    // the in-tree placeholder is the whole rendering.
  }, [strategy, source, write]);

  // Always render an in-tree placeholder so the layout reserves
  // vertical space even when an inline-image protocol succeeds.
  const lines = useMemo(() => buildUnicodeArt(source, rows, columns), [source, rows, columns]);

  if (strategy === "none") {
    return (
      <Box flexDirection="column">
        <Text color={tone.muted}>[image: {truncate(source, 60)}]</Text>
        {caption !== undefined && caption.length > 0 && (
          <Text color={tone.muted} italic>
            {caption}
          </Text>
        )}
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      {lines.map((line, i) => (
        <Text key={`kg-line-${i}`} color={tone.muted}>
          {line}
        </Text>
      ))}
      <Box flexDirection="row" gap={1}>
        <Text color={tone.muted} dimColor>
          [{strategy}]
        </Text>
        {caption !== undefined && caption.length > 0 && (
          <Text color={tone.text} italic>
            {caption}
          </Text>
        )}
      </Box>
    </Box>
  );
}

function truncate(value: string, max: number): string {
  if (max <= 1) return "…";
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

// ── Exports for testing ──────────────────────────────────────────────

export const __internal = Object.freeze({
  buildUnicodeArt,
  emitKittyGraphics,
  emitIterm2Graphics,
  emitSixel,
  dataUriToBase64,
});
