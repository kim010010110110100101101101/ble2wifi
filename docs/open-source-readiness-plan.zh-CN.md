# 开源化收尾清单（2026-12-23）

> [English](open-source-readiness-plan.md) | **简体中文**

> **语言说明（当前运行时）**：CLI/工具（`serve-profile`、`capture-cli`、`sdk-selfcheck`、`real-device-preflight` 等）默认输出英文；`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN` 可切换简体中文（内置数据名保持英文）。Electron 与 iOS Demo 默认英文界面，可在界面内切换简体中文。下文计数与状态均为 2026-12-23 历史记录。

依据上一轮 review 的结论，按以下顺序逐项实现：

1. **hooks/Pack 加载入口（Electron + CLI）**
2. **通用抓包导入/回放**
3. **SDK 缺口清单与兼容性自检**
4. **真实目标 App / 硬件验收**
5. **LICENSE、CI、正式包发布、英文 README**

## 1. hooks/Pack 加载入口

- Pack 模块契约：ESM 默认导出 `{ id?, name?, description?, category?, profile, hooks? }`；`profile.id` 为设备 ID；`hooks` 支持 `onConnect/onSubscribe/onWrite/onRead/onDisconnect/onDescriptorRead/onDescriptorWrite`。
- `simulator/pack-loader.mjs`：`loadPackFile(path)` 动态导入并校验 profile/hooks；错误信息包含文件路径。
- CLI：`serve-profile.mjs` 新增可重复 `--pack <file.mjs>`，可与 `--profile` 混用；多设备时每个设备保留自己的 hooks；`--check` 校验 Pack；输出包含 hooks 数量。
- server：`startSimulator({devices:[{profile,hooks}, ...]})` 每设备独立 hooks（不改变旧 `device`/`devices` 行为）。
- Electron：设备库加载外部 Pack（文件选择/导入），Pack 出现在设备库并可启动，hooks 在运行中生效；可在本次会话加载，或持久化到库目录；不把 hooks 序列化进 `devices.json`。
- 测试：pack-loader、CLI `--pack`（含 hooks 生效）、Electron bridge/UI 入口。

## 2. 通用抓包导入/回放

- 定义 `ble2wifi-capture/v1` JSON 格式（`format`, `version`, `name`, `peripheral?`, `steps[]`，每步 `{op, fields?, result?, events?}`）；不含真实 BLE HCI 抓包解析（边界写入文档）。
- `simulator/capture.mjs`：`validateCapture`、`captureToProfile`（由 scan/discover/read 结果生成可编译 DeviceProfile 草稿：GATT 骨架、properties、值、descriptor）、`replayCapture`（按步骤回放并比对结果/事件）。
- CLI：`simulator/capture-cli.mjs import|replay`；根脚本 `npm run capture:import -- ...`、`npm run capture:replay -- ...`；示例 `examples/custom-device/capture.json`。
- Electron（可选但优先）：设备库“导入抓包”按钮把 capture 转为 Profile 草稿；或提供可复用 backend action。
- 测试：capture 校验、import 生成 profile 可编译、replay 示例通过、错误 capture 报错。

## 3. SDK 缺口清单与兼容性自检

- `docs/sdk-coverage.md` + `sdk-coverage.json`：iOS/Android 已支持 API/回调/常量、明确未支持/仅本地 mock/无事件源项、Hook 范围限制。
- `scripts/sdk-selfcheck.mjs`：扫描宿主 App 源文件（Android Java/Kotlin、iOS Swift/ObjC），按 manifest 报告 supported / unsupported / unknown 的 BLE API 使用；可选 `--json`；支持 `--platform`、`--path`；退出码可判定是否有不支持项。
- 附带 integration checks（Android `dev.ble2wifi.hook` / `ble2wifi.packages`；iOS Pod/import 提示）与 docs。
- 测试：fixture 扫描（支持/不支持/未知），根脚本 `npm run selfcheck:sdk -- ...`；用 Demo App 试跑。

## 4. 真实目标 App / 硬件验收

- `docs/real-device-acceptance.md`：真机/目标 App 验收矩阵、步骤、证据采集、通过标准、记录模板；明确当前环境可做与不可做。
- `scripts/real-device-preflight.mjs`：检测 adb 设备、iOS 设备/签名/模拟器、构建产物、端口等，输出就绪报告。
- 当前环境只有 iOS 真机（xcrun devicectl 可见）与 iOS 模拟器，无 Android 真机，也没有外部真实目标 App；若可行仅做 iOS Demo 真机/模拟器验证，否则如实记录 blocked，不伪造通过。
- 目标：完成可执行验收清单 + 预检工具 + 环境实测记录；真实硬件验收结果如实标注。

## 5. LICENSE、CI、正式包发布、英文 README

- `LICENSE`（Apache-2.0）、`NOTICE`、`THIRD_PARTY_NOTICES.md`；包/ Podspec / Maven 元数据补齐 license/repository/description/author。
- `README.en.md` 英文主文档；根 README 加语言切换与开源章节。
- `.github/workflows/ci.yml`：Node（simulator/electron/check/UI）、Swift、Android 构建；`.github/workflows/release.yml`：tag 触发构建/打包/Release 草稿（无凭据不真实发布）。
- 正式包：`simulator` 可 `npm pack`；Electron 可 package；Podspec 元数据完整；Android Maven POM 元数据完整；提供 `scripts/release-check.mjs` 验证；本地生成发布产物并验证内容。
- 无 git remote / 无 registry 凭据：无法实际 push/npm publish/Maven Central 发布；交付可发布配置与本地包验证，报告中明确。

