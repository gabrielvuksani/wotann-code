/**
 * markitdown-zip-util — minimal central-directory ZIP reader.
 *
 * Shared internal helper for the markitdown-* converters that handle
 * ZIP-based formats (DOCX, XLSX, PPTX, EPub, raw ZIP). Pure Node:
 * `node:zlib` for deflate; no external deps.
 *
 * The PPTX-processor (src/tools/pptx-processor.ts) ships an equivalent
 * reader for its own use; we keep a separate copy here so the extractor
 * surface stays self-contained and the pptx-processor remains free to
 * specialize. Two short, focused readers are easier to maintain than a
 * shared abstraction that has to satisfy every caller.
 *
 * Quality bars:
 *   - QB#1 immutable: every returned entry is `readonly`.
 *   - QB#6 honest: any malformed shape throws a typed Error with the
 *     offending offset; callers wrap into `{ok:false}`.
 */

import { inflateRawSync } from "node:zlib";

/** A single entry from a ZIP central directory. */
export interface ZipEntry {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly compressionMethod: number; // 0=stored, 8=deflate
  readonly localHeaderOffset: number;
}

/** Find the End of Central Directory Record (EOCD) signature. */
function findEOCD(buf: Buffer): number {
  // EOCD signature: 0x06054b50 (PK\x05\x06). Comment may extend up to 65535 bytes.
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

/**
 * Parse the central directory of a ZIP buffer and return every entry.
 *
 * Throws a typed Error if the file is malformed. Callers should wrap
 * this in their own try/catch so failure surfaces through their
 * discriminated-union result.
 */
export function readZipCentralDirectory(buf: Buffer): readonly ZipEntry[] {
  const eocdOff = findEOCD(buf);
  if (eocdOff < 0) {
    throw new Error("invalid zip: no End of Central Directory Record found");
  }
  const cdEntries = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  if (cdOffset + cdSize > buf.length) {
    throw new Error("invalid zip: central directory extends past EOF");
  }
  const out: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`invalid zip: malformed central directory at entry ${i}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const uncompressed = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf-8", p + 46, p + 46 + nameLen);
    out.push({
      name,
      compressedSize: compressed,
      uncompressedSize: uncompressed,
      compressionMethod: method,
      localHeaderOffset: localOff,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * Inflate (or pass through) the bytes for a single ZIP entry.
 *
 * Reads the Local File Header at `entry.localHeaderOffset`, skips past
 * its variable-length name+extra blocks, then decompresses the payload
 * via `inflateRawSync` (deflate) or returns the slice as-is (stored).
 */
export function readZipEntryBytes(buf: Buffer, entry: ZipEntry): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`invalid zip: malformed local header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataOff = off + 30 + nameLen + extraLen;
  if (dataOff + entry.compressedSize > buf.length) {
    throw new Error(`invalid zip: entry ${entry.name} data extends past EOF`);
  }
  const compressed = buf.subarray(dataOff, dataOff + entry.compressedSize);
  if (entry.compressionMethod === 0) return compressed;
  if (entry.compressionMethod === 8) {
    try {
      return inflateRawSync(compressed);
    } catch (e) {
      throw new Error(
        `invalid zip: failed to inflate ${entry.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  throw new Error(
    `invalid zip: unsupported compression method ${entry.compressionMethod} for ${entry.name}`,
  );
}

/** Decode the five canonical XML entities + numeric character refs. */
export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}
