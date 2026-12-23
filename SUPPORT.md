# Support

BLE2WiFi is a local development and integration-testing tool, currently at a pre-1.0 stage.
Use the following channels so questions and reports are handled consistently:

| Need | Where to go |
| --- | --- |
| Setup, DeviceProfile, CLI, desktop or SDK usage | Read the English [README.md](README.md) or Chinese [README.zh-CN.md](README.zh-CN.md), then open a GitHub Discussion or Issue |
| Reproducible bug | Open a bug report using the project issue template and include the requested environment details |
| Security vulnerability | Follow [SECURITY.md](SECURITY.md); do **not** open a public issue |
| Conduct concern | Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) |
| Real-device acceptance | Follow [docs/real-device-acceptance.md](docs/real-device-acceptance.md) and record actual results; do not mark unrun cases as passed |

## Supported versions

Security and correctness fixes target the latest `0.1.x`/current released line and `main`.
Older pre-releases are not maintained. A platform or SDK API is supported only as documented in
[docs/sdk-coverage.md](docs/sdk-coverage.md); everything else is out of scope unless added by a
future release or pull request.

## Before asking a question

1. Re-run the relevant documented command from [README.md](README.md#testing) (or the Chinese
   [README.zh-CN.md](README.zh-CN.md#运行测试)) and keep the
   full output.
2. Check the stated capability boundaries: real RF/HCI, SMP/system pairing, background BLE and
   real ATT MTU/prepare-execute segmentation are intentionally out of scope.
3. Redact tokens, personal data, device identifiers, hostnames, IPs and proprietary captures.
4. Include OS, Node/Xcode/JDK/Android SDK versions, app/SDK version, simulator mode and a minimal
   profile or capture when possible.

The project has no paid support or guaranteed response SLA. Commercial users should keep a local
fork or pin a tested release.
