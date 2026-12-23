# Security Policy

## Supported versions

BLE2WiFi is pre-1.0. Security fixes are made on the latest `0.1.x` line and `main`; older
prereleases are not maintained. Always test with the latest revision.

## Reporting a vulnerability

Please do **not** open a public issue for suspected vulnerabilities or include exploit details in
public discussions.

1. Use GitHub's private vulnerability reporting for this repository (the **Security** tab →
   **Report a vulnerability** / Security Advisory) when available. For the assumed canonical
   repository this is <https://github.com/ble2wifi/ble2wifi/security/advisories/new>.
2. If private reporting is not enabled, contact the maintainers through the private contact
   channel listed on the repository profile or in the latest release notes.
3. Include the affected component and version, environment (OS, Node/Xcode/JDK), a minimal
   reproduction, impact and any suggested mitigation. Redact tokens and private device data.

Maintainers will acknowledge reports on a best-effort basis (typically within a few business
days), investigate and coordinate a fix and disclosure. There is no bug bounty program.

## Scope and security model

BLE2WiFi is a **local development and integration-testing tool**. It is not designed to be
exposed to the public internet or used as production BLE middleware.

- **Plaintext LAN mode**: the WebSocket server defaults to `127.0.0.1`. When bound to a LAN
  address, it requires a Bearer token, but `ws://` traffic and the token are not encrypted.
  Use LAN mode only on an isolated, trusted test network and never expose the port to the
  public internet. Prefer `wss://` with a trusted certificate where transport protection matters.
  A leaked/exposed simulator port can let network peers read or inject simulated BLE traffic.
- **Trusted Packs and JS hooks**: Pack modules and hooks are executed as local JavaScript with
  full Node.js/OS privileges. Loading an untrusted Pack is equivalent to running arbitrary code;
  this is by design and is not a vulnerability. Only load Packs you trust.
- **Android hook**: the Gradle plugin rewrites BLE call sites in the package scopes you configure
  (`ble2wifi.packages`). The Demo's Debug manifest permits cleartext traffic for local testing;
  do not reuse that manifest setting in release builds. Release builds do not initialize or apply
  the bridge. Hook/bytecode rewriting is intended for development builds.
- **Electron desktop app**: the renderer loads a sandboxed preload bridge with context isolation;
  Node.js APIs are not exposed to the page. The app reads/writes local mock state and can open a
  WebSocket listener. Do not load modified UI assets from untrusted sources.
- **Committed data and credentials**: the repository contains no production secrets or signing
  keys. CI uses the automatically provided `GITHUB_TOKEN` only for repository reads and (in the
  release workflow) creating a GitHub Release. It does not publish to npm or Maven and does not
  require registry credentials.
- **Simulated BLE is not a security boundary**: pairing/bonding, link encryption and access
  control are mock behaviors for app logic, not real security mechanisms. Do not use them to
  make security decisions.

## Dependency and supply-chain reports

Issues in third-party dependencies should normally be reported upstream; if BLE2WiFi's usage or
configuration makes a dependency issue exploitable here, tell us privately as above. The
principal components and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
