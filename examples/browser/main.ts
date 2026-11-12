import { Capability, Channel, IrisClient, OtaWorkflow, TlvTag, UpdateWorkflow, type FileMetadata, type IrisDevice, type PortSelectionRequest, type SerialPortLike, type SessionRoute } from "esp-iris-tools";
import { CHIP_TARGETS, inspectFirmware, inspectIrisFw, type FirmwareImage, type IrisFwBundle } from "esp-iris-tools/bundle";
import { MosaicoClient } from "esp-iris-tools/mosaico";
import { hex, unhex } from "esp-iris-tools/protocol";
import { drawImageFrame, MediaAudioPlayer, MediaFormat, type ImageFrame } from "esp-iris-tools/media";
import { COMPONENT_KINDS, describeError, firmwareModeLabel, formatBytes, formatTime, formatUptime, lifecycleLabel, stageLabel, toJson, type Message } from "./format";
import "./style.css";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
const input = (id: string) => $<HTMLInputElement>(id);
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); Object.assign(node, props); node.append(...children); return node;
}
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = el("a", { href: url, download: name });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type DeviceStatus = Awaited<ReturnType<IrisDevice["control"]["status"]>>;
type Entry = FileMetadata & { name: string };
type Prepared = { kind: "bundle"; file: File; bundle: IrisFwBundle } | { kind: "image"; file: File; image: FirmwareImage };

let client = createClient();
let controller: AbortController | undefined;
let status: DeviceStatus | undefined;
let dataWanted = false;
let files = { stale: true, volume: "", dir: "", entries: [] as Entry[], truncated: false, volumes: [] as string[] };
let prepared: Prepared | undefined, installMethod = "";

function createClient(): IrisClient {
  const current = new IrisClient({ onPortSelection: requestReselection }), decoder = new TextDecoder();
  current.device.on("console", bytes => { if (client === current) appendLog(decoder.decode(bytes, { stream: true })); });
  current.device.on("connection", event => {
    if (client !== current) return;
    if (event.role === "data" && event.connected) files.stale = true;
    render();
  });
  return current;
}
const device = () => client.device;
const supports = (capability: bigint, route: SessionRoute = "any") => device().supports(capability, route);
const isMosaico = () => device().info?.productContract === "esp-mosaico/v2";

// ---- Operation lock and activity bar -------------------------------------------------------

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function showActivity(text: string, cancellable: boolean) {
  clearTimeout(noticeTimer);
  $("activity").hidden = false; $("activity").className = "activity busy";
  $("operation").textContent = text; $("progress").hidden = true;
  button("cancel").hidden = !cancellable; button("dismiss").hidden = true;
}
function setProgress(text: string, bytes?: number, total?: number) {
  if (!controller) return;
  const progress = $<HTMLProgressElement>("progress");
  $("operation").textContent = total ? `${text} · ${formatBytes(bytes)} / ${formatBytes(total)}` : text;
  progress.hidden = !total;
  if (total) { progress.max = total; progress.value = bytes ?? 0; }
}
function notify(message: Message) {
  clearTimeout(noticeTimer);
  $("activity").hidden = false; $("activity").className = `activity ${message.tone}`;
  $("operation").textContent = message.text; $("progress").hidden = true;
  button("cancel").hidden = true; button("dismiss").hidden = false;
  if (message.tone === "info") noticeTimer = setTimeout(() => { if (!controller) $("activity").hidden = true; }, 5000);
}
button("dismiss").onclick = () => { $("activity").hidden = true; };
button("cancel").onclick = () => controller?.abort();

/** Runs one device operation at a time. The work may return a success message for the activity bar. */
async function run(label: string, work: (signal: AbortSignal) => Promise<string | void>, options: { cancellable?: boolean } = {}): Promise<boolean> {
  if (controller) return false;
  const current = controller = new AbortController();
  showActivity(label, options.cancellable ?? false); render();
  try {
    const message = await work(current.signal);
    if (message) notify({ text: message, tone: "info" }); else $("activity").hidden = true;
    return true;
  } catch (error) { notify(describeError(error)); return false; }
  finally { if (controller === current) controller = undefined; render(); }
}

