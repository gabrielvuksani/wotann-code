import { describe, expect, it } from "vitest";
import { decodeBase64WithLimit } from "../../src/utils/bounded-base64.js";

describe("decodeBase64WithLimit", () => {
  it("decodes payloads at the byte limit", () => {
    expect(decodeBase64WithLimit(Buffer.from("abc").toString("base64"), 3)).toEqual(
      Buffer.from("abc"),
    );
  });

  it("rejects encoded payloads that cannot fit before allocating decoded bytes", () => {
    expect(() => decodeBase64WithLimit(Buffer.from("abcd").toString("base64"), 3)).toThrow(
      "base64 payload exceeds 3 byte limit",
    );
  });

  it("rejects oversized whitespace-padded input before decoding", () => {
    expect(() => decodeBase64WithLimit("YQ==    ", 1, "photo")).toThrow(
      "photo exceeds 1 byte limit",
    );
  });
});
