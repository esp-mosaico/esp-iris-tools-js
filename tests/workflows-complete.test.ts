import { sha256 } from "@noble/hashes/sha2.js";
import { afterEach, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import { OtaWorkflow } from "../src/workflows/ota";
import { MosaicoClient, inspectIdeaRelease } from "../src/extensions/mosaico";
import { inspectIrisFw } from "../src/bundle";
import { ControlType as C, OtaType as O, SystemUpdateType as U } from "../src/protocol/constants";
import { concat, hex, Reader, unhex, utf8, Writer } from "../src/protocol/bytes";
import { MockDevice } from "./helpers/device";
import { bundleFixture } from "./helpers/bundle";
const clients: IrisClient[] = [];
const OP = new Uint8Array(16).fill(0x77);
const inventory = (id: Uint8Array = OP, result = 0, layout = "11".repeat(32)) =>
  new Writer()
    .u32(7)
    .u32(5)
    .bytes(new Uint8Array(32))
    .bytes(unhex(layout))
    .bytes(id)
    .u32(result >>> 0)
    .finish();
async function setup() {
  const client = new IrisClient();
  clients.push(client);
  const control = new MockDevice("control"),
    data = new MockDevice("data");
  await client.attachTransport(control, "control");
  await client.attachTransport(data, "data");
  control.onRequest = (f, d) => {
    if (f.channel === 0 && f.type === C.RESTART) {
      d.reply(f, C.RESTART, new Writer().u32(250).finish());
      return true;
    }
    return false;
  };
  return { client, control, data };
}
async function boot(
  client: IrisClient,
  previousBootId: bigint,
  options: { version?: string; healthy?: boolean; operation?: Uint8Array; layout?: string } = {},
) {
  await client.device.close();
  const next = new MockDevice("control");
  next.bootId = previousBootId + 1n;
  next.firmwareRole = 1;
  next.appVersion = options.version ?? "1.2.3";
  if (options.healthy === false) next.drop = f => f.channel === 2 && f.type === 3;
  next.onRequest = (f, d) => {
    if (f.channel === 9 && f.type === U.INVENTORY) {
      d.reply(f, U.INVENTORY_RESPONSE, inventory(options.operation, 0, options.layout));
      return true;
    }
    return false;
  };
  await client.attachTransport(next, "control");
  return client.device;
}
function otaDevice(data: MockDevice, image: Uint8Array, lostEnd = false) {
  data.onRequest = (f, d) => {
    if (f.channel !== 6) return false;
    if (f.type === O.BEGIN)
      d.reply(
        f,
        O.BEGIN_RESPONSE,
        new Writer().u32(1).u32(image.length).u16(1000).u8(5).bytes(new TextEncoder().encode("ota_0")).finish(),
      );
    if (f.type === O.DATA) {
      const r = new Reader(f.payload),
        offset = r.u32();
      d.reply(
        f,
        O.DATA_RESPONSE,
        new Writer()
          .u32(offset + f.payload.length - 4)
          .u16(1000)
          .u16(0)
          .finish(),
      );
    }
    if (f.type === O.END) {
      if (lostEnd) void d.close();
      else d.reply(f, O.END_RESPONSE, new Writer().u32(1).u32(0).finish());
    }
    if (f.type === O.CANCEL) d.reply(f, O.STATUS, new Uint8Array(20));
    return true;
  };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
it("OTA verifies a healthy new boot even if the END receipt was lost", async () => {
  const { client, data } = await setup(),
    { image } = bundleFixture();
  otaDevice(data, image, true);
  const stages: string[] = [];
  const result = await new OtaWorkflow(client).install(image, {
    onStage: s => stages.push(s),
    reconnect: ({ previousBootId }) => boot(client, previousBootId),
  });
  expect(result.completion).toBe("unknown");
  expect(result.verified).toBe(true);
  expect(stages.at(-1)).toBe("verified");
  expect(data.frames.filter(f => f.channel === 6 && f.type === O.END)).toHaveLength(1);
});
it("OTA rejects wrong firmware and missing HEALTHY instead of treating transfer as success", async () => {
  for (const failure of ["wrong-version", "no-health"]) {
    const { client, data } = await setup(),
      { image } = bundleFixture();
    otaDevice(data, image);
    await expect(
      new OtaWorkflow(client).install(image, {
        healthTimeoutMs: 50,
        reconnect: ({ previousBootId }) =>
          boot(client, previousBootId, failure === "wrong-version" ? { version: "bad" } : { healthy: false }),
      }),
    ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  }
});
it("OTA checks the caller's target and complete image identity before sending", async () => {
  const { client, data } = await setup(),
    { image } = bundleFixture();
  await expect(new OtaWorkflow(client).install(image, { compatibility: { chipTarget: "esp32s3" } })).rejects.toThrow(
    "target",
  );
  image.fill(0, 176, 208);
  await expect(new OtaWorkflow(client).install(image)).rejects.toThrow("ELF SHA");
  expect(data.frames.some(f => f.channel === 6)).toBe(false);
});
async function nandSetup(mode: "success" | "failed" | "stale" | "fast-reboot" = "success") {
  const state = await setup(),
    mosaico = new MosaicoClient(state.client),
    fixture = bundleFixture(),
    bundle = await inspectIrisFw(fixture.archive);
  const { manifestPath } = await mosaico.stageBundle(bundle);
  let started = false,
    starts = 0;
  state.control.onRequest = (f, d) => {
    if (f.channel === 9 && f.type === U.INVENTORY) {
      d.reply(
        f,
        U.INVENTORY_RESPONSE,
        inventory(started && mode !== "stale" ? OP : new Uint8Array(16), started && mode === "failed" ? 0x101 : 0),
      );
      return true;
    }
    if (f.channel === 0 && f.type === C.REQUEST) {
      const r = new Reader(f.payload);
      if (r.u16() !== 0x1201 || r.u16() !== 2) return false;
      started = true;
      starts++;
      if (mode === "fast-reboot") void d.close();
      else d.reply(f, C.RESPONSE, new Writer().u16(0x1201).u16(2).u32(0).u16(0).u16(0).finish());
      return true;
    }
    return false;
  };
  return { ...state, mosaico, bundle, manifestPath, starts: () => starts };
}
it("NAND verifies the stored source, observes commit and validates the target after reboot", async () => {
  const s = await nandSetup();
  const stages: string[] = [];
  const result = await s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle, {
    timeoutMs: 500,
    pollIntervalMs: 1,
    onStage: stage => stages.push(stage),
    reconnect: ({ previousBootId }) => boot(s.client, previousBootId),
  });
  expect(result.verified).toBe(true);
  expect(result.evidence).toBe("observed-commit-and-target");
  expect(s.starts()).toBe(1);
  expect(stages.at(-1)).toBe("verified");
});
it("NAND handles immediate reboot without a start receipt but never retries the RPC", async () => {
  const s = await nandSetup("fast-reboot");
  const result = await s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle, {
    timeoutMs: 500,
    reconnect: ({ previousBootId }) => boot(s.client, previousBootId),
  });
  expect(result.verified).toBe(true);
  expect(result.evidence).toBe("new-commit-and-target");
  expect(s.starts()).toBe(1);
});
it("NAND refuses altered stored content before starting installation", async () => {
  const s = await nandSetup();
  const name = [...s.data.files.keys()].find(n => n.endsWith("app.bin"))!;
  s.data.files.get(name)![0] = 0;
  await expect(s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle)).rejects.toThrow("component differs");
  expect(s.starts()).toBe(0);
});
it("NAND surfaces a new failed result and refuses stale inventory evidence", async () => {
  const failed = await nandSetup("failed");
  await expect(
    failed.mosaico.installFromNandAndVerify(failed.manifestPath, failed.bundle, { timeoutMs: 100 }),
  ).rejects.toMatchObject({ code: "DEVICE", deviceCode: 0x101 });
  const stale = await nandSetup("stale");
  await expect(
    stale.mosaico.installFromNandAndVerify(stale.manifestPath, stale.bundle, { timeoutMs: 30, pollIntervalMs: 1 }),
  ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  expect(stale.starts()).toBe(1);
});
it("NAND does not accept a different inventory operation after observing the commit", async () => {
  const s = await nandSetup();
  await expect(
    s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle, {
      timeoutMs: 500,
      reconnect: ({ previousBootId }) => boot(s.client, previousBootId, { operation: new Uint8Array(16).fill(0x88) }),
    }),
  ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
});
it("invalid acceptance budgets cannot start a destructive workflow", async () => {
  const { client, control, data } = await setup(),
    { image } = bundleFixture();
  const before = control.frames.length;
  await expect(new OtaWorkflow(client).install(image, { healthTimeoutMs: 0 })).rejects.toThrow("timeout");
  expect(control.frames).toHaveLength(before);
  expect(data.frames.some(f => f.channel === 6)).toBe(false);
  const s = await nandSetup();
  await expect(s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle, { timeoutMs: NaN })).rejects.toThrow(
    "timeout",
  );
  expect(s.starts()).toBe(0);
});
it("NAND reports aggregate upload and verified readback progress", async () => {
  const s = await nandSetup();
  const progress: { stage: string; bytes: number; total: number }[] = [];
  await s.mosaico.stageBundle(s.bundle, { onProgress: p => progress.push(p) });
  await s.mosaico.installFromNandAndVerify(s.manifestPath, s.bundle, {
    timeoutMs: 500,
    pollIntervalMs: 1,
    onProgress: p => progress.push(p),
    reconnect: ({ previousBootId }) => boot(s.client, previousBootId),
  });
  for (const stage of ["staging", "checking-nand"]) {
    const samples = progress.filter(p => p.stage === stage);
    expect(samples.length).toBeGreaterThan(1);
    expect(samples[0]!.bytes).toBe(0);
    expect(samples.at(-1)!.bytes).toBe(samples.at(-1)!.total);
    expect(samples.every((p, i) => !i || p.bytes >= samples[i - 1]!.bytes)).toBe(true);
  }
});
function ideaBundleFixture() {
  return bundleFixture((manifest, members) => {
    const table = new Uint8Array(4096).fill(0x5a),
      digest = hex(sha256(table));
    members["partition.bin"] = table;
    manifest.release = "1.2.3";
    manifest.target_layout_sha256 = digest;
    manifest.components[0].target_offset = 0x210000;
    manifest.components.unshift({
      id: 2,
      kind: "partition_table",
      target_offset: 0x8000,
      size: 4096,
      sha256: digest,
      file: "partition.bin",
    });
  });
}
it.each([false, true])("IDEA import waits for the matching result; NOR opt-in is %s", async installNor => {
  let client: IrisClient, control: MockDevice;
  if (installNor) ({ client, control } = await setup());
  else {
    client = new IrisClient();
    clients.push(client);
    control = new MockDevice("data");
    await client.attachTransport(control, "data");
  }
  const fixture = ideaBundleFixture();
  const bundle = await inspectIrisFw(fixture.archive);
  const events: { stage: string; bytes: number; total: number }[] = [];
  let started = 0,
    polls = 0;
  control.onRequest = (f, d) => {
    if (f.channel !== 0 || f.type !== C.REQUEST) return false;
    const r = new Reader(f.payload),
      service = r.u16(),
      method = r.u16();
    r.u32();
    const n = r.u16();
    r.u16();
    const input = r.take(n);
    let output: Uint8Array;
    if (service !== 0x1202) return false;
    if (method === 11) {
      started++;
      const req = JSON.parse(new TextDecoder().decode(input)) as Record<string, unknown>;
      expect(req.manifest_sha256).toBe(bundle.manifestSha256);
      expect(req.install_nor).toBe(installNor);
      expect(req.name).toBe("demo");
      expect(req.signed_release).toBeUndefined();
      output = new Writer().u32(10).finish();
    } else if (method === 12) {
      if (started) polls++;
      output = new TextEncoder().encode(
        JSON.stringify({
          revision: polls <= 1 ? 10 : 11,
          busy: polls === 1,
          terminal: polls > 1,
          failed: false,
          cancelled: false,
          command: 18,
          terminal_command: 18,
          error: 0,
          error_name: "ESP_OK",
          phase: polls === 1 ? 1 : 5,
          received: 50,
          total: 100,
          files_verified: 0,
          file_count: 2,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
    } else return false;
    d.reply(
      f,
      C.RESPONSE,
      new Writer().u16(service).u16(method).u32(0).u16(output.length).u16(0).bytes(output).finish(),
    );
    return true;
  };
  const result = await new MosaicoClient(client).saveToIdeas(bundle, {
    installNor,
    pollIntervalMs: 1,
    onProgress: p => events.push(p),
  });
  expect(result.imported).toBe(true);
  expect(result.installedNor).toBe(installNor);
  expect(started).toBe(1);
  expect(events.some(p => p.stage === "saving-idea" && p.bytes === 50)).toBe(true);
});

it("IDEA import probes old firmware before uploading files", async () => {
  const { client, control, data } = await setup(),
    bundle = await inspectIrisFw(ideaBundleFixture().archive);
  control.onRequest = (f, d) => {
    if (f.channel !== 0 || f.type !== C.REQUEST) return false;
    const r = new Reader(f.payload),
      service = r.u16(),
      method = r.u16();
    if (service !== 0x1202 || method !== 12) return false;
    d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x106).u16(0).u16(0).finish());
    return true;
  };
  await expect(new MosaicoClient(client).saveToIdeas(bundle)).rejects.toMatchObject({ code: "DEVICE" });
  expect(data.frames.some(f => f.channel === 5)).toBe(false);
});

async function signedIdeaReleaseFixture() {
  const fw = ideaBundleFixture();
  const fwManifest = fw.members["manifest.json"]!;
  const fwSha = hex(sha256(fwManifest));
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const pubHex = hex(rawPub);

  const files = new Map<string, Uint8Array>();
  files.set("firmware/manifest.json", fwManifest);
  for (const c of fw.manifest.components as { file: string }[]) {
    files.set(`firmware/${c.file}`, fw.members[c.file]!);
  }
  const makeLocale = (locale: "zh-CN" | "en") => {
    const display = utf8.encode(JSON.stringify({ schema: "mosaico-ideas/display/1", locale }));
    const font = utf8.encode(`font-${locale}`);
    files.set(`device/${locale}/display.json`, display);
    files.set(`device/${locale}/font.mif`, font);
    return {
      display: { path: `device/${locale}/display.json`, size: display.length, sha256: hex(sha256(display)) },
      assets: [{ path: `device/${locale}/font.mif`, size: font.length, sha256: hex(sha256(font)) }],
    };
  };
  const rootManifest = utf8.encode(
    JSON.stringify({
      schema: "mosaico-ideas/device-release/1",
      release_id: "rel-2026-1",
      author: "Mosaico Team",
      application: { id: "demo-app", code: "042731" },
      firmware: { manifest: { path: "firmware/manifest.json", size: fwManifest.length, sha256: fwSha } },
      device: {
        profile: "esp-mosaico/v2",
        default_locale: "zh-CN",
        presentations: [makeLocale("zh-CN"), makeLocale("en")],
      },
    }),
  );
  const message = concat(utf8.encode("mosaico-ideas/device-release/1\0"), rootManifest);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, keyPair.privateKey, message.slice().buffer),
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
  return { rootManifest, signature, files, pubHex, fwSha, publicKey: keyPair.publicKey };
}