// ---- Connection ---------------------------------------------------------------------------

/** requestPort() needs the click's user activation, so call this synchronously inside the handler. */
function pickPort(): Promise<SerialPortLike> {
  try { const selection = client.requestPort(); selection.catch(() => {}); return selection; }
  catch (error) { return Promise.reject(error); }
}
async function refreshStatus(signal: AbortSignal) {
  if (device().connected && supports(Capability.STATUS)) status = await device().control.status({ signal });
}
function connectSelected() {
  if (controller) return;
  const selection = pickPort();
  void run("正在连接设备…", async signal => {
    await client.connect(await selection, "auto", signal);
    dataWanted = device().hasLink("data");
    await refreshStatus(signal);
    return device().hasLink("control") && dataWanted ? "控制端口和数据端口均已连接。"
      : dataWanted ? "数据端口已连接，可使用文件、固件更新和媒体功能。文本命令需连接控制端口。"
      : "控制端口已连接，可使用控制台、RPC 和截图。文件、固件更新和持续媒体需连接数据端口。";
  }).then(ok => { if (ok) loadFilesIfVisible(); });
}
button("connect").onclick = connectSelected;
button("data").onclick = connectSelected;
button("reconnect").onclick = () => {
  void run("正在重新连接…", async signal => {
    await client.reconnect({ signal, data: dataWanted, timeoutMs: 15000 });
    await refreshStatus(signal);
    return "设备已重新连接。";
  }, { cancellable: true }).then(ok => { if (ok) loadFilesIfVisible(); });
};
button("refresh").onclick = () => void run("正在读取设备状态…", refreshStatus);
button("disconnect").onclick = async () => {
  if (controller && !confirm("当前操作仍在进行。断开后操作结果可能无法确认，确定要断开吗？")) return;
  // A client is bound to one device; a fresh client lets the next connection pick any board.
  const old = client; client = createClient();
  controller?.abort(); status = undefined; dataWanted = false;
  files = { stale: true, volume: "", dir: "", entries: [], truncated: false, volumes: [] };
  await stopMedia(); await old.close();
  render(); notify({ text: "已断开设备。", tone: "info" });
};
window.addEventListener("pagehide", () => { controller?.abort(); void stopMedia(); void client.close(); });

/** Called by the SDK when a running workflow needs a port the browser has not authorized yet. */
function requestReselection(request: PortSelectionRequest): Promise<SerialPortLike> {
  return new Promise((resolve, reject) => {
    const panel = $("reselect-panel"), choose = button("reselect");
    let settled = false;
    const cleanup = () => { panel.hidden = true; choose.disabled = false; choose.onclick = null; button("reselect-cancel").onclick = null; request.signal.removeEventListener("abort", aborted); };
    const finish = (port?: SerialPortLike, error?: unknown) => {
      if (settled) return; settled = true; cleanup();
      if (port) resolve(port); else reject(error ?? new DOMException("Port selection cancelled", "AbortError"));
    };
    const aborted = () => finish(undefined, request.signal.reason);
    if (request.signal.aborted) { aborted(); return; }
    request.signal.addEventListener("abort", aborted, { once: true });
    const role = request.role === "control" ? "控制端口" : "数据端口";
    $("reselect-message").textContent = `设备重启后重新枚举了 USB 串口，浏览器需要你再次选择该设备的${role}。连接后会核对设备身份，选错的设备不会被接管。`;
    $("reselect-reason").textContent = [request.deviceId && `设备 ID：${request.deviceId}`, request.reason !== undefined && `上次尝试：${describeError(request.reason).text}`].filter(Boolean).join("　");
    panel.hidden = false; choose.focus();
    choose.onclick = () => {
      choose.disabled = true;
      pickPort().then(port => finish(port), error => {
        // Closing the browser picker is not a decision to abandon the installation.
        if (error instanceof DOMException && error.name === "NotFoundError") { choose.disabled = false; return; }
        finish(undefined, error);
      });
    };
    button("reselect-cancel").onclick = () => finish();
  });
}

// ---- Rendering ----------------------------------------------------------------------------

