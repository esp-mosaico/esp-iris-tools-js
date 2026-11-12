import { DeviceError, FileServiceError, FileStatus, IrisError, OutcomeUnknownError, ProtocolError, type DeviceInfo } from "esp-iris-tools";
import { hex } from "esp-iris-tools/protocol";

export function formatBytes(value: number | bigint | undefined): string {
  if (value === undefined) return "—";
  const bytes = Number(value);
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let size = bytes / 1024, unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatUptime(us: bigint): string {
  const seconds = Number(us / 1000000n);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时 ${minutes % 60} 分` : `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

export function formatTime(seconds: bigint): string {
  return seconds > 0n ? new Date(Number(seconds) * 1000).toLocaleString() : "—";
}

const LIFECYCLE = ["已停止", "启动中", "运行中", "停止中", "失败"];
export const lifecycleLabel = (state: number) => LIFECYCLE[state] ?? `状态 ${state}`;

export function firmwareModeLabel(info: DeviceInfo): string {
  if (info.firmwareRole === 2) return info.productContract.startsWith("esp-mosaico") ? "Vibe Mode" : "Recovery 固件";
  return info.firmwareRole === 1 ? "应用固件" : "固件角色未知";
}

const STAGES: Record<string, string> = {
  "entering-recovery": "正在进入 Recovery",
  "staging": "正在把更新包写入 NAND",
  "checking-nand": "正在校验 NAND 中的文件",
  "starting": "正在启动 NAND 安装",
  "waiting-commit": "等待设备写入 Flash",
  "transferring": "正在传输",
  "waiting-device": "等待设备重启并验收",
  "verified": "验收通过",
  "preparing": "准备中",
  "erasing": "正在擦除",
  "verifying": "正在校验",
  "committing": "正在提交",
};
export const stageLabel = (stage: string) => STAGES[stage] ?? stage;

export const COMPONENT_KINDS: Record<string, string> = {
  bootloader: "引导程序", partition_table: "分区表", application: "应用", recovery: "Recovery", data: "数据",
};

const FILE_STATUS: Record<number, string> = {
  [FileStatus.INVALID_ARGUMENT]: "参数无效",
  [FileStatus.NOT_FOUND]: "文件或目录不存在",
  [FileStatus.NOT_DIRECTORY]: "目标不是目录",
  [FileStatus.NOT_FILE]: "目标不是文件",
  [FileStatus.READ_ONLY]: "该卷为只读",
  [FileStatus.BUSY]: "设备文件服务忙，请稍后重试",
  [FileStatus.NO_MEMORY]: "设备内存不足",
  [FileStatus.IO]: "存储读写失败",
  [FileStatus.NOT_SUPPORTED]: "该卷不支持此操作",
  [FileStatus.CONFLICT]: "文件已被修改，请刷新后重试",
  [FileStatus.EXISTS]: "同名文件已存在",
  [FileStatus.NOT_EMPTY]: "目录不为空",
  [FileStatus.NO_SPACE]: "存储空间不足",
  [FileStatus.HASH_MISMATCH]: "传输校验失败",
};

const IRIS_CODES: Record<string, string> = {
  UNSUPPORTED: "当前浏览器不支持 Web Serial。",
  PORT_OPEN: "无法打开串口。请确认已关闭其他占用该串口的程序（如 idf.py monitor、Python Gateway）。",
  PORT_CLOSED: "串口已关闭。",
  TIMEOUT: "设备没有及时响应。如果设备有两个串口，请尝试同一设备的另一个串口。",
  DISCONNECTED: "设备连接已断开。",
  DATA_UNAVAILABLE: "此操作需要先连接数据端口。",
  CONTROL_UNAVAILABLE: "文本控制台需要连接控制端口。",
  NOT_SUPPORTED: "设备固件未提供此功能。",
  NOT_READY: "设备连接尚未就绪。",
  BUSY: "设备忙，请稍后再试。",
  RECONNECT_TIMEOUT: "设备没有在限定时间内重新连接。",
  SELECTION_REQUIRED: "需要重新选择串口。",
  BUFFER_LIMIT: "媒体数据过快，超出接收缓冲。",
};

const PROTOCOL_HINTS: [RegExp, string][] = [
  [/wrong Iris role/, "所选串口与本次所需的端口角色不符，请选择同一设备的另一个串口。"],
  [/serial port cannot serve both/, "这个串口已经连接，请选择同一设备的另一个串口。"],
  [/Device identity mismatch|Different device selected/, "所选串口属于另一台设备。"],
  [/Device boot mismatch/, "所选串口与已连接端口不属于同一次启动，请重新连接设备。"],
  [/Use inspectIrisFw/, "请先检查更新包。"],
  [/Signed bundle requires a trust key/, "这是签名更新包，请先选择发布者的验证公钥。"],
  [/Unsigned bundle rejected/, "该更新包没有签名；如需安装无签名包，请移除验证公钥。"],
  [/Invalid bundle signature|Expected SPKI PEM|Expected P-256/, "签名校验失败：公钥与更新包不匹配，或公钥格式不是 P-256 SPKI PEM。"],
  [/Invalid ESP application image|Unknown ESP chip ID|Missing application identity/, "这不是有效的 ESP 应用镜像。"],
  [/Missing ZIP directory|Invalid archive|Unsupported bundle schema/, "这不是有效的 .irisfw 更新包。"],
  [/chip mismatch|target mismatch/, "固件的目标芯片与设备不一致。"],
  [/project mismatch/, "固件的项目名与设备当前运行的项目不一致。"],
  [/Console input must be one printable line/, "命令必须是单行可打印文本。"],
  [/Console input too long/, "命令过长（最多 256 字节）。"],
  [/Protocol records are managed/, "该命令由 SDK 内部使用，不能手动发送。"],
  [/Invalid relative file path|File path too long|Invalid volume ID/, "文件路径无效或过长。"],
];

export interface Message { text: string; tone: "info" | "error" | "warn" }

/** Turns SDK and browser errors into a sentence for the page; the original message stays visible in parentheses. */
export function describeError(error: unknown): Message {
  if (error instanceof DOMException) {
    if (error.name === "NotFoundError") return { text: "未选择串口。", tone: "info" };
    if (error.name === "AbortError") return { text: "操作已取消。", tone: "info" };
    if (error.name === "SecurityError") return { text: "浏览器拒绝了串口访问。请通过 HTTPS 或 localhost 打开页面。", tone: "error" };
  }
  if (!(error instanceof Error)) return { text: String(error), tone: "error" };
  const detail = (text: string, tone: Message["tone"] = "error"): Message => ({ text: `${text}（${error.message}）`, tone });
  if (error instanceof OutcomeUnknownError) {
    const cause = error.cause instanceof Error ? describeError(error.cause).text : "";
    return { text: `结果未确认：设备可能已经执行了该操作。请先查看设备状态，不要直接重复提交。${cause ? ` 原因：${cause}` : ""}`, tone: "warn" };
  }
  if (error instanceof FileServiceError) return detail(`文件操作失败：${FILE_STATUS[error.status] ?? `状态 ${error.status}`}`);
  if (error instanceof DeviceError) return { text: `设备拒绝了请求（错误码 0x${(error.deviceCode >>> 0).toString(16)}）。`, tone: "error" };
  if (error instanceof ProtocolError) {
    const hint = PROTOCOL_HINTS.find(([pattern]) => pattern.test(error.message));
    return detail(hint?.[1] ?? "设备返回的数据未通过校验");
  }
  if (error instanceof IrisError && IRIS_CODES[error.code]) return detail(IRIS_CODES[error.code]!);
  return { text: `${error.name}: ${error.message}`, tone: "error" };
}

/** JSON view for raw SDK results: bigint, Map and bytes are not JSON types. */
export function toJson(data: unknown): string {
  return JSON.stringify(data, (_, item: unknown) => typeof item === "bigint" ? item.toString()
    : item instanceof Map ? Object.fromEntries(item) : item instanceof Uint8Array ? hex(item) : item, 2);
}
