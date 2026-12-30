import type { SerialPortLike } from "esp-iris-tools";

export type HostPlatform = "windows" | "macos" | "linux";

export interface SerialDeviceEntry {
  readonly usbVendorId: number;
  readonly usbProductId: number;
  readonly label: string;
}

export const VIBE_MODE_TINYUSB_DEVICE: SerialDeviceEntry = {
  usbVendorId: 0x303a,
  usbProductId: 0x4002,
  label: "ESP-Iris Mosaico Vibe Mode",
};

export const SERIAL_DEVICE_TABLE: readonly SerialDeviceEntry[] = [VIBE_MODE_TINYUSB_DEVICE];

export const SERIAL_FILTERS: readonly { readonly usbVendorId: number; readonly usbProductId: number }[] =
  SERIAL_DEVICE_TABLE.map(({ usbVendorId, usbProductId }) => ({ usbVendorId, usbProductId }));

function readPortInfo(port: SerialPortLike | null | undefined): { usbVendorId?: number; usbProductId?: number } {
  if (!port || typeof port.getInfo !== "function") return {};
  return port.getInfo() ?? {};
}

function formatHexId(value: number | undefined): string {
  return typeof value === "number" ? value.toString(16).padStart(4, "0") : "????";
}

export function isVibeTinyUsbPort(port: SerialPortLike | null | undefined): boolean {
  const info = readPortInfo(port);
  return (
    info.usbVendorId === VIBE_MODE_TINYUSB_DEVICE.usbVendorId &&
    info.usbProductId === VIBE_MODE_TINYUSB_DEVICE.usbProductId
  );
}

export function describeSerialPort(port: SerialPortLike | null | undefined): string {
  if (!port || typeof port.getInfo !== "function") return "Unknown Serial Port";
  const { usbVendorId, usbProductId } = readPortInfo(port);
  const match = SERIAL_DEVICE_TABLE.find(
    item => item.usbVendorId === usbVendorId && item.usbProductId === usbProductId,
  );
  const idStr = `${formatHexId(usbVendorId)}:${formatHexId(usbProductId)}`;
  return match ? `${match.label} (${idStr})` : `USB Serial (${idStr})`;
}

export function detectHostPlatform(userAgent?: string, platform?: string): HostPlatform {
  let ua: string;
  let plat: string;

  if (userAgent !== undefined || platform !== undefined) {
    ua = userAgent ?? "";
    plat = platform ?? "";
  } else if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    ua = nav.userAgent ?? "";
    plat = nav.userAgentData?.platform ?? nav.platform ?? "";
  } else {
    ua = "";
    plat = "";
  }

  if (/mac|darwin/i.test(plat) || /macintosh|mac os x/i.test(ua)) return "macos";
  if (/\bwin/i.test(plat) || /windows/i.test(ua)) return "windows";
  return "linux";
}
