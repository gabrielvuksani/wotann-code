import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeHermesSnapshot } from "../../src/session/hermes-snapshot.js";

describe("Hermes snapshot", () => {
  let workspace: string;
  let home: string;
  const previousSecret = process.env["WOTANN_TEST_SECRET_KEY"];

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "wotann-snapshot-workspace-"));
    home = mkdtempSync(join(tmpdir(), "wotann-snapshot-home-"));
    process.env["WOTANN_TEST_SECRET_KEY"] = "must-not-persist";
  });

  afterEach(() => {
    if (previousSecret === undefined) delete process.env["WOTANN_TEST_SECRET_KEY"];
    else process.env["WOTANN_TEST_SECRET_KEY"] = previousSecret;
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("writes a digest-addressed runtime snapshot without secret env values", async () => {
    const result = await writeHermesSnapshot({ workspaceRoot: workspace, wotannHome: home });

    expect(result.path).toContain(result.snapshot.digest.slice(0, 12));
    const raw = readFileSync(result.path, "utf-8");
    expect(raw).toContain(result.snapshot.digest);
    expect(raw).not.toContain("must-not-persist");
    expect(result.snapshot.bootstrap.env.captured).toBe(true);
  });
});
