export function assertBase64EncodedWithinLimit(
  encoded: string,
  maxBytes: number,
  label = "base64 payload",
): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("maxBytes must be a non-negative safe integer");
  }
  const maxEncodedLength = Math.ceil(maxBytes / 3) * 4;
  if (encoded.length > maxEncodedLength) {
    throw new Error(`${label} exceeds ${maxBytes} byte limit`);
  }
}

export function decodeBase64WithLimit(
  encoded: string,
  maxBytes: number,
  label = "base64 payload",
): Buffer {
  assertBase64EncodedWithinLimit(encoded, maxBytes, label);
  const payload = Buffer.from(encoded, "base64");
  if (payload.length > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} byte limit`);
  }
  return payload;
}
