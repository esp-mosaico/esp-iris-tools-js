# esp-iris-tools

浏览器端 ESP-Iris 0.2 SDK。默认通过 WebUSB 直接连接 ESP-Iris 数据链路，提供 RPC、文件、OTA、System Update、媒体与诊断能力；也支持 Web Serial 控制台和原有双 CDC 链路。Mosaico/Vibe Mode 功能通过独立入口提供。运行时不需要 Node.js 或 Python Gateway。

## 安装与环境

面向支持 WebUSB 的桌面浏览器，使用 HTTPS 或 localhost。部署时检测 `navigator.usb`，首次选择设备需要用户操作和授权，已授权的设备可通过 `getDevices()` 访问。嵌入 iframe 时还需由宿主允许 `usb` Permissions Policy。使用 Web Serial 时应检测 `navigator.serial`，并允许 `serial` Permissions Policy。

当前实现使用 **wire version 2**。WebUSB 固件通过 vendor bulk 接口传输二进制 Iris 帧，SDK 在打开时完成接口选择、OPEN/STATUS 会话管控和 Iris HELLO/owner 握手，连接期间每 2 秒发送 PING，关闭时释放会话和 USB 设备。双 CDC 固件中，控制端口传输文本封装的 Iris 请求及普通日志，数据端口传输二进制帧。USB Serial/JTAG、UART 仅提供控制能力，需要按板级复位电路选择串口信号配置。浏览器与 Python Gateway、串口监视器应轮流占用端口。

## 连接与基础操作

```ts
import { IrisClient } from "esp-iris-tools";

const client = new IrisClient();
const device = client.device;
device.on("connection", event => console.log(event));

// requestDevice() 应直接在用户点击回调中调用。
connectButton.onclick = async () => {
  const usbDevice = await client.requestDevice();
  await client.connectUSB(usbDevice);
  console.log(await device.control.status());
};

disconnectButton.onclick = () => client.close();
```

`new IrisClient()` 默认使用 WebUSB。`requestDevice()` 默认过滤 VID/PID `303a:4002` 及 vendor class/subclass/protocol `ff/00/00`，可传入其他过滤器。`connectUSB(device, signal?)` 连接已授权设备，只建立 data 链路。`usb` 选项可注入符合 `USBProvider` 结构的实现。

### Linux USB 权限

USB 设备节点需要读写权限。串口用户组只负责 tty 设备。临时测试可通过 `lsusb -d 303a:4002` 找到总线号和设备号，然后运行 `sudo setfacl -m "u:$USER:rw" /dev/bus/usb/BBB/DDD`，将 BBB 和 DDD 替换成实际数字。此授权在重启重新枚举时失效。

要验证 OTA 自动重连，可以将以下规则写入 `/run/udev/rules.d/70-iris-webusb.rules`，执行 `sudo udevadm control --reload-rules` 后重新插拔。此规则适用于本地桌面登录，系统重启后自动移除。共享主机上建议再通过设备序列号限制范围。

```udev
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="303a", ATTR{idProduct}=="4002", TAG+="uaccess"
```

### Web Serial

显式选用 Web Serial 的应用仍可使用 `requestPort()`、`getPorts()`、`connect(port)` 和 `onPortSelection`。双 CDC 固件连接控制口后，支持 `CONSOLE_DATA_SWITCH` 的设备可自动进入二进制模式以服务数据请求；独立数据口会优先承接数据请求。应用也可通过 `device.enterDataMode()` 和 `device.exitDataMode()` 手动切换，并观察 `device.wireMode` / `wireModeChanged`。控制台输入在二进制模式期间不可用。旧固件的双 CDC 数据口或 UART/JTAG 控制口也可通过这些 API 连接。WebUSB 连接失败时需要用户明确选择 Web Serial 模式。

```ts
const client = new IrisClient({
  transport: "webserial",
  serialOptions: { baudRate: 115200, signals: "preserve" },
});
const logDecoder = new TextDecoder();
client.device.on("console", bytes => console.log(logDecoder.decode(bytes, { stream: true })));
connectButton.onclick = async () => {
  const port = await client.requestPort();
  await client.connect(port); // 默认自动识别 control/data
};
```

