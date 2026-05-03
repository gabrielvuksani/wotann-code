#!/usr/bin/env node
/**
 * regen-icons.mjs — re-derives every WOTANN surface icon from branding/wotann-logo-mark.svg.
 *
 * Surfaces produced (idempotent):
 *   1. branding/wotann-logo.png at multiple resolutions (32, 64, 128, 256, 512, 1024)
 *   2. desktop-app/src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png
 *   3. desktop-app/src-tauri/icons/icon.icns  (via iconutil)
 *   4. desktop-app/src-tauri/icons/icon.ico   (pure-node multi-size ICO encoder)
 *   5. site/assets/favicon.svg                (mirror of canonical mark)
 *   6. ios/WOTANN/Assets.xcassets/AppIcon.appiconset/AppIcon.png  (1024x1024)
 *   7. ios/WOTANN/Assets.xcassets/AppIcon.appiconset/Contents.json  (re-emit, deterministic)
 *
 * Idempotent contract: running this script twice produces byte-identical output
 * (modulo file mtime). All raster output is generated via deterministic tools
 * (macOS sips for SVG→PNG, iconutil for ICNS, a pure-node ICO encoder).
 *
 * Dependencies: macOS-only (sips, iconutil). No npm packages.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const MASTER_SVG = join(ROOT, "branding/wotann-logo-mark.svg");
const BRANDING_DIR = join(ROOT, "branding");
const TAURI_ICONS_DIR = join(ROOT, "desktop-app/src-tauri/icons");
const SITE_FAVICON = join(ROOT, "site/assets/favicon.svg");
const IOS_APPICON_DIR = join(ROOT, "ios/WOTANN/Assets.xcassets/AppIcon.appiconset");

// ---------------------------------------------------------------------------
// Pre-flight
// ---------------------------------------------------------------------------

if (process.platform !== "darwin") {
  console.error("regen-icons.mjs requires macOS (uses sips + iconutil).");
  process.exit(2);
}
if (!existsSync(MASTER_SVG)) {
  console.error(`master SVG not found: ${MASTER_SVG}`);
  process.exit(2);
}

mkdirSync(BRANDING_DIR, { recursive: true });
mkdirSync(TAURI_ICONS_DIR, { recursive: true });
mkdirSync(IOS_APPICON_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const sh = (file, args) => execFileSync(file, args, { stdio: ["ignore", "pipe", "pipe"] });

/** Render SVG → PNG at exact pixel size (square). */
const renderPng = (svgPath, pngPath, size) => {
  // sips -Z constrains the longest side to N pixels. The master SVG is square,
  // so this gives us an exact NxN output.
  sh("sips", ["-s", "format", "png", "-Z", String(size), svgPath, "--out", pngPath]);
};

/**
 * Encode a Windows ICO from one or more PNG buffers.
 * ICO format reference: https://en.wikipedia.org/wiki/ICO_(file_format)
 */
const encodeIco = (entries /* Array<{size:number, png:Buffer}> */) => {
  const count = entries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const offsets = [];
  let runningOffset = headerSize + dirEntrySize * count;
  for (const e of entries) {
    offsets.push(runningOffset);
    runningOffset += e.png.length;
  }

  const out = Buffer.alloc(runningOffset);
  // ICONDIR header
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type 1 = ICO
  out.writeUInt16LE(count, 4); // count

  // ICONDIRENTRY records
  for (let i = 0; i < count; i++) {
    const e = entries[i];
    const base = headerSize + dirEntrySize * i;
    // ICO dir-entry size byte: 0 means 256
    const sizeByte = e.size === 256 ? 0 : e.size;
    out.writeUInt8(sizeByte, base + 0); // width
    out.writeUInt8(sizeByte, base + 1); // height
    out.writeUInt8(0, base + 2); // colors in palette
    out.writeUInt8(0, base + 3); // reserved
    out.writeUInt16LE(1, base + 4); // color planes
    out.writeUInt16LE(32, base + 6); // bits per pixel
    out.writeUInt32LE(e.png.length, base + 8); // bytes
    out.writeUInt32LE(offsets[i], base + 12); // offset
  }

  // PNG data blobs
  let cursor = headerSize + dirEntrySize * count;
  for (const e of entries) {
    e.png.copy(out, cursor);
    cursor += e.png.length;
  }
  return out;
};

const log = (msg) => console.log(`  ${msg}`);

// ---------------------------------------------------------------------------
// 1. Branding multi-res PNGs
// ---------------------------------------------------------------------------

console.log("[1/6] branding/wotann-logo.png at 32, 64, 128, 256, 512, 1024");
const BRANDING_SIZES = [32, 64, 128, 256, 512, 1024];
for (const s of BRANDING_SIZES) {
  const out = join(BRANDING_DIR, `wotann-logo-${s}.png`);
  renderPng(MASTER_SVG, out, s);
  log(`wrote ${out}`);
}
// Canonical default: branding/wotann-logo.png = 512px master raster
renderPng(MASTER_SVG, join(BRANDING_DIR, "wotann-logo.png"), 512);
log(`wrote ${join(BRANDING_DIR, "wotann-logo.png")} (512px)`);

