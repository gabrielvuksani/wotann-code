import { z } from "zod";

export const RELAY_ENVELOPE_PROTOCOL_VERSION = 1 as const;
export const MAX_RELAY_CHANNEL_ID_CHARS = 128;
export const MAX_RELAY_CIPHERTEXT_BYTES = 1024 * 1024;
export const MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS = Math.ceil(
  (MAX_RELAY_CIPHERTEXT_BYTES * 4) / 3,
);
export const MAX_RELAY_ENVELOPE_JSON_CHARS = MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS + 1024;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface RelayEnvelope {
  readonly protocolVersion: typeof RELAY_ENVELOPE_PROTOCOL_VERSION;
  readonly channelId: string;
  readonly direction: "desktop-to-companion" | "companion-to-desktop";
  readonly sequence: number;
  readonly keyEpoch: number;
  readonly ciphertext: string;
}

function base64UrlDecodedByteLength(value: string): number | null {
  const remainder = value.length % 4;
  if (remainder === 1) return null;
  return Math.floor(value.length / 4) * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0);
}

const RELAY_CIPHERTEXT_SCHEMA = z
  .string()
  .min(1, "ciphertext must not be blank")
  .max(
    MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS,
    `ciphertext exceeds ${MAX_RELAY_CIPHERTEXT_BYTES} decoded bytes`,
  )
  .regex(BASE64URL_PATTERN, "ciphertext must be unpadded base64url")
  .superRefine((value, ctx) => {
    const decodedByteLength = base64UrlDecodedByteLength(value);
    if (decodedByteLength === null || decodedByteLength > MAX_RELAY_CIPHERTEXT_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `ciphertext exceeds ${MAX_RELAY_CIPHERTEXT_BYTES} decoded bytes or is malformed`,
      });
    }
  });

const RELAY_ENVELOPE_SCHEMA = z
  .object({
    protocolVersion: z.literal(RELAY_ENVELOPE_PROTOCOL_VERSION),
    channelId: z
      .string()
      .min(1, "channelId must not be blank")
      .max(MAX_RELAY_CHANNEL_ID_CHARS, `channelId exceeds ${MAX_RELAY_CHANNEL_ID_CHARS} chars`)
      .refine((value) => value.trim() === value && value.length > 0, {
        message: "channelId must not be blank or padded with whitespace",
      }),
    direction: z.enum(["desktop-to-companion", "companion-to-desktop"]),
    sequence: z
      .number()
      .int("sequence must be an integer")
      .positive("sequence must be positive")
      .max(Number.MAX_SAFE_INTEGER, "sequence must be a safe integer"),
    keyEpoch: z
      .number()
      .int("keyEpoch must be an integer")
      .nonnegative("keyEpoch must be non-negative")
      .max(Number.MAX_SAFE_INTEGER, "keyEpoch must be a safe integer"),
    ciphertext: RELAY_CIPHERTEXT_SCHEMA,
  })
  .strict();

export function parseRelayEnvelope(input: unknown): RelayEnvelope {
  if (typeof input === "string" && input.length > MAX_RELAY_ENVELOPE_JSON_CHARS) {
    throw new Error(`relay envelope JSON exceeds ${MAX_RELAY_ENVELOPE_JSON_CHARS} chars`);
  }
  const value = typeof input === "string" ? JSON.parse(input) : input;
  return Object.freeze(RELAY_ENVELOPE_SCHEMA.parse(value));
}

export function serializeRelayEnvelope(envelope: RelayEnvelope): string {
  const parsed = parseRelayEnvelope(envelope);
  return JSON.stringify({
    protocolVersion: parsed.protocolVersion,
    channelId: parsed.channelId,
    direction: parsed.direction,
    sequence: parsed.sequence,
    keyEpoch: parsed.keyEpoch,
    ciphertext: parsed.ciphertext,
  });
}
