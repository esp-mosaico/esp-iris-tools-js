import { readFile } from "node:fs/promises";
import { generateKeyPairSync, sign } from "node:crypto";
import { zipSync } from "fflate";
import { expect, it } from "vitest";
import { inspectIrisFw } from "../src/bundle";
import { utf8, view } from "../src/protocol/bytes";
import { strictJson } from "../src/bundle/strict-json";
import { bundleFixture } from "./helpers/bundle";
it("parses a bounded irisfw and keeps a verified immutable plan", async () => {
  const b = await inspectIrisFw(new Blob([bundleFixture().archive]));
  expect(b.chipId).toBe(32);
  expect(b.components[0]!.firmware?.version).toBe("1.2.3");
  expect(Object.isFrozen(b.components[0])).toBe(true);
});
it("matches Python-produced signed and unsigned archives", async () => {
  const unsigned = new Uint8Array(await readFile(new URL("./fixtures/python-unsigned.irisfw", import.meta.url)));
  const signed = new Uint8Array(await readFile(new URL("./fixtures/python-signed.irisfw", import.meta.url)));
  const key = await readFile(new URL("./fixtures/python-public.pem", import.meta.url), "utf8");
  expect((await inspectIrisFw(unsigned)).signatureVerified).toBe(false);
  expect((await inspectIrisFw(signed, { trustedPublicKey: key })).signatureVerified).toBe(true);
});
it("verifies DER P-256 signatures over original manifest bytes and applies trust policy", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { members, manifest } = bundleFixture();
  const bytes = utf8.encode(
    JSON.stringify({ ...manifest, signature: { algorithm: "ecdsa-p256-sha256", key_id: "test" } }, null, 2),
  );
  members["manifest.json"] = bytes;
  members["manifest.sig"] = new Uint8Array(sign("sha256", bytes, privateKey));
  const key = publicKey.export({ type: "spki", format: "pem" }).toString();
  expect((await inspectIrisFw(zipSync(members), { trustedPublicKey: key })).signatureVerified).toBe(true);
  await expect(inspectIrisFw(zipSync(members))).rejects.toThrow("trust key");
  await expect(inspectIrisFw(bundleFixture().archive, { trustedPublicKey: key })).rejects.toThrow("Unsigned");
  members["manifest.json"] = utf8.encode(new TextDecoder().decode(bytes).replace("demo", "wrong") + " ");
  await expect(inspectIrisFw(zipSync(members), { trustedPublicKey: key })).rejects.toThrow("signature");
});
it("rejects corrupted components, unknown members, unsafe paths and overlapping plans", async () => {
  await expect(
    inspectIrisFw(
      bundleFixture(m => {
        m.components[0].sha256 = "00".repeat(32);
      }).archive,
    ),
  ).rejects.toThrow("SHA-256");
  await expect(
    inspectIrisFw(
      bundleFixture((_, members) => {
        members["extra"] = Uint8Array.of(1);
      }).archive,
    ),
  ).rejects.toThrow("Undeclared");
  await expect(
    inspectIrisFw(
      bundleFixture((_, members) => {
        members["../bad"] = Uint8Array.of(1);
      }).archive,
    ),
  ).rejects.toThrow("Unsafe");
  await expect(
    inspectIrisFw(
      bundleFixture(m => {
        m.components.push({ ...m.components[0], id: 2 });
      }).archive,
    ),
  ).rejects.toThrow();
});
it("rejects duplicate JSON keys before last-value-wins parsing", () => {
  expect(() => strictJson('{"x":1,"x":2}')).toThrow("Duplicate");
  expect(() => strictJson('{"x":{"a":1,"\\u0061":2}}')).toThrow("Duplicate");
  expect(strictJson('{"x":[1,{"a":"x\\"y"}]}')).toEqual({ x: [1, { a: 'x"y' }] });
});
it("rejects CRC corruption and declared expansion bombs", async () => {
  const { members } = bundleFixture();
  const zip = zipSync(members, { level: 0 });
  zip[60]! ^= 1;
  await expect(inspectIrisFw(zip)).rejects.toThrow();
  const archive = bundleFixture().archive;
  const d = view(archive),
    end = archive.length - 22,
    dir = d.getUint32(end + 16, true);
  d.setUint32(dir + 24, 17 * 1024 * 1024, true);
  await expect(inspectIrisFw(archive)).rejects.toThrow("expansion");
});
