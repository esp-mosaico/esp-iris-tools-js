import { check } from "../errors";
import { concat, equal, hex, utf8 } from "../protocol/bytes";
import { MAX_PAYLOAD, TlvTag as T, VERSION } from "../protocol/constants";
import type { Frame } from "../protocol/frame";
import { decodeTlv, tlvBigInt, tlvNumber, tlvText, type TlvFields } from "../protocol/tlv";
/** Iris link role (`"control"` or `"data"`). */
export type LinkRole = "control" | "data";
/** Parsed device identity and capability metadata announced in Iris `HELLO`. */
export interface DeviceInfo {
  deviceId: string;
  bootId: bigint;
  sessionId: number;
  role: LinkRole;
  capabilities: bigint;
  maxPayload: number;
  dataAvailable: boolean;
  projectName: string;
  appVersion: string;
  firmwareSha256: string;
  firmwareRole: number;
  productContract: string;
  chipTarget: string;
  boardId: string;
  recoveryAbi: number;
  layoutId: string;
  healthTimeoutMs: number;
  fields: TlvFields;
}
export function parseHello(frame: Frame, role: LinkRole): DeviceInfo {
  const fields = decodeTlv(frame.payload),
    id = fields.get(T.DEVICE_ID),
    mac = fields.get(T.HARDWARE_MAC);
  check(id?.length === 16 && frame.sessionId !== 0, "Invalid HELLO identity/session");
  check(
    fields.get(T.BOOT_ID)?.length === 8 && fields.get(T.CAPABILITIES)?.length === 8,
    "HELLO missing boot/capabilities",
  );
  if (mac)
    check(
      mac.length === 6 && equal(id, concat(utf8.encode("ESP-IRIS"), Uint8Array.of(1, 0), mac)),
      "Hardware identity mismatch",
    );
  check(tlvNumber(fields, T.PROTOCOL_VERSION, 2) === VERSION, "Unsupported protocol version");
  check(
    tlvNumber(fields, T.LINK_ROLE, 1, -1) === (role === "control" ? 0 : 1),
    "Selected port has the wrong Iris role",
  );
  check(tlvNumber(fields, T.AUTH_MODE, 1) === 0, "This browser transport supports local links only");
  check(tlvBigInt(fields, T.REQUIRED_FEATURES) === 0n, "Unsupported required features");
  const maxPayload = tlvNumber(fields, T.MAX_PAYLOAD, 4, MAX_PAYLOAD);
  check(maxPayload > 0 && maxPayload <= MAX_PAYLOAD, "Invalid payload limit");
  const firmwareRole = tlvNumber(fields, T.FIRMWARE_ROLE, 1),
    healthTimeoutMs = tlvNumber(fields, T.HEALTH_TIMEOUT_MS, 4, 45000);
  check(firmwareRole <= 2 && healthTimeoutMs >= 1000 && healthTimeoutMs <= 600000, "Invalid firmware metadata");
  return {
    deviceId: hex(id),
    bootId: tlvBigInt(fields, T.BOOT_ID),
    sessionId: frame.sessionId,
    role,
    capabilities: tlvBigInt(fields, T.CAPABILITIES),
    maxPayload,
    dataAvailable: tlvNumber(fields, T.DATA_AVAILABLE, 1) === 1,
    projectName: tlvText(fields, T.PROJECT_NAME),
    appVersion: tlvText(fields, T.APP_VERSION),
    firmwareSha256: hex(fields.get(T.FIRMWARE_SHA256) ?? new Uint8Array()),
    firmwareRole,
    productContract: tlvText(fields, T.PRODUCT_CONTRACT),
    chipTarget: tlvText(fields, T.CHIP_TARGET),
    boardId: tlvText(fields, T.BOARD_ID),
    recoveryAbi: tlvNumber(fields, T.RECOVERY_ABI, 2),
    layoutId: tlvText(fields, T.LAYOUT_ID),
    healthTimeoutMs,
    fields,
  };
}