it("inspectIdeaRelease verifies signatures and rejects tampered manifests", async () => {
  const f = await signedIdeaReleaseFixture();
  const pkg = await inspectIdeaRelease(
    { manifest: f.rootManifest, signature: f.signature, files: f.files },
    { trustedPublicKeys: { "mosaico-ideas-2026-1": f.pubHex } },
  );
  expect(pkg.code).toBe("042731");
  expect(pkg.releaseId).toBe("rel-2026-1");
  expect(pkg.author).toBe("Mosaico Team");
  expect(pkg.signatureVerified).toBe(true);
  expect(pkg.displayFiles).toHaveLength(4);

  const tampered = f.rootManifest.slice();
  tampered[new TextDecoder().decode(tampered).indexOf("042731")] = "9".charCodeAt(0);
  await expect(
    inspectIdeaRelease(
      { manifest: tampered, signature: f.signature, files: f.files },
      { trustedPublicKeys: { "mosaico-ideas-2026-1": f.pubHex } },
    ),
  ).rejects.toThrow("SHA-256 mismatch");

  const wrongKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
  const wrongPub = hex(new Uint8Array(await crypto.subtle.exportKey("raw", wrongKey.publicKey)));
  await expect(
    inspectIdeaRelease(
      { manifest: f.rootManifest, signature: f.signature, files: f.files },
      { trustedPublicKeys: { "mosaico-ideas-2026-1": wrongPub } },
    ),
  ).rejects.toThrow("Invalid IDEA release signature");
});

