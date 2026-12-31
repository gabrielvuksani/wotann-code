# Installing the WOTANN Android app

Honest status first, grounded in the real state of the `android/`
directory: `android/build.gradle.kts`, `android/settings.gradle.kts`,
`android/app/build.gradle.kts`, `android/app/src/main/AndroidManifest.xml`,
and the pairing source
(`android/app/src/main/kotlin/com/wotann/android/ui/pairing/PairingScreen.kt`).

## Honest status: NOT Play Store available — early native companion

**The Android app is not published to Google Play.** The project now has
a signed-release CI lane for tags/manual dispatches, but public Android
release artifacts still depend on repository signing secrets and release
promotion. The Android project is an **early native companion**:
`android/app/build.gradle.kts` declares `versionName = "0.5.0-rc.1"`,
`versionCode = 1`. The reliable path today is still to **build it from
source with the Android toolchain**.

Functional caveats grounded in the source comments:

- **QR pairing is not implemented yet.** `PairingScreen.kt` states the
  camera + ML Kit deps are present in `build.gradle.kts` but the QR
  surface is deferred: pairing uses **NSD (mDNS) discovery + manual
  URL** instead ("NSD + manual URL covers >95% of pairings").
- The app is a **companion**, not standalone — it must pair with a
  WOTANN desktop/CLI daemon to run agents (`PairingScreen.kt`: "mobile
  clients can only run agents AFTER pairing with a desktop engine").

---

## Prerequisites

- A JDK and the Android toolchain. The build pins **JDK 17**
  (`compileOptions` / `kotlinOptions.jvmTarget = "17"` in
  `android/app/build.gradle.kts`).
- **Android SDK with API 36** — `compileSdk = 36`, `targetSdk = 36`.
- A device or emulator on **Android 8.0 (API 26) or newer** —
  `minSdk = 26` (required for the foreground-service rules and Glance
  widgets the app uses).
- Android Studio (recommended) or the Gradle CLI. AGP 8.7 / Kotlin 2.0
  / Gradle 8.10+ as declared in `android/build.gradle.kts` and
  `settings.gradle.kts`.
- A running **WOTANN desktop app or CLI daemon** on the same LAN for
  pairing. Install the CLI per [macos.md](./macos.md) /
  [linux.md](./linux.md) / [windows.md](./windows.md).

---

## Build & install steps

1. Clone the repo and enter the Android project:

   ```bash
   git clone https://github.com/gabrielvuksani/wotann-code.git
   cd wotann/android
   ```

2. Build a debug APK with Gradle (the project is a single `:app`
   module — see `settings.gradle.kts` `include(":app")`):

   ```bash
   ./gradlew :app:assembleDebug
   ```

   The debug variant installs under the application id
   `com.wotann.android.debug` (`applicationIdSuffix = ".debug"` in
   `android/app/build.gradle.kts`).

3. Install onto a connected device/emulator:

   ```bash
   ./gradlew :app:installDebug
   # or, with the produced APK:
   adb install app/build/outputs/apk/debug/app-debug.apk
   ```

   Alternatively, run directly from Android Studio with the **app**
   run configuration.

---

## Signed release build

Release signing is environment-driven so private keys are never committed.
Set these variables locally, or configure the matching GitHub Secrets for
the `Android signed release bundle` workflow job:

```bash
export WOTANN_ANDROID_KEYSTORE_PATH=/absolute/path/to/wotann-release.jks
export WOTANN_ANDROID_KEYSTORE_PASSWORD=...
export WOTANN_ANDROID_KEY_ALIAS=...
export WOTANN_ANDROID_KEY_PASSWORD=...
./gradlew :app:assembleRelease :app:bundleRelease
```

In GitHub Actions, store the base64-encoded keystore as
`ANDROID_RELEASE_KEYSTORE_BASE64` plus the three password/alias secrets.
The workflow decodes the keystore into the runner temp directory, builds
both APK and AAB outputs, and uploads them as the `android-release`
artifact. If any signing secret is missing, the release job fails before
Gradle runs.

---

## Pair the app with your desktop

The app cannot run agents until it is paired. Flow from
`PairingScreen.kt` (Settings → "Pair a device"):

1. On your computer, with the WOTANN desktop app open **or** the daemon
   running, run:

   ```bash
   wotann link
   ```

   This requires the KAIROS daemon (it errors and tells you to run
   `wotann daemon start` or open the desktop app if not running — see
   `src/index.ts`). It prints the **host**, the **port** (default
   **3849**), and a **PIN** with an expiry.

2. In the Android app's **Pairing** wizard:
   - **Step 1:** it lists desktops discovered on the LAN via NSD
     (mDNS / Bonjour). Tap yours.
   - **Or** enter the **URL manually** (the host + port `wotann link`
     printed; default port `3849`) — the supported fallback when mDNS
     is blocked.
   - It then performs an **ECDH handshake**, stores the derived key in
     the Android Keystore, and connects the RPC client to confirm
     liveness.

   QR scanning is **not available yet** (deferred per `PairingScreen.kt`);
   use NSD discovery or the manual URL.

3. Handshake failures surface in a **red error card with the actual
   exception message** — no silent retries (the project's "QB#6 honest
   fallback" convention).

The phone and desktop must be on the same network unless a remote
endpoint is configured (`wotann link` prints remote-access guidance).

---

## Verify it works

- The Pairing wizard completes (discovered desktop → handshake →
  connected) and the device shows as paired.
- Send a message from the Chat tab; it should round-trip through the
  paired desktop daemon over the WebSocket/JSON-RPC bridge declared in
  `AndroidManifest.xml` (INTERNET + CHANGE_WIFI_MULTICAST_STATE
  permissions for the bridge and NSD discovery).

---

## Troubleshooting

**`./gradlew` not found** — open `wotann/android` in Android Studio and
let it create the Gradle wrapper, or install Gradle 8.10+ locally and
run `gradle :app:assembleDebug`.

**Build fails: SDK / API 36 missing** — install the Android 16 (API 36)
platform via Android Studio's SDK Manager; the build pins
`compileSdk = 36` / `targetSdk = 36`.

**Wrong JDK** — the build requires JDK 17 (`jvmTarget = "17"`). Point
Gradle at a JDK 17 (`org.gradle.java.home` or Android Studio's embedded
JDK).

**Phone can't discover the desktop** — mDNS may be blocked on your
network. Use the manual URL entry with the host/port `wotann link`
printed (default `3849`). Confirm both devices are on the same Wi-Fi.

**`wotann link` says the daemon is not reachable** — open the WOTANN
desktop app or run `wotann daemon start`; pairing cannot proceed
without it.

**No QR scanner in the app** — expected. QR pairing is deferred; the
camera/ML Kit deps are declared but the surface is not wired. Use NSD
or manual URL.

---

## Honest status summary

**Early companion, not Play Store ready.** Evidence:
`versionName = "0.5.0-rc.1"`, `versionCode = 1`; release signing is wired
through env/GitHub Secrets but publication still requires store
credentials and promotion; QR pairing is deferred in `PairingScreen.kt`
(NSD + manual URL only). Requires JDK 17 + Android SDK 36, runs on Android
8+ (`minSdk = 26`), and must pair to a desktop/CLI daemon via
`wotann link` (ECDH + PIN, default port 3849).
