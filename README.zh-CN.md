# esp-iris-tools

[English](./README.md) | 简体中文

浏览器端 **ESP-Iris 0.3** SDK（wire version 2，兼容 ESP-Iris 0.2）。默认通过 **WebUSB** 直接连接 ESP-Iris 数据链路，提供 RPC、文件、OTA、System Update、屏幕/音频媒体与崩溃诊断能力；同时支持 **Web Serial** 控制台、双 CDC 及可切换 CDC0 链路。Mosaico / Vibe Mode 扩展通过独立入口提供。运行时不需要 Node.js 或 Python Gateway。

## 安装与环境

```sh
pnpm add esp-iris-tools
# 或
npm install esp-iris-tools
```

面向支持 **WebUSB** 的桌面浏览器，需通过 **HTTPS** 或 `localhost` 访问。部署时检测 `navigator.usb`，首次选择设备需要用户操作和授权，已授权设备可通过 `getDevices()` 访问；嵌入 `<iframe>` 时需由宿主页面允许 `usb` Permissions Policy。使用 Web Serial 时检测 `navigator.serial`，并允许 `serial` Permissions Policy。

当前实现使用 **wire version 2**。WebUSB 固件通过 vendor bulk 接口传输二进制 Iris 帧：SDK 在打开时完成接口选择、`OPEN`/`STATUS` 会话控制与 Iris `HELLO`/owner 握手，连接期间每 2 秒发送一次 `PING` 保活，关闭时释放会话与 USB 设备。双 CDC 固件中，控制端口传输文本封装的 Iris 记录及普通日志，数据端口传输二进制帧；USB Serial/JTAG、UART 仅提供控制能力，需按板级复位电路配置串口信号选项。浏览器与 Python Gateway、串口监视器应轮流占用设备端口。

## 连接与基础操作

```ts
import { IrisClient } from "esp-iris-tools";

const client = new IrisClient();
const device = client.device;
device.on("connection", event => console.log(event));

// requestDevice() 必须在用户点击等手势回调中直接调用。
connectButton.onclick = async () => {
  const usbDevice = await client.requestDevice();
  await client.connectUSB(usbDevice);
  console.log(await device.control.status());
};

disconnectButton.onclick = () => client.close();
```

`new IrisClient()` 默认使用 WebUSB。`requestDevice()` 默认过滤 VID/PID `303a:4002` 及 vendor class/subclass/protocol `ff/00/00`，也可传入自定义过滤器。`connectUSB(device, signal?)` 连接已授权设备并建立数据链路。可通过 `usb` 选项注入符合 `USBProvider` 结构的自定义实现。

### Linux USB 权限

访问 USB 设备节点需要读写权限（`dialout`/`uucp` 等串口组仅负责 tty 设备）。

如需在重新插拔或重启后持久生效（含 OTA 自动重连），可将以下规则写入 `/etc/udev/rules.d/70-esp-iris.rules`，执行 `sudo udevadm control --reload-rules` 后重新插拔设备：

```udev
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="303a", ATTR{idProduct}=="4002", TAG+="uaccess"
```

仅作当前会话临时测试时，也可写入 `/run/udev/rules.d/`（重启后自动清除），或先通过 `lsusb -d 303a:4002` 查出总线号与设备号后执行 `sudo setfacl -m "u:$USER:rw" /dev/bus/usb/BBB/DDD`（设备重新枚举后失效）。共享主机建议按设备序列号进一步限制规则范围。

### Web Serial 与可切换 CDC0

显式使用 Web Serial 的应用可调用 `requestPort()`、`getPorts()`、`connect(port)` 与 `onPortSelection`。连接双 CDC 或可切换 CDC0 的控制端口后，声明 `CONSOLE_DATA_SWITCH` 能力的设备可自动进入二进制模式以服务数据请求；若独立数据端口已连接，则优先使用数据端口。应用也可通过 `device.enterDataMode()` / `device.exitDataMode()` 手动切换，并监听 `device.wireMode` / `wireModeChanged`。处于二进制模式期间无法发送控制台输入。旧固件的双 CDC 数据口或 UART/JTAG 控制口同样使用上述 API。若旧固件无法在 WebUSB 下枚举，需要由用户显式切换至 Web Serial 模式。

