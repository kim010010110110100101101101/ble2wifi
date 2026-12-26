# Releasing BLE2WiFi

This checklist is for maintainers. It separates checks that run locally/in CI from actions that
need repository, registry, signing or hardware access. The release workflow builds artifacts and
creates a **draft** GitHub Release; it does not publish to npm, Maven or CocoaPods.

## 0. Before the first public push

1. **Verify the repository and namespace.** The canonical repository is
   `https://github.com/kim010010110110100101101101/ble2wifi`. The Android group ID is
   `dev.ble2wifi`, and Node package names use the `ble2wifi-*` prefix.
2. **Sanitize git history before any public push.** This working repository was sanitized for the
   `0.1.1` preparation: all 15 existing commits were rewritten to author/committer
   `BLE2WiFi contributors <contributors@ble2wifi.invalid>`, the old unredacted acceptance record
   was replaced in prior trees, the old stale `v0.1.0` tag was deleted and original objects were
   pruned. Tracked docs and `scripts/release-check.mjs` guard the current tree. Before pushing to
   a real remote, verify history has no personal data or personal emails:
   ```sh
   git log --all --format='%an <%ae> | %cn <%ce>' | sort -u   # expect only project identity
   git log --all --oneline --decorate                         # no stale v0.1.0 tag or old refs
   git for-each-ref                                           # only intended branches/tags
   ```
   If you add commits with a personal identity or merge an older fork, re-sanitize before pushing
   (e.g. `git filter-repo --mailmap mailmap.txt` or publish a fresh sanitized history). Never push
   old `.git` bundles/tags or backup refs containing pre-sanitization data.
3. **Review repository access, branch protection and private vulnerability reporting** in GitHub
   settings. Keep `.github/CODEOWNERS` current when maintainers change.

## 1. Local/CI gates

Run from the repository root unless noted:

```sh
npm run check                     # node --check + ESLint
npm --prefix simulator test       # simulator/CLI/protocol tests
npm --prefix electron test        # desktop backend tests
npm --prefix electron run test:ui # Playwright + native Electron tests
npm --prefix simulator run test:ios
npm run test:tools                # SDK coverage/selfcheck tests
npm run test:pack                 # pack tarball, install into clean temp project, run both bins/JS API
npm run android:test              # Android JUnit/Robolectric tests (28 tests; needs JDK 17 + Android SDK 35)
npm run android:api-diff          # diff Hook-remapped classes against android-35 android.jar
npm run android:smoke -- --avd <new-avd-name> --create-avd  # emulator runtime smoke (41+9+Echo checks)
npm run check:release             # alias for node scripts/release-check.mjs
```

Android Gradle build from `android/` with JDK 17 and Android SDK 35:

```sh
JAVA_HOME=<jdk17> ANDROID_HOME=<android-sdk> ./gradlew --no-daemon -p sdk publish
JAVA_HOME=<jdk17> ANDROID_HOME=<android-sdk> ./gradlew --no-daemon -p demo assembleDebug
```

`npm run android:test` expects `JAVA_HOME`/`ANDROID_HOME` (or a JDK 17 on `PATH` and the default SDK path).
For CI, `node scripts/android-smoke.mjs --serial emulator-5554 --skip-build --diagnostics-dir smoke-diagnostics`
reuses a running emulator started by `reactivecircus/android-emulator-runner` (the job installs
`simulator` dependencies with `npm --prefix simulator ci` first); the script drives fixtures, APK install,
`adb reverse`, logcat PASS assertions and cleanup. Local smoke runs create a temporary AVD only with
`--create-avd`, never overwrite an existing AVD and delete the one they created. On failure the
`--diagnostics-dir` bundle holds `summary.json`, per-scenario fixture output and logcat, the emulator
log and `adb` device state; CI uploads it as the `android-emulator-diagnostics` artifact together
with an adb/logcat/dumpsys snapshot from after the runner step.

`node scripts/release-check.mjs` must pass. With `--tag vX.Y.Z` it now verifies the tag exists,
points at `HEAD`, matches manifest versions and contains the license/release files; a stale tag
must fail. Also verify the actual built artifacts:

```sh
tar -tzf dist/ble2wifi-simulator-*.tgz | grep -E '(^|/)(LICENSE|NOTICE|THIRD_PARTY_NOTICES.md)$'
unzip -Z1 android/sdk/build/demo-maven/dev/ble2wifi/runtime/<version>/runtime-<version>.aar | grep -E 'assets/licenses/(LICENSE|NOTICE|THIRD_PARTY_NOTICES.md)$'
jar tf    android/sdk/build/demo-maven/dev/ble2wifi/hook/<version>/hook-<version>.jar | grep -E 'META-INF/(LICENSE|NOTICE|THIRD_PARTY_NOTICES.md)$'
```

The release job additionally downloads the uploaded archives into a fresh `release-assets/`
directory, generates `SHA256SUMS`, and runs `node scripts/release-assets-verify.mjs release-assets`
before creating the draft. The script checks every digest, the npm tarball contents/version, the
Android archive's Maven tree (`maven/dev/ble2wifi/...`), the desktop archive layout, and performs a
clean `npm install` of the simulator tarball in a temporary project. You can run the same command
against assets downloaded from a draft release.

