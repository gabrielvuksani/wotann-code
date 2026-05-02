/**
 * Tests for src/intelligence/perception/page-comprehension.ts.
 *
 * Verifies the pure analyzer:
 *   - empty input → empty summary, never throws
 *   - title extraction
 *   - main-content extraction precedence (main → article → body)
 *   - link extraction with href
 *   - CTA detection by verb
 *   - form + input field extraction
 */
import { describe, expect, it } from "vitest";
import {
  comprehendPage,
  detectCallToActions,
  extractForms,
  extractLinks,
  extractMainContent,
  extractTitle,
  stripTags,
} from "../../../src/intelligence/perception/page-comprehension.js";

describe("page-comprehension", () => {
  it("empty input returns empty summary, never throws", () => {
    const s = comprehendPage("");
    expect(s.title).toBe("");
    expect(s.mainContent).toBe("");
    expect(s.navItems).toHaveLength(0);
    expect(s.callToActions).toHaveLength(0);
    expect(s.forms).toHaveLength(0);
    expect(s.wordCount).toBe(0);
  });

  it("extractTitle pulls inner text of <title>", () => {
    expect(extractTitle("<html><title>Hello World</title></html>")).toBe("Hello World");
    expect(extractTitle("<html><title></title></html>")).toBe("");
    expect(extractTitle("<html>no-title</html>")).toBe("");
  });

  it("stripTags strips HTML and decodes basic entities", () => {
    expect(stripTags("<p>Hello &amp; world</p>")).toBe("Hello & world");
    expect(stripTags("<p>5 &lt; 10</p>")).toBe("5 < 10");
    expect(stripTags("<script>alert(1)</script><p>safe</p>")).toBe("safe");
  });

  it("extractMainContent prefers <main>, then <article>, then <body>", () => {
    const html = `<html><body><main>main content</main><article>alt</article></body></html>`;
    expect(extractMainContent(html)).toBe("main content");
    const noMain = `<html><body><article>alt content</article></body></html>`;
    expect(extractMainContent(noMain)).toBe("alt content");
    const bodyOnly = `<html><body>plain body</body></html>`;
    expect(extractMainContent(bodyOnly)).toBe("plain body");
  });

  it("extractLinks pulls anchors with text + href", () => {
    const links = extractLinks(`<a href="/home">Home</a> <a href="/about">About</a>`);
    expect(links).toHaveLength(2);
    expect(links[0]?.text).toBe("Home");
    expect(links[0]?.href).toBe("/home");
  });

  it("detectCallToActions finds CTA verbs in buttons + links", () => {
    const html = `<button>Subscribe Now</button><a href="/signup">Sign Up</a><a href="/x">More Info</a>`;
    const ctas = detectCallToActions(html);
    expect(ctas.find((c) => c.text === "Subscribe Now")?.kind).toBe("button");
    expect(ctas.find((c) => c.text === "Sign Up")?.kind).toBe("link");
    expect(ctas.find((c) => c.text === "More Info")).toBeUndefined();
  });

  it("extractForms returns action/method/fields", () => {
    const html = `<form action="/submit" method="post"><input name="email" type="email" required /><input name="age" type="number" /></form>`;
    const forms = extractForms(html);
    expect(forms).toHaveLength(1);
    expect(forms[0]?.action).toBe("/submit");
    expect(forms[0]?.method).toBe("post");
    expect(forms[0]?.fields).toHaveLength(2);
    const emailField = forms[0]?.fields.find((f) => f.name === "email");
    expect(emailField?.required).toBe(true);
  });

  it("comprehendPage assembles full summary with wordCount", () => {
    const html = `<html><head><title>Demo Page</title></head><body><main>The quick brown fox jumps over the lazy dog.</main><a href="/x">Home</a><button>Sign Up Now</button></body></html>`;
    const s = comprehendPage(html);
    expect(s.title).toBe("Demo Page");
    expect(s.mainContent).toContain("quick brown fox");
    expect(s.wordCount).toBe(9);
    expect(s.navItems[0]?.text).toBe("Home");
    expect(s.callToActions[0]?.text).toBe("Sign Up Now");
  });

  it("limits navItems to 20 to avoid runaway pages", () => {
    const links = Array.from({ length: 50 }, (_, i) => `<a href="/${i}">L${i}</a>`).join("");
    const s = comprehendPage(`<html><body>${links}</body></html>`);
    expect(s.navItems).toHaveLength(20);
  });
});
