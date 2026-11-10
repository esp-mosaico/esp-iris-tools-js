import { IrisClient, UpdateWorkflow, OtaWorkflow, Channel, type PortSelectionRequest, type SerialPortLike } from "../../src/index";
import { inspectIrisFw, type IrisFwBundle } from "../../src/bundle";
import { MosaicoClient } from "../../src/extensions/mosaico";
import { hex, unhex } from "../../src/protocol";
import { drawImageFrame, MediaAudioPlayer, MediaFormat } from "../../src/media";
import "./style.css";
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const value = (id: string) => element<HTMLInputElement>(id).value;
const output = (id: string, data: unknown) => { element(id).textContent = typeof data === "string" ? data : JSON.stringify(data, (_, item: unknown) => typeof item === "bigint" ? item.toString() : item instanceof Map ? Object.fromEntries(item) : item instanceof Uint8Array ? hex(item) : item, 2); };
const client = new IrisClient({ onPortSelection: requestReselection }); let controller: AbortController | undefined, prepared: IrisFwBundle | undefined;
const decoder = new TextDecoder();
client.device.on("console", bytes => { const logs = element("logs"); logs.textContent = (logs.textContent + decoder.decode(bytes, { stream: true })).slice(-65536); logs.scrollTop = logs.scrollHeight; });
client.device.on("connection", () => {
  output("connection", `控制端口：${client.device.connected ? "已连接" : "未连接"}　数据端口：${client.device.hasLink("data") ? "已连接" : "未连接"}`);
  if (client.device.info) output("device-info", client.device.info);
});
output("support", "serial" in navigator && isSecureContext ? "Web Serial 可用。请关闭占用该端口的串口工具。" : "此页面需要支持 Web Serial 的桌面浏览器，并通过 HTTPS 或 localhost 打开。");
async function run(work: (signal: AbortSignal) => Promise<void>) {
  if (controller) { output("operation", "请等待当前操作完成，或先取消。"); return; }
  const current = controller = new AbortController(); element<HTMLButtonElement>("cancel").disabled = false;
  try { output("operation", "正在执行…"); await work(current.signal); output("operation", "操作完成"); }
  catch (error) { output("operation", error instanceof Error ? `${error.name}: ${error.message}` : String(error)); }
  finally { if (controller === current) controller = undefined; element<HTMLButtonElement>("cancel").disabled = true; }
}
for (const role of ["control", "data"] as const) element(role).onclick = () => {
  if (controller) { output("operation", "当前任务正在执行；需要重新授权时请使用重新选择端口按钮。"); return; }
  // Request permission synchronously in the click handler. Connect never opens a picker itself.
  const selection = client.requestPort();
  void selection.then(port => run(async signal => { await client.connect(port, role, signal); })).catch(error => output("operation", error.message));
};
element("disconnect").onclick = () => { controller?.abort(); void stopMedia(); void client.close().then(() => output("operation", "连接已关闭")); };
element("cancel").onclick = () => controller?.abort();
element("status").onclick = () => void run(async signal => output("device-info", await client.device.control.status({ signal })));
element("send-command").onclick = () => void run(async signal => { await client.device.control.consoleWrite(value("command"), signal); });
element("clear-logs").onclick = () => output("logs", "");
element("rpc").onclick = () => void run(async signal => output("rpc-result", hex(await client.device.control.rpc(Number(value("service")), Number(value("method")), unhex(value("payload").replace(/\s/g, "")), { signal }))));
element("volumes").onclick = () => void run(async signal => output("file-result", await client.device.files.volumes({ signal })));
element("list").onclick = () => void run(async signal => {
  const entries = []; for await (const entry of client.device.files.list(value("volume"), value("path"), { signal })) { entries.push(entry); if (entries.length >= 1000) break; }
  output("file-result", entries);
});
element("upload").onclick = () => void run(async signal => {
  const file = element<HTMLInputElement>("upload-file").files?.[0]; if (!file) throw new Error("请选择文件");
  output("file-result", await client.device.files.write(value("volume"), value("path") || file.name, file, { signal, overwrite: element<HTMLInputElement>("overwrite").checked, onProgress: p => output("operation", `上传 ${p.bytes} / ${p.total} 字节`) }));
});
element("download").onclick = () => void run(async signal => {
  const blob = await client.device.files.readBlob(value("volume"), value("path"), { signal }); const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = value("path").split("/").at(-1) || "download"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); output("file-result", `下载完成：${blob.size} 字节`);
});
for (const id of ["bundle-file", "public-key"]) element(id).onchange = () => { prepared = undefined; element<HTMLButtonElement>("install").disabled = true; element<HTMLButtonElement>("nand-install").disabled = true; };
element("inspect").onclick = () => void run(async signal => {
  prepared = undefined; element<HTMLButtonElement>("install").disabled = true; element<HTMLButtonElement>("nand-install").disabled = true;
  const file = element<HTMLInputElement>("bundle-file").files?.[0]; if (!file) throw new Error("请选择 .irisfw 文件");
  const key = element<HTMLInputElement>("public-key").files?.[0]; prepared = await inspectIrisFw(file, { signal, trustedPublicKey: key ? await key.text() : undefined });
  output("bundle-info", prepared); element<HTMLButtonElement>("install").disabled = false; element<HTMLButtonElement>("nand-install").disabled = prepared.signatureVerified;
});
element("install").onclick = () => void run(async signal => {
  if (!prepared) throw new Error("请先检查更新包");
  await stopMedia();
  const options = { signal, onStage: (stage: string) => output("operation", stage), onProgress: (p: { stage: string; bytes: number; total: number }) => output("operation", `${p.stage}: ${p.bytes} / ${p.total}`) };
  const installer = client.device.info?.productContract === "esp-mosaico/v2" ? new MosaicoClient(client) : new UpdateWorkflow(client);
  output("bundle-info", await installer.install(prepared, options));
});
window.addEventListener("pagehide", () => { controller?.abort(); void stopMedia(); void client.close(); });

