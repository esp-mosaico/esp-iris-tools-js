import { sha256 } from "@noble/hashes/sha2.js";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DeviceError,
  FileServiceError,
  FileStatus,
  IrisError,
  type SerialOpenOptions,
  type SerialPortLike,
  type SerialProvider,
} from "../src/index";
import { concat, hex, utf8 } from "../src/protocol/bytes";
import {
  describeSerialPort,
  detectHostPlatform,
  generateBareIdeaCode,
  inspectWiredPackageBytes,
  isVibeTinyUsbPort,
  mapInstallError,
  SERIAL_DEVICE_TABLE,
  SERIAL_FILTERS,
  VIBE_MODE_TINYUSB_DEVICE,
  WiredFlasherError,
  WiredFlashSession,
  type InstallProgress,
  type IrisClientLike,
  type WiredFlashLogEntry,
} from "../packages/mosaico-wired-flasher/src/index";
import { bundleFixture } from "./helpers/bundle";

function createMosaicoBareFixture(
  options: {
    projectName?: string;
    release?: string;
    minimumRecoveryVersion?: string;
    includeData?: boolean;
    dataOffset?: number;
    dataSize?: number;
  } = {},
) {
  return bundleFixture((manifest, members) => {
    const app = members["app.bin"]!;
    if (options.projectName) {
      app.fill(0, 80, 112);
      app.set(utf8.encode(options.projectName), 80);
      manifest.components[0].sha256 = hex(sha256(app));
    }

    const partitionTable = new Uint8Array(4096).fill(0x5a);
    const ptSha = hex(sha256(partitionTable));
    members["partition-table.bin"] = partitionTable;

    manifest.release = options.release ?? "1.2.3";
    if (options.minimumRecoveryVersion) {
      manifest.minimum_recovery_version = options.minimumRecoveryVersion;
    }
    manifest.target_layout_sha256 = ptSha;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({
      id: 2,
      kind: "partition_table",
      target_offset: 0x8000,
      size: partitionTable.length,
      sha256: ptSha,
      file: "partition-table.bin",
    });

    if (options.includeData) {
      const dataBytes = new Uint8Array(options.dataSize ?? 4096).fill(0xc3);
      members["storage.bin"] = dataBytes;
      manifest.components.push({
        id: 3,
        kind: "data",
        target_offset: options.dataOffset ?? 0x400000,
        size: dataBytes.length,
        sha256: hex(sha256(dataBytes)),
        file: "storage.bin",
      });
    }
  });
}