```ts
const client = new IrisClient({
  transport: "webserial",
  serialOptions: { baudRate: 115200, signals: "preserve" },
});
const logDecoder = new TextDecoder();
client.device.on("console", bytes => console.log(logDecoder.decode(bytes, { stream: true })));
connectButton.onclick = async () => {
  const port = await client.requestPort();
  await client.connect(port); // 默认自动识别 control / data 角色
};
```

`requestPort()` 默认过滤 VID/PID `303a:4002`，传入 `requestPort([])` 可显示全部串口。UART/JTAG 可按板级复位电路配置 `signals: "preserve"`。

默认 `signals: "cdc"` 会设置 `DTR=true`、`RTS=false`，不执行下载复位序列。不同操作系统和板级电路的打开行为仍需真机核验。

`connect(port)` 默认依据帧校验后的 `HELLO` 自动识别角色，不依赖选择框名称或端口顺序。识别期间优先监听 data `HELLO`，必要时发送只读 `iris hello` 探测；超时未识别则关闭端口。仍可通过 `connect(port, "control" | "data")` 限定角色，选错角色会在 owner 绑定前拒绝。

控制与数据端口可按任意顺序连接，配对时校验设备身份、boot ID、独立 session ID 与共同 owner。一个 `IrisClient` 对应一台设备；多设备请创建多个实例。

| 功能                                                                             | 所需链路                                      |
| -------------------------------------------------------------------------------- | --------------------------------------------- |
| 状态、PING、RPC、job、时钟同步、重启、crash、inventory、OTA / System Update 状态 | 任一具备对应能力的链路；优先 `control`        |
| 文本控制台读写                                                                   | `control`                                     |
| 文件、OTA、System Update、持续媒体                                               | `data`（或可切换 CDC0）                       |
| 截图                                                                             | 任一具备 `SCREEN` 能力的链路；默认优先 `data` |

仅连接 `data`（包括 WebUSB）即可执行完整 `.irisfw` 安装和重启验收，前提是运行固件与 Recovery 声明了对应能力。请求在发送前确定链路，不会在失败后跨链路重放；缺少所需链路或能力时抛出明确错误。可通过 `device.supports(capability, "any" | "control" | "data")` 查询能力，`device.session("any")` 获取可用会话，或 `device.session("control" | "data")` 获取指定角色。

`device.info` 保留最后观察到的设备身份；`device.connected` 表示至少一条链路在线；判断具体角色请使用 `device.hasLink("control" | "data")`。64 位协议字段使用 `bigint`，序列化为 JSON 时由应用自行转换。

## 文件与 NAND

```ts
const { volumes } = await device.files.volumes();
for await (const entry of device.files.list("nand", "ideas")) {
  console.log(entry.name, entry.size); // size: bigint
}

const abort = new AbortController();
await device.files.write("nand", "example.bin", file, {
  overwrite: false,
  signal: abort.signal,
  onProgress: ({ bytes, total }) => console.log(bytes, total),
});

// 流式读取，适合大文件。
for await (const chunk of device.files.read("nand", "example.bin")) {
  await consume(chunk);
}

// 便捷接口默认最多缓冲 32 MiB。
const blob = await device.files.readBlob("nand", "example.bin");
await device.files.mkdir("nand", "my-directory");
await device.files.rename("nand", "example.bin", "renamed.bin");
await device.files.delete("nand", "renamed.bin");
```

路径为卷内规范相对路径。`nand` 卷由 Vibe Mode 注册，通用 SDK 不含 NAND 驱动，仅提供文件系统层操作（不支持物理页、OOB 或坏块表）。

上传支持 `Blob`、`File`、`Uint8Array`，或配合准确 `totalSize: bigint` 的 `AsyncIterable<Uint8Array>`。写入在提交时校验 SHA-256，可通过 `ifMatch: bigint` 携带 etag 前置条件。若写入回执丢失，仅在同一 Session 通过 `WRITE_STATUS` 确认偏移后继续，绝不把旧句柄迁移到重连后的会话。`volumes()`、`stat()`、流打开及单步目录/文件变更遇到 `FileStatus.BUSY` 时会在超时和取消信号范围内做有界退避重试（不会盲目重发 `WRITE` 或 `COMMIT`）。

## `.irisfw` 与安装

