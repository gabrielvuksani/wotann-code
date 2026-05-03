# WOTANN Branding

Single source of truth for the WOTANN logo across every surface (desktop app, website, iOS, future Android, marketing).

## Files

| File | Purpose |
|---|---|
| `wotann-logo-mark.svg` | **Canonical mark.** Square icon-only form. Source of every raster. |
| `wotann-logo.svg` | Full lockup (mark + WOTANN wordmark) for headers, READMEs, marketing. |
| `wotann-logo.png` | Default raster (512×512), derived from `wotann-logo-mark.svg`. |
| `wotann-logo-{32,64,128,256,512,1024}.png` | Multi-resolution rasters, derived from the mark. |

The mark is the canonical artwork. Everything else — Tauri icons, the site favicon, the iOS app icon — is regenerated from `wotann-logo-mark.svg` by `scripts/regen-icons.mjs`. **Do not hand-edit any derived file.** Edit the mark, then re-run the script.

## Why this design was picked as canonical

Three logo surfaces existed before centralization:

1. `desktop-app/src-tauri/icons/icon.{png,icns,ico}` — the **default Tauri scaffolding placeholder** (a purple flower). Not WOTANN-branded.
2. `ios/WOTANN/Assets.xcassets/AppIcon.appiconset/` — empty: `Contents.json` declared a 1024×1024 slot but no PNG existed.
3. `site/assets/favicon.svg` — a real WOTANN sigil: gold "W"-rune zigzag inside a gold ring on deep navy. Norse / All-Father aesthetic, vector, scales cleanly.

Only surface #3 was actually WOTANN. We adopted its design language (gold rune-W on navy, gold ring) as canonical and tightened the geometry — bolder strokes, square 256-unit viewBox with rounded corners (matches Apple/Tauri icon expectations), gradient gold for a richer feel at large sizes. The result reads as a "W" inside a ring at 16×16 favicon scale and as a full sigil at 1024×1024 macOS Retina scale.

## Surfaces that get regenerated

`scripts/regen-icons.mjs` writes:

- `branding/wotann-logo-{32,64,128,256,512,1024}.png` — multi-res rasters
- `branding/wotann-logo.png` — 512px default
- `desktop-app/src-tauri/icons/32x32.png`
- `desktop-app/src-tauri/icons/128x128.png`
- `desktop-app/src-tauri/icons/128x128@2x.png` (256×256)
- `desktop-app/src-tauri/icons/icon.png` (1024×1024 master)
- `desktop-app/src-tauri/icons/icon.icns` (macOS, 16→1024 multi-rep, via `iconutil`)
- `desktop-app/src-tauri/icons/icon.ico` (Windows, 16/32/48/64/128/256 multi-rep, pure-Node encoder)
- `site/assets/favicon.svg` (mirror of the canonical mark)
- `ios/WOTANN/Assets.xcassets/AppIcon.appiconset/AppIcon.png` (1024×1024)
- `ios/WOTANN/Assets.xcassets/AppIcon.appiconset/Contents.json` (deterministic re-emit)

## How to regenerate

From the repo root:

```bash
node scripts/regen-icons.mjs
# or:
./scripts/regen-icons.sh
```

Both invocations produce **byte-identical output** (verified via SHA-256 across consecutive runs). Safe to run any number of times.

### Requirements

- macOS (the script uses `sips` to rasterize SVG and `iconutil` to assemble `.icns`).
- Node 20+ (for the pure-Node ICO encoder — no npm dependencies).

### To update the logo

1. Edit `branding/wotann-logo-mark.svg`. Keep it square (256×256 viewBox), keep stroke widths bold enough to survive 16×16 rasterization, and don't introduce features (e.g. text) that disappear at small sizes.
2. (Optional) Update `branding/wotann-logo.svg` if the wordmark or layout in the full lockup needs to change.
3. Run `node scripts/regen-icons.mjs`.
4. Verify the regenerated 32×32 favicon still reads cleanly.
5. Commit `branding/`, `desktop-app/src-tauri/icons/`, `site/assets/favicon.svg`, and `ios/WOTANN/Assets.xcassets/AppIcon.appiconset/` together.

## Brand tokens

| Token | Value |
|---|---|
| Background navy | `#0b1020` |
| Gold (start) | `#d4af37` |
| Gold (end / highlight) | `#f2cf6b` |
| Wordmark serif | Iowan Old Style → Palatino → Baskerville → serif |
