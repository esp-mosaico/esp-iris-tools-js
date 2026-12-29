import { afterEach, expect, it } from "vitest";
import { IrisClient } from "../src/client";
import { inspectIrisFw } from "../src/bundle";
import { UpdateWorkflow } from "../src/workflows/update";
import { Channel, SystemUpdateType as U, ControlType as C } from "../src/protocol/constants";
import { Writer, unhex } from "../src/protocol/bytes";
import { MockDevice } from "./helpers/device";
import { bundleFixture } from "./helpers/bundle";
const clients: IrisClient[] = [];
async function setup() {
  const c = new IrisClient();
  clients.push(c);
  const control = new MockDevice("control"),
    data = new MockDevice("data");
  await c.attachTransport(control, "control");
  await c.attachTransport(data, "data");
  return { c, control, data, bundle: await inspectIrisFw(bundleFixture().archive) };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close()));
});
it("transfers verified components and commits with one operation ID", async () => {
  const { c, data, bundle } = await setup(),
    stages: string[] = [];
  const result = await c.device.systemUpdate.transfer(bundle, { onProgress: p => stages.push(p.stage) });
  expect(result.completion).toBe("commit-response");
  expect(result.bytes).toBe(256);
  expect(data.frames.filter(f => f.channel === Channel.SYSTEM_UPDATE && f.type === U.DATA)).toHaveLength(4);
  expect(stages).toContain("verifying");
  expect(stages.at(-1)).toBe("committing");
});
it("reconciles lost DATA and COMMIT receipts without duplicate writes", async () => {
  const { c, data, bundle } = await setup();
  let lost = false;
  data.drop = f => {
    if (f.channel !== Channel.SYSTEM_UPDATE) return false;
    if (f.type === U.COMMIT_RESPONSE) return true;
    if (f.type === U.DATA_RESPONSE && !lost) {
      lost = true;
      return true;
    }
    return false;
  };
  const receipt = await c.device.systemUpdate.transfer(bundle, { timeoutMs: 5 });
  expect(receipt.completion).toBe("device-status");
  expect(data.frames.filter(f => f.channel === 9 && f.type === U.DATA)).toHaveLength(4);
  expect(data.frames.filter(f => f.channel === 9 && f.type === U.COMMIT)).toHaveLength(1);
});
it("reports an ambiguous commit as unknown rather than successful", async () => {
  const { c, data, bundle } = await setup();
  data.onRequest = f => {
    if (f.channel === 9 && f.type === U.COMMIT) {
      void data.close();
      return true;
    }
    return false;
  };
  const receipt = await c.device.systemUpdate.transfer(bundle);
  expect(receipt.completion).toBe("unknown");
});
it("cancels before commit and rejects unverified plans before device changes", async () => {
  const { c, data, bundle } = await setup();
  const abort = new AbortController();
  await expect(
    c.device.systemUpdate.transfer(bundle, {
      signal: abort.signal,
      onProgress: p => {
        if (p.stage === "transferring") abort.abort();
      },
    }),
  ).rejects.toThrow();
  expect(data.frames.some(f => f.channel === 9 && f.type === U.CANCEL)).toBe(true);
  expect(data.frames.some(f => f.channel === 9 && f.type === U.COMMIT)).toBe(false);
  const n = data.frames.length;
  await expect(new UpdateWorkflow(c).install({ ...bundle })).rejects.toThrow("inspectIrisFw");
  expect(data.frames).toHaveLength(n);
});
it("accepts only the same device's healthy new boot and matching inventory", async () => {
  const { c, control, data, bundle } = await setup();
  const inventory = (last: Uint8Array) =>
    new Writer()
      .u32(7)
      .u32(5)
      .bytes(new Uint8Array(32))
      .bytes(unhex(bundle.targetLayoutSha256))
      .bytes(last)
      .u32(0)
      .finish();
  control.onRequest = (f, p) => {
    if (f.channel === 9 && f.type === U.INVENTORY) {
      p.reply(f, U.INVENTORY_RESPONSE, inventory(new Uint8Array(16)));
      return true;
    }
    if (f.channel === 0 && f.type === C.RESTART) {
      p.reply(f, C.RESTART, new Writer().u32(250).finish());
      return true;
    }
    return false;
  };
  const result = await new UpdateWorkflow(c).install(bundle, {
    reconnect: async opts => {
      await c.device.close();
      const next = new MockDevice("control");
      next.bootId = opts.previousBootId + 1n;
      next.firmwareRole = 1;
      next.appVersion = "1.2.3";
      next.onRequest = (f, p) => {
        if (f.channel === 9 && f.type === U.INVENTORY) {
          p.reply(f, U.INVENTORY_RESPONSE, inventory(data.operationId));
          return true;
        }
        return false;
      };
      await c.attachTransport(next, "control");
      return c.device;
    },
  });
  expect(result.verified).toBe(true);
  expect(result.info.appVersion).toBe("1.2.3");
});
it("does not accept another firmware merely because transfer completed", async () => {
  const { c, control, bundle } = await setup();
  control.onRequest = (f, p) => {
    if (f.channel === 9 && f.type === U.INVENTORY) {
      p.reply(f, U.INVENTORY_RESPONSE, new Writer().u32(7).u32(5).bytes(new Uint8Array(80)).u32(0).finish());
      return true;
    }
    if (f.channel === 0 && f.type === C.RESTART) {
      p.reply(f, C.RESTART, new Writer().u32(250).finish());
      return true;
    }
    return false;
  };
  await expect(
    new UpdateWorkflow(c).install(bundle, {
      reconnect: async ({ previousBootId }) => {
        await c.device.close();
        const p = new MockDevice("control");
        p.bootId = previousBootId + 1n;
        p.firmwareRole = 1;
        p.onRequest = control.onRequest;
        await c.attachTransport(p, "control");
        return c.device;
      },
    }),
  ).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
});
