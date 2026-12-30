import { WiredFlasherError } from "@esp-iris-tools/mosaico-wired-flasher";
import type { TranslateFn } from "../i18n";

export interface LocalizedErrorState {
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
}

export function formatPackageError(err: unknown, t: TranslateFn): string {
  if (err instanceof WiredFlasherError && err.code === "INCOMPATIBLE_PACKAGE") {
    if (err.reason) {
      return t(`errors.packageReasons.${err.reason}`, err.details);
    }
    return err.message || t("errors.incompatiblePackageDefault");
  }
  return err instanceof Error ? err.message : String(err);
}

export function mapErrorState(err: unknown, fallbackTitle: string, t: TranslateFn): LocalizedErrorState {
  if (err instanceof WiredFlasherError) {
    switch (err.code) {
      case "CONSOLE_DATA_UNSUPPORTED":
        return {
          title: t("errors.consoleDataUnsupportedTitle"),
          message: t("errors.consoleDataUnsupportedMessage"),
          detail: t("errors.vibeUpgradeDetail"),
        };
      case "IDEA_IMPORT_UNSUPPORTED":
        return {
          title: t("errors.ideaImportUnsupportedTitle"),
          message: t("errors.ideaImportUnsupportedMessage"),
          detail: t("errors.vibeUpgradeDetail"),
        };
      case "STORAGE_FULL":
        return {
          title: t("errors.storageFullTitle"),
          message: t("errors.storageFullMessage"),
        };
      case "LIBRARY_FULL":
        return {
          title: t("errors.libraryFullTitle"),
          message: t("errors.libraryFullMessage"),
        };
      case "STORAGE_IO_ERROR":
        return {
          title: t("errors.storageIoTitle"),
          message: t("errors.storageIoMessage"),
        };
      case "HASH_MISMATCH":
        return {
          title: t("errors.hashMismatchTitle"),
          message: t("errors.hashMismatchMessage"),
        };
      case "SIGNATURE_INVALID":
        return {
          title: t("errors.signatureInvalidTitle"),
          message: t("errors.signatureInvalidMessage"),
        };
      case "INCOMPATIBLE_PACKAGE":
        return {
          title: t("errors.incompatiblePackageTitle"),
          message: formatPackageError(err, t),
        };
      case "DEVICE_BUSY":
        return {
          title: t("errors.deviceBusyTitle"),
          message: t("errors.deviceBusyMessage"),
        };
      case "PROBE_FAILED":
        return {
          title: t("errors.probeFailedTitle"),
          message: t("errors.probeFailedMessage"),
        };
      case "UNSUPPORTED_BROWSER":
        return {
          title: t("errors.unsupportedBrowserTitle"),
          message: t("errors.unsupportedBrowserMessage"),
        };
      case "FLASH_FAILED":
        return {
          title: fallbackTitle,
          message: t("errors.flashFailedMessage"),
        };
      default:
        return {
          title: fallbackTitle,
          message: err.message,
        };
    }
  }
  return {
    title: fallbackTitle,
    message: err instanceof Error ? err.message : String(err),
  };
}