function setLink(id: string, label: string, online: boolean) {
  $(id).textContent = `${label} ${online ? "已连接" : "未连接"}`;
  $(id).classList.toggle("online", online);
}
function render() {
  const d = device(), info = d.info, busy = !!controller, online = d.connected, control = d.hasLink("control"), data = d.hasLink("data");
  $("support").hidden = "serial" in navigator && isSecureContext;
  $("support").textContent = "此页面需要支持 Web Serial 的桌面浏览器（如 Chrome、Edge），并通过 HTTPS 或 localhost 打开。";
  $("connect-card").hidden = !!info; $("device-card").hidden = !info; button("disconnect").hidden = !info;
  const summary = $("link-summary");
  summary.textContent = online ? (control && data ? "已连接" : data ? "已连接 · 仅数据端口" : "已连接 · 仅控制端口") : info ? "已断开" : "未连接";
  summary.className = `pill ${online ? "online" : info ? "offline" : ""}`;
  button("connect").disabled = busy;

  if (info) {
    $("device-name").textContent = info.projectName || "ESP-Iris 设备";
    $("device-meta").textContent = [info.appVersion && `版本 ${info.appVersion}`, firmwareModeLabel(info), info.chipTarget, info.boardId].filter(Boolean).join(" · ");
    $("device-id").textContent = `设备 ID ${info.deviceId}`;
    setLink("control-link", "控制端口", control); setLink("data-link", "数据端口", data);
    $("data-link").hidden = !info.dataAvailable && !data;
    $("data-step").hidden = !online || control && data || !data && !info.dataAvailable;
    button("data").textContent = control ? "连接数据端口" : "连接控制端口";
    $("remaining-link-title").textContent = control ? "按需连接数据端口" : "按需连接控制端口";
    $("remaining-link-hint").textContent = control
      ? "文件、固件更新、实时画面和音频需要数据端口。请选择同一设备的另一个串口，页面会自动识别。"
      : "当前可使用数据链路支持的功能；如需文本控制台，请选择同一设备的另一个串口，页面会自动识别。";
    $("control-only").hidden = !control || data || info.dataAvailable;
    $("offline").hidden = online || busy;
    button("data").disabled = busy; button("reconnect").disabled = busy;
    button("refresh").disabled = busy || !online || !supports(Capability.STATUS);
    // Status fields are optional; the SDK reports absent numbers as 0, so check presence first.
    const current = status?.bootId === info.bootId ? status : undefined, has = (tag: number) => !!current?.fields.has(tag);
    const memory = (free: number, total: number) => total ? `${formatBytes(free)} / ${formatBytes(total)}` : "无";
    $("metric-uptime").textContent = current && has(TlvTag.UPTIME_US) ? formatUptime(current.uptimeUs) : "—";
    $("metric-internal").textContent = current && has(TlvTag.TOTAL_INTERNAL) ? memory(current.freeInternal, current.totalInternal) : "—";
    $("metric-spiram").textContent = current && has(TlvTag.TOTAL_SPIRAM) ? memory(current.freeSpiram, current.totalSpiram) : "—";
    $("metric-lifecycle").textContent = current && has(TlvTag.LIFECYCLE_STATE) ? lifecycleLabel(current.lifecycleState) : "—";
    const { fields: _fields, ...hello } = info;
    const capabilities = Object.entries(Capability).filter(([, bit]) => supports(bit)).map(([name]) => name);
    $("device-info").textContent = toJson({ ...hello, capabilities: capabilities.join(" · ") });
  } else $("device-info").textContent = "尚未连接设备";

  // Media
  const streaming = !!videoTask, playing = !!audioTask;
  button("screenshot").disabled = busy || streaming || !online || !supports(Capability.SCREEN);
  button("mirror").disabled = !streaming && (busy || !supports(Capability.SCREEN | Capability.MIRROR, "data"));
  button("mirror").textContent = streaming ? "停止实时画面" : "开始实时画面";
  button("audio").disabled = !playing && (busy || !supports(Capability.AUDIO | Capability.MIRROR, "data"));
  button("audio").textContent = playing ? "停止音频" : "播放设备音频";
  // Console and RPC
  input("command").disabled = button("send-command").disabled = !control;
  input("command").placeholder = control ? "输入命令，例如 help" : "连接控制端口后可输入文本命令";
  button("rpc").disabled = busy || !online || !supports(Capability.RPC);
  renderFiles(); renderInstall();
}