`requestPort()` 默认过滤 VID/PID `303a:4002`，使用 `requestPort([])` 可显示其他串口。UART/JTAG 可按板级复位电路配置 `signals: "preserve"`。

默认 `signals: "cdc"` 设置 DTR=true、RTS=false，不执行下载复位序列。不同系统和板级电路的打开行为仍需真机验证。

`connect(port)` 默认根据经过帧校验的 HELLO 自动识别角色，不依赖选择框名称或端口顺序。识别期间先监听 data HELLO，必要时发送只读的 `iris hello` 控制探测；未能识别会超时并关闭端口。需要限定角色时仍可使用 `connect(port, "control" | "data")`，选错角色会在 owner 绑定前拒绝。

控制和数据端口可以按任意顺序连接，配对仍校验设备身份、boot ID、独立 session ID 和共同 owner。一个 client 对应一台设备；多设备使用多个 client。

| 功能 | 所需链路 |
| --- | --- |
| 状态、PING、RPC、job、时钟、重启、crash、inventory、OTA / System Update 状态 | 任一具备对应能力的链路；优先 control |
| 文本控制台读写 | control |
| 文件、OTA、System Update、持续媒体 | data |
| 截图 | 任一具备 SCREEN 能力的链路；默认优先 data |

只连接 data 也可以执行完整 `.irisfw` 安装和重启验收，前提是运行固件及 Recovery 提供对应能力。通用请求在发送前选择链路，不会在请求失败后自动切换链路重放。缺少所需链路或能力时抛出错误。`device.supports(capability, "any" | "control" | "data")` 查询在线链路能力；`device.session("any")` 获取可用 session，显式的 `session("control" | "data")` 仍只返回指定角色。

`device.info` 可保留最后观察到的身份；`device.connected` 表示至少一条链路在线，具体角色使用 `device.hasLink("control" | "data")` 判断。64 位值使用 `bigint`，JSON 输出时由应用转换为字符串。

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

// 便捷接口默认最多缓存 32 MiB。
const blob = await device.files.readBlob("nand", "example.bin");
await device.files.mkdir("nand", "my-directory");
await device.files.rename("nand", "example.bin", "renamed.bin");
await device.files.delete("nand", "renamed.bin");
```

路径为卷内规范相对路径。`nand` 卷由 Vibe Mode 注册，通用 SDK 不包含 NAND 驱动。此 API 访问文件系统，不支持 NAND 物理页、OOB 或坏块表操作。

上传接受 `Blob`、`File`、`Uint8Array`，或提供准确 `totalSize: bigint` 的 `AsyncIterable<Uint8Array>`。写入使用 SHA-256 提交，可通过 `ifMatch: bigint` 携带 etag。丢失写入回执时，仅在同一 Session 的 WRITE_STATUS 确认偏移后继续；不会把旧文件句柄迁移到重连后的 Session。`volumes()`、`stat()`、打开流及单步目录/文件变更遇到 `FileStatus.BUSY` 时会在请求超时与取消信号范围内进行有界退避重试（不会盲目重发 `WRITE` 或 `COMMIT`）。

## `.irisfw` 与安装

```ts
import { inspectIrisFw } from "esp-iris-tools/bundle";
import { UpdateWorkflow } from "esp-iris-tools";

// file 为用户选择的 File。签名包提供 SPKI PEM 或 P-256 CryptoKey。
const bundle = await inspectIrisFw(file, {
  trustedPublicKey: pemOrCryptoKey, // 无签名包应省略
  signal: abort.signal,
});

console.log(bundle.components); // 可审阅的、只读的更新计划