it("inspectIdeaRelease accepts P-384 CryptoKey and SPKI PEM and rejects old or malformed signatures", async () => {
  const f = await signedIdeaReleaseFixture();
  const input = { manifest: f.rootManifest, signature: f.signature, files: f.files };
  const keys = (key: CryptoKey | string) => ({ trustedPublicKeys: { "mosaico-ideas-2026-1": key } });
  expect((await inspectIdeaRelease(input, keys(f.publicKey))).signatureVerified).toBe(true);
  const der = new Uint8Array(await crypto.subtle.exportKey("spki", f.publicKey));
  const pem = `-----BEGIN PUBLIC KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PUBLIC KEY-----`;
  expect((await inspectIdeaRelease(input, keys(pem))).signatureVerified).toBe(true);

  const sig = JSON.parse(new TextDecoder().decode(f.signature));
  const altered = (fields: object) => ({ ...input, signature: utf8.encode(JSON.stringify({ ...sig, ...fields })) });
  await expect(inspectIdeaRelease(altered({ algorithm: "ecdsa-p256-sha256" }))).rejects.toThrow(
    "Unsupported IDEA signature algorithm",
  );
  await expect(inspectIdeaRelease(altered({ signature: sig.signature.slice(0, -2) }))).rejects.toThrow(
    "Invalid raw P-384 signature",
  );
  const oldKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  await expect(inspectIdeaRelease(input, keys(oldKey.publicKey))).rejects.toThrow("Expected P-384 verification key");
});

