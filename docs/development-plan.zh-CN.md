# BLE2WiFi 后续开发计划

> [English](development-plan.md) | **简体中文**

以 `v0.1.1`（`a5ef759`）为基线。按一名主要维护者估算，安排四个里程碑、共八周。周次从计划启动算起，目标版本和工期随验收结果调整。尽早安排试点 App、真机和签名权限，云端构建、打包和录制原型可与试点准备并行。

## 基线

- Electron 和 CLI 共用 WebSocket 模拟器。`DeviceProfile v3` 描述 GATT、设备行为、通知和故障。iOS / Android SDK 接入宿主 App，Legacy VCI、ELM327 和 ECU 由独立驱动承载。[模拟器入口](../simulator/server.mjs) · [DeviceProfile v3](device-profile-v3.zh-CN.md)
- 基线复跑通过 207 项模拟器测试、89 项 Electron 测试、19 项工具测试和 36 项发布检查，npm tarball 在干净目录安装成功。首轮 GitHub CI 审阅时，Node、桌面 UI 和 Android 构建通过，Swift 排队，Android 模拟器冒烟失败。`v0.1.1` 标签已公开，审阅时 Release 工作流还未留下运行记录。[首轮 CI](https://github.com/kim010010110110100101101101/ble2wifi/actions/runs/51757741886) · [Release 工作流](https://github.com/kim010010110110100101101101/ble2wifi/actions/workflows/release.yml)
- iPhone 16 已完成四次 Legacy Demo 真机冒烟。Android 实体设备、iOS 通用 Profile 真机路径和外部宿主 App 是下一轮验收重点。[真机实测记录](../protocol/ACCEPTANCE.zh-CN.md#iphone-16-demo)

## 里程碑

| 里程碑 | 工期 | 目标版本 | 交付条件 |
| --- | --- | --- | --- |
| M1 · 安装与发布 | 第 1–2 周 | `v0.1.2` | 完整 CI 通过，公开产物可在干净环境安装和运行。 |
| M2 · 双端真机试点 | 第 2–4 周 | `v0.2.0` | 两个移动平台完成同一业务场景，留存真机验收记录。 |
| M3 · 录制回放与多设备联调 | 第 4–6 周 | `v0.3.0` | 一个试点故障可在 CI 回放，多设备手动通知和状态隔离通过验收。 |
| M4 · 稳定性与维护 | 第 7–8 周 | 随后续版本发布 | 形成可重复的稳定性基线，完成一项有回归覆盖的重构和设备库恢复流程。 |

### M1 · 安装与发布

| 任务 | 实施内容 | 验收条件 |
| --- | --- | --- |
| 01 · 修复 Android 云端冒烟 | 在独立 job 中执行 `npm --prefix simulator ci`，失败时收集测试服务输出、`adb logcat` 和模拟器状态。 | 干净 runner 完成 Generic 41 项、GattStatus 9 项和 Legacy Echo。失败日志能定位依赖、模拟器启动或 App 执行阶段。 |
| 02 · 跑通完整 CI | 核对 Swift 首次运行，统一 Node、桌面 UI、Swift、Android 构建和 Android 冒烟的结果入口。 | 同一提交的五个 job 全绿。贡献者能按文档重跑对应命令。 |
| 03 · 打通 GitHub Release | 支持从现有标签手动触发。检出指定标签，校验版本，生成 npm tarball、保留 Maven 目录结构的 Android 归档、桌面归档及 `SHA256SUMS`。 | 指定标签可生成 Release 草稿，维护者可重复运行并核对结果。公开前从干净环境下载、校验并冒烟。 |
| 04 · 验证外部接入 | 分别验证 CLI、桌面端、CocoaPods Git 标签安装，以及独立 Android 工程解析 Runtime 和 Hook。对齐中英文快速开始命令。 | 外部使用者凭公开源码、产物和文档可启动示例，完成一次读写与通知。 |

首个 PR 聚焦任务 01。在干净 Git 快照中，Android 测试服务因缺少 `ws` 报 `ERR_MODULE_NOT_FOUND`。补装依赖后两个测试服务都能启动。用完整云端冒烟确认修复结果。[Android 冒烟 job](../.github/workflows/ci.yml) · [发布手册](../RELEASING.md)

**状态（2026-12-25）**：任务 01–04 已在 `chore/m1-installation-release` 分支实现，并记录于 [M1 验收记录](../protocol/ACCEPTANCE.zh-CN.md)。能证明同一提交五个 job 全绿的 GitHub CI 重跑、`v0.1.2` 版本提升/打标与草稿 release 仍待分支推送后完成。[CI workflow](../.github/workflows/ci.yml) · [Release workflow](../.github/workflows/release.yml)

### M2 · 双端真机试点

| 任务 | 实施内容 | 验收条件 |
| --- | --- | --- |
| 05 · 确定试点 | 选择有源码和 Debug 构建的业务 App，准备 iPhone、Android 实体机和目标 Profile。用 `sdk-selfcheck` 按实际调用整理 SDK 验收项。 | 记录 App 构建、设备与系统、Profile 版本及预期业务结果。 |
| 06 · 跑通主链路 | 双端 Debug 使用同一份 Profile，验证扫描过滤、连接、发现、读写、订阅、通知、业务读回和断开。针对试点缺口补修复与回归用例。 | 双端各在实体机上完成一次完整业务流程，Release 构建走系统 BLE。 |
| 07 · 验证异常与长稳 | 覆盖权限恢复、服务重启、网络切换、前后台、超时与重连。按业务需要补 descriptor、indication、长写和故障注入。 | 双端各完成 30 分钟试跑和 10 次断开重连，业务结果一致，保留脱敏记录。 |
| 08 · 复验 Legacy | 重跑 VCI、ELM327、ECU 和 Echo。把试点发现同步到 SDK 兼容矩阵、自检规则和接入文档。 | 通用能力与 Legacy 回归均通过，每项结果可追溯到构建和设备。 |

等待外部 App 时，可先用仓库 Demo 在实体机上跑通用 GATT 场景。每次验收记录对应的 App 构建和设备。[真机验收矩阵](real-device-acceptance.zh-CN.md) · [SDK 兼容矩阵](sdk-coverage.zh-CN.md)

### M3 · 录制回放与多设备联调

| 任务 | 实施内容 | 验收条件 |
| --- | --- | --- |
| 09 · 单会话录制 | 在 WS 协议入口采集请求、结果和事件，按会话和请求关联。Electron 提供开始、停止、预览和导出，限制大小并清理敏感字段。 | 一次完整联调可导出为 `ble2wifi-capture/v1`。并行步骤超出 v1 表达范围时，界面显示原因。 |
| 10 · 接入回放回归 | 复用现有格式校验、CLI 和匹配规则。明确初始状态，报告失败步骤及实际值与期望值的差异。 | 一个试点问题成为 CI 中的固定回归。本地与 CI 重跑一致，失败时能定位请求或事件。 |
| 11 · 补齐多设备操作 | 在联调台按设备、连接和特征选择手动通知目标。设备库按 `activeDevices` 展示运行状态，对运行中的设备禁用保存与删除。 | 两台设备共享特征 UUID 时，手动通知只到选中连接。断链后目标刷新，设备状态各自独立。 |
| 12 · 完成联调教程 | 提供从导入 Profile、接入 App、录制，到 CLI 回放并接入 CI 的示例，附可公开分享的脱敏录制。 | 使用者按教程可复现示例故障，并把同一回放命令加入自己的 CI。 |

录制首版使用 v1 的单连接、顺序回放。试点中实际遇到的并发时序问题可作为下一版格式的设计依据。[录制格式](capture-format.zh-CN.md) · [现有通知路由](../electron/bridge.mjs)

### M4 · 稳定性与维护

| 任务 | 实施内容 | 验收条件 |
| --- | --- | --- |
| 13 · 建立稳定性基线 | 固定双设备、反复重连、长写和高频通知场景，记录回包延迟、内存、队列长度和活动连接数。 | 用例可重复。断链后，待处理请求、订阅和计时器得到清理。 |
| 14 · 整理改动热点 | 先给请求超时、断连清理和桌面设备状态补契约测试，再从 `BridgeBle.java`、`device.mjs`、`bridge.mjs` 中选一处职责清楚、近期频繁修改的部分拆分。 | SDK 回调、WS 帧和 Legacy 用例均有重构前后的自动化对照。 |
| 15 · 完善设备库恢复 | 保留原子写入，补逐项诊断与恢复入口。显示损坏 Profile 和错误路径，支持导出有效条目。 | 可以按测试步骤恢复一份含损坏条目的设备库。原文件可找回，其余条目可重新导入。 |
| 16 · 扩大发行覆盖 | 按试点用户的平台需求，优先增加 Windows 或 macOS 的原生启动检查与打包。按独立接入的需求排定 npm、Maven Central 和 CocoaPods 的发布顺序。 | 每新增一个发布渠道，都能在干净环境安装并运行，版本和产物可追溯。 |

## 验收与后续排序

- **发布**以完整 CI、标签与版本一致、干净环境安装证据为准。记录提交、工作流和产物位置。
- **试点**以实体机业务结果、异常恢复和脱敏证据为准。每个 SDK 行为修复跟随一个可重复的回归用例。
- **产品扩展**根据试点定优先级。频繁编辑通知流和写规则时优先做结构化表单。跨网络协作有明确需求时验证 `wss://` 部署。重复导入 Pack 影响使用时，再设计显式信任和重新授权。[Pack 加载契约](../examples/hooks-pack/README.zh-CN.md)

启动时并行补齐 Android 冒烟依赖、安排双端试点设备并准备目标业务 Profile。首个可验证结果是 Android 冒烟在 GitHub 上完整通过。
