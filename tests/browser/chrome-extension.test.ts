import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const extensionDir = join(root, "browser-extension");

function readExtensionFile(name: string): string {
  return readFileSync(join(extensionDir, name), "utf-8");
}

describe("browser-extension", () => {
  it("ships a loadable MV3 manifest with tab/action permissions", () => {
    const manifest = JSON.parse(readExtensionFile("manifest.json")) as {
      manifest_version: number;
      permissions: string[];
      background: { service_worker: string; type: string };
      content_scripts: Array<{ js: string[] }>;
      action: { default_popup: string };
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(["activeTab", "scripting", "storage", "tabs"]),
    );
    expect(manifest.background).toEqual({ service_worker: "background.js", type: "module" });
    expect(manifest.content_scripts[0]?.js).toContain("content.js");
    expect(manifest.action.default_popup).toBe("popup.html");
  });

  it("implements concrete cross-tab capture and action message handlers", () => {
    const background = readExtensionFile("background.js");
    const content = readExtensionFile("content.js");
    const popup = readExtensionFile("popup.js");

    expect(background).toContain("wotann.captureAllTabs");
    expect(background).toContain("wotann.runAction");
    expect(background).toContain("chrome.tabs.query");
    expect(background).toContain("chrome.tabs.update");
    expect(content).toContain("wotann.snapshot");
    expect(content).toContain("document.querySelector");
    expect(popup).toContain("wotann.captureAllTabs");
  });

  it("does not contain placeholder markers", () => {
    for (const file of ["manifest.json", "background.js", "content.js", "popup.html", "popup.js"]) {
      const body = readExtensionFile(file).toLowerCase();
      expect(body).not.toContain("todo");
      expect(body).not.toContain("placeholder");
      expect(body).not.toContain("mock");
      expect(body).not.toContain("stub");
    }
  });
});
