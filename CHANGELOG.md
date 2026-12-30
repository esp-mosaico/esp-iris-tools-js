# 变更日志

## 未发布

- SDK 和浏览器示例默认使用 WebUSB，保留 Web Serial。新增 USB 设备选择、Data 会话保活、重连、实时日志和原始回显测试。

- Mosaico 在线和 NAND 安装的最低 Recovery 版本检查对齐设备端数字版本规则；通用更新工作流支持自定义比较规则。
- 新增 `ideaStatus()` 和 `openIdeaDownload()`，用于访问较新 Vibe Mode 的本地 IDEA 诊断和下载页面 RPC。

## 0.1.1（2026-11-12）

### 新增

- `client.connect(port)` 默认通过 HELLO 自动识别 control / data 端口，保留显式指定角色的用法。
- 新增 `device.supports(capability, route)`，用于查询在线链路声明的能力；`device.session("any")` 可获取任一可用会话。
- 支持通过单独的 data 链路执行 `.irisfw` 安装，包括进入 Recovery、传输进度、重连及重启后的固件身份、健康状态和 inventory 验收，要求设备固件提供对应能力。

### 调整

- control / data 可以按任意顺序连接。状态、RPC、job、时钟、重启、crash、inventory 及 OTA / System Update 状态查询按在线链路和能力选择路径，优先使用 control。
- 文本控制台仍需要 control；文件传输、OTA / System Update 写入及持续媒体仍需要 data。缺少所需链路或能力时抛出明确错误，不因请求失败自动切换链路重放。
- 浏览器示例自动识别所选端口，根据实际连接和能力启用功能，并提示按需连接另一端口。
- 本地开发的包入口直接指向原始 TypeScript。pnpm 打包发布时通过 `publishConfig` 将入口覆盖为 `dist`，并通过 `prepack` 自动构建。
- 浏览器示例改用 `esp-iris-tools` 及其子路径导入，通过包自引用解析到本仓库源码。

### 修复

- 补齐 data 先连接时对后续 control 链路的设备身份、boot ID 和独立 session ID 校验。
- 支持仅连接 data 时记忆端口并重连，无需先恢复 control。
- NAND 安装改为观察发起操作的具体会话，正确处理部分链路断开和快速重启。

### 兼容性说明

- `device.connected` 现在表示至少一条链路在线。需要确认文本控制台可用时，请使用 `device.hasLink("control")`。
- 只有 data 在线时调用文本控制台会抛出 `CONTROL_UNAVAILABLE`；缺少 data 的操作抛出 `DATA_UNAVAILABLE`；在线链路未提供所需能力时抛出 `NOT_SUPPORTED`。
- 开发环境需要支持 TypeScript 源码的工具链；发布包继续提供 JavaScript 和类型声明。入口覆盖依赖 pnpm，打包发布请使用 pnpm。