```ts
import { inspectIrisFw } from "esp-iris-tools/bundle";
import { UpdateWorkflow } from "esp-iris-tools";

// file 为用户选择的 File。签名包提供 SPKI PEM 或 P-256 CryptoKey。
const bundle = await inspectIrisFw(file, {
  trustedPublicKey: pemOrCryptoKey, // 无签名包请省略
  signal: abort.signal,
});

console.log(bundle.components); // 可审阅的只读更新计划

const workflow = new UpdateWorkflow(client);
const result = await workflow.install(bundle, {
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified); // 仅当新 boot、HEALTHY、固件身份与 inventory 全部通过才为 true
```

预检校验 ZIP 根目录成员、重复文件名、展开大小、严格 JSON（拒绝重复键）、组件边界、SHA-256、ESP 镜像身份及可选 ECDSA P-256 签名。签名覆盖原始 manifest 字节，DER 签名经转换后交由 Web Crypto 验证。签名包缺少信任公钥，或配置了公钥却传入无签名包，均会被拒绝。

限制与 Python 参考实现一致：压缩包与展开总量 32 MiB、最多 16 个成员、最多 8 个组件、单组件 16 MiB、manifest 上限 3072 字节；ZIP 解析同时拒绝符号链接与区间重叠成员，采用有界流式解压。检查后的 `IrisFwBundle` 在内部保存已验证的快照，不接受调用者伪造或克隆的对象，且绑定当前 JS realm，不能通过 JSON 或 structured clone 跨 Worker 传递。

`device.systemUpdate.transfer(bundle)` 为底层传输接口，要求已连接 Recovery 数据链路；其 `completion`（`commit-response`、`device-status` 或 `unknown`）**不代表重启验收通过**。完整安装请使用 `UpdateWorkflow`。

默认 WebUSB 重连通过 `getDevices()` 检索此前选择的 USB 设备以及具有相同 VID、PID 与 USB 序列号的重新枚举设备。新链路在 owner 绑定前校验 Iris `HELLO` 的设备 ID，指定 `previousBootId` 时同时要求新 boot ID。旧设备暂不可用时可配置 `onDeviceSelection(request)`：应用渲染按钮并在用户点击回调中调用 `requestDevice()` 返回新的 `USBDevice`。`request` 包含角色（`"data"`）、原设备 ID、上次 boot、失败原因和取消信号。

Web Serial 重连优先尝试已记忆串口，并在需要时触发 `onPortSelection(request)`。可在 `client.reconnect()` 中覆盖选择回调并设置 `selectionDelayMs` 与 `timeoutMs`。WebUSB 始终恢复 `data` 链路（包含 `data: false` 的重启验收）；Web Serial 默认恢复任一链路，只连接过 `data` 时直接恢复 `data`，`data: true` 时强制要求 `data` 在线。取消、关闭 client 或超时会中止等待，迟到的选择不会被打开。重连沿用当前连接的传输方式。

工作流也接受自定义 `reconnect` 回调以接入应用自身的连接管理。`healthTimeoutMs` 统一覆盖重连、`HEALTHY` 等待及验收查询，不会分步重置计时。已发出的更新请求不会自动重放。

设备端固件负责 Flash 写入授权、分区策略与最终提交。本 SDK 不实现 ROM 下载协议或设备端 Flash 驱动，主机侧签名预检也不能替代设备端的强制验签策略。

## Mosaico / Vibe Mode

```ts
import { MosaicoClient } from "esp-iris-tools/mosaico";

const mosaico = new MosaicoClient(client);
await mosaico.enterRecovery();
const idea = await mosaico.ideaStatus();
console.log(idea.busy, idea.phase, idea.received, idea.total);
await mosaico.openIdeaDownload();
// 如需文件传输或在线更新，按需连接或重连数据链路。
await client.reconnect({ data: true });
await mosaico.install(bundle);

// 在 Vibe Mode 中，暂存至 NAND、发起安装并完成最终验收。
const result = await mosaico.installViaNand(unsignedBundle, {
  signal: abort.signal,
  timeoutMs: 180000,
  onStage: stage => console.log(stage),
  onInventory: inventory => console.log(inventory),
});
console.log(result.verified, result.evidence);

// 已有 NAND 文件时：传入匹配的已检查 bundle 再启动并验收。
await mosaico.installFromNandAndVerify(manifestPath, unsignedBundle);

// 低层入口：仅提交启动 RPC，不等待安装结果。
const accepted = await mosaico.installFromNand(manifestPath);
```