// ---- Tabs ---------------------------------------------------------------------------------

const TABS = ["screen", "console", "files", "firmware", "advanced"];
function selectTab(name: string) {
  for (const tab of TABS) {
    const selected = tab === name;
    $(`tab-${tab}`).setAttribute("aria-selected", String(selected)); $(`tab-${tab}`).tabIndex = selected ? 0 : -1;
    $(`panel-${tab}`).hidden = !selected;
  }
  if (name === "files") loadFilesIfVisible();
  if (name === "console") $("logs").scrollTop = $("logs").scrollHeight;
}
for (const [index, tab] of TABS.entries()) {
  $(`tab-${tab}`).onclick = () => selectTab(tab);
  $(`tab-${tab}`).onkeydown = event => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0; if (!step) return;
    const next = TABS[(index + step + TABS.length) % TABS.length]!; selectTab(next); $(`tab-${next}`).focus();
  };
}

// ---- Console ------------------------------------------------------------------------------

function appendLog(text: string) {
  const logs = $("logs"), follow = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 40;
  logs.textContent = (logs.textContent + text).slice(-65536);
  if (follow) logs.scrollTop = logs.scrollHeight;
}
$("command-form").onsubmit = event => {
  event.preventDefault();
  const line = input("command").value; if (!line.trim()) return;
  device().control.consoleWrite(line).then(() => { appendLog(`> ${line}\n`); input("command").value = ""; }, error => notify(describeError(error)));
};
button("clear-logs").onclick = () => { $("logs").textContent = ""; };

// ---- RPC ----------------------------------------------------------------------------------

$("rpc-form").onsubmit = event => {
  event.preventDefault();
  void run("正在调用 RPC…", async signal => {
    const service = Number(input("service").value), method = Number(input("method").value);
    if (!Number.isInteger(service) || service < 1 || service > 0xffff || !Number.isInteger(method) || method < 1 || method > 0xffff)
      throw new Error("Service ID 和 Method ID 必须是 1–65535 的整数（支持 0x 前缀）");
    const text = input("payload").value.replace(/\s/g, "");
    if (!/^(?:[0-9a-f]{2})*$/i.test(text)) throw new Error("Payload 必须是偶数位的十六进制字节");
    const response = await device().control.rpc(service, method, unhex(text), { signal });
    $("rpc-result").hidden = false; $("rpc-result").textContent = response.length ? hex(response) : "（空响应）";
  });
};

// ---- Screen and audio ---------------------------------------------------------------------

let videoAbort: AbortController | undefined, audioAbort: AbortController | undefined;
let videoTask: Promise<void> | undefined, audioTask: Promise<void> | undefined;
let player: MediaAudioPlayer | undefined;
async function stopVideo() { videoAbort?.abort(); await videoTask; }
async function stopAudio() { audioAbort?.abort(); await player?.close(); await audioTask; }
async function stopMedia() { await Promise.all([stopVideo(), stopAudio()]); }
async function showFrame(frame: ImageFrame) {
  await drawImageFrame($<HTMLCanvasElement>("screen"), frame);
  $("screen-placeholder").hidden = true; button("save-png").disabled = false;
}
button("screenshot").onclick = () => void run("正在截图…", async signal => {
  const snapshot = await device().media.screenshot({}, { signal });
  await showFrame(snapshot);
  $("media-status").textContent = `截图 ${snapshot.description.width} × ${snapshot.description.height} · ${new Date().toLocaleTimeString()}`;
});
button("mirror").onclick = () => {
  if (videoTask) { void stopVideo(); return; }
  const abort = videoAbort = new AbortController();
  $("media-status").textContent = "正在启动实时画面…";
  videoTask = (async () => {
    try {
      for await (const frame of device().media.frames(Channel.SCREEN, {}, { signal: abort.signal })) {
        await showFrame(frame);
        $("media-status").textContent = `实时画面 · 第 ${frame.frameId} 帧 · ${frame.description.width} × ${frame.description.height}${frame.dropped ? ` · 设备丢弃 ${frame.dropped} 帧` : ""}`;
      }
    } catch (error) { if (!abort.signal.aborted) notify(describeError(error)); }
    finally { videoTask = undefined; videoAbort = undefined; $("media-status").textContent = "实时画面已停止"; render(); }
  })();
  render();
};
button("audio").onclick = () => {
  if (audioTask) { void stopAudio(); return; }
  const abort = audioAbort = new AbortController(), current = player = new MediaAudioPlayer();
  const started = current.start(); // Resume AudioContext while the user gesture is active.
  audioTask = (async () => {
    try {
      await started;
      for await (const chunk of device().media.mirror(Channel.AUDIO,
        { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE }, { signal: abort.signal })) {
        await current.write(chunk, abort.signal);
      }
    } catch (error) { if (!abort.signal.aborted) notify(describeError(error)); }
    finally { await current.close(); audioTask = undefined; audioAbort = undefined; if (player === current) player = undefined; render(); }
  })();
  render();
};
button("save-png").onclick = () => $<HTMLCanvasElement>("screen").toBlob(blob => { if (blob) saveBlob(blob, `screen-${Date.now()}.png`); }, "image/png");