async function createSignedIdeaReleaseZipFixture(
  options: {
    code?: string;
    author?: string;
    zhName?: string;
    enName?: string;
    wrapRootDir?: string;
    minimumRecoveryVersion?: string;
  } = {},
) {
  const fw = createMosaicoBareFixture({
    projectName: "clock_app",
    release: "2.4.0",
    minimumRecoveryVersion: options.minimumRecoveryVersion,
  });
  const fwManifest = fw.members["manifest.json"]!;
  const fwManifestSha = hex(sha256(fwManifest));

  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const pubHex = hex(rawPub);

  const zhIconPng = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04);
  const enFont = utf8.encode("MIFF-en-font");
  const enIconPng = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05, 0x06);

  const zhDisplay = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/display/1",
      locale: "zh-CN",
      name: { text: options.zhName ?? "桌面时钟" },
      icon: "icon.png",
    }),
  );
  const enDisplay = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/display/1",
      locale: "en",
      name: { text: options.enName ?? "Desk Clock" },
      icon: "icon.png",
    }),
  );

  const rootManifest = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/device-release/1",
      release_id: "rel-2026-clock",
      author: options.author ?? "Mosaico Studio",
      application: { id: "desk-clock", code: options.code ?? "042731" },
      firmware: {
        manifest: {
          path: "firmware/manifest.json",
          size: fwManifest.length,
          sha256: fwManifestSha,
        },
      },
      device: {
        profile: "esp-mosaico/v2",
        default_locale: "zh-CN",
        presentations: [
          {
            display: {
              path: "device/zh-CN/display.json",
              size: zhDisplay.length,
              sha256: hex(sha256(zhDisplay)),
            },
            assets: [
              {
                path: "device/zh-CN/icon.png",
                size: zhIconPng.length,
                sha256: hex(sha256(zhIconPng)),
              },
            ],
          },
          {
            display: {
              path: "device/en/display.json",
              size: enDisplay.length,
              sha256: hex(sha256(enDisplay)),
            },
            assets: [
              {
                path: "device/en/font.mif",
                size: enFont.length,
                sha256: hex(sha256(enFont)),
              },
              {
                path: "device/en/icon.png",
                size: enIconPng.length,
                sha256: hex(sha256(enIconPng)),
              },
            ],
          },
        ],
      },
    }),
  );

  const sigMessage = concat(utf8.encode("mosaico-ideas/device-release/1\0"), rootManifest);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, keyPair.privateKey, sigMessage.slice().buffer),
  );
  const signature = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/release-signature/1",
      algorithm: "ecdsa-p384-sha384",
      key_id: "mosaico-ideas-2026-1",
      manifest_sha256: hex(sha256(rootManifest)),
      signature: hex(rawSig),
    }),
  );

  const prefix = options.wrapRootDir ? `${options.wrapRootDir}/` : "";
  const zipEntries: Record<string, Uint8Array> = {
    [`${prefix}manifest.json`]: rootManifest,
    [`${prefix}manifest.sig`]: signature,
    [`${prefix}firmware/manifest.json`]: fwManifest,
    [`${prefix}firmware/partition-table.bin`]: fw.members["partition-table.bin"]!,
    [`${prefix}firmware/app.bin`]: fw.members["app.bin"]!,
    [`${prefix}device/zh-CN/display.json`]: zhDisplay,
    [`${prefix}device/zh-CN/icon.png`]: zhIconPng,
    [`${prefix}device/en/display.json`]: enDisplay,
    [`${prefix}device/en/font.mif`]: enFont,
    [`${prefix}device/en/icon.png`]: enIconPng,
  };

  return {
    zipBytes: zipSync(zipEntries),
    pubHex,
    zhIconPng,
  };
}

function createMockPort(info: { usbVendorId?: number; usbProductId?: number }, initiallyOpen = false) {
  let open = initiallyOpen;
  const close = vi.fn(async () => {
    open = false;
  });
  const setSignals = vi.fn(async () => {});
  const port: SerialPortLike = {
    get readable() {
      return open ? ({} as ReadableStream<Uint8Array>) : null;
    },
    get writable() {
      return open ? ({} as WritableStream<Uint8Array>) : null;
    },
    open: vi.fn(async () => {
      open = true;
    }),
    close,
    setSignals,
    getInfo: () => info,
  };
  return { port, close, setSignals, setOpen: (v: boolean) => (open = v) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("1. Bare .irisfw inspection & IDEA code generation", () => {
  it("generateBareIdeaCode produces 'd' + first 5 lowercase hex chars of manifestSha256", () => {
    const hash = "A1B2C3D4E5F60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff";
    const code = generateBareIdeaCode(hash);
    expect(code).toBe("da1b2c");
    expect(code).toHaveLength(6);
    expect(code).toMatch(/^d[0-9a-f]{5}$/);

    expect(() => generateBareIdeaCode("1234")).toThrow(WiredFlasherError);
    expect(() => generateBareIdeaCode("zzzzzz")).toThrow(WiredFlasherError);
  });

  it("inspectWiredPackageBytes parses a valid unsigned Mosaico .irisfw with optional data component", async () => {
    const fixture = createMosaicoBareFixture({
      projectName: "weather-station",
      release: "1.4.2",
      minimumRecoveryVersion: "0.6.0",
      includeData: true,
      dataOffset: 0x400000,
      dataSize: 4096,
    });

    const pkg = await inspectWiredPackageBytes(fixture.archive, "weather-station.irisfw");

    expect(pkg.kind).toBe("bare-irisfw");
    expect(pkg.bundle).toBeDefined();
    expect(pkg.release).toBeUndefined();
    expect(pkg.ideaCode).toBe(`d${pkg.bundle!.manifestSha256.slice(0, 5)}`);
    expect(pkg.ideaCode).toMatch(/^d[0-9a-f]{5}$/);
    expect(pkg.name).toBe("weather-station");
    expect(pkg.author).toBeUndefined();
    expect(pkg.version).toBe("1.4.2");
    expect(pkg.minimumRecoveryVersion).toBe("0.6.0");
    expect(pkg.flashSize).toBe(16 * 1024 * 1024);
    expect(pkg.iconBytes).toBeUndefined();
  });

  it("inspectWiredPackageBytes rejects non-Mosaico .irisfw bundles with structured reason", async () => {
    const incompatible = bundleFixture();
    await expect(inspectWiredPackageBytes(incompatible.archive, "bad.irisfw")).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "INCOMPATIBLE_PACKAGE",
      reason: "incompatible-bundle",
    });

    const badSchemaZip = zipSync({ "manifest.json": utf8.encode(JSON.stringify({ schema: "unknown/99" })) });
    await expect(inspectWiredPackageBytes(badSchemaZip, "bad.zip")).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "INCOMPATIBLE_PACKAGE",
      reason: "unsupported-schema",
      details: { schema: "unknown/99" },
    });
  });
});

