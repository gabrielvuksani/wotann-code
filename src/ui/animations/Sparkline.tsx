/**
 * Sparkline — tiny terminal trend chart.
 *
 * Used by the V3 status chrome to make context growth visible without a
 * heavyweight graph. It is pure and width-bounded, so it works identically
 * in macOS Terminal, Linux terminals, Windows Terminal, and CI snapshots.
 */

import React from "react";
import { Text } from "ink";

import type { Tone } from "../theme/tokens.js";

const BLOCKS = "▁▂▃▄▅▆▇█";
const ASCII_BLOCKS = "._-~=+#";

export interface SparklineProps {
  readonly values: readonly number[];
  readonly width?: number;
  readonly tone?: Tone;
  readonly ascii?: boolean;
}

export function renderSparkline(
  values: readonly number[],
  width = 12,
  ascii = false,
): string {
  if (values.length === 0 || width <= 0) return "";
  const glyphs = ascii ? ASCII_BLOCKS : BLOCKS;
  const sample = values.slice(Math.max(0, values.length - width));
  const min = Math.min(...sample);
  const max = Math.max(...sample);
  const span = max - min;
  return sample
    .map((value) => {
      const pct = span === 0 ? 0 : (value - min) / span;
      const idx = Math.max(0, Math.min(glyphs.length - 1, Math.round(pct * (glyphs.length - 1))));
      return glyphs[idx] ?? glyphs[0] ?? "";
    })
    .join("");
}

export function Sparkline({
  values,
  width = 12,
  tone,
  ascii = false,
}: SparklineProps): React.ReactElement | null {
  const rendered = renderSparkline(values, width, ascii);
  if (rendered.length === 0) return null;
  return <Text color={tone?.muted ?? "gray"}>{rendered}</Text>;
}
