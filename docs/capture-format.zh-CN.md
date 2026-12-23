# ble2wifi-capture/v1：通用抓包导入 / 回放

> [English](capture-format.md) | **简体中文**

> **输出语言**：`node simulator/capture-cli.mjs` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。示例数据名（如 `Custom Sensor`）在两种语言下都保持英文。

`ble2wifi-capture/v1` 是 **BLE2WiFi WS v1 JSON 会话的转写**。它把一次 WebSocket 联调里的
请求、result 和事件保存成可重复回放的 JSON，并可由录制结果生成 DeviceProfile v3 草稿。

实现位置：

- [`simulator/capture.mjs`](../simulator/capture.mjs)：`validateCapture`、`captureToProfile`、`replayCapture` 与 `CaptureError`
- [`simulator/capture-cli.mjs`](../simulator/capture-cli.mjs)：`import` / `replay` 命令行
- [`examples/custom-device/capture.json`](../examples/custom-device/capture.json)：配合 `examples/custom-device/device-profile.json` 的完整可回放示例
- [`simulator/capture.test.mjs`](../simulator/capture.test.mjs)：校验、导入、回放与 CLI 测试

## 边界：这不是 btsnoop / HCI 抓包

- 本格式**不是** btsnoop、HCI、ATT 或 radio 层抓包，不读取 `.pcap` / `.pcapng` / `.btsnoop` 文件；
  也不还原 RF 时间线、重传、连接参数或真实时延。要导入这些格式，需要自行转换成下面的步骤结构。
- 仅表达本仓库 WS v1 协议的 JSON 帧：请求 `{v:1, kind:"request", id, op, ...fields}`、
  result `{v:1, kind:"result", id, ok, ...}`、事件 `{v:1, kind:"event", event, ...}`。
- 一份抓包 = 一个 endpoint、一条连接的线性步骤序列；不支持多设备并发或乱序并行。
- 回放只保证**顺序**，不重放录制时的真实耗时；`timeoutMs` 是每次等待的上限。
- 没有内置自动录制器（见“如何产生”）；Electron 设备库提供“导入抓包”按钮，把 capture 转为未保存的 GATT 骨架草稿（见“当前限制”）。

## 顶层结构