describe("2. Signed IDEA Release .zip inspection", () => {
  it("inspectWiredPackageBytes parses a signed mosaico-ideas/device-release/1 ZIP", async () => {
    const fixture = await createSignedIdeaReleaseZipFixture({
      code: "042731",
      author: "Mosaico Studio",
      zhName: "桌面时钟",
      enName: "Desk Clock",
    });

    const pkg = await inspectWiredPackageBytes(fixture.zipBytes, "desk-clock.zip", {
      trustedPublicKeys: { "mosaico-ideas-2026-1": fixture.pubHex },
    });

    expect(pkg.kind).toBe("idea-release");
    expect(pkg.ideaCode).toBe("042731");
    expect(pkg.author).toBe("Mosaico Studio");
    expect(pkg.name).toBe("桌面时钟");
    expect(pkg.localizedNames).toEqual({ "zh-CN": "桌面时钟", en: "Desk Clock" });
    expect(pkg.version).toBe("2.4.0");
    expect(pkg.iconBytes).toEqual(fixture.zhIconPng);
    expect(pkg.release?.signatureVerified).toBe(true);
    expect(pkg.bundle).toBeUndefined();
  });

  it("handles IDEA Release ZIPs wrapped in a single root directory", async () => {
    const fixture = await createSignedIdeaReleaseZipFixture({
      code: "987654",
      zhName: "番茄钟",
      wrapRootDir: "idea-987654",
    });

    const pkg = await inspectWiredPackageBytes(fixture.zipBytes, "idea-987654.zip");
    expect(pkg.kind).toBe("idea-release");
    expect(pkg.ideaCode).toBe("987654");
    expect(pkg.name).toBe("番茄钟");
    expect(pkg.iconBytes).toEqual(fixture.zhIconPng);
  });
});