默认检查 `esp-mosaico/v2`、`esp-mosaico`、`esp32s31`、Recovery ABI 2 及默认 layout ID（`mosaico-retained-test-2m-v2`），可在构造时传入其他 `Compatibility` 契约。产品 RPC 包括进入 Recovery、运行已安装应用（`runApplication()`）以及从 NAND manifest 启动安装。其中 `runApplication()` 与 `openIdeaDownload()` 在 Vibe Mode v0.6.0 下需要本地控制会话（Web Serial CDC0 / UART / JTAG），在仅连接 WebUSB 数据链路时会返回 `ESP_ERR_NOT_ALLOWED`（`0x10d`）。

`ideaImportStatus()` 调用 `0x1202/12` 查询 IDEA 状态与导入能力（`flash_size`、`import_release`、`release_key_ids`），支持 WebUSB 及其他数据链路；`ideaStatus()` 在有控制链路时使用 `0x1202/9` 兼容旧固件，在仅数据链路时自动路由到 `0x1202/12`。旧固件可能返回设备错误；超出 JS 安全整数范围的状态字节计数会被拒绝。Mosaico 安装的最低 Recovery 版本检查与设备端一致（接受 `X.Y` 或 `X.Y.Z` 按数字段比较并忽略后缀）；通用 `UpdateWorkflow` 默认采用 SemVer，并支持通过 `recoveryVersionSatisfies` 自定义比较规则。

`saveToIdeas(unsignedBundle, { installNor: false, onProgress })` 将更新包保存到 Vibe Mode 的 Ideas 仓库，默认不写 NOR；`installNor: true` 在保存成功后写入 NOR，但不会自动启动应用，NOR 失败时已保存的 Idea 保留。需要支持 Recovery RPC `0x1202/11–12` 的 Vibe Mode。发生超时或断连时请先查询设备状态，不要盲目重发。

如需写入正式 6 位 IDEA ID 与双语 `mosaico-ideas/device-release/1` 资源，请先通过 `inspectIdeaRelease({ manifest, signature, files }, { trustedPublicKeys })` 完成 Web Crypto ECDSA P-384 + SHA-384 校验，再调用 `mosaico.importIdeaRelease(pkg, { installNor, onProgress })`。SDK 会在上传前通过 `0x1202/12` 检查 `import_release`、`flash_size` 与签名 `key_id`，随后将双语展示资源与 `manifest.sig` 暂存到 `/nand/system-update/<fw_sha>/.idea/`，由设备端验签后原子提交到 `/nand/ideas/<code>/`。

`stageBundle`、`installViaNand`、`saveToIdeas` 与 `importIdeaRelease` 的 `onProgress` 按 `staging`（上传）、`saving-idea`（设备复制）及 `checking-nand`（读回校验）报告累计字节与总量；单阶段结束不代表整个任务已提交。

`stageBundle()` 先将组件写入 `system-update/<manifest hash>/`，最后发布 `manifest.json`，不自动开始安装。当前 NAND 路径仅接受无签名包，避免把主机侧验签误认为设备端 NAND 安装后端的验签。

`installFromNandAndVerify()` 在发起启动前读取 NAND 中的实际 manifest 与组件校验一致性，随后仅发送一次启动 RPC。重启后观察新增的成功 inventory 记录，并核对同一设备、新 boot、`HEALTHY`、固件身份、ELF SHA-256、布局及 bootloader 哈希。已有旧记录不会被当作本次安装证据；失败记录抛出 `DeviceError`；无法确认结果时抛出 `OutcomeUnknownError`。

由于设备 RPC 不提供 NAND 实时写入进度或启动操作 ID，SDK 仅提供阶段和 inventory 观察而不展示虚构百分比。`evidence` 为 `observed-commit-and-target`（重启前已观察到提交）或 `new-commit-and-target`（快速重启后观察到新增提交）。取消主机等待不会中止设备端已启动的 NAND 任务。

## 单镜像 OTA 工作流

```ts
import { OtaWorkflow } from "esp-iris-tools";

const result = await new OtaWorkflow(client).install(applicationBin, {
  executionMode: "recovery", // 默认；或 "application" 在当前应用中执行
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified);
```