const workflow = new UpdateWorkflow(client);
const result = await workflow.install(bundle, {
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified); // 只有完成新 boot、HEALTHY、固件身份和 inventory 验收才为 true
```

预检校验 ZIP 根目录成员、重复名称、展开大小、严格 JSON、组件边界、SHA-256、ESP 镜像身份和可选 P-256 签名。签名针对原始 manifest 字节；DER 签名转换后交给 Web Crypto 验证。有签名但无信任密钥，或配置密钥却提供无签名包，都会拒绝。

限制对齐 Python 实现：压缩包/展开总量 32 MiB、最多 16 个成员、最多 8 个组件、每组件 16 MiB、manifest 3072 字节。ZIP 解析额外拒绝符号链接和重叠成员。使用有界分块解压；解析后保留经验证的组件快照供传输，不接受调用者伪造或复制的计划对象。`IrisFwBundle` 在当前 JS realm 内有效，不能直接通过 JSON 或 structured clone 传给另一个 Worker。

`device.systemUpdate.transfer(bundle)` 是较低层的传输 API，要求已连接 Recovery 数据链路。其 `completion` 为 `commit-response`、`device-status` 或 `unknown`，**都不等于重启后验收通过**。完整安装使用 `UpdateWorkflow`。

默认 WebUSB 重连通过 `getDevices()` 检索此前明确选择的 USB 设备及具有相同 VID/PID/USB 序列号的重新枚举设备。新链路在 owner 绑定前校验 Iris HELLO 的设备 ID；指定 `previousBootId` 时还要求新 boot ID。若旧设备暂时不可用，可配置 `onDeviceSelection(request)`。应用显示按钮，在用户点击时调用 `requestDevice()`，并返回选中的 `USBDevice`。`request` 包含 data 角色、原设备 ID、上次 boot、错误原因和取消信号。

Web Serial 重连仍先尝试此前明确选择的串口对象，可通过 `onPortSelection(request)` 请求重新授权。在 `client.reconnect()` 中可以覆盖对应的选择回调，并设置 `selectionDelayMs` 和整体 `timeoutMs`。WebUSB 始终恢复 data 链路，包括 `data: false` 的重启验收；Web Serial 默认恢复任一链路，只选择过 data 时会直接恢复 data，`data: true` 要求 data 在线。取消、关闭 client 或超时会取消等待，迟到的选择结果不会被打开。重连使用当前连接的传输方式。

应用仍可为工作流传入完整的 `reconnect` 回调，以接入自己的连接管理。OTA/系统更新的 `healthTimeoutMs` 统一覆盖重连、HEALTHY 等待及验收查询，不会在每一步重新计时。已发送的更新不会自动重放。

产品后端负责 Flash 写入授权、分区策略和实际提交。此 SDK 不实现 ROM 下载协议或设备端 Flash 驱动。浏览器签名预检不等于设备端强制签名策略。

## Mosaico / Vibe Mode

```ts
import { MosaicoClient } from "esp-iris-tools/mosaico";

const mosaico = new MosaicoClient(client);
await mosaico.enterRecovery();
const idea = await mosaico.ideaStatus();
console.log(idea.busy, idea.phase, idea.received, idea.total);
await mosaico.openIdeaDownload();
// 如需文件/在线更新，切换后连接或重新连接数据端口。
await client.reconnect({ data: true });
await mosaico.install(bundle);

// 在 Vibe Mode 中，暂存、启动 NAND 安装并完成最终验收。
const result = await mosaico.installViaNand(unsignedBundle, {
  signal: abort.signal,
  timeoutMs: 180000,
  onStage: stage => console.log(stage),
  onInventory: inventory => console.log(inventory),
});
console.log(result.verified, result.evidence);

// 已有 NAND 文件时：传入匹配的已检查 bundle，再启动并验收。
await mosaico.installFromNandAndVerify(manifestPath, unsignedBundle);

// 低层入口保留：只提交启动请求，不等待安装结果。
const accepted = await mosaico.installFromNand(manifestPath);
```

默认检查 `esp-mosaico/v2`、`esp-mosaico`、`esp32s31`、Recovery ABI 2 及已知 layout ID；可在构造时传入明确的其他兼容性契约。产品 RPC 包括进入 Recovery、运行已安装应用（`runApplication()`）、从 NAND manifest 启动安装。其中 `runApplication()` 与 `openIdeaDownload()` 在 Vibe Mode v0.6.0 下需要本地控制会话（Web Serial CDC0 / UART / JTAG），在仅连接 WebUSB 数据链路时会返回 `ESP_ERR_NOT_ALLOWED (0x10d)`。

`ideaImportStatus()` 调用 `0x1202/12` 查询 IDEA 状态与导入能力（`flash_size`、`import_release`、`release_key_ids`），支持 WebUSB 及其他已授权数据链路；`ideaStatus()` 在有控制链路时使用 `0x1202/9` 兼容旧固件，在仅数据链路时自动路由到 `0x1202/12`。`openIdeaDownload()` 与上述状态查询在旧固件上可能返回设备错误；状态字节计数超过 JS 安全整数时拒绝解析。Mosaico 安装的最低 Recovery 版本检查与设备一致：接受 `X.Y` 或 `X.Y.Z`，按数字段比较并忽略后缀。通用 `UpdateWorkflow` 默认使用 SemVer，也可通过 `recoveryVersionSatisfies` 指定产品规则。

`saveToIdeas(unsignedBundle, { installNor: false, onProgress })` 把包保存到 Vibe Mode 的 Ideas 仓库，默认不写 NOR。`installNor: true` 在保存成功后安装到 NOR，但不会启动应用；NOR 安装失败时已保存的 Idea 保留。需要支持 Recovery RPC 0x1202/11–12 的 Vibe Mode；旧版本会返回设备错误。超时或断连时结果可能未知，请先查询设备状态，不要盲目重复提交。

需要写入正式 6 位 IDEA ID 与双语 `mosaico-ideas/device-release/1` 资源时，可使用 `inspectIdeaRelease({ manifest, signature, files }, { trustedPublicKeys })` 完成离线/Web Crypto ECDSA P-384 + SHA-384 校验，再调用 `mosaico.importIdeaRelease(pkg, { installNor, onProgress })`。SDK 会在上传前通过 `0x1202/12` 检查 `import_release`、`flash_size` 与签名 `key_id`，随后把双语展示资源与 `manifest.sig` 暂存到 `/nand/system-update/<fw_sha>/.idea/` 并由设备端验签后原子提交到 `/nand/ideas/<code>/`。

`stageBundle`、`installViaNand`、`saveToIdeas` 和 `importIdeaRelease` 的 `onProgress` 按 `staging`（上传）、`saving-idea`（设备复制）以及 `checking-nand`（读回校验）报告各阶段累计字节和总数；阶段结束不代表整个任务已经提交。

`stageBundle()` 将组件先写入 `system-update/<manifest hash>/`，最后发布 manifest，不自动开始安装。当前 NAND 路径只接受无签名包，避免把主机验签误当成设备 NAND 安装后端的验签。在线安装和 NAND 暂存/安装是独立操作。

`installFromNandAndVerify()` 在启动前读取 NAND 中的实际 manifest 和组件，确认与已检查包一致，然后仅发送一次启动 RPC。它观察新增的成功 inventory 记录，并核对重启后的同一设备、新 boot、HEALTHY、固件身份、ELF SHA、布局及 bootloader 哈希。已有旧成功记录不会被当作新安装的证据；失败记录会抛出 `DeviceError`；无法确定结果时抛出 `OutcomeUnknownError`。

当前设备 RPC 不提供 NAND live writer 进度或启动操作 ID。因此 SDK 提供阶段和 inventory 观察，不显示虚构的百分比。`evidence` 为 `observed-commit-and-target`（重启前观察到了提交）或 `new-commit-and-target`（快速重启后观察到新增提交）；后者验证目标状态和新记录，不能证明 RPC 与设备生成的操作 ID 存在协议级绑定。未进入 prepare 就失败的任务也可能只能报告结果未知。取消主机等待不会取消设备已经启动的 NAND 任务。

## 单镜像 OTA 的完整验收

```ts
import { OtaWorkflow } from "esp-iris-tools";

const result = await new OtaWorkflow(client).install(applicationBin, {
  executionMode: "recovery", // 默认；也可选择 application 在当前应用中执行
  signal: abort.signal,
  onStage: stage => console.log(stage),
  onProgress: progress => console.log(progress),
});
console.log(result.verified);
```

工作流在写入前检查镜像、芯片、产品契约和 project-name 限制，默认进入 Recovery 后传输。收到 END 回执或 device-job 证据后请求重启；若回执因重启丢失，则只观察，不重新提交。只有同一设备的新 boot、目标 project/version/ELF SHA、HEALTHY 和健康 crash 状态全部通过才返回 `verified: true`。较低层 `device.ota.transfer()` 继续只返回传输回执。

## 完整画面与音频播放

```ts
import { Channel } from "esp-iris-tools";
import { drawImageFrame, imageToPng, MediaAudioPlayer, MediaFormat } from "esp-iris-tools/media";

for await (const frame of device.media.frames(Channel.SCREEN, {}, { signal: abort.signal })) {
  await drawImageFrame(canvas, frame);
}

const snapshot = await device.media.screenshot({}, { path: "auto" });
const png = await imageToPng(snapshot);

// start() 要直接从用户操作触发，以满足浏览器音频策略。
const player = new MediaAudioPlayer({ maxBufferedSeconds: 0.5 });
await player.start();
try {
  for await (const chunk of device.media.mirror(Channel.AUDIO,
    { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE },
    { signal: abort.signal })) {
    await player.write(chunk, abort.signal);
  }
} finally {
  await player.close();
}
```

`frames()` 按协商的完整画面几何信息组装 raw scanline tiles。遇到 frame ID 切换、序列缺口或丢弃计数变化会丢弃未完成帧，避免混帧。默认原始帧上限 16 MiB。`mirror()` 保留分块 API，并将 CREDIT 和 STOP 绑定到精确的 stream ID。

`drawImageFrame()` / `decodeImage()` 支持 little-endian RGB565、RGB888、PNG 和 JPEG，包括行 padding。压缩图像先检查尺寸再交给浏览器解码；默认最多 4M 像素。`imageToPng()` 可导出截图。截图自动优先 data，只有无适用 data 链路时选 control；`path` 可强制选择。截图前需停止活跃 screen mirror。

音频描述使用 width=采样率、height=声道数、stride=交错采样帧字节数。PCM_S16LE 直接转换为 Web Audio；OPUS 使用浏览器原生 WebCodecs，每个 Iris DATA 必须是一个完整 raw Opus packet，不接受 Ogg 容器。运行时检查解码配置支持；PCM 支持 1–8 声道，Opus 支持 mono/stereo。播放队列有时间和节点数量上限，丢包/换流时清理旧缓存；关闭播放器释放 sources、decoder 和自建 AudioContext。浏览器不支持 Opus 或禁止自动播放时会明确报错。

## 其他服务

| API | 能力 |
| --- | --- |
| `device.control.job(id, { cancel })` | 查询或取消设备 job |
| `device.control.taskMemory()` | FreeRTOS task 栈余量 |
| `device.control.syncClock()` | 单次单调时钟同步估计；不在后台强制轮询 |
| `device.control.restart()` | 请求计划重启 |
| `device.media.screenshot()` | 截图对象读取及整体 CRC32 校验 |
| `device.media.mirror(channel, description, options)` / `.frames(...)` | 带 credit 背压的媒体分块 / 完整画面 |
| `device.ota.transfer(image)` / `OtaWorkflow.install(image)` | 单应用镜像传输 / 完整重启验收 |
| `device.crash.metadata()` / `device.crash.read()` | 崩溃元数据及 core dump 分块读取 |

消费者提前退出媒体迭代器时停止流；等待数据期间需要即时中止时使用传入的 AbortSignal。core dump 解码、历史日志数据库和 Gateway HTTP/审计功能不属于浏览器通信 SDK。

## 错误与生命周期

- `ProtocolError`：帧、响应或元数据不合法。
- `DeviceError`：设备返回的错误码。
- `FileServiceError.status`：文件协议的状态码，如 BUSY、NO_SPACE。
- `OutcomeUnknownError`：请求可能已执行，结果需要查询或重连验收；不要自动重新提交。
- `IrisError.code`：连接、授权、能力、超时及资源限制等。

缺少数据链路时需要 data 的操作抛出 `DATA_UNAVAILABLE`；只有 data 时调用文本控制台抛出 `CONTROL_UNAVAILABLE`；在线链路未提供所需能力时抛出 `NOT_SUPPORTED`。

大多数操作接受 `AbortSignal`。取消会停止后续发送并尽力释放服务资源，不回滚已经写入 Flash 的内容。连接关闭会终止 pending 请求；排队中的 mutation 不会继续发送。裸 RPC 不会自动重试。已确认状态的 FILE/OTA/System Update 偏移恢复是服务协议允许的特例。

SDK 同步分发事件，用户回调应保持短小。原始 console 字节在握手前即可接收；`raw` 事件提供 offset 和接收时间，应用应在身份确定后自行关联。页面销毁、暂停或操作结束时调用 `client.close()`；浏览器后台挂起不保证持续连接。

## 分层和依赖

| 层 | 模块 | 职责 |
| --- | --- | --- |
| L1 | `transport` | WebUSB、Web Serial 和字节流生命周期 |
| L2 | `protocol` | 帧、COBS、CRC32、TLV、console 记录 |
| L3 | `session` | 握手、owner、序列号、请求匹配、流控 |
| L4 | `services` | RPC、FILE、OTA、System Update、媒体等协议 |
| L5 | `device`、`client` | WebUSB 单 data 链路、双 CDC 配对、能力路由与重连 |
| L6 | `workflows`、`extensions/mosaico` | 跨 boot 验收及产品流程 |
| L7 | `examples/browser`、使用方页面 | 用户授权、展示和操作入口 |

运行时依赖为 `fflate` 和 `@noble/hashes`。核心入口不导入 ZIP 解压器；只在 bundle 入口使用。WebUSB、Web Serial、Streams、Web Crypto、Canvas、Web Audio、WebCodecs 使用浏览器原生 API，未增加运行时依赖。包提供 `esp-iris-tools`、`/protocol`、`/bundle`、`/mosaico`、`/media` 五个 ESM 入口，无 Node polyfill。

## 开发和验证

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm dev

# 首次运行浏览器测试时安装对应 Chromium。
pnpm exec playwright install chromium --only-shell
pnpm test:browser
```

- 构建：`tsdown@0.23.7`，生成 ESM 和类型声明。
- 示例：`vite@8.3.6`。
- 单元测试：`vitest@5.1.0`。
- `tsc --noEmit` 仅用于静态类型检查，不用于构建产物。
- Playwright 验证 Chromium 中的模拟连接、RPC、文件上传/下载、安装中重新授权和取消、包预检、PNG/JPEG 渲染及原生 PCM/Opus 播放。
- 协议测试使用 ESP-Iris 原始 golden vectors；签名样例由 Python zipfile/cryptography 生成，并经过参考加载器验证。

自动化测试使用模拟设备，不能替代真机结果。当前环境未发现 `/dev/serial/by-id` 设备，未运行物理板卡烧录。硬件验收仍需逐项执行并记录实际结果：

| 检查项 | 预期结果 | 当前证据 |
| --- | --- | --- |
| Windows / macOS / Linux WebUSB 接口与会话、拔插 | vendor bulk 连接、PING 保活、释放接口与重新枚举 | 待真机验证 |
| Windows / macOS / Linux 串口打开、DTR/RTS | 不意外复位，正确区分 control/data | 待真机验证 |
| 多设备选择、拔插、USB 重新枚举 | 只绑定目标身份，重新授权后继续观察 | 浏览器模拟验证通过；硬件待验证 |
| NAND 文件上传/下载 | SHA-256 一致，取消后资源释放 | 模拟协议验证通过；硬件待验证 |
| NAND / OTA / System Update 安装 | 新 boot + 目标身份 + HEALTHY + 对应验收证据 | 模拟协议验证通过；硬件待验证 |
| 截图、持续媒体、音频、吞吐与长时间运行 | 有界内存、无混帧、无错误会话恢复 | Chromium 编解码/播放通过；设备流待验证 |

真机验证应使用明确选择的测试板和可启动固件；`tests/fixtures/*.irisfw` 是非启动合成数据，不能用于物理烧录。

### WebUSB 原始回显测试

在运行 vendor bulk echo 测试固件的硬件上，可执行下面的命令，打开 `http://localhost:8000/examples/webusb-echo.html` 并点击测试按钮。页面通过 `WebUSBTransport.open(device, { sessionControls: false })` 打开原始 vendor 接口，检查不同包长度的回显内容，然后释放设备。运行 Iris 协议的固件使用默认 `sessionControls`。

```sh
pnpm exec vite --host 127.0.0.1 --port 8000
```

## 来源与许可证

协议、布局及测试向量参考 [ESP-Iris](https://github.com/esp-mosaico/esp-mosaico-utils/tree/main/ESP-Iris)，Apache-2.0。参考规范摘要记录在 `NOTICE`。Mosaico 产品契约与底层 Iris 能力分离，未包含私有固件实现或生成的固件二进制。