// ---- Files --------------------------------------------------------------------------------

const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name;
async function loadDirectory(signal: AbortSignal) {
  const entries: Entry[] = []; let truncated = false;
  for await (const entry of device().files.list(files.volume, files.dir, { signal })) {
    entries.push(entry); if (entries.length >= 1000) { truncated = true; break; }
  }
  entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1);
  files.entries = entries; files.truncated = truncated;
}
function loadFilesIfVisible() {
  if ($("panel-files").hidden || !files.stale || !device().hasLink("data") || !supports(Capability.FILE, "data")) return;
  void run("正在读取文件列表…", async signal => {
    const { volumes } = await device().files.volumes({ signal });
    files.volumes = volumes.map(v => v.id); files.volume = files.volumes[0] ?? ""; files.dir = ""; files.entries = [];
    if (files.volume) await loadDirectory(signal);
    files.stale = false;
  });
}
function openDirectory(dir: string) {
  const previous = files.dir; files.dir = dir;
  void run("正在读取目录…", loadDirectory).then(ok => { if (!ok) { files.dir = previous; render(); } });
}
function renderFiles() {
  const busy = !!controller, ready = device().hasLink("data") && supports(Capability.FILE, "data") && !files.stale;
  const select = $<HTMLSelectElement>("volume");
  if ([...select.options].map(o => o.value).join() !== files.volumes.join()) select.replaceChildren(...files.volumes.map(id => el("option", { value: id, textContent: id })));
  select.value = files.volume;
  select.disabled = button("refresh-files").disabled = button("mkdir").disabled = input("upload-file").disabled = busy || !ready || !files.volume;
  $("upload-button").classList.toggle("disabled", input("upload-file").disabled);

  const crumbs: Node[] = [el("button", { textContent: `${files.volume || "卷"}:/`, disabled: busy || !ready, onclick: () => openDirectory("") })];
  const parts = files.dir ? files.dir.split("/") : [];
  parts.forEach((part, index) => crumbs.push(el("span", { textContent: "/" }), el("button", { textContent: part, disabled: busy || !ready, onclick: () => openDirectory(parts.slice(0, index + 1).join("/")) })));
  $("breadcrumb").replaceChildren(...crumbs);

  const rows = ready ? files.entries.map(entry => {
    const path = join(files.dir, entry.name), directory = entry.kind === "directory";
    const name = directory ? el("button", { className: "link", textContent: entry.name, disabled: busy, onclick: () => openDirectory(path) }) : el("span", { textContent: entry.name });
    const actions = el("td", { className: "right" });
    if (!directory) actions.append(el("button", { className: "secondary small", textContent: "下载", disabled: busy, onclick: () => download(entry, path) }));
    actions.append(el("button", { className: "danger small", textContent: "删除", disabled: busy, onclick: () => remove(entry, path) }));
    return el("tr", {}, el("td", {}, el("span", { className: `kind ${entry.kind}`, textContent: directory ? "DIR" : "FILE" }), name),
      el("td", { textContent: directory ? "—" : formatBytes(entry.size) }), el("td", { textContent: formatTime(entry.mtimeSeconds) }), actions);
  }) : [];
  $("file-table").querySelector("tbody")!.replaceChildren(...rows);
  const empty = $("files-empty");
  empty.hidden = rows.length > 0 && !files.truncated;
  empty.textContent = !device().connected ? "连接数据端口后显示文件"
    : !device().hasLink("data") ? "文件传输需要数据端口，请先在设备卡片中连接数据端口"
    : !supports(Capability.FILE, "data") ? "设备固件未提供文件服务"
    : files.stale ? "正在准备文件列表…"
    : !files.volume ? "设备没有注册可访问的逻辑卷"
    : files.truncated ? "目录项过多，仅显示前 1000 项" : "此目录为空";
}
$<HTMLSelectElement>("volume").onchange = event => {
  files.volume = (event.target as HTMLSelectElement).value; files.dir = ""; files.entries = [];
  void run("正在读取目录…", loadDirectory);
};
button("refresh-files").onclick = () => void run("正在读取目录…", loadDirectory);
button("mkdir").onclick = () => {
  const name = prompt("新目录名称")?.trim(); if (!name) return;
  if (name.includes("/") || name === "." || name === "..") { notify({ text: "目录名称不能包含 /，也不能是 . 或 ..", tone: "error" }); return; }
  void run(`正在创建目录 ${name}…`, async signal => {
    await device().files.mkdir(files.volume, join(files.dir, name), { signal }); await loadDirectory(signal);
    return `已创建目录 ${name}`;
  });
};
input("upload-file").onchange = () => {
  const file = input("upload-file").files?.[0]; input("upload-file").value = ""; if (!file) return;
  const path = join(files.dir, file.name), existing = files.entries.find(entry => entry.name === file.name);
  if (existing?.kind === "directory") { notify({ text: `当前目录已有同名目录 ${file.name}`, tone: "error" }); return; }
  if (existing && !confirm(`设备上已有 ${path}，要覆盖它吗？`)) return;
  void run(`正在上传 ${file.name}…`, async signal => {
    await device().files.write(files.volume, path, file, { signal, overwrite: !!existing, ifMatch: existing?.etag,
      onProgress: p => setProgress(`正在上传 ${file.name}`, Number(p.bytes), Number(p.total)) });
    await loadDirectory(signal);
    return `已上传 ${path}（${formatBytes(file.size)}）`;
  }, { cancellable: true });
};
function download(entry: Entry, path: string) {
  void run(`正在下载 ${entry.name}…`, async signal => {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for await (const chunk of device().files.read(files.volume, path, { signal, onProgress: p => setProgress(`正在下载 ${entry.name}`, Number(p.bytes), Number(p.total)) })) parts.push(chunk.slice());
    const blob = new Blob(parts); saveBlob(blob, entry.name);
    return `已下载 ${entry.name}（${formatBytes(blob.size)}）`;
  }, { cancellable: true });
}
function remove(entry: Entry, path: string) {
  if (!confirm(`删除 ${path}？${entry.kind === "directory" ? "只能删除空目录。" : "此操作不可撤销。"}`)) return;
  void run(`正在删除 ${entry.name}…`, async signal => {
    await device().files.delete(files.volume, path, { signal }); await loadDirectory(signal);
    return `已删除 ${path}`;
  });
}

