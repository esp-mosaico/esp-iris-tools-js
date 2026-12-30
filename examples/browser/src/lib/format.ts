import {
  DeviceError,
  FileServiceError,
  FileStatus,
  IrisError,
  OutcomeUnknownError,
  ProtocolError,
  type DeviceInfo,
} from "esp-iris-tools";
import { hex } from "esp-iris-tools/protocol";
import { localeSignal, t as defaultT, type TranslateFn } from "../i18n";

export function formatBytes(value: number | bigint | undefined): string {
  if (value === undefined) return defaultT("common.dash");
  const bytes = Number(value);
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatUptime(us: bigint, t: TranslateFn = defaultT): string {
  const seconds = Number(us / 1000000n);
  if (seconds < 60) return t("format.uptimeSec", { s: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("format.uptimeMinSec", { m: minutes, s: seconds % 60 });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("format.uptimeHourMin", { h: hours, m: minutes % 60 });
  return t("format.uptimeDayHour", { d: Math.floor(hours / 24), h: hours % 24 });
}

export function formatTime(seconds: bigint, locale: string = localeSignal.value): string {
  if (seconds <= 0n) return defaultT("common.dash");
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(Number(seconds) * 1000));
}

export function formatClock(date: Date, locale: string = localeSignal.value): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

const LIFECYCLE_KEYS = ["stopped", "starting", "running", "stopping", "failed"] as const;

export function lifecycleLabel(state: number, t: TranslateFn = defaultT): string {
  const key = LIFECYCLE_KEYS[state];
  return key ? t(`format.lifecycle.${key}`) : t("format.lifecycle.unknown", { state });
}

export function firmwareModeLabel(info: DeviceInfo, t: TranslateFn = defaultT): string {
  if (info.firmwareRole === 2) {
    return info.productContract.startsWith("esp-mosaico")
      ? t("format.firmwareMode.vibeMode")
      : t("format.firmwareMode.recovery");
  }
  return info.firmwareRole === 1
    ? t("format.firmwareMode.application")
    : t("format.firmwareMode.unknown");
}

const KNOWN_STAGES = new Set([
  "entering-recovery",
  "staging",
  "checking-nand",
  "saving-idea",
  "starting",
  "waiting-commit",
  "transferring",
  "waiting-device",
  "verified",
  "preparing",
  "erasing",
  "verifying",
  "committing",
]);

export function stageLabel(stage: string, t: TranslateFn = defaultT): string {
  return KNOWN_STAGES.has(stage) ? t(`stages.${stage}`) : stage;
}

const KNOWN_COMPONENT_KINDS = new Set([
  "bootloader",
  "partition_table",
  "application",
  "recovery",
  "data",
]);

export function componentKindLabel(kind: string, t: TranslateFn = defaultT): string {
  return KNOWN_COMPONENT_KINDS.has(kind) ? t(`componentKinds.${kind}`) : kind;
}

const FILE_STATUS_KEYS: Record<number, string> = {
  [FileStatus.INVALID_ARGUMENT]: "invalid_argument",
  [FileStatus.NOT_FOUND]: "not_found",
  [FileStatus.NOT_DIRECTORY]: "not_directory",
  [FileStatus.NOT_FILE]: "not_file",
  [FileStatus.READ_ONLY]: "read_only",
  [FileStatus.BUSY]: "busy",
  [FileStatus.NO_MEMORY]: "no_memory",
  [FileStatus.IO]: "io",
  [FileStatus.NOT_SUPPORTED]: "not_supported",
  [FileStatus.CONFLICT]: "conflict",
  [FileStatus.EXISTS]: "exists",
  [FileStatus.NOT_EMPTY]: "not_empty",
  [FileStatus.NO_SPACE]: "no_space",
  [FileStatus.HASH_MISMATCH]: "hash_mismatch",
};

const IRIS_CODE_KEYS = new Set([
  "UNSUPPORTED",
  "PORT_OPEN",
  "PORT_CLOSED",
  "TIMEOUT",
  "DISCONNECTED",
  "DATA_UNAVAILABLE",
  "CONTROL_UNAVAILABLE",
  "NOT_SUPPORTED",
  "NOT_READY",
  "BUSY",
  "RECONNECT_TIMEOUT",
  "SELECTION_REQUIRED",
  "BUFFER_LIMIT",
]);

const PROTOCOL_HINT_PATTERNS: [RegExp, string][] = [
  [/wrong Iris role/, "wrongRole"],
  [/serial port cannot serve both/, "samePort"],
  [/Device identity mismatch|Different device selected/, "wrongDevice"],
  [/Device boot mismatch/, "bootMismatch"],
  [/Use inspectIrisFw/, "useInspect"],
  [/Signed bundle requires a trust key/, "signedNeedsKey"],
  [/Unsigned bundle rejected/, "unsignedWithKey"],
  [/Invalid bundle signature|Expected SPKI PEM|Expected P-256/, "invalidSig"],
  [/Invalid IDEA release signature|Expected P-384 verification key|Expected SPKI PEM or raw P-384|Invalid IDEA release key/, "invalidIdeaSig"],
  [/Invalid ESP application image|Unknown ESP chip ID|Missing application identity/, "invalidImage"],
  [/Missing ZIP directory|Invalid archive|Unsupported bundle schema/, "invalidBundle"],
  [/chip mismatch|target mismatch/, "chipMismatch"],
  [/project mismatch/, "projectMismatch"],
  [/Console input must be one printable line/, "consoleLine"],
  [/Console input too long/, "consoleTooLong"],
  [/Protocol records are managed/, "protocolReserved"],
  [/Invalid relative file path|File path too long|Invalid volume ID/, "invalidPath"],
];

const USB_IRIS_CODE_KEYS = new Set(["UNSUPPORTED", "PORT_OPEN", "SELECTION_REQUIRED"]);
const KNOWN_DEVICE_ERRORS = new Set(["103", "106", "107", "10d", "7a01", "7a02", "7a05", "7a07"]);

export interface LocalizedMessage {
  text: string;
  tone: "info" | "error" | "warn";
}

/** Turns SDK and browser errors into a localized message; original message stays in parentheses. */
export function describeError(
  error: unknown,
  t: TranslateFn = defaultT,
  transport: "webusb" | "webserial" = "webserial",
): LocalizedMessage {
  if (error instanceof DOMException) {
    if (error.name === "NotFoundError") return { text: t("errors.noPortSelected"), tone: "info" };
    if (error.name === "AbortError") return { text: t("errors.aborted"), tone: "info" };
    if (error.name === "SecurityError") {
      return { text: t(transport === "webusb" ? "errors.securityErrorUsb" : "errors.securityError"), tone: "error" };
    }
  }
  if (!(error instanceof Error)) return { text: String(error), tone: "error" };
  const withDetail = (text: string, tone: LocalizedMessage["tone"] = "error"): LocalizedMessage => ({
    text: t("errors.withDetail", { text, detail: error.message }),
    tone,
  });
  if (error instanceof OutcomeUnknownError) {
    const causeText = error.cause instanceof Error ? describeError(error.cause, t, transport).text : "";
    return {
      text: t("errors.outcomeUnknown", {
        cause: causeText ? t("errors.outcomeCause", { cause: causeText }) : "",
      }),
      tone: "warn",
    };
  }
  if (error instanceof FileServiceError) {
    const statusKey = FILE_STATUS_KEYS[error.status];
    const reason = statusKey
      ? t(`fileStatus.${statusKey}`)
      : t("fileStatus.unknown", { status: error.status });
    return withDetail(t("errors.fileFailed", { reason }));
  }
  if (error instanceof DeviceError) {
    const code = (error.deviceCode >>> 0).toString(16);
    if (KNOWN_DEVICE_ERRORS.has(code)) {
      return {
        text: t("errors.deviceRejectedWithHint", { code, hint: t(`deviceErrors.${code}`) }),
        tone: "error",
      };
    }
    return {
      text: t("errors.deviceRejected", { code }),
      tone: "error",
    };
  }
  if (error instanceof ProtocolError) {
    const matched = PROTOCOL_HINT_PATTERNS.find(([pattern]) => pattern.test(error.message));
    const hintKey = matched?.[1] ?? "generic";
    return withDetail(t(`protocolHints.${hintKey}`));
  }
  if (error instanceof IrisError && IRIS_CODE_KEYS.has(error.code)) {
    const prefix = transport === "webusb" && USB_IRIS_CODE_KEYS.has(error.code) ? "irisCodesUsb" : "irisCodes";
    return withDetail(t(`${prefix}.${error.code}`));
  }
  return { text: `${error.name}: ${error.message}`, tone: "error" };
}

/** JSON view for raw SDK results: bigint, Map and bytes are not JSON types. */
export function toJson(data: unknown): string {
  return JSON.stringify(
    data,
    (_, item: unknown) =>
      typeof item === "bigint"
        ? item.toString()
        : item instanceof Map
          ? Object.fromEntries(item)
          : item instanceof Uint8Array
            ? hex(item)
            : item,
    2,
  );
}