describe("3. WebSerial filters & OS detection", () => {
  it("SERIAL_FILTERS contains only Vibe Mode default VID/PID 0x303a:0x4002", () => {
    expect(SERIAL_DEVICE_TABLE).toHaveLength(1);
    expect(SERIAL_FILTERS).toEqual([{ usbVendorId: 0x303a, usbProductId: 0x4002 }]);
    expect(VIBE_MODE_TINYUSB_DEVICE).toEqual({
      usbVendorId: 0x303a,
      usbProductId: 0x4002,
      label: "ESP-Iris Mosaico Vibe Mode",
    });
  });

  it("port helpers identify Vibe Mode TinyUSB port and describe ports", () => {
    const vibePort = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }).port;
    const otherPort = createMockPort({ usbVendorId: 0x10c4, usbProductId: 0xea60 }).port;

    expect(isVibeTinyUsbPort(vibePort)).toBe(true);
    expect(isVibeTinyUsbPort(otherPort)).toBe(false);
    expect(describeSerialPort(vibePort)).toContain("303a:4002");
    expect(describeSerialPort(otherPort)).toContain("10c4:ea60");
  });

  it("detectHostPlatform accurately distinguishes windows, macos, and linux", () => {
    expect(detectHostPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", "Win32")).toBe("windows");
    expect(detectHostPlatform("", "Windows")).toBe("windows");

    expect(detectHostPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36", "MacIntel")).toBe(
      "macos",
    );
    expect(detectHostPlatform("", "macOS")).toBe("macos");
    expect(detectHostPlatform("", "Darwin")).toBe("macos");

    expect(detectHostPlatform("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36", "Linux x86_64")).toBe("linux");
    expect(detectHostPlatform("Mozilla/5.0 (X11; Ubuntu; Linux x86_64)", "")).toBe("linux");
  });
});

