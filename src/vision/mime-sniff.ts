/**
 * Magic-bytes MIME sniffer for vision inputs.
 *
 * Wraps the `magic-bytes.js` dep (already in package.json — used elsewhere
 * for upload validation). Returns the SNIFFED MIME or null when bytes
 * don't match a known signature.
 *
 * Security contract: NEVER trust the caller's claimed MIME without first
 * running this sniffer. Spoofing `evil.exe` as `image/png` is the canonical
 * attack — content-type sniff defeats it cold (the file's first bytes
 * don't match PNG's magic).
 */

import { filetypemime } from "magic-bytes.js";
import type { VisionMime } from "./types.js";
import { V1_IMAGE_MIMES } from "./types.js";

/**
 * Sniff the bytes and return the first MIME that matches a known
 * signature, restricted to v1's image allow-list. Returns null when
 * nothing matches — caller must surface that as an error to the user
 * (silent ingest of unknown bytes is unacceptable).
 *
 * Implementation note: `filetypemime` returns ALL plausible MIMEs (e.g.
 * a PNG might also match a generic image type); we walk the result and
 * pick the first one in `V1_IMAGE_MIMES`. Order of the allow-list is
 * narrow → wide so the strictest match wins.
 */
export function sniffMime(bytes: Buffer): VisionMime | null {
  // magic-bytes.js takes a Uint8Array; Buffer extends it so this is safe.
  const candidates = filetypemime(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  for (const candidate of candidates) {
    if ((V1_IMAGE_MIMES as readonly string[]).includes(candidate)) {
      return candidate as VisionMime;
    }
  }
  return null;
}

/**
 * Verify that the caller's CLAIMED mime agrees with what the bytes
 * actually are. Returns:
 *   - the sniffed mime when claim and sniff agree (exact match)
 *   - null when they disagree (caller should surface a vision_mime_rejected
 *     error and refuse the input)
 *
 * The "agreement" rule is strict: claim must equal sniff. This rejects
 * (a) bogus claims, (b) JPEG-claimed-as-PNG (still wrong even if the bytes
 * are valid imagery), and (c) all corruption modes.
 */
export function verifyMime(bytes: Buffer, claimedMime: string): VisionMime | null {
  const sniffed = sniffMime(bytes);
  if (sniffed === null) return null;
  if (sniffed !== claimedMime) return null;
  return sniffed;
}
