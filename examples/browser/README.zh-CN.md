# ESP-Iris 浏览器设备工作台

[English](./README.md) | 简体中文

[esp-iris-tools](../../README.zh-CN.md) 的浏览器参考工作台，基于 Preact、Signals、Tailwind CSS 与 `i18next` 构建。完全在浏览器中运行，无需安装驱动、Python 或本地网关。

## 功能概览

- **连接与实时指标**：支持 **WebUSB**（默认）与 **Web Serial**（双 CDC 或可切换 CDC0），查看设备身份、运行时长、内存占用、声明能力及原始握手 TLV。
- **画面与音频**：支持截图与 PNG 导出、实时屏幕镜像，以及 `PCM_S16LE` / WebCodecs `OPUS` 音频播放。
- **控制台**：查看设备实时日志（支持 Web Serial 控制台与 WebUSB `LOG` 通道），并在控制链路在线时发送交互式文本命令。
- **文件管理**：浏览设备存储卷（如 `nand`），支持新建目录、上传、下载、重命名与删除文件。
- **固件更新**：
  - 支持离线检查 `.irisfw` 更新包（可选 ECDSA P-256 SPKI PEM 验签）以及签名 `mosaico-ideas/device-release/1` 发布包（ZIP 或文件夹，ECDSA P-384 验签）。
  - 支持完整 `.irisfw` System Update（在线传输或经由 NAND 暂存安装）、单镜像 `.bin` OTA（`recovery` 或 `application` 模式）、保存到 Ideas（可选写入 NOR）以及签名 IDEA 发布包导入。
  - 重启验收期间支持交互式重新选择 USB 设备或串口。
- **高级工具**：发送自定义 RPC、查询或取消设备 job、查看 FreeRTOS 任务栈余量、单次时钟同步、读取崩溃转储，以及执行 Mosaico / Vibe Mode 操作（`enterRecovery`、`runApplication`、`ideaStatus`、`openIdeaDownload`）。

## 环境要求

- 支持 **WebUSB** 或 **Web Serial** 的桌面浏览器（如 Chrome、Edge）。
- 通过 **HTTPS** 或 `localhost` 访问；若嵌入 `<iframe>`，需由宿主允许 `usb` 和/或 `serial` Permissions Policy。
- **Linux USB 权限**：将以下规则写入 `/etc/udev/rules.d/70-esp-iris.rules`，执行 `sudo udevadm control --reload-rules` 后重新插拔设备：

```udev
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="303a", ATTR{idProduct}=="4002", TAG+="uaccess"
```

## 运行与构建

在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

或仅针对当前工作区包执行：

```sh
pnpm --filter @esp-iris-tools/example-browser dev
pnpm --filter @esp-iris-tools/example-browser typecheck
pnpm --filter @esp-iris-tools/example-browser build
pnpm --filter @esp-iris-tools/example-browser preview
```

`build` 会将静态资源构建到 `examples/browser/dist/`，可直接部署到任意 HTTPS 静态文件服务器。

### 语言切换

工作台内置英文（`en`）与简体中文（`zh-CN`）。可通过界面上的语言切换器切换，或在 URL 中传入 `?lang=en` / `?lang=zh-CN`（选择结果会保存在 `localStorage` 中）。

## 第三方字体声明

启动页内嵌了 **LXGW WenKai Regular** 的字符子集 WOFF2 文件（`src/assets/fonts/lxgw-wenkai-splash.woff2`），基于 SIL Open Font License 1.1 协议授权，详见 [`src/assets/fonts/OFL-LXGW-WenKai.txt`](./src/assets/fonts/OFL-LXGW-WenKai.txt)。
