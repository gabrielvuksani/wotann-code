# Installing the WOTANN iOS app

Honest status first, grounded in the real state of the `ios/` directory,
`ios/project.yml`, `ios/Local.xcconfig.template`, the README's platform
table, and the iOS pairing source
(`ios/WOTANN/Networking/PairingManager.swift`).

## Honest status: NOT App Store / TestFlight available

**The iOS app is not published to the App Store, and TestFlight is not
yet open.** The README states this directly:

> "**iOS 18+** — companion app (TestFlight pending — clone + build in
> the meantime)"

There is **no `.ipa` in the GitHub releases** (the release pipeline ships
only CLI/desktop assets — macOS DMG, three SEA binaries; no iOS
artifact). The only way to run the iOS app today is **build it yourself
from source with Xcode**. A **free Apple Developer account is
sufficient** for on-device builds — confirmed by
`ios/Local.xcconfig.template`:

> "A free Apple Developer account works for device builds."

The iOS app is **a companion**, not standalone — it must pair with a
WOTANN desktop/CLI daemon to run agents (the pairing UI error text in
`PairingManager.swift` literally says: *"Please scan the code shown by
`wotann link`."*).

---

## Prerequisites

- A **Mac** (Apple Silicon recommended). iOS builds require Xcode.
- **Xcode 16** — `ios/project.yml` pins `xcodeVersion: "16.0"`.
- **iOS 18.0+** target device or simulator — `ios/project.yml` sets
  `deploymentTarget.iOS: "18.0"`.
- **XcodeGen** — the Xcode project is generated from `ios/project.yml`.
  Install with `brew install xcodegen`.
- An Apple ID added to Xcode (free tier is fine for device installs;
  free-account device builds expire after 7 days and must be re-installed).
- A running **WOTANN desktop app or CLI daemon** on the same LAN (for
  pairing). Install the CLI per [macos.md](./macos.md).

---

## Build & install steps

1. Clone the repo and enter the iOS project:

   ```bash
   git clone https://github.com/gabrielvuksani/wotann-code.git
   cd wotann/ios
   ```

2. Create your local signing config (the real file is gitignored; only
   the template is committed — see `ios/.gitignore`):

   ```bash
   cp Local.xcconfig.template Local.xcconfig
   ```

   Edit `Local.xcconfig` and set your Team ID:

   ```
   DEVELOPMENT_TEAM = YOUR_TEAM_ID_HERE
   ```

   Find it in Xcode → Settings → Accounts → select your Apple ID →
   the 10-character Team ID (instructions are in the template file
   itself).

3. Generate the Xcode project from `project.yml`:

   ```bash
   xcodegen generate
   ```

   This produces `WOTANN.xcodeproj`. (If `project.yml` is out of sync
   and you only need to register a few new files, the repo also ships
   `ios/scripts/add-files-to-pbxproj.rb` — but the normal path is
   `xcodegen generate`.)

4. Open and build:

   ```bash
   open WOTANN.xcodeproj
   ```

   In Xcode: select the **WOTANN** scheme, pick your device (or an
   iOS 18 simulator), and press Run. The scheme builds the main app
   plus its extensions (Intents, Widgets, Watch, Share — see the
   `targets` list in `project.yml`).

   CLI build paths are also wired through Fastlane:

   ```bash
   bundle exec fastlane ios simulator_build
   WOTANN_APPLE_TEAM_ID=YOUR_TEAM_ID bundle exec fastlane ios release_archive
   ```

   `simulator_build` disables signing for CI smoke builds. `release_archive`
   requires a real Apple Team ID and valid signing identity/profiles on the
   machine or runner.

---

## Pair the app with your desktop

The app cannot run agents until it is paired. The flow, from
`ios/WOTANN/Networking/PairingManager.swift` and
`ios/WOTANN/Views/Pairing/PairingView.swift`:

1. On your computer, with the WOTANN desktop app open **or** the daemon
   running, run:

   ```bash
   wotann link
   ```

   This requires the KAIROS daemon to be running (`wotann link` errors
   out and tells you to run `wotann daemon start` or open the desktop
   app if it is not — see `src/index.ts` around the `link` command). It
   prints an **ASCII QR code**, the **host**, the **port** (default
   **3849**), and a **PIN**, with an expiry time.

2. In the iOS app's **Pairing** screen, tap **Scan**, point the camera
   at the QR code. The app does: validate QR → ECDH key exchange →
   PIN verify → connect (the exact phases reported by
   `PairingManager`).

3. If QR scanning is not possible, the Pairing screen has a **manual**
   entry: type the **host** and **port** shown by `wotann link`
   (default port `3849`). Bonjour/mDNS auto-discovery on the same LAN
   is also supported.

The desktop and phone must be on the same network unless you set up a
remote endpoint (`wotann link` prints remote-access status / Tailscale
guidance when applicable).

---

## Verify it works

- The Pairing screen advances through "Validating QR code" →
  "Exchanging keys" → connected, and the paired device appears under
  **Settings → Paired Devices** (`PairedDevicesView.swift`).
- Send a message from the Chat tab; it should round-trip through the
  paired desktop daemon.

---

## Troubleshooting

**"Invalid QR code. Please scan the code shown by `wotann link`."** —
you scanned something else, or the PIN/QR expired (`wotann link` prints
an `Expires` timestamp). Re-run `wotann link` for a fresh code.

**`wotann link` says the daemon is not reachable** — open the WOTANN
desktop app (it auto-starts the daemon) or run `wotann daemon start` /
`wotann engine start`. Pairing cannot work without the daemon.

**App won't install / "Untrusted Developer"** — on the device, go to
Settings → General → VPN & Device Management and trust your developer
certificate. Free-account builds also expire after 7 days; rebuild from
Xcode to reinstall.

**`xcodegen: command not found`** — `brew install xcodegen`.

**Build fails on signing** — confirm `Local.xcconfig` exists (not just
the `.template`) and `DEVELOPMENT_TEAM` is your real Team ID;
`project.yml` uses it as the config file for both Debug and Release.

**Phone can't find the desktop** — check both are on the same Wi-Fi;
try the manual host/port entry with the values `wotann link` printed
(port defaults to `3849`).

---

## Honest status summary

**Build-from-source only — not App Store / TestFlight ready.** Evidence:
README explicitly says "TestFlight pending — clone + build in the
meantime"; no `.ipa` in GitHub releases; the Xcode project is generated
from `ios/project.yml` via XcodeGen and requires Xcode 16 + iOS 18; a
free Apple Developer account works for device installs
(`Local.xcconfig.template`), while Fastlane provides simulator and
release-archive lanes once real Apple signing credentials exist. The app is a **companion** that requires
pairing to a desktop/CLI daemon via `wotann link` (ECDH + PIN, default
port 3849).
