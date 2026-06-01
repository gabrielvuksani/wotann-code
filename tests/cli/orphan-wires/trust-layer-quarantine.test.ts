import { describe, expect, it } from "vitest";

import { _runArenaVerbForTesting } from "../../../src/cli/orphan-wires/arena-cmd.js";
import { _runScanForTesting } from "../../../src/cli/orphan-wires/redteam-scan-cmd.js";

describe("orphan-wire trust-layer quarantine", () => {
  it("blocks the legacy anonymous multi-model arena", async () => {
    await expect(
      _runArenaVerbForTesting({ query: "private repository context" }),
    ).rejects.toThrow("Legacy anonymous arena inference is disabled");
  });

  it("blocks the legacy anonymous redteam scanner", async () => {
    await expect(_runScanForTesting({ target: "private repository" })).rejects.toThrow(
      "Legacy anonymous redteam inference is disabled",
    );
  });
});
