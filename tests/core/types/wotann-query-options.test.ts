/**
 * Type-level contract tests for `WotannQueryOptions`.
 *
 * These tests are not runtime checks of provider behaviour — they exist
 * so that any future edit that accidentally removes the `images?:` field
 * (or changes its element type) fails at compile-time. Vitest will still
 * count them as passing tests once the TypeScript surface holds.
 *
 * Wave Round-64: the iOS daemon `chat.send` RPC already accepted image
 * attachments, but the public `WotannQueryOptions` had no field, so the
 * CLI / TUI / programmatic surface could not attach images. This test
 * pins the contract so it can't silently regress.
 */
import { describe, it, expect, expectTypeOf } from "vitest";
import type { WotannQueryOptions } from "../../../src/core/types.js";
import type { VisionInput } from "../../../src/vision/types.js";

describe("WotannQueryOptions — Round 64 image-attach contract", () => {
  it("accepts a readonly array of base64 strings in `images`", () => {
    // Compile-time: assigning a `readonly string[]` to `.images` must
    // typecheck. The any-cast-free assignment is the actual assertion.
    const opts: WotannQueryOptions = {
      prompt: "describe this",
      images: ["iVBORw0KGgo=", "data:image/png;base64,iVBORw0KGgo="] as const,
    };
    expect(opts.images).toBeDefined();
    expect(opts.images?.length).toBe(2);
  });

  it("makes `images` optional and immutable (readonly)", () => {
    // Compile-time check: WotannQueryOptions['images'] must be
    // `readonly string[] | undefined`, never `string[]` (mutable).
    expectTypeOf<WotannQueryOptions["images"]>().toEqualTypeOf<
      readonly string[] | undefined
    >();

    // Runtime: omitting `images` is legal.
    const opts: WotannQueryOptions = { prompt: "hello" };
    expect(opts.images).toBeUndefined();
  });

  it("keeps the legacy `media: VisionInput[]` field alongside `images`", () => {
    // Both surfaces must coexist: `media` is the canonical VisionInput
    // contract; `images` is the CLI-friendly base64 sugar. The runtime
    // converts the latter into the former.
    expectTypeOf<WotannQueryOptions["media"]>().toEqualTypeOf<
      readonly VisionInput[] | undefined
    >();
    expectTypeOf<WotannQueryOptions["images"]>().toEqualTypeOf<
      readonly string[] | undefined
    >();
  });

  it("rejects non-string entries at compile-time (smoke check)", () => {
    // This block is intentionally typed loosely — its purpose is to
    // document the contract. Real callers that try to pass a `number[]`
    // or `Buffer[]` get a TS error in their own file, which is what we
    // want — the runtime should never see a non-string here.
    const opts: WotannQueryOptions = {
      prompt: "p",
      // @ts-expect-error — numbers are not valid base64 payloads
      images: [123, 456],
    };
    // Runtime existence check — even though TS rejected, the field
    // still lands in the object literal at runtime.
    expect(opts.images).toBeDefined();
  });
});
