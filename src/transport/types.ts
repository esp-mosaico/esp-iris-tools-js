/** Abstract bidirectional byte stream underlying `IrisSession`. */
export interface ByteTransport {
  readonly label: string;
  read(): Promise<Uint8Array | null>;
  write(bytes: Uint8Array): Promise<void>;
  /** Must interrupt a pending read and release the underlying resource. */
  close(): Promise<void>;
}
/** Structural subset, so consumers do not need ambient Web Serial types. */
export interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number; bufferSize?: number; flowControl?: "none" | "hardware" }): Promise<void>;
  close(): Promise<void>;
  setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}
export interface SerialProvider {
  requestPort(options?: { filters?: { usbVendorId: number; usbProductId?: number }[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

/** Structural WebUSB types; no ambient WebUSB declarations are required. */
export interface USBDeviceFilter {
  vendorId?: number;
  productId?: number;
  classCode?: number;
  subclassCode?: number;
  protocolCode?: number;
  serialNumber?: string;
}
export interface USBEndpointLike {
  readonly endpointNumber: number;
  readonly direction: "in" | "out";
  readonly type: "bulk" | "interrupt" | "isochronous";
  readonly packetSize: number;
}
export interface USBAlternateLike {
  readonly alternateSetting: number;
  readonly interfaceClass: number;
  readonly interfaceSubclass: number;
  readonly interfaceProtocol: number;
  readonly endpoints: readonly USBEndpointLike[];
}
export interface USBInterfaceLike {
  readonly interfaceNumber: number;
  readonly alternate: USBAlternateLike;
  readonly alternates: readonly USBAlternateLike[];
}
export interface USBConfigurationLike {
  readonly configurationValue: number;
  readonly interfaces: readonly USBInterfaceLike[];
}
export interface USBControlTransferParameters {
  requestType: "vendor";
  recipient: "interface";
  request: number;
  value: number;
  index: number;
}
export interface USBInTransferResult {
  readonly status: "ok" | "stall" | "babble";
  readonly data?: DataView;
}
export interface USBOutTransferResult {
  readonly status: "ok" | "stall" | "babble";
  readonly bytesWritten: number;
}
export interface USBDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string;
  readonly productName?: string;
  readonly manufacturerName?: string;
  readonly opened: boolean;
  readonly configuration: USBConfigurationLike | null;
  readonly configurations: readonly USBConfigurationLike[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
  controlTransferIn(setup: USBControlTransferParameters, length: number): Promise<USBInTransferResult>;
  controlTransferOut(setup: USBControlTransferParameters, data?: BufferSource): Promise<USBOutTransferResult>;
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResult>;
}
export interface USBConnectionEventLike {
  readonly device: USBDeviceLike;
}
export interface USBProvider {
  requestDevice(options: { filters: USBDeviceFilter[] }): Promise<USBDeviceLike>;
  getDevices(): Promise<USBDeviceLike[]>;
  addEventListener?(type: "disconnect", listener: (event: USBConnectionEventLike) => void): void;
  removeEventListener?(type: "disconnect", listener: (event: USBConnectionEventLike) => void): void;
}