```json
{
  "format": "ble2wifi-capture",
  "version": 1,
  "name": "Custom Sensor",
  "peripheral": {
    "name": "Custom-Sensor",
    "address": "02:00:00:00:00:A0",
    "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10"
  },
  "steps": [
    { "op": "scan.start", "fields": { "scanId": "scan-1", "serviceUuids": ["FFE0"] },
      "result": { "ok": true },
      "events": [{ "event": "scan.result", "name": "Custom-Sensor", "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10", "address": "02:00:00:00:00:A0", "rssi": -52 }] },
    { "op": "connect", "fields": { "connectionId": "c1", "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10" },
      "result": { "ok": true, "mtu": 64, "maxWriteLength": 64 } },
    { "op": "discover", "fields": { "connectionId": "c1" }, "result": { "ok": true, "services": [ /* … */ ] } },
    { "op": "read", "fields": { "connectionId": "c1", "serviceUuid": "FFE0", "characteristicUuid": "FFE3" },
      "result": { "ok": true, "value": "GDc=" } }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `format` | 是 | 固定为 `ble2wifi-capture` |
| `version` | 是 | 固定为数字 `1`（当前仅支持 v1） |
| `name` | 是 | 1–64 个字符的抓包名称；也是生成 profile 的默认 `name` |
| `peripheral` | 否 | `{ name?, address?, deviceId? }`，仅这三个键；地址为合法 MAC，deviceId 为 UUID。未写时由 `scan.result` 推断 |
| `steps` | 是 | 非空数组，见下 |

校验是严格的：未知顶层键、未知 step 键、未知 `peripheral` 键都会被拒绝；错误信息带 `capture.steps[i].xxx`
形式的路径，`CaptureError.code === 'CAPTURE_INVALID'`。`validateCapture(capture)` 返回规范化后的深拷贝（不修改入参），
校验失败抛错。

### step

```json
{
  "op": "read",
  "fields": { "connectionId": "c1", "serviceUuid": "FFE0", "characteristicUuid": "FFE3" },
  "result": { "ok": true, "value": "GDc=" },
  "events": [{ "event": "notification", "characteristicUuid": "0000ffe1-0000-1000-8000-00805f9b34fb", "value": "ARg3AA==" }]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `op` | 是 | WS v1 请求操作，见下方白名单 |
| `fields` | 否 | 合并进请求的字段（不含 `v` / `kind` / `id` / `op`；这 4 个是保留字段） |
| `result` | 否 | 记录下来的 result 载荷；若出现必须含布尔值 `ok`，可含 `value` / `mtu` / `maxWriteLength` / `services` / `error` / `gattStatus` 等 |
| `events` | 否 | 记录的事件数组；每项必须有非空字符串 `event`，其余字段任意 JSON、可只写子集 |

`op` 白名单（与 `simulator/server.mjs` 的 WS v1 一致）：

`scan.start`、`scan.stop`、`connect`、`disconnect`、`discover`、`read`、`write`、`subscribe`、
`pair`、`descriptor.read`、`descriptor.write`、`indication.ack`、`mtu.request`。

`fields`、`result`、`events` 里的任意嵌套值必须是 JSON 值（不允许 `undefined`、函数、NaN、循环引用）。
请求帧由回放器补齐：`{ v: 1, kind: "request", id: "capture-<n>", op, ...fields }`，`id` 在一次回放中唯一。

## 回放匹配规则

- **result 子集深度比较**：把期望的 `step.result` 与实际 result 帧分别去掉外层 `v` / `kind` / `id` 后比较
  （即使录制时把它们粘进来也不会比较）。期望对象里的每个键都必须存在且相等；实际对象可以有多余键。
  **数组要求等长并逐项递归子集匹配**（不是前缀或无序包含）——例如 `services` 应完整录制。
  原始值（字符串 / 数字 / 布尔 / null）严格相等。
- `step.result` 只写 `{ "ok": true }` 是合法的：仅断言成功；也可以加任意字段（如 `value`、`gattStatus`）。
- **预期失败**：写 `result: { "ok": false, "gattStatus": 2 }` 即可断言错误返回；`error` 文本也可作为子集字段。
- **没有 `step.result` 的步骤**：仍会发送请求并等待 result；若实际 `ok !== true` 则以
  `REPLAY_UNEXPECTED_RESULT` 失败（错误信息带服务端 `error` 文本）。
- **事件**：按 `step.events` 的声明顺序逐个等待并做同样的子集匹配（`event` 字段参与普通比较）。
  事件可能早于 result 到达：回放器从连接建立起把全部 `kind: "event"` 帧缓冲到队列，匹配时按到达顺序取最早命中项。
  未声明的事件可以存在（不计失败，`summary.unmatchedEvents` 会统计）；声明的每个事件都必须匹配。
  不要求等待任何未声明事件。
- **超时**：`timeoutMs`（默认 `5000`）分别用于建连、每个 result 等待和每个事件等待。超时信息会包含
  第几步、什么 op、等待的是 result 还是哪个事件。事件超时若队列中有同名事件但字段不同，会给出
  `$.field 期望 X，实际 Y` 的差异提示（例如 `$.name 期望 "Nope"，实际 "Custom-Sensor"`）。
- 匹配失败抛 `CaptureError`：带 `code`、`stepIndex`（**从 0 起**）、`op`、`path`（如 `$.value`）、`expected`、`actual`；
  `message` 中的“第 N 步”按 **1 起** 显示。

## 如何产生抓包

目前没有自动录制器（也不解析 HCI）。可以直接从一次 WS v1 会话手工摘录，步骤很简单：

1. 用任意 WS v1 客户端连接模拟器（[`examples/custom-device/smoke.mjs`](../examples/custom-device/smoke.mjs) 是一个可参考的调用顺序）；
2. 你发出的每条请求：记 `op` 和字段（去掉 `v` / `kind` / `id` / `op`）为 `{ op, fields }`；
3. 收到对应 result 后，把要断言的结果字段（至少 `ok`）放进 `step.result`；
4. 把要断言的事件（如 `scan.result`、`notification`）按到达顺序放进 `step.events`，**只保留关注字段即可**；
5. 顶层填 `format` / `version` / `name`，可选 `peripheral`；写好后运行 `replay` 自检。

简化时可以直接把整帧 result / event 对象粘进 `result` / `events`（`v` / `kind` / `id` 不参与比较；
`events` 项的 `event` 必须有）；但 `fields` 请只放请求的业务字段，不要包含 `v` / `kind` / `id` / `op`。

> 回放是有状态的：请从与录制时相同的初始状态开始。例如示例的 `read FFE3` 期望初始值 `GDc=`，
> 若在同一台设备已经写入温度后重放，会得到 `Gjc=` 并如实报 mismatch。

## 导入为 DeviceProfile v3 草稿

### CLI：`import`

```sh
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json --out /tmp/custom-profile.json
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json --out /tmp/custom-profile.json \
  --id custom.sensor-demo --name "Custom Sensor capture import"
```

输出为 DeviceProfile v3 JSON（缩进 2 空格），并打印摘要（id、name、服务/特征/descriptor 数、值与 options）。中文模式（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下上述命令输出：

```text
OK: 已写入 /tmp/custom-profile.json
  抓包: Custom Sensor（8 步）
  profile: custom.sensor-demo — Custom Sensor capture import
  GATT: 1 个服务 / 3 个特征 / 1 descriptor
  值: FFE0/FFE1=01 18 37 00; FFE0/FFE3=1A 37
  options: mtu=64 maxWriteLength=64
```
`--id` / `--name` 可覆盖生成结果；其它身份字段可用 JS API 的 `options` 覆盖（CLI 未暴露 address/deviceId）。

生成规则（`captureToProfile(capture, options?)`）：

- **GATT**：取最后一个带 `result.services` 的 `discover` 步骤。对每个 service / characteristic：
  - `uuid` 规范化为 wire UUID（短 UUID 自动补全）；
  - `properties` 接受数值位掩码（`0x02` read、`0x04` writeWithoutResponse、`0x08` write、`0x10` notify、
    `0x20` indicate 的组合）或属性名数组，统一输出为 `read`、`writeWithoutResponse`、`write`、`notify`、`indicate`
    顺序的数组；未知位/未知属性名/空 mask 会报错；
  - `descriptors`：跳过 `2902` CCCD（模拟器/桥自动合成，profile 不允许声明）；其它 descriptor 输出
    `{ uuid, value: "", readable, writable }`——value 一律为空字符串，`readable` / `writable` 取自 discover 结果
    （缺省时与 compileProfile 一致：readable=true、writable=false）；
  - `value`：取**最后一次**匹配该 service+characteristic 的 `read` 的 `result.value`（base64）或 `notification` 事件的
    `value`（按步骤/事件出现顺序，后出现者优先；notification 未写 serviceUuid 时按 characteristicUuid 匹配），
    转成 DeviceProfile 的十六进制 ValueSpec 字符串（如 `ARg3AA==` → `01 18 37 00`）；没有任何值时写空字符串 `""`。
- **peripheral**：`name` / `address` / `deviceId` 优先取 `capture.peripheral`，否则取匹配的 `scan.result` 事件；
  也会带入 `scan.result` 的 `rssi`、`manufacturerData`、`serviceData`、`txPower`、`appearance`。
  - 仍缺 `deviceId` → `deviceIdForId(profile.id)`；
  - 仍缺 `address` → 按 deviceId 确定性生成一个合法的本地管理单播 MAC（`02:…`）；
  - 仍缺 `peripheral.name` → 使用 profile 的 `name`。
- **options**：仅从 `connect` 的 result 取值：有效的 `mtu`（23–517）与 `maxWriteLength`（1–8192）写入
  `options`；缺失或越界则忽略，二者都没有时整个 `options` 省略（由 compileProfile 用默认值）。
- **id**：`options.id` 优先；否则由 `capture.name`（再 `peripheral.name` / `scan.result.name`）转成
  `[a-z0-9][a-z0-9._-]{0,63}` 的 slug（如 `Custom Sensor` → `custom-sensor`）；
  没有可用 ASCII 名称时退回 `capture-<address hex>` / `capture-<deviceId 前 8 位>` / `capture`。
- **name**：`options.name` 优先，否则 `capture.name`。
- **state** 为 `{}`、**behavior** 为 `{}`（不生成 rules / streams / read 动态读值）。
- 生成后会调用 `compileProfile(draft)` 自检；失败抛 `CaptureError`（`code: 'CAPTURE_PROFILE'`，并用
  `cause` 保留原始错误）。返回的 draft 同时符合 `device-profile-v3.schema.json`。

`options`：`{ id?, name?, address?, deviceId? }`，未知键报错。

注意，生成的是**静态草稿**：`value` 是抓包结束时最后一次读到的值（可能已被抓包中的 write 改变），不是录制开始时的值；
写入命令的效果、通知流、动态读值等需要按 `docs/device-profile-v3.md` 在 profile 中手工补 `state` / `behavior` / `read`。
CCCD 与 descriptor 的读取值不会被还原，仅保留描述符的 readonly 标记。

### JS API

```js
import { readFile } from 'node:fs/promises';
import { captureToProfile, validateCapture } from './simulator/capture.mjs';

const capture = JSON.parse(await readFile('examples/custom-device/capture.json', 'utf8'));
const draft = captureToProfile(validateCapture(capture), { id: 'custom.sensor-demo', name: 'Custom Sensor' });
```

## 回放

### CLI

```sh
# 以下中文输出需在中文模式下运行（--lang zh-CN 或 BLE2WIFI_LANG=zh-CN）；默认英文
# 进程内启动随机端口模拟器（127.0.0.1，随机端口），回放后关闭；成功时打印 PASS 行
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --profile examples/custom-device/device-profile.json --verbose

# 对已启动的模拟器回放（--token 可选，Bearer 鉴权；URL 可省略 ws:// 前缀，根路径自动补 /ble）
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --url ws://127.0.0.1:8765/ble [--token <token>] [--verbose]
```

- `--profile` 与 `--url` 二选一；`--token` 只能配 `--url`；`--timeout <ms>` 覆盖每次等待超时（默认 5000）。
- `--verbose` 会逐步骤打印 `[i/N] op  result 已比对  events=k  …ms`；未声明事件有剩余时也会提示。
- 退出码：**0** 成功；**1** 导入/回放失败（含校验失败、mismatch、超时、连不上）；**2** 参数错误（缺参数、未知选项、冲突组合等）。
- 成功最后一行：`PASS: 回放通过 — <name>（N 步，K 个 result 检查，M 个事件，Tms）`。
- 失败输出 `FAIL: …` 到 stderr（带第几步和字段差异，例如 `FAIL: 第 4 步（read） result 不匹配：$.value 期望 "AAAA"，实际 "GDc="`）；`--help` / `-h` 打印帮助并退出 0。默认英文下对应为 `FAIL: step 4 (read) result mismatch: $.value expected "AAAA", got "GDc="`。
- 安装 simulator npm 包后，同一个 CLI 也以 `ble2wifi-capture` bin 暴露（`ble2wifi-capture import` / `replay`）。

### JS API：`replayCapture(options)`

```js
import { replayCapture } from './simulator/capture.mjs';

const summary = await replayCapture({
  capture,                       // 抓包对象（会先经过 validateCapture）
  url: 'ws://127.0.0.1:8765/ble', // 或 endpoint: url；endpoint 还接受 startSimulator() 返回的 server，或 { url }
  token: undefined,              // 可选：Authorization: Bearer <token>
  timeoutMs: 5000,               // 可选：建连 / 每个 result / 每个事件等待的上限
});
```

`endpoint` 可以是 ws URL 字符串、`startSimulator()` 返回的 HTTP server（自动取端口拼 `ws://127.0.0.1:<port>/ble`）、
`{ url }` 或 URL 对象；`url` 字符串优先（若同时给出）。只接受 `ws:` / `wss:`。

成功返回 summary（失败抛 `CaptureError`，**不返回** 部分 summary）：

```json
{
  "ok": true,
  "name": "Custom Sensor",
  "url": "ws://127.0.0.1:61234/ble",
  "stepCount": 8,
  "resultChecks": 8,
  "eventChecks": 1,
  "unmatchedEvents": 0,
  "elapsedMs": 12,
  "steps": [
    { "index": 0, "op": "scan.start", "resultChecked": true, "eventsMatched": 1, "elapsedMs": 1 }
  ]
}
```

`resultChecks` / `eventChecks` 是实际完成比较的 result 数与匹配到的事件数；`steps[].index` 从 0 起；
`steps[].resultChecked` 表示该步是否有 `step.result` 参与比较；`unmatchedEvents` 是回放结束后仍未匹配的事件数
（不算失败）。`url` 是实际连接的地址（含未指定时默认补的 `/ble`）。

### 错误码

所有库错误都是 `CaptureError`（`name === 'CaptureError'`），常用字段：`code`、`stepIndex`（0 起）、`op`、
`path`（JSON path，如 `$.value`）、`expected`、`actual`、`cause`。

| code | 含义 |
| --- | --- |
| `CAPTURE_INVALID` | 抓包不符合 v1 格式/校验失败（`path` 为 `capture.steps[0].result.ok` 这类路径） |
| `CAPTURE_PROFILE` | captureToProfile 无法由抓包生成合法 profile |
| `REPLAY_OPTIONS` | replayCapture 参数缺失或非法 |
| `REPLAY_CONNECTION` | 建连失败、401/404、连接中途关闭等 |
| `REPLAY_RESULT_MISMATCH` | step.result 子集比较不匹配 |
| `REPLAY_RESULT_TIMEOUT` | 等待 result 超时 |
| `REPLAY_UNEXPECTED_RESULT` | 未声明 result 的步骤收到了 `ok:false` |
| `REPLAY_EVENT_TIMEOUT` | 等待声明的事件超时（带同名事件差异，若有） |

## 完整示例

[`examples/custom-device/capture.json`](../examples/custom-device/capture.json) 针对
[`examples/custom-device/device-profile.json`](../examples/custom-device/device-profile.json) 录制，共 8 步：

1. `scan.start` + `scan.result` 子集（Custom-Sensor / `02:00:00:00:00:A0` / rssi -52 …）
2. `connect`（`mtu: 64`, `maxWriteLength: 64`）
3. `discover`（完整 `services`：FFE0 下 FFE1/FFE2/FFE3，含 2901 descriptor）
4. `read FFE3` = `GDc=`（初始 24/55）
5. `read FFE1` = `ARg3AA==`（初始遥测帧）
6. `write FFE2` = `ARo=`（01 1A：把温度设为 26）
7. `read FFE3` = `Gjc=`（26/55）
8. `disconnect`

示例没有 `subscribe`，因此不会产生需要严格等待的 stream 通知；回放后设备 `temperature` 为 26。
`captureToProfile(示例)` 会得到 id `custom-sensor` 的草稿：1 个服务 / 3 个特征 / 1 个 2901 descriptor，
`options: { mtu: 64, maxWriteLength: 64 }`，FFE1=`01 18 37 00`、FFE2=`""`、FFE3=`1A 37`，可通过 `compileProfile`。

```sh
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --profile examples/custom-device/device-profile.json --verbose
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json \
  --out /tmp/custom-profile.json --id custom.sensor-demo --name "Custom Sensor capture import"
```

以上 replay/import 示例在默认英文模式下输出英文摘要与 `PASS: replay passed — Custom Sensor (8 steps, 8 result checks, 1 events, 10ms)`；本文引用的中文输出请加 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN` 复现（数据名保持英文）。

如果根目录配置了脚本，也可写成 `npm run capture:replay -- --capture … --profile …`、
`npm run capture:import -- --capture … --out …`（以实际根 package.json 为准）。

## 当前限制 / 未做

- Electron 设备库“导入抓包”只生成未保存的 GATT 骨架草稿（含当前值），不会自动补充 behavior、不会保存；也可经 CLI 或 `captureToProfile()` 生成 profile 后再走设备库“导入 JSON”。
- 没有自动录制器、没有从 Electron 联调台一键导出 capture 的按钮。
- 不生成 `state` / `behavior` / `read` 动态值 / `faults`；write 的结果也不改写初始 value。
- 不还原 descriptor 的读取值（统一空串）、不声明 CCCD、不保存鉴权 token。
- 回放假设从录制时的初始状态出发；不能在同一已改动状态的设备上直接重放初始读值断言。
- 仅 WS v1 已知 op（白名单）；不兼容任意自定义 op 或其他 BLE 桥协议。