describe("4. WiredFlashSession Vibe Mode probe, install, error mapping, and disconnect", () => {
  it("connects via Vibe Mode data channel using signals:'cdc' for 303a:4002 and signals:'preserve' otherwise", async () => {
    const capturedOptions: { handshakeTimeoutMs: number; serialOptions: SerialOpenOptions }[] = [];

    const makeSession = () =>
      new WiredFlashSession({
        mirrorToConsole: false,
        createIrisClient: opts => {
          capturedOptions.push(opts);
          const client: IrisClientLike = {
            device: {
              info: { firmwareRole: 2, appVersion: "0.6.0", projectName: "vibe-mode", chipTarget: "esp32s31" },
              hasLink: role => role === "data",
              canUseData: () => true,
            },
            connect: vi.fn(async () => client.device),
            close: vi.fn(async () => {}),
          };
          return client;
        },
      });

    const tinyUsb = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 });
    const session1 = makeSession();
    const res1 = await session1.probeAndConnect(tinyUsb.port);
    expect(res1.vibeChannel).toBe("data");
    expect(res1.firmwareVersion).toBe("0.6.0");
    expect(session1.connected).toBe(true);
    expect(capturedOptions[0]!.serialOptions.signals).toBe("cdc");
    await session1.disconnect();
    expect(session1.connected).toBe(false);

    const otherPort = createMockPort({ usbVendorId: 0x10c4, usbProductId: 0xea60 });
    const session2 = makeSession();
    const res2 = await session2.probeAndConnect(otherPort.port);
    expect(res2.vibeChannel).toBe("data");
    expect(capturedOptions[1]!.serialOptions.signals).toBe("preserve");
    await session2.disconnect();
  });

  it("connects via Vibe Mode console channel when CONSOLE_DATA_SWITCH is supported", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 });
    const session = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 2, appVersion: "0.6.0", projectName: "vibe-mode", chipTarget: "esp32s31" },
            hasLink: role => role === "control",
            canUseData: () => true,
          },
          connect: vi.fn(async () => client.device),
          close: vi.fn(async () => {}),
        };
        return client;
      },
    });

    const result = await session.probeAndConnect(portMock.port);
    expect(result.vibeChannel).toBe("console");
    expect(session.connected).toBe(true);
    await session.disconnect();
    expect(session.connected).toBe(false);
  });

  it("immediately closes client and throws CONSOLE_DATA_UNSUPPORTED (mentioning 0.6.0) on console without CONSOLE_DATA_SWITCH", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }, true);
    const irisClose = vi.fn(async () => {});

    const session = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 2, appVersion: "0.5.9", projectName: "vibe-mode", chipTarget: "esp32s31" },
            hasLink: role => role === "control",
            canUseData: () => false,
          },
          connect: vi.fn(async () => client.device),
          close: irisClose,
        };
        return client;
      },
    });

    let caught: unknown;
    try {
      await session.probeAndConnect(portMock.port);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(WiredFlasherError);
    expect((caught as WiredFlasherError).code).toBe("CONSOLE_DATA_UNSUPPORTED");
    expect((caught as WiredFlasherError).message).toContain("0.6.0");
    expect(irisClose).toHaveBeenCalledTimes(1);
    expect(portMock.close).toHaveBeenCalledTimes(1);
    expect(session.connected).toBe(false);
  });

  it("does not gate on appVersion string when ideaImportStatus capability probe succeeds", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 });
    const session = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 2, appVersion: "0.5.1", projectName: "vibe-mode", chipTarget: "esp32s31" },
            hasLink: role => role === "data",
            canUseData: () => true,
          },
          connect: vi.fn(async () => client.device),
          close: vi.fn(async () => {}),
          ideaImportStatus: vi.fn(async () => ({ import_release: true })),
          saveToIdeas: vi.fn(),
          importIdeaRelease: vi.fn(),
        };
        return client;
      },
    });

    const res = await session.probeAndConnect(portMock.port, { requireSignedRelease: true });
    expect(res.vibeChannel).toBe("data");
    expect(res.firmwareVersion).toBe("0.5.1");
    await session.disconnect();
  });

  it("rejects with IDEA_IMPORT_UNSUPPORTED when 0x1202/12 returns ESP_ERR_NOT_FOUND, ESP_ERR_NOT_SUPPORTED, or NOT_SUPPORTED", async () => {
    const capabilityErrors: unknown[] = [
      new DeviceError(0x105, "RPC failed"),
      new DeviceError(0x106, "RPC failed"),
      new IrisError("NOT_SUPPORTED", "Unsupported"),
    ];

    for (const err of capabilityErrors) {
      for (const linkRole of ["data", "control"] as const) {
        const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }, true);
        const irisClose = vi.fn(async () => {});

        const session = new WiredFlashSession({
          mirrorToConsole: false,
          createIrisClient: () => {
            const client: IrisClientLike = {
              device: {
                info: { firmwareRole: 2, appVersion: "0.5.1", projectName: "vibe-mode", chipTarget: "esp32s31" },
                hasLink: role => role === linkRole,
                canUseData: () => true,
              },
              connect: vi.fn(async () => client.device),
              close: irisClose,
              ideaImportStatus: vi.fn(async () => {
                throw err;
              }),
              saveToIdeas: vi.fn(),
              importIdeaRelease: vi.fn(),
            };
            return client;
          },
        });

        let caught: unknown;
        try {
          await session.probeAndConnect(portMock.port);
        } catch (thrown) {
          caught = thrown;
        }

        expect(caught).toBeInstanceOf(WiredFlasherError);
        expect((caught as WiredFlasherError).code).toBe("IDEA_IMPORT_UNSUPPORTED");
        expect((caught as WiredFlasherError).message).toContain("0.6.0");
        expect(irisClose).toHaveBeenCalledTimes(1);
        expect(portMock.close).toHaveBeenCalledTimes(1);
        expect(session.connected).toBe(false);
      }
    }
  });

  it("handles import_release capability flag according to requireSignedRelease", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }, true);
    const irisClose = vi.fn(async () => {});
    const makeClient = (importRelease: boolean): IrisClientLike => {
      const client: IrisClientLike = {
        device: {
          info: { firmwareRole: 2, appVersion: "0.6.0-dev", projectName: "vibe-mode", chipTarget: "esp32s31" },
          hasLink: role => role === "data",
          canUseData: () => true,
        },
        connect: vi.fn(async () => client.device),
        close: irisClose,
        ideaImportStatus: vi.fn(async () => ({ import_release: importRelease })),
        saveToIdeas: vi.fn(),
        importIdeaRelease: vi.fn(),
      };
      return client;
    };

    const sessionBare = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => makeClient(false),
    });
    const bareRes = await sessionBare.probeAndConnect(portMock.port, { requireSignedRelease: false });
    expect(bareRes.vibeChannel).toBe("data");
    await sessionBare.disconnect();

    const sessionSignedReject = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => makeClient(false),
    });
    await expect(
      sessionSignedReject.probeAndConnect(portMock.port, { requireSignedRelease: true }),
    ).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "IDEA_IMPORT_UNSUPPORTED",
    });

    const sessionSignedOk = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => makeClient(true),
    });
    const signedRes = await sessionSignedOk.probeAndConnect(portMock.port, { requireSignedRelease: true });
    expect(signedRes.vibeChannel).toBe("data");
    await sessionSignedOk.disconnect();
  });

  it("continues connecting when 0x1202/12 returns transient ESP_ERR_TIMEOUT (0x107)", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 });
    const session = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 2, appVersion: "0.6.0", projectName: "vibe-mode", chipTarget: "esp32s31" },
            hasLink: role => role === "data",
            canUseData: () => true,
          },
          connect: vi.fn(async () => client.device),
          close: vi.fn(async () => {}),
          ideaImportStatus: vi.fn(async () => {
            throw new DeviceError(0x107, "Lock contention");
          }),
          saveToIdeas: vi.fn(),
          importIdeaRelease: vi.fn(),
        };
        return client;
      },
    });

    const res = await session.probeAndConnect(portMock.port, { requireSignedRelease: true });
    expect(res.vibeChannel).toBe("data");
    await session.disconnect();
  });

  it("disconnects cleanly and throws PROBE_FAILED when port does not respond with Vibe Mode", async () => {
    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }, true);
    const irisClose = vi.fn(async () => {});

    const sessionTimeout = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => ({
        device: { hasLink: () => false, canUseData: () => false },
        connect: vi.fn(async () => {
          throw new Error("No iris response");
        }),
        close: irisClose,
      }),
    });

    await expect(sessionTimeout.probeAndConnect(portMock.port)).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "PROBE_FAILED",
    });
    expect(irisClose).toHaveBeenCalledTimes(1);
    expect(portMock.close).toHaveBeenCalled();
    expect(sessionTimeout.connected).toBe(false);

    // Non-Vibe Mode firmware (firmwareRole === 1)
    const appClose = vi.fn(async () => {});
    const sessionNonVibe = new WiredFlashSession({
      mirrorToConsole: false,
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 1, appVersion: "1.0.0", projectName: "user-app", chipTarget: "esp32s31" },
            hasLink: role => role === "data",
            canUseData: () => true,
          },
          connect: vi.fn(async () => client.device),
          close: appClose,
        };
        return client;
      },
    });

    await expect(sessionNonVibe.probeAndConnect(portMock.port)).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "PROBE_FAILED",
    });
    expect(appClose).toHaveBeenCalledTimes(1);
    expect(sessionNonVibe.connected).toBe(false);
  });

  it("install() calls saveToIdeas / importIdeaRelease with installNor: false and mirrors logs to console", async () => {
    const logs: WiredFlashLogEntry[] = [];
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const saveToIdeas = vi.fn(async (_bundle, opts) => {
      opts?.onStage?.("staging");
      opts?.onProgress?.({ stage: "staging", bytes: 50, total: 100 });
      opts?.onStage?.("saving-idea");
      opts?.onProgress?.({ stage: "saving-idea", bytes: 100, total: 100 });
      opts?.onStage?.("checking-nand");
      opts?.onStage?.("verified");
      return { verified: true as const, imported: true as const, installedNor: false };
    });
    const importIdeaRelease = vi.fn(async (_release, opts) => {
      opts?.onStage?.("staging");
      opts?.onStage?.("verified");
      return {
        verified: true as const,
        imported: true as const,
        code: "042731",
        releaseId: "rel-2026-clock",
        installedNor: false,
      };
    });

    const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 }, true);
    const irisClose = vi.fn(async () => {});
    const session = new WiredFlashSession({
      onLog: entry => logs.push(entry),
      createIrisClient: () => {
        const client: IrisClientLike = {
          device: {
            info: { firmwareRole: 2, appVersion: "0.6.0", projectName: "vibe-mode", chipTarget: "esp32s31" },
            hasLink: role => role === "data",
            canUseData: () => true,
          },
          connect: vi.fn(async () => client.device),
          close: irisClose,
          saveToIdeas,
          importIdeaRelease,
        };
        return client;
      },
    });

    await session.probeAndConnect(portMock.port);

    const bareFixture = createMosaicoBareFixture({ projectName: "vibe-bare" });
    const barePkg = await inspectWiredPackageBytes(bareFixture.archive, "vibe-bare.irisfw");
    const bareProgress: InstallProgress[] = [];
    const bareResult = await session.install(barePkg, {
      onProgress: p => bareProgress.push(p),
    });

    expect(saveToIdeas).toHaveBeenCalledTimes(1);
    expect(saveToIdeas.mock.calls[0]![1]).toMatchObject({ installNor: false });
    expect(bareResult).toEqual({
      ideaCode: barePkg.ideaCode,
      installedNor: false,
      vibeChannel: "data",
    });
    expect(bareProgress.at(-1)).toEqual({ stage: "verified", percent: 100 });
    expect("label" in bareProgress[0]!).toBe(false);

    const releaseFixture = await createSignedIdeaReleaseZipFixture({ code: "042731" });
    const releasePkg = await inspectWiredPackageBytes(releaseFixture.zipBytes, "clock.zip");
    const releaseResult = await session.install(releasePkg);

    expect(importIdeaRelease).toHaveBeenCalledTimes(1);
    expect(importIdeaRelease.mock.calls[0]![1]).toMatchObject({ installNor: false });
    expect(releaseResult).toEqual({
      ideaCode: "042731",
      installedNor: false,
      vibeChannel: "data",
    });

    expect(logs.length).toBeGreaterThan(0);
    expect(infoSpy.mock.calls.some(args => String(args[0]).includes("[mosaico-wired-flasher:iris]"))).toBe(true);

    await session.disconnect();
    await session.disconnect();
    expect(irisClose).toHaveBeenCalledTimes(1);
    expect(portMock.close).toHaveBeenCalledTimes(1);
    expect(session.connected).toBe(false);
    expect(session.probeResult).toBeNull();
  });

  it("requestPort passes SERIAL_FILTERS (0x303a:0x4002 only) and maps NotFoundError to USER_CANCELLED", async () => {
    const requestPort = vi.fn(async () => {
      throw new DOMException("No port selected", "NotFoundError");
    });
    const serial: SerialProvider = {
      requestPort,
      getPorts: vi.fn(async () => []),
    };

    const session = new WiredFlashSession({ mirrorToConsole: false, serial });
    await expect(session.requestPort()).rejects.toMatchObject({
      name: "WiredFlasherError",
      code: "USER_CANCELLED",
    });
    expect(requestPort).toHaveBeenCalledWith({
      filters: [{ usbVendorId: 0x303a, usbProductId: 0x4002 }],
    });
  });

  it("maps known NAND/device install errors to WiredFlasherError enums and passes unmapped errors through", async () => {
    const noSpace = new FileServiceError(FileStatus.NO_SPACE);
    expect(mapInstallError(noSpace)).toMatchObject({
      name: "WiredFlasherError",
      code: "STORAGE_FULL",
      cause: noSpace,
    });
    expect(mapInstallError(new FileServiceError(FileStatus.IO))).toMatchObject({ code: "STORAGE_IO_ERROR" });
    expect(mapInstallError(new FileServiceError(FileStatus.HASH_MISMATCH))).toMatchObject({ code: "HASH_MISMATCH" });
    expect(mapInstallError(new FileServiceError(FileStatus.BUSY))).toMatchObject({ code: "DEVICE_BUSY" });
    expect(mapInstallError(new FileServiceError(FileStatus.NOT_FOUND))).toBeNull();

    expect(mapInstallError(new DeviceError(0x7a01))).toMatchObject({ code: "STORAGE_FULL" });
    expect(mapInstallError(new DeviceError(0x7a02))).toMatchObject({ code: "INCOMPATIBLE_PACKAGE" });
    expect(mapInstallError(new DeviceError(0x7a03))).toMatchObject({ code: "STORAGE_IO_ERROR" });
    expect(mapInstallError(new DeviceError(0x7a04))).toMatchObject({ code: "HASH_MISMATCH" });
    expect(mapInstallError(new DeviceError(0x7a05))).toMatchObject({ code: "LIBRARY_FULL" });
    expect(mapInstallError(new DeviceError(0x7a07))).toMatchObject({ code: "SIGNATURE_INVALID" });
    expect(mapInstallError(new DeviceError(0x103))).toMatchObject({ code: "DEVICE_BUSY" });
    expect(mapInstallError(new DeviceError(0x9999))).toBeNull();
    expect(mapInstallError(new Error("raw error"))).toBeNull();

    const fixture = createMosaicoBareFixture({ projectName: "err-test" });
    const pkg = await inspectWiredPackageBytes(fixture.archive, "err-test.irisfw");

    const runWithFailure = async (thrown: unknown): Promise<unknown> => {
      const portMock = createMockPort({ usbVendorId: 0x303a, usbProductId: 0x4002 });
      const session = new WiredFlashSession({
        mirrorToConsole: false,
        createIrisClient: () => {
          const client: IrisClientLike = {
            device: {
              info: { firmwareRole: 2, appVersion: "0.6.0", projectName: "vibe-mode", chipTarget: "esp32s31" },
              hasLink: role => role === "data",
              canUseData: () => true,
            },
            connect: vi.fn(async () => client.device),
            close: vi.fn(async () => {}),
            ideaImportStatus: vi.fn(async () => ({ import_release: true })),
            saveToIdeas: vi.fn(async () => {
              throw thrown;
            }),
            importIdeaRelease: vi.fn(),
          };
          return client;
        },
      });
      await session.probeAndConnect(portMock.port);
      try {
        await session.install(pkg);
      } catch (error) {
        return error;
      } finally {
        await session.disconnect();
      }
      return undefined;
    };

    const caughtNoSpace = await runWithFailure(new FileServiceError(FileStatus.NO_SPACE));
    expect(caughtNoSpace).toBeInstanceOf(WiredFlasherError);
    expect((caughtNoSpace as WiredFlasherError).code).toBe("STORAGE_FULL");

    const caughtDeviceFull = await runWithFailure(new DeviceError(0x7a01, "IDEA import failed"));
    expect(caughtDeviceFull).toBeInstanceOf(WiredFlasherError);
    expect((caughtDeviceFull as WiredFlasherError).code).toBe("STORAGE_FULL");

    const caughtLibraryFull = await runWithFailure(new DeviceError(0x7a05, "IDEA import failed"));
    expect(caughtLibraryFull).toBeInstanceOf(WiredFlasherError);
    expect((caughtLibraryFull as WiredFlasherError).code).toBe("LIBRARY_FULL");

    const unmappedDeviceErr = new DeviceError(0x9999, "Custom unmapped");
    const caughtUnmappedDevice = await runWithFailure(unmappedDeviceErr);
    expect(caughtUnmappedDevice).toBe(unmappedDeviceErr);
    expect(caughtUnmappedDevice).not.toBeInstanceOf(WiredFlasherError);

    const unmappedRawErr = new Error("Unexpected serial drop");
    const caughtUnmappedRaw = await runWithFailure(unmappedRawErr);
    expect(caughtUnmappedRaw).toBe(unmappedRawErr);
  });
});