// ---- Firmware -----------------------------------------------------------------------------

const METHODS = {
  online: ["在线安装（推荐）", "经数据端口写入。应用固件会先自动进入 Recovery；完成后设备重启，页面核对固件身份、健康状态和分区信息。"],
  nand: ["经 NAND 暂存安装", "先把更新包写入设备 NAND，再由 Vibe Mode 安装并验收。仅适用于处于 Vibe Mode 的 Mosaico 设备，且只支持无签名包。"],
  recovery: ["进入 Recovery 后写入（推荐）", "设备先重启到 Recovery，写入完成后重启回应用并验收。"],
  application: ["在当前应用中直接 OTA", "由正在运行的应用写入备用 OTA 分区，适用于不带 Recovery 的固件。"],
} as const;
type Method = keyof typeof METHODS;

function row(label: string, value: string, mono = false) {
  return el("div", {}, el("dt", { textContent: label }), el("dd", { textContent: value, className: mono ? "mono" : "" }));
}
function renderSummary() {
  const summary = $("firmware-summary"), methods = $("install-methods");
  if (!prepared) { summary.hidden = methods.hidden = true; return; }
  const list = el("dl");
  if (prepared.kind === "bundle") {
    const b = prepared.bundle;
    list.append(row("类型", "系统更新包（.irisfw）"), row("发布版本", b.release ?? "未标注"), row("目标芯片", `${CHIP_TARGETS[b.chipId]} · Flash ${formatBytes(b.flashSize)}`),
      row("签名", b.signatureVerified ? "签名已验证（ECDSA P-256）" : "无签名：无法确认发布者"),
      ...(b.minimumRecoveryVersion ? [row("最低 Recovery 版本", b.minimumRecoveryVersion)] : []), row("清单 SHA-256", b.manifestSha256, true));
    const table = el("table", {}, el("thead", {}, el("tr", {}, ...["组件", "文件", "偏移", "大小", "固件"].map(h => el("th", { textContent: h })))),
      el("tbody", {}, ...b.components.map(c => el("tr", {}, el("td", { textContent: COMPONENT_KINDS[c.kind] ?? c.kind }), el("td", { textContent: c.filename }),
        el("td", { textContent: `0x${c.targetOffset.toString(16)}`, className: "mono" }), el("td", { textContent: formatBytes(c.size) }),
        el("td", { textContent: c.firmware ? `${c.firmware.projectName} ${c.firmware.version}` : "—" })))));
    summary.replaceChildren(el("h3", { textContent: "更新包检查通过" }), list, el("div", { className: "table-wrap" }, table));
  } else {
    const i = prepared.image, complete = i.elfSha256.length === 64 && !/^0+$/.test(i.elfSha256);
    list.append(row("类型", "ESP 应用镜像（.bin）"), row("项目", i.projectName), row("版本", i.version), row("目标芯片", CHIP_TARGETS[i.chipId] ?? String(i.chipId)),
      row("大小", formatBytes(prepared.file.size)), row("ELF SHA-256", complete ? i.elfSha256 : "缺失：安装后无法验收", true));
    summary.replaceChildren(el("h3", { textContent: "镜像检查通过" }), list);
  }
  summary.className = "summary"; summary.hidden = false;
  const options: Method[] = prepared.kind === "bundle" ? ["online", "nand"] : ["recovery", "application"];
  if (!options.includes(installMethod as Method)) installMethod = options[0]!;
  methods.replaceChildren(el("legend", { textContent: "安装方式" }), ...options.map(method => {
    const radio = el("input", { type: "radio", name: "install-method", value: method, checked: method === installMethod, onchange: () => { installMethod = method; render(); } });
    return el("label", { className: "method" }, radio, el("span", {}, el("strong", { textContent: METHODS[method][0] }), el("small", { textContent: METHODS[method][1] })));
  }));
  methods.hidden = false;
}
function methodBlocker(): string | undefined {
  if (!prepared) return;
  if (installMethod === "nand" && prepared.kind === "bundle") {
    if (prepared.bundle.signatureVerified) return "NAND 暂存安装只支持无签名包";
    if (device().info && !isMosaico()) return "NAND 暂存安装仅适用于 Mosaico 设备";
    if (device().connected && device().info?.firmwareRole !== 2) return "NAND 暂存安装需要先进入 Vibe Mode / Recovery";
    if (device().hasLink("data") && !supports(Capability.FILE, "data")) return "数据端口未提供文件服务";
  } else if (device().hasLink("data")) {
    const enterRecovery = device().info?.firmwareRole !== 2 && (prepared.kind === "bundle" || installMethod === "recovery");
    if (enterRecovery && !supports(Capability.RPC)) return "设备未提供进入 Recovery 的 RPC 功能";
    if (!enterRecovery && !supports(prepared.kind === "bundle" ? Capability.SYSTEM_UPDATE : Capability.OTA, "data")) return "数据端口未提供此固件更新功能";
  }
}
function renderInstall() {
  const busy = !!controller, d = device(), blocker = methodBlocker();
  input("firmware-file").disabled = input("public-key").disabled = busy;
  button("clear-key").hidden = !input("public-key").files?.length; button("clear-key").disabled = busy;
  for (const radio of $("install-methods").querySelectorAll("input")) radio.disabled = busy;
  button("install").disabled = busy || !prepared || !d.connected || !d.hasLink("data") || !!blocker;
  $("install-hint").textContent = !prepared ? "先选择固件文件"
    : !d.connected ? "连接设备后即可安装"
    : !d.hasLink("data") ? "安装需要连接数据端口"
    : blocker ?? (busy ? "" : "安装期间设备会重启，请保持 USB 连接，不要关闭页面。");
}