it.each([false, true])(
  "importIdeaRelease stages .idea sidecar and imports 6-digit IDEA ID (installNor=%s)",
  async installNor => {
    const { client, control, data } = await setup();
    const f = await signedIdeaReleaseFixture();
    const pkg = await inspectIdeaRelease(
      { manifest: f.rootManifest, signature: f.signature, files: f.files },
      { trustedPublicKeys: { "mosaico-ideas-2026-1": f.pubHex } },
    );
    let started = 0,
      polls = 0;
    control.onRequest = (frame, d) => {
      if (frame.channel !== 0 || frame.type !== C.REQUEST) return false;
      const r = new Reader(frame.payload),
        service = r.u16(),
        method = r.u16();
      r.u32();
      const n = r.u16();
      r.u16();
      const input = r.take(n);
      if (service !== 0x1202) return false;
      let output: Uint8Array;
      if (method === 11) {
        started++;
        const req = JSON.parse(new TextDecoder().decode(input)) as Record<string, unknown>;
        expect(req).toEqual({
          manifest_sha256: f.fwSha,
          install_nor: installNor,
          signed_release: true,
          code: "042731",
        });
        output = new Writer().u32(20).finish();
      } else if (method === 12) {
        if (started) polls++;
        const busy = polls === 1 || polls === 2;
        const phase = polls === 1 ? 1 : polls === 2 ? 2 : 5;
        const received = polls === 1 ? 50 : polls === 2 ? 80 : 100;
        output = utf8.encode(
          JSON.stringify({
            revision: !busy && started > 0 ? 21 : 20,
            busy,
            terminal: started > 0 && !busy,
            failed: false,
            cancelled: false,
            command: 18,
            terminal_command: 18,
            error: 0,
            error_name: "ESP_OK",
            phase,
            received,
            total: 100,
            files_verified: polls === 2 ? 3 : 0,
            file_count: 6,
            preview_ready: false,
            preview_id: 0,
            preview_state: 0,
            preview_code: "",
            flash_size: 16 * 1024 * 1024,
            import_release: true,
            release_key_ids: ["mosaico-ideas-2026-1"],
          }),
        );
      } else return false;
      d.reply(
        frame,
        C.RESPONSE,
        new Writer().u16(service).u16(method).u32(0).u16(output.length).u16(0).bytes(output).finish(),
      );
      return true;
    };
    const stages: string[] = [];
    const progress: { stage: string; bytes: number; total: number }[] = [];
    const res = await new MosaicoClient(client).importIdeaRelease(pkg, {
      installNor,
      pollIntervalMs: 1,
      onStage: s => stages.push(s),
      onProgress: p => progress.push(p),
    });
    expect(res.code).toBe("042731");
    expect(res.releaseId).toBe("rel-2026-1");
    expect(res.installedNor).toBe(installNor);
    expect(stages).toEqual(["staging", "saving-idea", "checking-nand", "verified"]);
    expect(progress.some(p => p.stage === "saving-idea" && p.bytes === 50)).toBe(true);
    expect(progress.some(p => p.stage === "checking-nand" && p.bytes === 80)).toBe(true);
    expect(data.files.has(`nand/system-update/${f.fwSha}/.idea/manifest.json`)).toBe(true);
    expect(data.files.has(`nand/system-update/${f.fwSha}/.idea/manifest.sig`)).toBe(true);
    expect(data.files.has(`nand/system-update/${f.fwSha}/.idea/device/zh-CN/display.json`)).toBe(true);
    expect(data.files.has(`nand/system-update/${f.fwSha}/.idea/device/en/font.mif`)).toBe(true);
  },
);

