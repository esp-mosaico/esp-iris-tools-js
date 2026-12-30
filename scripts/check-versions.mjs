import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readPackageVersion(relPath) {
  const fullPath = path.join(rootDir, relPath);
  const pkg = JSON.parse(readFileSync(fullPath, "utf8"));
  if (typeof pkg.version !== "string" || !SEMVER_RE.test(pkg.version)) {
    throw new Error(`Invalid version "${String(pkg.version)}" in ${relPath}`);
  }
  return pkg.version;
}

function parseTagArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tag") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --tag");
      }
      return value;
    }
    if (arg.startsWith("--tag=")) {
      const value = arg.slice("--tag=".length);
      if (!value) {
        throw new Error("Missing value for --tag");
      }
      return value;
    }
  }
  return null;
}

function main() {
  const rootVersion = readPackageVersion("package.json");
  const flasherVersion = readPackageVersion("packages/mosaico-wired-flasher/package.json");

  if (rootVersion !== flasherVersion) {
    throw new Error(
      `Version mismatch: package.json (${rootVersion}) !== packages/mosaico-wired-flasher/package.json (${flasherVersion})`,
    );
  }

  const tag = parseTagArg(process.argv.slice(2));
  if (tag !== null) {
    const match = TAG_RE.exec(tag);
    if (!match) {
      throw new Error(`Invalid release tag "${tag}"; expected format vX.Y.Z`);
    }
    const tagVersion = match[1];
    if (tagVersion !== rootVersion) {
      throw new Error(`Tag version mismatch: tag ${tag} (${tagVersion}) !== package.json (${rootVersion})`);
    }
  }

  console.log(`Versions match: ${rootVersion}${tag ? ` (tag ${tag})` : ""}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
