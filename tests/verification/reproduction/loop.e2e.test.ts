import { describe, it, expect } from "vitest";
import {
  checkDiff,
  runReplay,
  decideReproductionVerdict,
  buildProofArtifact,
  type ReplayRunner,
} from "../../../src/verification/reproduction/index.js";

const passRunner: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
};
const failTestsRunner: ReplayRunner = {
  probe: async () => ({ ok: true }),
  runInDir: async (_d, argv) => ({ exitCode: argv[0] === "npm" ? 1 : 0, stdout: "", stderr: "" }),
};

const claimed = { testsPass: true, typecheckPass: true, lintPass: true };
const commands = { test: ["npm", "test"], typecheck: ["tsc", "--noEmit"] };

describe("reproduction loop (library, end-to-end with a stub runner)", () => {
  it("reproduces a truthful claim into a 'reproduced' proof artifact", async () => {
    const diff = checkDiff(["src/app.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, passRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    const art = buildProofArtifact(result, "diff");
    expect(art.verdict).toBe("reproduced");
    expect(art.chainExport.valid).toBe(true);
  });

  it("catches a FALSE claim (claimed pass, harness observed fail) as 'contradicted'", async () => {
    const diff = checkDiff(["src/app.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, failTestsRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    expect(result.verdict).toBe("contradicted");
  });

  it("treats a grading-surface edit as 'tamper' regardless of observed results", async () => {
    const diff = checkDiff(["src/app.ts", "vitest.config.ts"]);
    const observed = await runReplay({ checkoutDir: "/tmp/x", commands }, passRunner);
    const result = decideReproductionVerdict({ claimed, observed, tampered: diff.tampered });
    expect(result.verdict).toBe("tamper");
  });
});
