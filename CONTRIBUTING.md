# Contributing to BLE2WiFi

Thanks for helping improve BLE2WiFi! This project is a BLE peripheral simulator, desktop
workbench and iOS/Android SDK bridge for local development and integration testing. Bug reports,
docs fixes, tests and focused pull requests are welcome.

## Ground rules

- Follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report concerns privately as described there.
- By contributing, you agree that your contributions are licensed under the Apache License 2.0
  (Section 5 of [LICENSE](LICENSE)). No separate CLA is required.
- Be respectful and constructive. Keep discussions technical and on topic.
- Only load or share Packs, capture files and mock configurations you are allowed to use.
  Never commit real credentials, tokens, private device data or vendor firmware.
- Report security issues privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Development setup

Requirements:

- Node.js 22.12+ and npm
- iOS: macOS with Xcode and CocoaPods (for `pod install` / Swift tests)
- Android: JDK 17, Android SDK 35 (platform and build-tools) and Gradle Wrapper (8.13, downloaded on first use)

```sh
npm --prefix simulator ci       # simulator dependencies
npm --prefix electron ci        # desktop dependencies (installs local simulator copy)
npm --prefix simulator test
npm --prefix electron test
npm run check                   # node --check + ESLint for both packages
npm run check:tests             # check + both Node test suites
```

Optional suites:

- UI and native Electron end-to-end tests: `cd electron && npx playwright install chromium && npm run test:ui`.
  On Linux without a display, run under `xvfb-run -a`.
- Swift SDK tests: `npm --prefix simulator run test:ios` (macOS/Xcode, starts temporary simulators).
- Android: `cd android && ./gradlew -p sdk publish && ./gradlew -p demo assembleDebug`.
- Release readiness: `npm run release:check` (`node scripts/release-check.mjs`); verify downloaded
  release archives with `node scripts/release-assets-verify.mjs <assets-dir>`.
- Tooling tests and hooks/Pack smoke: `npm run test:tools`, `npm run example:hooks-pack`.

### Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on pushes to `main`, pull requests and
manual dispatch. It has five required jobs — `node`, `ui`, `swift`, `android` and
`android-emulator` — plus `ci-summary`, which writes one result table to the run summary and fails
unless all five pass. [The testing table](README.md#testing) lists the local command for every step;
the `CI jobs` section there maps each job to the commands you can rerun. The Android emulator job
installs simulator dependencies before driving the fixtures and uploads an
`android-emulator-diagnostics` artifact on failure (driver summary, fixture output, logcat and
emulator/adb state). Release workflow reruns for an existing tag are described in
[RELEASING.md](RELEASING.md#rebuilding-or-re-running-an-existing-tag).

The [English README](README.md) is the primary README and the [Chinese README](README.zh-CN.md)
is its translation. Longer design and protocol documents under [`docs/`](docs) and [`protocol/`](protocol)
are English by default, with a Chinese translation alongside each as `*.zh-CN.md`; every guide
starts with an English / 简体中文 switcher. Contributions and corrections to either language are welcome.

### Language and tone

- Write code comments, docstrings and commit messages in English. User-facing UI strings must go
  go through the Electron i18n dictionary (English default + Simplified Chinese). Runtime CLI and
  backend messages are English by default and switch with `--lang zh-CN` / `BLE2WIFI_LANG=zh-CN`
  (Electron follows the UI language through the `setLanguage` IPC). Add every new runtime Chinese
  source phrase to the matching `i18n-messages.mjs` catalog (simulator, electron, scripts) or use
  the shared translator; do not hardcode a second English copy at the call site. Protocol fields,
  op names, status names and command flags stay stable across languages.
- Built-in device/profile/rule names and schema descriptions are English proper data names; do
  not machine-translate user data, mock payloads, capture values or those names when rendering.
- The Swift/ObjC iOS Demo uses `ios/demo/Shared/DemoLocalization` (English fallback plus
  `zh-Hans`; system preference or the in-app Language selector). Keep both language dictionaries in
  sync (`node ios/demo/verify-localization.mjs`).
- Documentation defaults to English at its normal path. Update the matching `*.zh-CN.md` copy when
  you change behavior described there, and keep commands, field names and numbers identical in both.
- Keep error text and log keywords searchable: do not translate protocol fields, op names, GATT/ATT
  status names, command flags or file names.

## Making changes

1. Open an issue or start a short discussion for non-trivial behavior changes.
2. Keep the change focused; avoid unrelated refactors in the same pull request.
3. Add or update tests for the behavior you change. Test fixtures should use temporary
   directories, loopback ports and random tokens; never rely on a real device or external network
   for the default Node suites. Keep test titles in English. The legacy suites run under
   `test-locale.mjs`, which selects `BLE2WIFI_LANG=zh-CN` for unmodified Chinese source assertions;
   new language tests must spawn a child with `BLE2WIFI_LANG` removed to verify the English default
   and with `--lang zh-CN` / `BLE2WIFI_LANG=zh-CN` to verify Chinese.
4. Update affected documentation (for example `README.md` + `README.zh-CN.md`, the matching
   `docs/*.md` + `docs/*.zh-CN.md` pair, and README files inside `electron/`, `ios/`, `android/`),
   and `CHANGELOG.md` for user-visible changes.
5. Run the relevant checks/tests before opening the pull request and include the commands and
   results in the description. State clearly which platform/hardware verification you could not
   perform.

Notes:

- Node packages are ESM (`type: module`); tests use `node --test`. The Electron package imports
  the local simulator through `file:../simulator`; after changing `simulator/` sources, refresh
  `electron/node_modules` (for example `npm --prefix electron ci`, or reinstall the local
  dependency) before running Electron/UI tests.
- Do not commit generated or local files: `node_modules/`, `.build/`, `.swiftpm/`, `build/`,
  `.gradle/`, `electron/out/`, `electron/test-results/`, `electron/playwright-report/`, `Pods/`,
  `DerivedData/`, `local.properties`, logs or archives produced by `npm pack`/Gradle.
- If the canonical repository URL changes, update the manifests, metadata and
  `scripts/release-check.mjs` together.
- Keep generated artifacts out of releases: release workflows build artifacts in CI and never
  execute `npm publish` or Maven deployment (there are no registry credentials in the repository).

## Branches and merging

- Create a focused branch from the current upstream `main`. Use a descriptive name such as
  `feat/capture-preview`, `fix/replay-timeout`, or `docs/profile-examples`.
- Open a pull request into `main` and link the relevant issue or discussion when available. Use a
  draft while work or verification is pending. Record the checks and any limits in the PR template.
- Maintainers merge through GitHub after applicable CI checks pass for the current PR revision,
  required reviews are complete, and review blockers are resolved. Squash is the default for a
  focused PR when enabled. Verify the merge before deleting the topic branch. Submit reverts and
  hotfixes through new pull requests.

## Pull request checklist

- [ ] Tests added/updated for the change, or a clear explanation why none are needed
- [ ] `npm run check` and relevant test suites pass locally
- [ ] Docs and `CHANGELOG.md` updated when behavior or packaging changes
- [ ] No secrets, tokens, personal data or generated build output included
- [ ] Platform limitations and follow-up work are called out in the description

## Maintainer release notes

Versions are kept in sync across `simulator/package.json`, `electron/package.json`,
`ios/sdk/BLE2WiFi.podspec` and the Android Gradle modules (`android/sdk/runtime/build.gradle`,
`android/sdk/hook/build.gradle`), with the root workspace version matching. Tag releases as
`vX.Y.Z` (for example `v0.1.1`). The tag-triggered workflow in
[`.github/workflows/release.yml`](.github/workflows/release.yml) builds the simulator tarball,
desktop package, Android AAR/APK and Swift verification results, then attaches them to a GitHub
Release. Publishing to npm, Maven Central or CocoaPods trunk is intentionally not automated and
requires maintainers to configure the relevant credentials/trusted publishing first.

CocoaPods note: the podspec lives in `ios/sdk/` of this monorepo and resolves sources through brace
patterns for both the local `:path => '../sdk'` layout and a git-tag checkout. For a tagged pod use
`:podspec`/trunk (for example `pod trunk push ios/sdk/BLE2WiFi.podspec`); a bare
`pod 'BLE2WiFi', :git => ...` requires the podspec at the repository root.