## 2. Version and tag

Versions must stay aligned across `package.json`, `simulator/package.json`,
`electron/package.json`, `ios/sdk/BLE2WiFi.podspec`, both Android Gradle modules and lockfiles.

1. Decide the next version (semver). Update all manifests and lockfiles, `CHANGELOG.md`, and
   install snippets in README/docs that name a tag.
2. Submit the changes on a `release/vX.Y.Z` branch and merge the PR following the
   [contribution workflow](CONTRIBUTING.md#branches-and-merging).
3. In a clean checkout of the merged release commit on canonical `main`, create the tag with
   `git tag -a vX.Y.Z -m 'BLE2WiFi vX.Y.Z'` and run `node scripts/release-check.mjs --tag vX.Y.Z`.
4. After the check passes, push the tag to the canonical repository with `git push origin tag vX.Y.Z`
   (assuming `origin` is canonical). Treat published tags as immutable and use a new version for
   corrections.
5. The tag triggers `.github/workflows/release.yml`; review the draft Release notes, assets and
   `SHA256SUMS` before publishing it.

### Rebuilding or re-running an existing tag

Maintainers can rebuild an existing `vX.Y.Z` tag without deleting it: open **Actions → Release →
Run workflow**, select the default branch and enter the tag (for example `v0.1.1`) in the `tag`
input. The workflow checks out that tag explicitly, runs `scripts/release-check.mjs --tag`, rebuilds
the npm, desktop and Android archives, verifies the downloaded assets and creates or refreshes the
**draft** release. A rerun replaces an existing draft for the same tag and refuses to touch an
already published release. The draft assets are:

- `ble2wifi-simulator-<version>.tgz` — npm tarball (pack only; not published);
- `BLE2WiFi-desktop-linux-x64.tar.gz` — unsigned Linux x64 Electron package;
- `BLE2WiFi-android-<version>.tar.gz` — `maven/` repository tree (Runtime AAR, Hook plugin/marker
  and metadata) plus the Debug Demo APK;
- `SHA256SUMS` — digests of the three archives.

Download the draft assets and run `node scripts/release-assets-verify.mjs <dir>` (or check
`sha256sum -c SHA256SUMS`) before pressing **Publish release**. Published tags are never moved.

## 3. Registry publication (manual, credentialed)

These steps are intentionally not automated in `release.yml` and require maintainer-owned
credentials/trusted publishing:

- **npm**: `npm publish --provenance --access public` from `simulator/` after verifying the
  tarball includes `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`, bins and no tests/dev files.
- **Maven Central**: sign the `runtime` AAR and `hook` plugin/marker artifacts with the release
  key and deploy to the chosen staging repository; verify POM metadata, sources jars and the
  `META-INF` license resources. Local `./gradlew -p sdk publish` writes only `demo-maven/`.
- **CocoaPods**: `pod lib lint` then `pod trunk push ios/sdk/BLE2WiFi.podspec` (keep the root
  symlink). Before trunk publication, validate `pod 'BLE2WiFi', :git => '<repo>', :tag => 'vX.Y.Z'`
  in a clean temp Podfile; do not advertise an untagged version.
  On a minimal locale (e.g. `LANG`/`LC_ALL` unset) CocoaPods 1.16.2 + Ruby 3.4 can raise
  `Unicode Normalization not appropriate for ASCII-8BIT`; run with `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`.
  For `0.1.1`, a clean temp Podfile using `:git => 'file://<repo>', :tag => 'v0.1.1'` resolved
  `BLE2WiFi (0.1.1)` and completed `pod install`.
- **Desktop**: sign and notarize macOS builds, and sign/package Windows/Linux artifacts, or ship
  clearly marked unsigned developer archives. Current `npm run package` creates a platform folder,
  not an installer; do not call it a signed installer.

## 4. Hardware and host-App gates

Before claiming a release is validated for a host-App use case, execute the matrix in
[docs/real-device-acceptance.md](docs/real-device-acceptance.md) with the real target App(s) on
both iOS and Android, and archive the results. Demo/simulator runs do not replace that evidence.
At minimum record: real device model/OS, app build, SDK version, pairing/bond behavior, MTU/long
write, descriptors, background/foreground, permission denial/recovery, weak network, and multi-link
load. Keep device identifiers and signatures redacted in the public record.

## 5. Post-release verification

- On a clean machine, follow the README quick start from the published tag/tarball.
- Download the published release assets and check them with
  `node scripts/release-assets-verify.mjs <dir>` (digests, archive layouts, clean tarball install).
- `npm install ble2wifi-simulator@X.Y.Z` in a temp dir and run both CLIs.
- Install the Pod from the tag and SwiftPM from the repository URL; build the Demo.
- Resolve the Android AAR/plugin from the published Maven repository in a fresh sample app.
- Verify the GitHub Release assets/checksums and that security reporting and issue templates work.
- Record known unsupported APIs from [docs/sdk-coverage.md](docs/sdk-coverage.md) in release notes.
