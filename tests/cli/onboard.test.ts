import { describe, it, expect } from "vitest";

import {
  buildOnboardTour,
  renderOnboardTour,
  type OnboardFs,
} from "../../src/cli/commands/onboard.js";

function makeFs(files: Record<string, string>, dirs: Record<string, string[]> = {}): OnboardFs {
  return {
    readDir(path) {
      return dirs[path] ?? [];
    },
    readFile(path) {
      return files[path] ?? null;
    },
    exists(path) {
      return path in files || path in dirs;
    },
  };
}

describe("onboard", () => {
  it("returns title and no sections for an empty cwd", () => {
    const fs = makeFs({}, {});
    const tour = buildOnboardTour({ cwd: "/empty", fs });
    expect(tour.title).toBe("Onboarding tour: /empty");
    expect(tour.sections.length).toBe(0);
  });

  it("includes the README section when README.md exists", () => {
    const fs = makeFs({ "/proj/README.md": "# Hello\nThis is the readme." });
    const tour = buildOnboardTour({ cwd: "/proj", fs });
    expect(tour.sections.length).toBe(1);
    const first = tour.sections[0];
    expect(first?.heading).toContain("README");
    expect(first?.body).toContain("Hello");
  });

  it("truncates long READMEs to maxReadmeChars", () => {
    const long = "x".repeat(2_000);
    const fs = makeFs({ "/proj/README.md": long });
    const tour = buildOnboardTour({ cwd: "/proj", fs, maxReadmeChars: 100 });
    const first = tour.sections[0];
    expect(first?.body.length).toBeLessThanOrEqual(101);
    expect(first?.body.endsWith("…")).toBe(true);
  });

  it("includes the manifest section for package.json", () => {
    const fs = makeFs({ "/proj/package.json": '{\n  "name": "foo"\n}' });
    const tour = buildOnboardTour({ cwd: "/proj", fs });
    expect(tour.sections.some((s) => s.heading.includes("package.json"))).toBe(true);
  });

  it("lists recognised config files when present", () => {
    const fs = makeFs({
      "/proj/tsconfig.json": "{}",
      "/proj/eslint.config.js": "export default []",
    });
    const tour = buildOnboardTour({ cwd: "/proj", fs });
    const cfg = tour.sections.find((s) => s.heading === "Config files detected");
    expect(cfg).toBeDefined();
    expect(cfg?.body).toContain("tsconfig.json");
    expect(cfg?.body).toContain("eslint.config.js");
  });

  it("renders to a deterministic markdown string", () => {
    const fs = makeFs({ "/proj/README.md": "# Title" });
    const tour = buildOnboardTour({ cwd: "/proj", fs });
    const out = renderOnboardTour(tour);
    expect(out.startsWith("# Onboarding tour")).toBe(true);
    expect(out).toContain("# Title");
  });

  it("lists key folders with entry counts", () => {
    const fs = makeFs(
      {},
      {
        "/proj/src": ["a.ts", "b.ts", "c.ts"],
      },
    );
    const tour = buildOnboardTour({ cwd: "/proj", fs });
    const folders = tour.sections.find((s) => s.heading === "Key folders");
    expect(folders).toBeDefined();
    expect(folders?.body).toContain("src/");
    expect(folders?.body).toContain("3 entries");
  });
});
