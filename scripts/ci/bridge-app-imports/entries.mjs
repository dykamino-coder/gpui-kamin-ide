// Shared Bridge packages are reached by name only through the entries their
// package.json `exports` lists, each one by its own key: a wildcard entry is
// refused, and an import of a name it does not list fails the check. A packed
// package (its manifest lists `files`) is exempt: its `exports` name the built
// `dist` a program installs, this repository reaches its sources by path
// mapping, and the package's own entry test keeps its public list.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Package name -> its listed entries (`.`, `./types`, ...). */
export function packageEntries(sharedDir) {
  const entries = new Map();
  if (!existsSync(sharedDir)) return entries;
  for (const name of readdirSync(sharedDir)) {
    const file = path.join(sharedDir, name, "package.json");
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (manifest.files) continue;
    const keys = Object.keys(manifest.exports ?? {});
    const wildcard = keys.find((key) => key.includes("*"));
    if (wildcard) throw new Error(`${manifest.name} exports the wildcard ${wildcard}; list each entry`);
    entries.set(manifest.name, new Set(keys));
  }
  return entries;
}

/** The entry `specifier` asks of a shared package when that package does not list it, else null. */
export function unlistedEntry(specifier, entries) {
  for (const [name, keys] of entries) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const entry = `.${specifier.slice(name.length)}`;
    return keys.has(entry) ? null : entry;
  }
  return null;
}
