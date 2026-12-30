import { expect, it } from "vitest";
import { recoveryVersionSatisfies } from "../src/extensions/mosaico/version";
import { versionAtLeast } from "../src/workflows/acceptance";
import { IrisClient } from "../src/client";
import { inspectIrisFw } from "../src/bundle";
import { MosaicoClient } from "../src/extensions/mosaico";
import { UpdateWorkflow } from "../src/workflows/update";
import { MockDevice } from "./helpers/device";
import { bundleFixture } from "./helpers/bundle";

it.each([
  ["0.5.2-dev", "0.5.2", true],
  ["0.5", "0.5.0", true],
  ["00.05.0002+build", "0.5.2-rc", true],
  ["1.0", "0.9.99", true],
  ["0.4.9", "0.5", false],
  ["0.5.1", "0.5.2", false],
  ["4294967295.0", "1.0", true],
  ["4294967296.0", "1.0", false],
  ["v0.5.2", "0.5.2", false],
  ["0.5.2-", "0.5", false],
  ["0.5.2\n", "0.5", false],
  ["0.5", "0.5.2.1", false],
])("compares Mosaico recovery %s against %s", (actual, minimum, expected) => {
  expect(recoveryVersionSatisfies(actual, minimum)).toBe(expected);
});

it("keeps generic SemVer ordering separate", () => {
  expect(versionAtLeast("0.5.2-dev", "0.5.2")).toBe(false);
});

it("applies Mosaico version rules to online and NAND preflight", async () => {
  const client = new IrisClient(),
    device = new MockDevice("data");
  device.appVersion = "0.5.2-dev";
  const bundle = await inspectIrisFw(
    bundleFixture(manifest => {
      manifest.minimum_recovery_version = "0.5.2";
    }).archive,
  );
  try {
    await client.attachTransport(device, "data");
    await expect(new UpdateWorkflow(client).install(bundle)).rejects.toThrow("Recovery version");
    const mosaico = new MosaicoClient(client);
    const stop = () => {
      throw new Error("reached inventory");
    };
    client.device.systemUpdate.inventory = stop;
    await expect(mosaico.install(bundle)).rejects.toThrow("reached inventory");
    const staged = await mosaico.stageBundle(bundle);
    await expect(mosaico.installFromNandAndVerify(staged.manifestPath, bundle)).rejects.toThrow("reached inventory");
  } finally {
    await client.close();
  }
});
