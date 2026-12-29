import { check } from "../errors";
/** Protocol component kind identifiers used in `.irisfw` manifests. */
export const ComponentKind = { bootloader: 1, partition_table: 2, application: 3, recovery: 4, data: 5 } as const;
/** Parsed ESP firmware descriptor identity extracted from an image binary. */
export interface FirmwareImage {
  chipId: number;
  projectName: string;
  version: string;
  elfSha256: string;
}
/** Verified component entry inside an inspected `IrisFwBundle`. */
export interface BundleComponent {
  readonly id: number;
  readonly kind: keyof typeof ComponentKind;
  readonly flags: number;
  readonly targetOffset: number;
  readonly size: number;
  readonly sha256: string;
  readonly filename: string;
  readonly firmware?: FirmwareImage;
}
/** Frozen, realm-bound update plan produced by `inspectIrisFw()`. */
export interface IrisFwBundle {
  readonly chipId: number;
  readonly flashSize: number;
  readonly targetLayoutSha256: string;
  readonly manifestSha256: string;
  readonly signatureVerified: boolean;
  readonly release?: string;
  readonly minimumRecoveryVersion?: string;
  readonly components: readonly BundleComponent[];
}
export interface BundleData {
  manifest: Uint8Array;
  signature: Uint8Array;
  components: ReadonlyMap<number, Uint8Array>;
}
const verified = new WeakMap<IrisFwBundle, BundleData>();
/** Internal registry prevents accidentally passing an unvalidated update plan to a device. */
export function registerBundle(bundle: IrisFwBundle, data: BundleData): IrisFwBundle {
  for (const c of bundle.components) {
    if (c.firmware) Object.freeze(c.firmware);
    Object.freeze(c);
  }
  Object.freeze(bundle.components);
  Object.freeze(bundle);
  verified.set(bundle, data);
  return bundle;
}
export function bundleData(bundle: IrisFwBundle): BundleData {
  const data = verified.get(bundle);
  check(data, "Use inspectIrisFw() to prepare the update bundle");
  return data;
}
