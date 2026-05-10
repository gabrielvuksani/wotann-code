import { describe, expect, it } from "vitest";
import {
  DOCS_ONLY_POLICY,
  I18N_ONLY_POLICY,
  READ_ONLY_POLICY,
  TESTS_ONLY_POLICY,
  checkFileScope,
  createPolicy,
  globToRegex,
  isAllowed,
} from "../../src/agents/file-scope-policy.js";

describe("globToRegex", () => {
  it("anchors at start and end", () => {
    const re = globToRegex("foo");
    expect(re.test("foo")).toBe(true);
    expect(re.test("foobar")).toBe(false);
    expect(re.test("xfoo")).toBe(false);
  });

  it("* matches any chars except slash", () => {
    const re = globToRegex("src/*.ts");
    expect(re.test("src/foo.ts")).toBe(true);
    expect(re.test("src/sub/foo.ts")).toBe(false);
  });

  it("** matches across slashes", () => {
    const re = globToRegex("src/**");
    expect(re.test("src/foo.ts")).toBe(true);
    expect(re.test("src/sub/foo.ts")).toBe(true);
  });

  it("? matches exactly one non-slash char", () => {
    const re = globToRegex("a?c");
    expect(re.test("abc")).toBe(true);
    expect(re.test("ac")).toBe(false);
    expect(re.test("a/c")).toBe(false);
  });

  it("escapes regex metacharacters", () => {
    const re = globToRegex("a.b+c");
    expect(re.test("a.b+c")).toBe(true);
    expect(re.test("aXb+c")).toBe(false);
  });
});

describe("createPolicy + checkFileScope", () => {
  it("default-allows when allow + deny lists are empty (no defaultDeny)", () => {
    const p = createPolicy({ name: "wild" });
    const d = checkFileScope(p, "src/anywhere.ts");
    expect(d.action).toBe("allow");
  });

  it("default-denies when defaultDeny=true and allow is empty", () => {
    const p = createPolicy({ name: "blocked", defaultDeny: true });
    expect(checkFileScope(p, "src/anywhere.ts").action).toBe("deny");
  });

  it("permits files matching allow patterns", () => {
    const p = createPolicy({ name: "tests", allowPatterns: ["tests/**"], defaultDeny: true });
    expect(checkFileScope(p, "tests/foo.test.ts").action).toBe("allow");
    expect(checkFileScope(p, "src/foo.ts").action).toBe("deny");
  });

  it("deny patterns win over allow patterns", () => {
    const p = createPolicy({
      name: "split",
      allowPatterns: ["src/**"],
      denyPatterns: ["src/secrets/**"],
    });
    expect(checkFileScope(p, "src/main.ts").action).toBe("allow");
    expect(checkFileScope(p, "src/secrets/keys.ts").action).toBe("deny");
  });

  it("normalizes leading ./ and backslashes", () => {
    const p = createPolicy({ name: "tests", allowPatterns: ["tests/**"], defaultDeny: true });
    expect(checkFileScope(p, "./tests/foo.ts").action).toBe("allow");
    expect(checkFileScope(p, "tests\\foo.ts").action).toBe("allow");
  });

  it("denies non-string or empty paths", () => {
    const p = createPolicy({ name: "x" });
    expect(checkFileScope(p, "").action).toBe("deny");
  });

  it("includes pattern source in reason", () => {
    const p = createPolicy({ name: "tests", allowPatterns: ["tests/**"], defaultDeny: true });
    const d = checkFileScope(p, "tests/foo.ts");
    expect(d.reason).toContain("tests");
  });

  it("accepts RegExp directly (no glob conversion)", () => {
    const p = createPolicy({
      name: "src-only",
      allowPatterns: [/^src\/.*\.ts$/],
      defaultDeny: true,
    });
    expect(checkFileScope(p, "src/foo.ts").action).toBe("allow");
    expect(checkFileScope(p, "src/foo.js").action).toBe("deny");
  });

  it("returns frozen decisions", () => {
    const p = createPolicy({ name: "x" });
    const d = checkFileScope(p, "any.ts");
    expect(Object.isFrozen(d)).toBe(true);
  });
});

describe("isAllowed predicate", () => {
  it("returns true when checkFileScope is allow", () => {
    const p = createPolicy({ name: "x", allowPatterns: ["*.ts", "**/*.ts"] });
    expect(isAllowed(p, "foo.ts")).toBe(true);
    expect(isAllowed(p, "src/foo.ts")).toBe(true);
    expect(isAllowed(p, "foo.js")).toBe(false);
  });
});

describe("preset policies", () => {
  it("READ_ONLY_POLICY denies everything", () => {
    expect(isAllowed(READ_ONLY_POLICY, "anything.ts")).toBe(false);
  });

  it("TESTS_ONLY_POLICY allows tests/ only", () => {
    expect(isAllowed(TESTS_ONLY_POLICY, "tests/foo.test.ts")).toBe(true);
    expect(isAllowed(TESTS_ONLY_POLICY, "src/foo.ts")).toBe(false);
  });

  it("DOCS_ONLY_POLICY allows docs/ + root .md", () => {
    expect(isAllowed(DOCS_ONLY_POLICY, "docs/intro.md")).toBe(true);
    expect(isAllowed(DOCS_ONLY_POLICY, "README.md")).toBe(true);
    expect(isAllowed(DOCS_ONLY_POLICY, "src/foo.ts")).toBe(false);
  });

  it("I18N_ONLY_POLICY allows locale/i18n/po/mo only", () => {
    expect(isAllowed(I18N_ONLY_POLICY, "locales/en.json")).toBe(true);
    expect(isAllowed(I18N_ONLY_POLICY, "i18n/strings.ts")).toBe(true);
    expect(isAllowed(I18N_ONLY_POLICY, "src/foo.ts")).toBe(false);
  });
});