## 验收（2026-12-23 完成）

- [x] 1 Pack loading：CLI `--pack`（含 hooks/多设备/symlink bin）、`pack-loader`、Electron 设备库导入 Pack + 只读/会话级/hooks 生效；`examples/hooks-pack` 6 checks。
- [x] 2 Capture import/replay：`ble2wifi-capture/v1`、`captureToProfile`、`replayCapture`、CLI、示例 capture、Electron 导入抓包草稿；30 项测试。
- [x] 3 SDK coverage/selfcheck：`sdk-coverage.json` + `docs/sdk-coverage.md` + `scripts/sdk-selfcheck.mjs`（126 rules）+ 11 项测试；Demo 210 supported / 21 localOnly / 0 unsupported / 0 unknown。
- [x] 4 Real device acceptance：37 用例手册 + `real-device-preflight.mjs` + 实测记录；iPhone 16 上 4 次 Demo smoke PASS；真实目标 App / Android 真机 BLOCKED（如实记录，不伪造）。
- [x] 5 Release readiness：Apache-2.0 LICENSE/NOTICE、README.en、CI/release workflows、包/Podspec/Gradle 元数据、release-check 25 PASS、本地 npm pack/Electron package/pod lint/Gradle build 验证；未 push/publish（无 remote/凭据）。
- [x] 全量测试：simulator 191、Electron 79、UI 41、Swift 13（合计 324），tools 11，check 80 JS；Android 本轮 Gradle build（未重跑模拟器 smoke，引用上轮 41+9+Echo）。

## 最终结果摘要

- 新增/更新测试：simulator 151→191（+40），Electron 75→79（+4），UI 37→41（+4），tools +11；全部通过。
- 交付文档：`docs/hooks-and-packs.md`、`docs/capture-format.md`、`docs/sdk-coverage.md`、`docs/real-device-acceptance.md`、`docs/real-device-acceptance-results.md`、`README.en.md`、`CONTRIBUTING.md`、`SECURITY.md`、`CHANGELOG.md`。
- 仍需远程/凭据/人工：GitHub remote/push/tag、真实 GitHub Actions、npm publish、Maven 远端、pod trunk push；外部真实目标 App 与 Android 真机验收。
- 项目仓库为 `https://github.com/kim010010110110100101101101/ble2wifi`。

## 独立审查修复（round4-reviewer）

- P1：修正 `docs/capture-format.md` 两处“未提供 Electron UI 导入抓包”旧表述；Pack 导入前加 `window.confirm`（提示主进程执行任意 Node 代码）；补仓库根 `BLE2WiFi.podspec` 符号链接并在临时 git tag 仓库实测 `pod install` 成功（`scripts/release-check.mjs` 增加 root podspec 断言）。
- P2：`serve-profile --check` 现在校验重复 deviceId/address（+1 测试，simulator 191）；复制 Pack 时提示“仅复制 profile、不含 hooks”；文档明确 hooks 必须同步；新增 `simulator/README.md`（npm 包内）；`--check` 摘要改为 `Profile / Pack 校验通过`（当时为中文输出；现默认英文为 `Profile / Pack validation passed (N)`，中文模式 `--lang zh-CN` / `BLE2WIFI_LANG=zh-CN` 仍输出 `Profile / Pack 校验通过（N 个）。`）。
- 未处理/保留：`pelican-bicycle.html` 为无关未跟踪文件，未提交；真实目标 App/Android 真机仍 BLOCKED；无 remote/凭据，未实际发布。

## 按开源 review 的 Round 5 修复（2026-12-23 后续）

- **已修**：模拟器分片写累计上限与 pending 清理、`--host localhost/::1` 与 IPv6 端点、抓包回放省略 `ws://` 的主机名；iOS/Android 单请求超时仅失败该请求；ObjC `CBDescriptor` 映射与 Simulator Demo 构建；Android 28 项 JVM 测试、308/308 API 表面审计、模拟器 smoke 驱动与 CI 集成；npm tarball/AAR/Hook JAR 内法律文件与干净安装烟测；发布检查增加 tag 与 HEAD/树校验、PII/本机路径扫描；验收文档实名/邮箱/Team ID/证书 ID/UDID/描述文件 UUID/设备名/IP 脱敏；新增行为准则、支持、Issue/PR 模板、CODEOWNERS、RELEASING 手册与 CI 门禁；版本升至 `0.1.1`，删除过期 `v0.1.0` tag 并以 `v0.1.1` 替代。
- **Git 历史/tag 已处理**：15 个既有提交作者/committer 重写为项目身份，历史中的旧版未脱敏记录已替换，旧 refs/original 与对象已清理；删除过期 `v0.1.0` tag，发布修复使用 `v0.1.1` tag（仅本地，未 push）。
- **仍需外部条件/后续**：真实 GitHub 仓库地址、remote、push、Actions 实跑、npm/Maven/Pod 发布与签名凭据；真实目标 App + Android 真机验收；Windows 原生 e2e 与安装包/英文 UI/核心文档翻译；抓包自动录制、图形化行为编辑、Pack 持久化策略等产品增强。