async function inspectSelected() {
  prepared = undefined; $("install-result").hidden = true;
  const file = input("firmware-file").files?.[0], key = input("public-key").files?.[0];
  $("firmware-name").textContent = file ? `${file.name} · ${formatBytes(file.size)}` : ".irisfw 或 .bin，最大 32 MiB";
  $("key-name").textContent = key ? key.name : "签名更新包需要发布者的 SPKI PEM 公钥";
  renderSummary(); render();
  if (!file) return;
  await run("正在检查固件…", async signal => {
    try {
      if (/\.bin$/i.test(file.name)) {
        if (file.size > 16 * 1024 * 1024) throw new Error("应用镜像不能超过 16 MiB");
        prepared = { kind: "image", file, image: inspectFirmware(new Uint8Array(await file.arrayBuffer())) };
      } else prepared = { kind: "bundle", file, bundle: await inspectIrisFw(file, { signal, trustedPublicKey: key ? await key.text() : undefined }) };
      renderSummary();
    } catch (error) {
      const summary = $("firmware-summary");
      summary.replaceChildren(el("h3", { textContent: "无法使用此文件" }), el("p", { textContent: describeError(error).text }));
      summary.className = "summary failed"; summary.hidden = false; $("install-methods").hidden = true;
    }
  });
}
input("firmware-file").onchange = () => void inspectSelected();
input("public-key").onchange = () => void inspectSelected();
button("clear-key").onclick = () => { input("public-key").value = ""; void inspectSelected(); };

