import { describe, expect, it } from "vitest";
import { ApplyPatchStreamParser, parsePatchStream } from "../../src/intelligence/apply-patch-stream.js";

const PATCH = [
  "*** Begin Patch\n",
  "*** Add File: hello.txt\n",
  "+hello\n",
  "*** End Patch",
].join("");

describe("ApplyPatchStreamParser", () => {
  it("parses once the end marker arrives across chunks", () => {
    const parser = new ApplyPatchStreamParser();

    expect(parser.push("*** Begin Patch\n*** Add File: hello.txt\n").kind).toBe("pending");
    const event = parser.push("+hello\n*** End Patch");

    expect(event.kind).toBe("parsed");
    if (event.kind !== "parsed") return;
    expect(event.result.ok).toBe(true);
    if (!event.result.ok) return;
    expect(event.result.patch.operations[0]).toEqual({
      kind: "add",
      path: "hello.txt",
      lines: ["hello"],
    });
  });

  it("rejects pushes after completion", () => {
    const parser = new ApplyPatchStreamParser();
    expect(parser.push(PATCH).kind).toBe("parsed");
    const event = parser.push("\nextra");
    expect(event.kind).toBe("error");
    expect(event.kind === "error" ? event.error : "").toContain("already completed");
  });

  it("fails closed when the stream exceeds maxBytes", () => {
    const event = parsePatchStream(["*** Begin Patch\n", "abcdef"], { maxBytes: 10 });
    expect(event.kind).toBe("error");
    expect(event.kind === "error" ? event.error : "").toContain("maxBytes=10");
  });
});