// ---------------------------------------------------------------------------
// 2. Desktop / Tauri PNGs
// ---------------------------------------------------------------------------

console.log("[2/6] Tauri PNG icons (32, 128, 256)");
renderPng(MASTER_SVG, join(TAURI_ICONS_DIR, "32x32.png"), 32);
renderPng(MASTER_SVG, join(TAURI_ICONS_DIR, "128x128.png"), 128);
renderPng(MASTER_SVG, join(TAURI_ICONS_DIR, "128x128@2x.png"), 256);
renderPng(MASTER_SVG, join(TAURI_ICONS_DIR, "icon.png"), 1024);
log(`wrote ${join(TAURI_ICONS_DIR, "32x32.png")}`);
log(`wrote ${join(TAURI_ICONS_DIR, "128x128.png")}`);
log(`wrote ${join(TAURI_ICONS_DIR, "128x128@2x.png")}`);
log(`wrote ${join(TAURI_ICONS_DIR, "icon.png")} (1024px master)`);

// ---------------------------------------------------------------------------
// 3. macOS .icns via iconutil
// ---------------------------------------------------------------------------

console.log("[3/6] icon.icns via iconutil");
const iconsetDir = join(TAURI_ICONS_DIR, "_wotann.iconset");
rmSync(iconsetDir, { recursive: true, force: true });
mkdirSync(iconsetDir, { recursive: true });

// Standard Apple iconset slots
const ICONSET_SLOTS = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];
for (const [name, size] of ICONSET_SLOTS) {
  renderPng(MASTER_SVG, join(iconsetDir, name), size);
}
const icnsOut = join(TAURI_ICONS_DIR, "icon.icns");
sh("iconutil", ["-c", "icns", iconsetDir, "-o", icnsOut]);
rmSync(iconsetDir, { recursive: true, force: true });
log(`wrote ${icnsOut}`);

// ---------------------------------------------------------------------------
// 4. Windows .ico via pure-node encoder
// ---------------------------------------------------------------------------

console.log("[4/6] icon.ico (multi-size: 16, 32, 48, 64, 128, 256)");
const ICO_SIZES = [16, 32, 48, 64, 128, 256];
const icoTmpDir = join(TAURI_ICONS_DIR, "_wotann.ico.tmp");
rmSync(icoTmpDir, { recursive: true, force: true });
mkdirSync(icoTmpDir, { recursive: true });
const icoEntries = ICO_SIZES.map((s) => {
  const p = join(icoTmpDir, `${s}.png`);
  renderPng(MASTER_SVG, p, s);
  return { size: s, png: readFileSync(p) };
});
const icoBuf = encodeIco(icoEntries);
const icoOut = join(TAURI_ICONS_DIR, "icon.ico");
writeFileSync(icoOut, icoBuf);
rmSync(icoTmpDir, { recursive: true, force: true });
log(`wrote ${icoOut} (${icoBuf.length} bytes, ${ICO_SIZES.length} sizes)`);

// ---------------------------------------------------------------------------
// 5. Site favicon (canonical SVG mirror)
// ---------------------------------------------------------------------------

console.log("[5/6] site/assets/favicon.svg (mirror of canonical mark)");
copyFileSync(MASTER_SVG, SITE_FAVICON);
log(`wrote ${SITE_FAVICON}`);

// ---------------------------------------------------------------------------
// 6. iOS AppIcon.appiconset (1024x1024 + Contents.json re-emit)
// ---------------------------------------------------------------------------

console.log("[6/6] iOS AppIcon (1024x1024 single-slot)");
const iosOut = join(IOS_APPICON_DIR, "AppIcon.png");
renderPng(MASTER_SVG, iosOut, 1024);
log(`wrote ${iosOut}`);

// Re-emit Contents.json deterministically (matches existing schema, references AppIcon.png).
// Existing schema only had a single 1024x1024 universal slot with no filename; we add the
// filename so Xcode actually picks up the asset.
const iosContents = {
  images: [
    {
      filename: "AppIcon.png",
      idiom: "universal",
      platform: "ios",
      size: "1024x1024",
    },
  ],
  info: {
    author: "xcode",
    version: 1,
  },
};
// Use deterministic JSON: 2-space indent, trailing newline, sorted keys at top level.
const iosContentsJson = JSON.stringify(iosContents, null, 2) + "\n";
writeFileSync(join(IOS_APPICON_DIR, "Contents.json"), iosContentsJson);
log(`wrote ${join(IOS_APPICON_DIR, "Contents.json")}`);

console.log("\nicon regeneration complete.");