button("install").onclick = () => {
  const target = prepared, info = device().info; if (!target || !info) return;
  const method = installMethod as Method;
  if (!confirm(`将 ${target.file.name} 安装到 ${info.projectName || info.deviceId}？\n\n方式：${METHODS[method][0]}\n安装期间设备会重启，请保持 USB 连接。`)) return;
  const result = $("install-result"); result.hidden = true;
  void run("正在安装固件…", async signal => {
    await stopMedia();
    const onStage = (stage: string) => setProgress(stageLabel(stage));
    const onProgress = (p: { stage: string; bytes: number; total: number }) => setProgress(stageLabel(p.stage), p.bytes, p.total);
    try {
      let outcome: { verified: true; info: DeviceStatus };
      if (target.kind === "image") outcome = await new OtaWorkflow(client).install(target.file, { signal, executionMode: method === "application" ? "application" : "recovery", onStage, onProgress });
      else if (method === "nand") { onStage("staging"); outcome = await new MosaicoClient(client).installViaNand(target.bundle, { signal, onStage }); }
      else outcome = await (isMosaico() ? new MosaicoClient(client) : new UpdateWorkflow(client)).install(target.bundle, { signal, onStage, onProgress });
      status = outcome.info;
      result.replaceChildren(el("h3", { textContent: "安装完成并通过验收" }),
        el("p", { textContent: `设备已以 ${outcome.info.projectName} ${outcome.info.appVersion} 重新启动，固件身份和健康状态均已核对。` }),
        el("details", {}, el("summary", { textContent: "查看验收详情" }), el("pre", { textContent: toJson(outcome) })));
      result.className = "summary"; result.hidden = false;
      return "固件安装完成，设备已通过验收。";
    } catch (error) {
      result.replaceChildren(el("h3", { textContent: "安装未完成" }), el("p", { textContent: describeError(error).text }));
      result.className = "summary failed"; result.hidden = false;
      throw error;
    }
  }, { cancellable: true });
};

render();
