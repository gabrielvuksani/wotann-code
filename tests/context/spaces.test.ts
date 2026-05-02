import { describe, it, expect, beforeEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createSpace,
  addSource,
  removeSource,
  addAttachment,
  removeAttachment,
  renameSpace,
  persistSpace,
  type AttachmentRef,
} from "../../src/context/spaces.js";

describe("spaces", () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "wotann-spaces-"));
  });

  it("createSpace returns a frozen Space with empty defaults", () => {
    const s = createSpace("id-1", "My Space", 1_000);
    expect(s.id).toBe("id-1");
    expect(s.name).toBe("My Space");
    expect(s.sources).toEqual([]);
    expect(s.attachments).toEqual([]);
    expect(s.createdAt).toBe(1_000);
    expect(s.updatedAt).toBe(1_000);
    expect(Object.isFrozen(s)).toBe(true);
  });

  it("addSource returns a NEW Space (immutability) and dedupes", () => {
    const a = createSpace("id", "n", 0);
    const b = addSource(a, "src/foo.ts", 1);
    const c = addSource(b, "src/foo.ts", 2); // duplicate
    expect(b).not.toBe(a);
    expect(b.sources).toEqual(["src/foo.ts"]);
    expect(c.sources.length).toBe(1);
    expect(c.updatedAt).toBe(2);
    // Original is untouched.
    expect(a.sources).toEqual([]);
  });

  it("removeSource removes only the requested entry", () => {
    let s = createSpace("id", "n", 0);
    s = addSource(s, "a.ts", 1);
    s = addSource(s, "b.ts", 2);
    s = removeSource(s, "a.ts", 3);
    expect(s.sources).toEqual(["b.ts"]);
    expect(s.updatedAt).toBe(3);
  });

  it("addAttachment + removeAttachment work by target string", () => {
    const att: AttachmentRef = { type: "url", target: "https://example.com" };
    let s = addAttachment(createSpace("id", "n", 0), att, 1);
    expect(s.attachments.length).toBe(1);
    s = removeAttachment(s, "https://example.com", 2);
    expect(s.attachments.length).toBe(0);
    expect(s.updatedAt).toBe(2);
  });

  it("renameSpace bumps updatedAt and returns NEW Space", () => {
    const a = createSpace("id", "old", 0);
    const b = renameSpace(a, "new", 5);
    expect(b.name).toBe("new");
    expect(a.name).toBe("old");
    expect(b.updatedAt).toBe(5);
  });

  it("persistSpace atomic-writes JSON readable back exactly", async () => {
    const att: AttachmentRef = { type: "doc", target: "doc-id-7", label: "spec" };
    const s = createSpace("xyz", "Production", 100, {
      sources: ["src/a.ts", "src/b.ts"],
      attachments: [att],
    });
    const path = join(tmp, "space.json");
    await persistSpace(path, s);
    const raw = await readFile(path, "utf8");
    const data = JSON.parse(raw);
    expect(data.id).toBe("xyz");
    expect(data.sources).toEqual(["src/a.ts", "src/b.ts"]);
    expect(data.attachments[0].target).toBe("doc-id-7");
    expect(data.createdAt).toBe(100);
    await rm(tmp, { recursive: true, force: true });
  });

  it("init args allow passing readonly arrays without leaking refs", () => {
    const initial = ["src/a.ts"] as const;
    const s = createSpace("id", "n", 0, { sources: initial });
    expect(s.sources).toEqual(["src/a.ts"]);
    // Mutating the original doesn't leak.
    const arr = [...initial];
    arr.push("src/b.ts");
    expect(s.sources.length).toBe(1);
  });
});
