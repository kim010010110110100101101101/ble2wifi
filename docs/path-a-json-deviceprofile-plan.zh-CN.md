# Path A 接入方案：JSON DeviceProfile 自助对接

> [English](path-a-json-deviceprofile-plan.md) | **简体中文**

> **输出语言**：`serve-profile` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。内置示例与 Profile 名称保持存储的英文数据名（如 `Custom Sensor (JSON Example)`）。

日期：2026-12-22。依据：上一轮 review 选定 **路径 A：JSON DeviceProfile** 作为用户对接自己 BLE 协议的主路径。目标是把“写一个 JSON → 校验 → 启动 → App/WS 联调”的链路补成可自助完成的开箱体验；hooks/Pack 仍作为高级路径保留。

## 范围

1. **完整示例**：`examples/custom-device/device-profile.json`（自定义温湿度传感器：多特征、动态读值、stream、写规则、linkState、descriptor、广播扩展、MTU）+ `examples/custom-device/README.md` + 无依赖 WS 冒烟 `smoke.mjs`。
2. **Headless CLI**：`simulator/serve-profile.mjs`，支持 `--profile`（可重复=多设备）、位置参数、`--host`、`--port 0`、`--token`、`--check`、`--help`；LAN 未给 token 时自动生成并打印；启动输出 Endpoint/Device 行。根 `npm run serve` / `npm run example:custom-device`。
3. **后端完整校验入口**：Electron 设备库“校验 JSON”由基础前端校验升级为调用 `bridge.validateDevice(profile)`（`compileDeviceProfile`），返回服务/特征数并显示编译错误；不保存、不改草稿。`actions`/`preload`/`e2e shim` 透传。
4. **Onboarding 文档**：新增 `docs/custom-protocol-guide.md`（适用场景、5 分钟步骤、Profile 写法、CLI、常见坑、App 接入链接）；更新 README、DeviceProfile、Android/iOS 文档中的入口/矛盾/锚点；新增 `docs/path-a-json-deviceprofile-plan.md`。
5. **测试**：`simulator/serve-profile.test.mjs`（参数解析、--check、单/多设备 WS、LAN token）；`electron/e2e/devices.spec.mjs` 增加后端语义校验用例；更新 native preload 断言；示例 smoke 14 checks；全量回归后提交 git。

## CLI 契约

```
node simulator/serve-profile.mjs --profile a.json [--profile b.json ...] [--host 127.0.0.1] [--port 8765] [--token T] [--check]
```

- 未传 `--port` 默认 8765；`--port 0` 随机端口，输出实际 `Endpoint: ws://<host>:<port>/ble`。
- 未传 `--host` 默认 127.0.0.1；非回环且未传 token → 自动生成并输出 `Bearer token: ...`。
- 1 个 profile 用 `startSimulator({device})`，多个用 `startSimulator({devices})`。
- 校验失败/无法读取/非法 JSON → stderr 明确信息、exit 1；参数错误 → usage、exit 2；`--check` 成功时默认（英文）打印 `OK <id> — <name> (N services / M characteristics)` 与 `Profile / Pack validation passed (N).`；中文模式（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）打印 `OK <id> — <name>（N 个服务 / M 个特征）` 与 `Profile / Pack 校验通过（N 个）。`（`<name>` 仍为英文数据名，如 `Custom Sensor (JSON Example)`）。

## 示例 Profile 契约

- `custom.sensor-demo`：FFE0/FFE1 read+notify（遥测 `01 TT HH SEQ`，2901 descriptor）、FFE0/FFE2 write+writeWithoutResponse（`01 TT`/`02 HH`/`03`）、FFE0/FFE3 read（`TT HH`）。
- state：temperature=24, humidity=55, sequence=0；linkState：connections=0。
- stream：telemetry，500ms，subscribe 启动，set sequence add1 mod256，value 4 字节。
- rules：connect 计数；写 01/02 设置 state + 通知 FFE1；写 03 重置 sequence。
- options：mtu=64、maxWriteLength=64；广播 manufacturerData=3412A0B0、serviceData FFE0:01、txPower=-4。
- 示例必须通过 `compileProfile` 与 JSON Schema 校验（通过 CLI --check 与 e2e 覆盖）。

## 验收（2026-12-22 完成）

- [x] simulator npm test → **151 / 151**（含 serve-profile CLI 5 项）
- [x] electron npm test → **75 / 75**；test:ui → **37 / 37**（project 25 + devices 7 + multi 2 + native Electron 3）
- [x] Swift test:ios → **13 / 13**
- [x] Android build + GenericSmoke **41 checks** + GattStatus **9 checks** + 旧 Echo PASS
- [x] `npm run check`（75 JS + 两包 ESLint 0 warning）；`npm run check:tests`（151 + 75）
- [x] `npm run example:custom-device` → **14 checks PASS**
- [x] git commit

## 改动清单

- `examples/custom-device/{device-profile.json,README.md,smoke.mjs}`（新增示例、说明、14 checks WS 冒烟）
- `simulator/serve-profile.mjs`（CLI）+ `simulator/serve-profile.test.mjs`（5 项）
- `simulator/package.json` / 根 `package.json`（serve / example 脚本）
- `electron/bridge.mjs` `validateDevice` + `electron/actions.mjs` + `electron/preload.cjs` + `electron/ui/devices.js` 校验按钮后端化
- `electron/device-bridge.test.mjs`（validateDevice 1 项）、`electron/e2e/devices.spec.mjs`（语义校验 1 项）、`electron/e2e/electron-native.spec.mjs`（preload 断言）
- `docs/custom-protocol-guide.md`（新教程）、`docs/path-a-json-deviceprofile-plan.md`（本计划）
- README / DeviceProfile / protocol / ACCEPTANCE / electron / android / ios 文档更新；修复旧表述与 Android 锚点（`#generic-gatt`）

## 边界（Path A 后仍保留）

- 仍不模拟真实射频/SMP/系统配对/真实 ATT 分段；CRC/加密/复杂脚本需 JS hooks/Pack（当前 Electron 设备库只加载 JSON Profile，不加载 hooks）。
- 图形化行为编辑器未做；多设备时手动通知 UI 禁用；设备库页运行锁仅首台视觉置灰。
- 无通用抓包导入/回放；未拆大文件、无 TypeScript/JSDoc typecheck；Windows/Linux 原生 e2e 未验证。
