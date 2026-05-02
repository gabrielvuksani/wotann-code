import { describe, it, expect } from "vitest";
import {
  createBlock,
  startBlock,
  attachOutput,
  finalizeBlock,
  serializeBlock,
  blocksByStatus,
} from "../../../src/orchestration/agent-flows/command-blocks.js";

const T0 = "2026-04-30T12:00:00.000Z";

describe("command-blocks", () => {
  it("createBlock starts in pending with empty output", () => {
    const b = createBlock("blk1", "ls", T0);
    expect(b.status).toBe("pending");
    expect(b.output).toBe("");
    expect(b.command).toBe("ls");
    expect(b.timestamp).toBe(T0);
  });

  it("rejects empty id", () => {
    expect(() => createBlock("", "ls", T0)).toThrow(/id required/);
  });

  it("startBlock transitions pending -> running", () => {
    const b = startBlock(createBlock("b", "ls", T0));
    expect(b.status).toBe("running");
  });

  it("attachOutput accumulates while running, throws otherwise", () => {
    const running = startBlock(createBlock("b", "ls", T0));
    const r1 = attachOutput(running, "foo\n");
    const r2 = attachOutput(r1, "bar\n");
    expect(r2.output).toBe("foo\nbar\n");

    const fin = finalizeBlock(r2, "succeeded", 0);
    expect(() => attachOutput(fin, "x")).toThrow(/cannot append/);
  });

  it("finalizeBlock records exit code and rejects double finalize", () => {
    const running = startBlock(createBlock("b", "ls", T0));
    const fin = finalizeBlock(running, "succeeded", 0);
    expect(fin.status).toBe("succeeded");
    expect(fin.exitCode).toBe(0);
    expect(() => finalizeBlock(fin, "succeeded", 0)).toThrow(/already finalized/);
  });

  it("serializeBlock has stable key order", () => {
    const b = finalizeBlock(
      attachOutput(startBlock(createBlock("b1", "echo hi", T0)), "hi\n"),
      "succeeded",
      0,
    );
    const json = serializeBlock(b);
    expect(json).toContain('"id":"b1"');
    expect(json.indexOf('"id"')).toBeLessThan(json.indexOf('"timestamp"'));
    expect(json.indexOf('"timestamp"')).toBeLessThan(json.indexOf('"command"'));
  });

  it("blocksByStatus filters", () => {
    const a = startBlock(createBlock("a", "x", T0));
    const b = createBlock("b", "y", T0);
    const c = finalizeBlock(startBlock(createBlock("c", "z", T0)), "failed", 1);
    const all = [a, b, c];
    expect(blocksByStatus(all, "pending").map((x) => x.id)).toEqual(["b"]);
    expect(blocksByStatus(all, "failed").map((x) => x.id)).toEqual(["c"]);
    expect(blocksByStatus(all, "running").map((x) => x.id)).toEqual(["a"]);
  });
});