it("importIdeaRelease detects a reconnect during staging and refuses to submit RPC 11", async () => {
  const { client, control } = await setup();
  const f = await signedIdeaReleaseFixture();
  const pkg = await inspectIdeaRelease({ manifest: f.rootManifest, signature: f.signature, files: f.files });
  let rpc11Calls = 0;
  control.onRequest = (frame, d) => {
    if (frame.channel !== 0 || frame.type !== C.REQUEST) return false;
    const r = new Reader(frame.payload),
      service = r.u16(),
      method = r.u16();
    if (service !== 0x1202) return false;
    if (method === 11) {
      rpc11Calls++;
      return false;
    }
    if (method !== 12) return false;
    const out = utf8.encode(
      JSON.stringify({
        revision: 1,
        busy: false,
        terminal: false,
        failed: false,
        cancelled: false,
        command: 0,
        terminal_command: 0,
        error: 0,
        error_name: "ESP_OK",
        phase: 0,
        received: 0,
        total: 0,
        files_verified: 0,
        file_count: 0,
        preview_ready: false,
        preview_id: 0,
        preview_state: 0,
        preview_code: "",
        flash_size: 16 * 1024 * 1024,
        import_release: true,
        release_key_ids: ["mosaico-ideas-2026-1"],
      }),
    );
    d.reply(frame, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
    return true;
  };
  const mosaico = new MosaicoClient(client);
  mosaico.stageIdeaRelease = async () => {
    await client.device.close();
    const replacementControl = new MockDevice("control");
    replacementControl.bootId = 999n;
    await client.attachTransport(replacementControl, "control");
    return {
      manifestPath: `/nand/system-update/${f.fwSha}/manifest.json`,
      releaseManifestPath: `/nand/system-update/${f.fwSha}/.idea/manifest.json`,
    };
  };
  await expect(mosaico.importIdeaRelease(pkg)).rejects.toThrow("Device session changed while staging IDEA");
  expect(rpc11Calls).toBe(0);
});

it("importIdeaRelease rejects unsupported firmware, flash mismatch, and untrusted key before upload", async () => {
  const { client, control, data } = await setup();
  const f = await signedIdeaReleaseFixture();
  const pkg = await inspectIdeaRelease({ manifest: f.rootManifest, signature: f.signature, files: f.files });

  const replyStatus = (extra: Record<string, unknown>) => {
    control.onRequest = (frame, d) => {
      if (frame.channel !== 0 || frame.type !== C.REQUEST) return false;
      const r = new Reader(frame.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202 || method !== 12) return false;
      const out = utf8.encode(
        JSON.stringify({
          revision: 1,
          busy: false,
          terminal: false,
          failed: false,
          cancelled: false,
          command: 0,
          terminal_command: 0,
          error: 0,
          error_name: "ESP_OK",
          phase: 0,
          received: 0,
          total: 0,
          files_verified: 0,
          file_count: 0,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
          ...extra,
        }),
      );
      d.reply(
        frame,
        C.RESPONSE,
        new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish(),
      );
      return true;
    };
  };

  replyStatus({ import_release: false });
  await expect(new MosaicoClient(client).importIdeaRelease(pkg)).rejects.toThrow(
    "does not support signed IDEA release",
  );

  replyStatus({ import_release: true, flash_size: 8 * 1024 * 1024, release_key_ids: ["mosaico-ideas-2026-1"] });
  await expect(new MosaicoClient(client).importIdeaRelease(pkg)).rejects.toThrow("flash size");

  replyStatus({ import_release: true, flash_size: 16 * 1024 * 1024, release_key_ids: ["other-key"] });
  await expect(new MosaicoClient(client).importIdeaRelease(pkg)).rejects.toThrow("signing key");

  expect(data.frames.filter(fr => fr.channel === 8)).toHaveLength(0);
});

it("IDEA import retries transient 0x107 status timeout and distinguishes unconfirmed errors from terminal failure", async () => {
  const fixture = ideaBundleFixture();
  const bundle = await inspectIrisFw(fixture.archive);

  {
    const { client, control } = await setup();
    let started = 0,
      polls = 0;
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      if (method === 11) {
        started++;
        const out = new Writer().u32(30).finish();
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
        return true;
      }
      if (method !== 12) return false;
      if (started) {
        polls++;
        if (polls <= 2) {
          d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x107).u16(0).u16(0).finish());
          return true;
        }
      }
      const busy = polls === 3;
      const out = utf8.encode(
        JSON.stringify({
          revision: !busy && started > 0 ? 31 : 30,
          busy,
          terminal: started > 0 && !busy,
          failed: false,
          cancelled: false,
          command: 18,
          terminal_command: 18,
          error: 0,
          error_name: "ESP_OK",
          phase: busy ? 1 : 5,
          received: 50,
          total: 100,
          files_verified: 0,
          file_count: 2,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    const res = await new MosaicoClient(client).saveToIdeas(bundle, { pollIntervalMs: 1 });
    expect(res.imported).toBe(true);
    expect(polls).toBe(4);
  }

  {
    const { client, control } = await setup();
    let started = false;
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      if (method === 11) {
        started = true;
        const out = new Writer().u32(40).finish();
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
        return true;
      }
      if (method !== 12) return false;
      if (started) {
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x107).u16(0).u16(0).finish());
        return true;
      }
      const out = utf8.encode(
        JSON.stringify({
          revision: 40,
          busy: false,
          terminal: false,
          failed: false,
          cancelled: false,
          command: 0,
          terminal_command: 0,
          error: 0,
          error_name: "ESP_OK",
          phase: 0,
          received: 0,
          total: 0,
          files_verified: 0,
          file_count: 0,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    await expect(
      new MosaicoClient(client).saveToIdeas(bundle, { pollIntervalMs: 1, timeoutMs: 25 }),
    ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  }

  {
    const { client, control } = await setup();
    let started = false;
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      if (method === 11) {
        started = true;
        const out = new Writer().u32(50).finish();
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
        return true;
      }
      if (method !== 12) return false;
      const out = utf8.encode(
        JSON.stringify({
          revision: started ? 51 : 50,
          busy: false,
          terminal: started,
          failed: started,
          cancelled: false,
          command: 18,
          terminal_command: 18,
          error: started ? 0x7a07 : 0,
          error_name: started ? "ESP_FAIL" : "ESP_OK",
          phase: 0,
          received: 0,
          total: 0,
          files_verified: 0,
          file_count: 0,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    await expect(new MosaicoClient(client).saveToIdeas(bundle, { pollIntervalMs: 1 })).rejects.toMatchObject({
      code: "DEVICE",
      deviceCode: 0x7a07,
    });
  }
});

it("IDEA import treats start RPC 0x107 timeout as OutcomeUnknownError without retrying", async () => {
  const fixture = ideaBundleFixture();
  const bundle = await inspectIrisFw(fixture.archive);

  {
    const { client, control } = await setup();
    let rpc11Calls = 0;
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      if (method === 11) {
        rpc11Calls++;
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x107).u16(0).u16(0).finish());
        return true;
      }
      if (method !== 12) return false;
      const out = utf8.encode(
        JSON.stringify({
          revision: 1,
          busy: false,
          terminal: false,
          failed: false,
          cancelled: false,
          command: 0,
          terminal_command: 0,
          error: 0,
          error_name: "ESP_OK",
          phase: 0,
          received: 0,
          total: 0,
          files_verified: 0,
          file_count: 0,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    await expect(new MosaicoClient(client).saveToIdeas(bundle, { installNor: true })).rejects.toMatchObject({
      code: "OUTCOME_UNKNOWN",
    });
    expect(rpc11Calls).toBe(1);
  }

  {
    const { client, control } = await setup();
    let rpc11Calls = 0;
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      if (method === 11) {
        rpc11Calls++;
        d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0x103).u16(0).u16(0).finish());
        return true;
      }
      if (method !== 12) return false;
      const out = utf8.encode(
        JSON.stringify({
          revision: 1,
          busy: false,
          terminal: false,
          failed: false,
          cancelled: false,
          command: 0,
          terminal_command: 0,
          error: 0,
          error_name: "ESP_OK",
          phase: 0,
          received: 0,
          total: 0,
          files_verified: 0,
          file_count: 0,
          preview_ready: false,
          preview_id: 0,
          preview_state: 0,
          preview_code: "",
        }),
      );
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    await expect(new MosaicoClient(client).saveToIdeas(bundle, { installNor: true })).rejects.toMatchObject({
      code: "DEVICE",
      deviceCode: 0x103,
    });
    expect(rpc11Calls).toBe(1);
  }
});

it("ideaStatus routes to 0x1202/12 on data-only links and 0x1202/9 when control is present", async () => {
  const statusPayload = (extra: Record<string, unknown> = {}) =>
    utf8.encode(
      JSON.stringify({
        revision: 5,
        busy: false,
        terminal: false,
        failed: false,
        cancelled: false,
        command: 0,
        terminal_command: 0,
        error: 0,
        error_name: "ESP_OK",
        phase: 0,
        received: 0,
        total: 0,
        files_verified: 0,
        file_count: 0,
        preview_ready: false,
        preview_id: 0,
        preview_state: 0,
        preview_code: "",
        ...extra,
      }),
    );

  {
    const client = new IrisClient();
    clients.push(client);
    const data = new MockDevice("data");
    const calls: number[] = [];
    data.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      calls.push(method);
      const out = statusPayload({ flash_size: 16 * 1024 * 1024, import_release: true, release_key_ids: ["k1"] });
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    await client.attachTransport(data, "data");
    const mosaico = new MosaicoClient(client);
    const status = await mosaico.ideaStatus();
    expect(calls).toEqual([12]);
    expect(status.import_release).toBe(true);
    expect(status.release_key_ids).toEqual(["k1"]);
    await mosaico.ideaImportStatus();
    expect(calls).toEqual([12, 12]);
  }

  {
    const { client, control } = await setup();
    const calls: number[] = [];
    control.onRequest = (f, d) => {
      if (f.channel !== 0 || f.type !== C.REQUEST) return false;
      const r = new Reader(f.payload),
        service = r.u16(),
        method = r.u16();
      if (service !== 0x1202) return false;
      calls.push(method);
      const out =
        method === 12
          ? statusPayload({ flash_size: 16 * 1024 * 1024, import_release: true, release_key_ids: ["k2"] })
          : statusPayload();
      d.reply(f, C.RESPONSE, new Writer().u16(service).u16(method).u32(0).u16(out.length).u16(0).bytes(out).finish());
      return true;
    };
    const mosaico = new MosaicoClient(client);
    expect((await mosaico.ideaStatus()).revision).toBe(5);
    expect((await mosaico.ideaImportStatus()).release_key_ids).toEqual(["k2"]);
    expect(calls).toEqual([9, 12]);
  }
});

it("inspectIdeaRelease rejects device/<locale>/manifest.json regardless of case", async () => {
  for (const name of ["manifest.json", "MANIFEST.JSON"]) {
    const f = await signedIdeaReleaseFixture();
    const root = JSON.parse(new TextDecoder().decode(f.rootManifest));
    const assetBytes = utf8.encode("{}");
    const assetPath = `device/en/${name}`;
    f.files.set(assetPath, assetBytes);
    root.device.presentations[1].assets.push({
      path: assetPath,
      size: assetBytes.length,
      sha256: hex(sha256(assetBytes)),
    });
    const manifest = utf8.encode(JSON.stringify(root));
    const sig = JSON.parse(new TextDecoder().decode(f.signature));
    sig.manifest_sha256 = hex(sha256(manifest));
    await expect(
      inspectIdeaRelease({ manifest, signature: utf8.encode(JSON.stringify(sig)), files: f.files }),
    ).rejects.toThrow("Invalid IDEA component filename");
  }
});
