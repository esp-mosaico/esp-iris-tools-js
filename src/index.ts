export {
  IrisClient,
  type ClientOptions,
  type PortSelectionRequest,
  type PortSelector,
  type ReconnectOptions,
  type ClientTransport,
  type DeviceSelectionRequest,
  type DeviceSelector,
} from "./client";
export { IrisDevice, type DeviceEvents, type SessionRoute } from "./device/device";
export {
  IrisSession,
  type RequestOptions,
  type SessionOptions,
  type SessionEvents,
  type WireMode,
} from "./session/session";
export type { DeviceInfo, LinkRole } from "./session/info";
export { WebSerialTransport, browserSerial, type SerialOpenOptions } from "./transport/web-serial";
export { WebUSBTransport, browserUSB, IRIS_USB_FILTER, type USBOpenOptions } from "./transport/web-usb";
export type {
  ByteTransport,
  SerialProvider,
  SerialPortLike,
  USBProvider,
  USBDeviceLike,
  USBDeviceFilter,
  USBConnectionEventLike,
  USBConfigurationLike,
  USBInterfaceLike,
  USBAlternateLike,
  USBEndpointLike,
  USBControlTransferParameters,
  USBInTransferResult,
  USBOutTransferResult,
} from "./transport/types";
export { ControlService, decodeJob } from "./services/control";
export {
  FileService,
  FileServiceError,
  type FileMetadata,
  type FileWriteOptions,
  type UploadSource,
  type TransferProgress,
} from "./services/files";
export {
  SystemUpdateService,
  type UpdateOptions,
  type UpdateProgress,
  type UpdateReceipt,
} from "./services/system-update";
export { MediaService, type MediaDescription, type MediaChunk, type MirrorOptions } from "./services/media";
export { OtaService, type OtaOptions } from "./services/ota";
export { CrashService } from "./services/crash";
export { UpdateWorkflow, type InstallOptions, type Compatibility, type Reconnect } from "./workflows/update";
export { OtaWorkflow, type OtaInstallOptions } from "./workflows/ota";
export { IrisError, ProtocolError, DeviceError, OutcomeUnknownError } from "./errors";
export { Capability, Channel, ControlType, FileStatus, TlvTag } from "./protocol/constants";
