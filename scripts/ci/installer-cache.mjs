// Only main may populate this cache. Cargo still validates each fingerprint.
// No workspace crate, path dependency, installer, or application executable
// is copied from an earlier release.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const build = "target/release/build";
const cache = "target/installer-registry";

export function registryKey(lock) {
  // A coordinated release bumps every workspace version in Cargo.lock.
  // Registry records (including their checksums) stay the same.
  const records = lock.split(/^\[\[package\]\]\r?$/m)
    .filter((record) => /^source = "registry\+/m.test(record));
  if (!records.length) throw new Error("Expected registry packages in Cargo.lock");
  return createHash("sha256").update(records.join("\n").replaceAll("\r", "")).digest("hex");
}

export function registryUnits(messages, root) {
  const units = new Set();
  for (const line of messages.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const item = JSON.parse(line);
    if (!item.package_id?.startsWith("registry+")) continue;
    // cef-dll-sys also copies DLLs and locales outside its unit directory.
    // Restoring only the unit can skip the build script without those files.
    if (item.package_id.split("#").at(-1).split("@")[0] === "cef-dll-sys") continue;
    const files = item.reason === "compiler-artifact" ? item.filenames
      : item.reason === "build-script-executed" ? [item.out_dir] : [];
    for (const file of files) {
      const [pkg, hash, out] = relative(root, file).split(sep);
      if (/^[\w-]+$/.test(pkg) && /^[a-f0-9]{16}$/.test(hash) && out === "out") {
        units.add(join(pkg, hash));
      }
    }
  }
  return units;
}

if (import.meta.main) {
  const [command, log] = process.argv.slice(2);
  if (command === "key") {
    console.log("registry=" + registryKey(readFileSync("Cargo.lock", "utf8")));
  } else if (command === "restore") {
    if (existsSync(cache)) {
      mkdirSync(dirname(build), { recursive: true });
      renameSync(cache, build);
    }
  } else if (command === "stage") {
    const units = registryUnits(readFileSync(log, "utf8"), resolve(build));
    if (!units.size) throw new Error("No Cargo registry outputs were identified");
    // Run after packaging and provenance verification on a disposable runner.
    for (const unit of units) {
      mkdirSync(dirname(join(cache, unit)), { recursive: true });
      renameSync(join(build, unit), join(cache, unit));
    }
    console.log("Staged %d registry units for future Windows installers", units.size);
  } else {
    throw new Error("Expected key, restore or stage");
  }
}
