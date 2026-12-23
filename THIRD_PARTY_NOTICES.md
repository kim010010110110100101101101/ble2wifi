# Third-Party Notices

BLE2WiFi itself is licensed under the Apache License, Version 2.0 (see `LICENSE` and `NOTICE`).
This file lists the principal third-party components used by the repository, their licenses and where
they apply. It is informational: each component remains under its own license, and the complete
license text shipped with that component governs. Full transitive trees can be inspected with
`npm ls --all` (JavaScript) and `./gradlew -p sdk dependencies` (Android).

Repository URL references assume `https://github.com/ble2wifi/ble2wifi`. Replace them if the
project is hosted elsewhere; this does not change any license terms.

## Runtime and distributed components

### JavaScript / Electron desktop

| Component | Version | License | Copyright / project | Used by |
| --- | --- | --- | --- | --- |
| [ws](https://github.com/websockets/ws) | 8.21.0 | MIT | Copyright (c) 2011 Einar Otto Stangvik; 2013 Arnout Kazemier and contributors; 2016 Luigi Pinca and contributors | Simulator WebSocket server (runtime dependency of `ble2wifi-simulator` and the desktop app) |
| [lucide-static](https://lucide.dev) | 1.77.0 | ISC | Copyright (c) 2026 Lucide Icons and Contributors | Desktop UI icons (runtime dependency of `ble2wifi-desktop`) |
| [Electron](https://github.com/electron/electron) | 45.4.1 | MIT | Copyright (c) Electron contributors; Copyright (c) 2013-2020 GitHub Inc. | Desktop runtime when packaged; a dev dependency in `electron/` |
| BLE2WiFi Simulator (`ble2wifi-simulator`) | 0.1.0 | Apache-2.0 | BLE2WiFi contributors | Local workspace dependency of the desktop app |

A packaged Electron app also redistributes Electron/Chromium and Node.js. Their own license and
third-party notice files are produced by Electron and by `@electron/packager` inside the packaged
application; they are not repeated here.

### Android

The runtime AAR and the Gradle hook plugin resolve the following at build time; they are not
shaded or vendored by this repository. Consumers receive them through normal Gradle dependency
resolution.

| Component | Version | License | Copyright / project | Used by |
| --- | --- | --- | --- | --- |
| [OkHttp](https://square.github.io/okhttp/) | 4.12.0 | Apache-2.0 | Copyright 2019 Square, Inc. | `dev.ble2wifi:runtime` (`implementation`) |
| [Okio](https://square.github.io/okio/) | 3.6.0 | Apache-2.0 | Copyright 2019 Square, Inc. | Transitive runtime dependency of OkHttp |
| [Kotlin standard library](https://kotlinlang.org) | 1.8.21 | Apache-2.0 | Copyright 2010-2023 JetBrains s.r.o. and Kotlin Programming Language contributors | Transitive runtime dependency of OkHttp |
| [ASM](https://asm.ow2.io) (`asm-commons`, `asm`, `asm-tree`) | 9.7 | BSD-3-Clause | Copyright (c) 2000-2011 INRIA, France Telecom; 2011-2023 ASM contributors | `dev.ble2wifi.hook` plugin runtime (`implementation org.ow2.asm:asm-commons:9.7`) |

The Android Demo APK includes the runtime AAR and its resolved OkHttp/Okio/Kotlin dependencies;
the hook plugin runs at build time and is not packaged into the APK. The AAR/plugin JAR do not
bundle AndroidX, Kotlin or other support libraries beyond the listed dependencies.

### iOS

The iOS SDK (`BLE2WiFi` CocoaPod / Swift package) has **no third-party runtime dependencies**.
It links only Apple system frameworks: `CoreBluetooth`, `Network` and `Foundation`.
CocoaPods is a build/integration tool (MIT); Xcode, Swift and the iOS SDK are Apple toolchains and
are not redistributed by this project.

### Android SDK / build tooling (not redistributed)

| Component | Version | License | Used by |
| --- | --- | --- | --- |
| [Gradle](https://gradle.org) (wrapper) | 8.13 | Apache-2.0 | Android SDK and Demo builds |
| [Android Gradle Plugin](https://developer.android.com/build) | 8.9.2 | Apache-2.0 | SDK modules and Demo; `compileOnly` API for the hook plugin |
| Android SDK Platform 35 / build-tools 35 | 35 | Android SDK Terms and Conditions | Compilation only |

## Build, test and development-only dependencies

These are not part of the published simulator package and are not redistributed in runtime
artifacts (Electron itself is the exception noted above for packaged desktop builds).

| Component | Version | License | Used by |
| --- | --- | --- | --- |
| [ESLint](https://eslint.org) | 9.39.5 | MIT | Lint for `simulator/` and `electron/` (dev dependency) |
| [@eslint/js](https://www.npmjs.com/package/@eslint/js) | 9.39.5 | MIT | ESLint flat-config preset (dev dependency) |
| [globals](https://github.com/sindresorhus/globals) | 17.15.1 | MIT | ESLint environment globals (dev dependency) |
| [Ajv](https://ajv.js.org) | 8.20.0 | MIT | JSON Schema validation in simulator schema tests (dev dependency) |
| [Playwright / @playwright/test](https://playwright.dev) | 1.65.1 | Apache-2.0 | Desktop UI and native Electron end-to-end tests (dev dependency; browsers downloaded separately) |
| [@electron/packager](https://github.com/electron/packager) | 20.3.0 | BSD-2-Clause | Packaging the Electron app (`npm run package`) (dev dependency) |
| [Electron](https://github.com/electron/electron) | 45.4.1 | MIT | Desktop runtime and native end-to-end tests (dev dependency) |

Common transitive build-only packages include `argparse` (Python-2.0), `eslint-scope`/`espree`/
`esrecurse`/`estraverse`/`esutils`/`uri-js` (BSD-2-Clause), `esquery`/`fast-uri` (BSD-3-Clause),
`eslint-visitor-keys` (Apache-2.0), `flatted`/`glob-parent`/`minimatch`/`which`/`isexe` (ISC), and
`glob`/`graceful-fs`/`lru-cache`/`minimatch`/`path-scurry` (BlueOak-1.0.0). See the lockfiles for
the exact resolved versions.

## License texts

- Apache License 2.0: <https://www.apache.org/licenses/LICENSE-2.0>
- MIT: <https://opensource.org/license/mit>
- ISC: <https://opensource.org/license/isc-license-txt>
- BSD-2-Clause: <https://opensource.org/license/bsd-2-clause>
- BSD-3-Clause: <https://opensource.org/license/bsd-3-clause>
- BlueOak-1.0.0: <https://blueoakcouncil.org/license/1.0.0>

Exact copyright lines and full texts are distributed in each dependency package (for example
`node_modules/<package>/LICENSE`) and in the Gradle cache metadata. If a dependency is updated,
re-check its license and update this file and `scripts/release-check.mjs` expectations.