工作流在写入前校验镜像、芯片、产品契约与 `projectName` 限制，默认进入 Recovery 后传输。收到 `END` 回执或 `device-job` 证据后请求重启；若回执因重启丢失，则仅观察而不重新提交。只有同一设备的新 boot、目标 project/version/ELF SHA-256、`HEALTHY` 及健康 crash 状态全部通过才返回 `verified: true`。底层 `device.ota.transfer()` 仅返回传输回执。

## 画面与音频播放

```ts
import { Channel } from "esp-iris-tools";
import { drawImageFrame, imageToPng, MediaAudioPlayer, MediaFormat } from "esp-iris-tools/media";

for await (const frame of device.media.frames(Channel.SCREEN, {}, { signal: abort.signal })) {
  await drawImageFrame(canvas, frame);
}

const snapshot = await device.media.screenshot({}, { path: "auto" });
const png = await imageToPng(snapshot);

// start() 需直接在用户操作回调中调用，以满足浏览器音频策略。
const player = new MediaAudioPlayer({ maxBufferedSeconds: 0.5 });
await player.start();
try {
  for await (const chunk of device.media.mirror(
    Channel.AUDIO,
    { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE },
    { signal: abort.signal },
  )) {
    await player.write(chunk, abort.signal);
  }
} finally {
  await player.close();
}
```

`frames()` 按协商的完整画面几何信息组装 raw scanline tiles，遇到 frame ID 切换、序列缺口或丢弃计数变化时丢弃未完成帧（默认原始帧上限 16 MiB）。`mirror()` 提供分块流并将 `CREDIT` 与 `STOP` 绑定到精确的 stream ID。

`drawImageFrame()` / `decodeImage()` 支持小端 RGB565、RGB888、PNG 与 JPEG（含行对齐 stride）。压缩图像先检查尺寸再交由浏览器解码（默认上限 4M 像素）。`imageToPng()` 可导出截图为 PNG。`screenshot()` 在 `path: "auto"` 下优先使用 `data` 链路，其次使用 `control`；截图前请停止活跃的画面镜像流。

音频描述约定 `width` 为采样率、`height` 为声道数、`stride` 为交错采样帧字节数。`PCM_S16LE`（1–8 声道）直接解码到 Web Audio；`OPUS`（单/双声道）使用浏览器原生 WebCodecs `AudioDecoder`，每个 Iris `DATA` 帧必须为一个完整 raw Opus 包（不接受 Ogg 容器）。播放队列限制缓冲时长与节点数量，在丢包或换流时清空旧缓存，并在 `close()` 时释放音频源、解码器与自建 `AudioContext`。

## 其他服务

| API                                                                   | 能力                                  |
| --------------------------------------------------------------------- | ------------------------------------- |
| `device.control.job(id, { cancel })`                                  | 查询或取消设备 job                    |
| `device.control.taskMemory()`                                         | FreeRTOS task 栈余量快照              |
| `device.control.syncClock()`                                          | 单次单调时钟同步估计（不后台轮询）    |
| `device.control.restart()`                                            | 请求计划重启                          |
| `device.media.screenshot()`                                           | 读取截图并校验整体 CRC32              |
| `device.media.mirror(channel, description, options)` / `.frames(...)` | 基于 credit 背压的媒体分块 / 完整帧流 |
| `device.ota.transfer(image)` / `OtaWorkflow.install(image)`           | 单应用镜像传输 / 完整重启验收         |
| `device.crash.metadata()` / `device.crash.read()`                     | 崩溃元数据及 core dump 分块读取       |

消费者提前退出媒体迭代器时自动停止流；等待数据期间需即时中止请传入 `AbortSignal`。core dump 符号解析、历史日志数据库及 Gateway HTTP/审计服务不属于本浏览器 SDK 范围。

## 错误与生命周期

- `ProtocolError`：帧、响应或元数据校验失败。
- `DeviceError`：设备返回的错误码（`deviceCode`）。
- `FileServiceError.status`：文件协议状态码（如 `BUSY`、`NO_SPACE`）。
- `OutcomeUnknownError`：请求可能已在设备端执行；请查询设备状态或重连核实，不要盲目重复提交。
- `IrisError.code`：连接、授权、能力、超时及缓冲限制等错误。