// A running installation may wait here while the user selects its newly enumerated port.
// This is deliberately independent of run(), whose operation lock remains held by the workflow.
function requestReselection(request: PortSelectionRequest): Promise<SerialPortLike> {
  return new Promise((resolve, reject) => {
    const panel = element("reselect-panel"), button = element<HTMLButtonElement>("reselect");
    let settled = false;
    const cleanup = () => { panel.hidden = true; button.disabled = false; button.onclick = null; element("reselect-cancel").onclick = null; request.signal.removeEventListener("abort", aborted); };
    const finish = (port?: SerialPortLike, error?: unknown) => {
      if (settled) return; settled = true; cleanup();
      if (port) resolve(port); else reject(error ?? new DOMException("Port selection cancelled", "AbortError"));
    };
    const aborted = () => finish(undefined, request.signal.reason);
    if (request.signal.aborted) { aborted(); return; }
    request.signal.addEventListener("abort", aborted, { once: true });
    output("reselect-message", `请重新选择${request.role === "control" ? "控制" : "数据"}端口。设备身份：${request.deviceId ?? "待确认"}。连接后会再次核对身份。`);
    panel.hidden = false;
    button.onclick = () => {
      button.disabled = true;
      const selection = client.requestPort(); // Must remain directly inside the click handler.
      void selection.then(port => finish(port), error => finish(undefined, error));
    };
    element("reselect-cancel").onclick = () => finish();
  });
}
element("nand-install").onclick = () => void run(async signal => {
  if (!prepared) throw new Error("请先检查更新包");
  await stopMedia();
  output("bundle-info", await new MosaicoClient(client).installViaNand(prepared, {
    signal, onStage: stage => output("operation", stage),
    onInventory: inventory => output("bundle-info", { stage: "等待 NAND 提交与重启", inventory }),
  }));
});
element("ota-install").onclick = () => void run(async signal => {
  const file = element<HTMLInputElement>("ota-file").files?.[0]; if (!file) throw new Error("请选择 ESP 应用镜像");
  await stopMedia();
  output("ota-result", await new OtaWorkflow(client).install(file, {
    signal, executionMode: value("ota-mode") as "application" | "recovery",
    onStage: stage => output("operation", stage), onProgress: p => output("operation", `${p.stage}: ${p.bytes} / ${p.total}`),
  }));
});
let videoAbort: AbortController | undefined, audioAbort: AbortController | undefined;
let videoTask: Promise<void> | undefined, audioTask: Promise<void> | undefined;
let player: MediaAudioPlayer | undefined;
async function stopVideo() { videoAbort?.abort(); await videoTask; }
async function stopAudio() { audioAbort?.abort(); await player?.close(); await audioTask; }
async function stopMedia() { await Promise.all([stopVideo(), stopAudio()]); }
element("screenshot").onclick = () => void run(async signal => {
  await stopVideo();
  const snapshot = await client.device.media.screenshot({}, { signal });
  await drawImageFrame(element<HTMLCanvasElement>("screen"), snapshot); output("media-status", "截图完成");
});
element("mirror-start").onclick = () => {
  if (videoTask || controller) return;
  const abort = videoAbort = new AbortController();
  videoTask = (async () => {
    try {
      for await (const frame of client.device.media.frames(Channel.SCREEN, {}, { signal: abort.signal })) {
        await drawImageFrame(element<HTMLCanvasElement>("screen"), frame);
        output("media-status", `帧 ${frame.frameId} · ${frame.description.width} × ${frame.description.height} · 设备丢弃 ${frame.dropped}`);
      }
    } catch (error) { if (!abort.signal.aborted) output("media-status", String(error)); }
    finally { videoTask = undefined; videoAbort = undefined; }
  })();
};
element("mirror-stop").onclick = () => void stopVideo();
element("audio-start").onclick = () => {
  if (audioTask || controller) return;
  const abort = audioAbort = new AbortController(), current = player = new MediaAudioPlayer();
  const started = current.start(); // Resume AudioContext while the user gesture is active.
  audioTask = (async () => {
    try {
      await started;
      for await (const chunk of client.device.media.mirror(Channel.AUDIO,
        { width: 16000, height: 1, stride: 2, format: MediaFormat.PCM_S16LE }, { signal: abort.signal })) {
        await current.write(chunk, abort.signal);
      }
    } catch (error) { if (!abort.signal.aborted) output("media-status", String(error)); }
    finally { await current.close(); audioTask = undefined; audioAbort = undefined; if (player === current) player = undefined; }
  })();
};
element("audio-stop").onclick = () => void stopAudio();
