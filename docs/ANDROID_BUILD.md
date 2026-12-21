# Building the DOTM Wireless Android APK

This is the build guide for the WebView wrapper app in `app/`. The output is a sideloadable `app-debug.apk` that the Flask site serves from `/download/android`.

## Prerequisites

- **JDK 17** (Android Gradle Plugin 8.2 requires it)
- **Android SDK** with platform 34 + build-tools 34.0.0 (install via Android Studio or `sdkmanager`)
- A `local.properties` file at the project root pointing at your SDK:

  ```properties
  sdk.dir=/Users/you/Library/Android/sdk
  ```

  (Use `local.properties.template` as a starting point.)

## One-line build

From the project root:

```bash
./gradlew :app:assembleDebug
```

The signed debug APK lands at:

```
app/build/outputs/apk/debug/app-debug.apk
```

The pinned Gradle version is 8.6 (see `gradle/wrapper/gradle-wrapper.properties`). The wrapper jar/script is not committed — if `./gradlew` is missing, install Gradle 8.6 and run `gradle wrapper` once, or invoke `gradle :app:assembleDebug` directly.

## Publishing the APK to the live site

### Automatic (CI — the normal path)

The GitHub Actions workflow `.github/workflows/android-apk.yml` rebuilds the debug APK on every push to `main` that touches `app/**`, `version.properties`, or the Gradle config. It then commits the result to `static/downloads/dotm-wireless.apk`, so the live site's `/download/android` page (version, size, SHA-256) always matches the shipped bytes with no manual step. It can also be run on demand from the Actions tab (workflow_dispatch).

To ship a new release: bump `VERSION_NAME` / `VERSION_CODE` in `version.properties`, push to `main`, and CI does the rest.

### Manual (fallback)

Copy the built APK into the Flask `static/downloads/` directory and commit it:

```bash
cp app/build/outputs/apk/debug/app-debug.apk static/downloads/dotm-wireless.apk
git add static/downloads/dotm-wireless.apk
git commit -m "release: Android v$(grep VERSION_NAME version.properties | cut -d= -f2)"
```

The download page at `/download/android` automatically reads:

- `version.properties` for the version string
- The APK file's bytes for the SHA-256 checksum and size

No code change is needed for a new release — bump `VERSION_NAME` / `VERSION_CODE` in `version.properties` and push; CI rebuilds and replaces the APK automatically.

## Versioning

Edit only `version.properties`:

```properties
VERSION_NAME=1.0.1
VERSION_CODE=2
```

`VERSION_CODE` must increase monotonically. `VERSION_NAME` is the human-facing string shown on the download page and inside the app's User-Agent header.

## App behavior

- Loads `https://gorse.dotmobile.app` (the production site) full-screen.
- Hardware **back button** navigates the WebView history; only exits the app when there is no history to pop.
- Shows a **bundled offline page** (`app/src/main/assets/offline.html`) when the device has no network or the page fails to load.
- Sends `X-App-Version` and `X-Build-Number` headers on API calls (see `EsimManager.kt`) so the backend can log usage in `app_client_versions`.

## Release signing (out of scope for sideload)

The debug APK is signed with the auto-generated debug keystore — fine for sideloading but **not** acceptable for the Play Store. To create a release APK you'll need your own keystore and a `signingConfigs` block in `app/build.gradle.kts`. That work is intentionally not part of the download-page task.
