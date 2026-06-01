import { describe, expect, it } from "vitest";
import {
  MAX_RELAY_CHANNEL_ID_CHARS,
  MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS,
  MAX_RELAY_ENVELOPE_JSON_CHARS,
  RELAY_ENVELOPE_PROTOCOL_VERSION,
  parseRelayEnvelope,
  serializeRelayEnvelope,
} from "../../src/session/relay-envelope.js";

function validEnvelope() {
  return {
    protocolVersion: RELAY_ENVELOPE_PROTOCOL_VERSION,
    channelId: "channel-123",
    direction: "desktop-to-companion" as const,
    sequence: 1,
    keyEpoch: 0,
    ciphertext: Buffer.from("opaque bytes only").toString("base64url"),
  };
}

describe("opaque relay envelopes", () => {
  it("strictly round-trips a valid frozen envelope", () => {
    const parsed = parseRelayEnvelope(serializeRelayEnvelope(validEnvelope()));

    expect(parsed).toEqual(validEnvelope());
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it("rejects unknown outer-envelope fields", () => {
    expect(() =>
      parseRelayEnvelope({
        ...validEnvelope(),
        payloadType: "approval",
      }),
    ).toThrow(/unrecognized|unknown/i);
  });

  it("rejects blank and oversized channel ids", () => {
    for (const channelId of ["", "   ", "x".repeat(MAX_RELAY_CHANNEL_ID_CHARS + 1)]) {
      expect(() => parseRelayEnvelope({ ...validEnvelope(), channelId })).toThrow(
        /channelId/i,
      );
    }
  });

  it("rejects negative, fractional, zero, and unsafe sequence numbers", () => {
    for (const sequence of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseRelayEnvelope({ ...validEnvelope(), sequence })).toThrow(
        /sequence/i,
      );
    }
  });

  it("rejects invalid key epochs and directions", () => {
    expect(() => parseRelayEnvelope({ ...validEnvelope(), keyEpoch: -1 })).toThrow(
      /keyEpoch/i,
    );
    expect(() =>
      parseRelayEnvelope({ ...validEnvelope(), direction: "relay-to-relay" }),
    ).toThrow(/direction/i);
  });

  it("rejects invalid and oversized base64url ciphertext before decode", () => {
    for (const ciphertext of [
      "",
      "abc=",
      "not base64url",
      "a",
      "a".repeat(MAX_RELAY_CIPHERTEXT_BASE64URL_CHARS + 1),
    ]) {
      expect(() => parseRelayEnvelope({ ...validEnvelope(), ciphertext })).toThrow(
        /ciphertext/i,
      );
    }
  });

  it("rejects oversized serialized JSON before parsing", () => {
    expect(() => parseRelayEnvelope("x".repeat(MAX_RELAY_ENVELOPE_JSON_CHARS + 1))).toThrow(
      /envelope JSON/i,
    );
  });

  it("serializes metadata plus opaque bytes without an inner payload discriminator", () => {
    const innerMarker = "PRIVATE-INNER-APPROVAL-PAYLOAD";
    const serialized = serializeRelayEnvelope({
      ...validEnvelope(),
      ciphertext: Buffer.from(innerMarker).toString("base64url"),
    });

    expect(serialized).not.toContain(innerMarker);
    expect(serialized).not.toContain("payloadType");
    expect(serialized).not.toContain("approval");
    expect(Object.keys(JSON.parse(serialized))).toEqual([
      "protocolVersion",
      "channelId",
      "direction",
      "sequence",
      "keyEpoch",
      "ciphertext",
    ]);
  });
});