缺少数据链路时调用 data 操作抛出 `DATA_UNAVAILABLE`；缺少控制链路时调用文本控制台抛出 `CONTROL_UNAVAILABLE`；在线链路未声明所需能力时抛出 `NOT_SUPPORTED`。

大多数操作接受 `AbortSignal`。取消会停止后续写入并尽力释放资源，不会回滚已写入 Flash 的内容。关闭连接会中止等待中的请求，排队中的写入操作不会继续发送。裸 RPC 不自动重试；`FILE`、`OTA` 与 `SystemUpdate` 的已确认偏移恢复为协议允许的特例。

SDK 同步分发事件，用户监听回调应保持简短。原始 console 字节在握手完成前即可到达（`raw` 提供字节偏移与接收时间戳）。页面卸载、休眠或任务结束时务必调用 `client.close()`，浏览器后台挂起不保证连接存活。

## 分层与依赖

| 层  | 模块                              | 职责                                              |
| --- | --------------------------------- | ------------------------------------------------- |
| L1  | `transport`                       | WebUSB、Web Serial 与字节流生命周期               |
| L2  | `protocol`                        | 帧、COBS、CRC32、TLV 与 console 记录编解码        |
| L3  | `session`                         | 握手、owner 绑定、序列号、请求匹配与流控          |
| L4  | `services`                        | RPC、FILE、OTA、System Update、媒体与崩溃服务协议 |
| L5  | `device`、`client`                | WebUSB 数据链路、双 CDC 配对、能力路由与重连      |
| L6  | `workflows`、`extensions/mosaico` | 跨 boot 验收及 Mosaico / Vibe Mode 流程           |
| L7  | `examples/browser`、使用方页面    | 用户授权、界面展示与操作流程                      |

运行时依赖为 `fflate` 与 `@noble/hashes`（`fflate` 仅由 `/bundle` 入口引入）。WebUSB、Web Serial、Streams、Web Crypto、Canvas、Web Audio 与 WebCodecs 均直接使用浏览器原生 API，零 Node polyfill。发布包提供 `esp-iris-tools`、`esp-iris-tools/protocol`、`esp-iris-tools/bundle`、`esp-iris-tools/mosaico` 与 `esp-iris-tools/media` 五个 ESM 入口。

## 示例

- **浏览器设备工作台**：[`examples/browser/`](./examples/browser/README.zh-CN.md) — 基于 Preact 与 Tailwind 的完整示例应用，涵盖 WebUSB / Web Serial 连接、实时指标、画面与音频镜像、控制台、文件管理、固件更新（`.irisfw`、单镜像 `.bin` OTA、保存到 Ideas、签名 P-384 IDEA 发布包导入）及高级 RPC。

## 开发与验证

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm lint
pnpm format:check
# 格式化项目文件：pnpm format
pnpm dev

# 首次运行浏览器测试时安装 Chromium：
pnpm exec playwright install chromium --only-shell
pnpm test:browser
```

- 代码检查与格式化：`oxlint`（`.oxlintrc.json`）与 `oxfmt`（`.oxfmtrc.json`）。
- 库构建：`tsdown`（输出 ESM、`.d.ts` 与 sourcemap）。
- 示例开发与构建：`vite`。
- 单元测试：`vitest`；静态类型检查：`tsc --noEmit`。
- 浏览器测试：Playwright 基于模拟 WebUSB / Web Serial 传输验证连接、RPC、文件传输、更新中重选设备与取消、更新包预检、PNG/JPEG 渲染及原生 PCM/Opus 播放。
- 协议测试使用 ESP-Iris 规范 golden vectors；签名样例通过 Python `zipfile` + `cryptography` 生成并经参考加载器验证。
- **硬件说明**：自动化测试基于模拟设备，`tests/fixtures/*.irisfw` 为非启动合成数据，严禁用于物理板卡烧录。涉及 USB 插拔、串口 DTR/RTS 复位行为、Flash 更新和持续媒体流等特性，请在目标开发板配合真实可启动固件完成真机验证。

## 来源与许可证

协议常量、布局与测试向量参考 [ESP-Iris](https://github.com/esp-mosaico/esp-mosaico-utils/tree/main/ESP-Iris)（Apache-2.0），参考规范摘要记录在 [`NOTICE`](./NOTICE)。Mosaico 产品契约与底层 Iris 能力保持解耦，仓库不包含私有固件实现或生成的固件二进制。
