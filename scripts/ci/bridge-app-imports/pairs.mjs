// Cross-application import pairs of the Bridge packages and their baseline.
//
// A pair is "consumer file -> imported file" where the two files live in
// different packages under extensions/claude-bridge. Paths are relative to that
// directory. The kind is `test` for a test or fixture consumer, otherwise
// `type-only` when the compiler erases every reference and `runtime` when at
// least one reference loads the other file.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { packageEntries, unlistedEntry } from "./entries.mjs";
import { moduleReferences } from "./references.mjs";
import { Resolver } from "./resolve.mjs";

export const BRIDGE = "extensions/claude-bridge";
export const PACKAGES = ["server", "extension", "webview", "workspace", "browser-client"];
// Shared modules every application may import. They import no application:
// such an import is never a baseline pair, it fails the check outright.
export const SHARED = "packages";
// Directions no import may take, tests included: a FORBIDDEN line, never a
// baseline entry. The browser workspace assembles its host from the shared
// packages alone; KaminIDE's extension is one embedder of them, not a library.
export const FORBIDDEN_DIRECTIONS = [["workspace", "extension"]];
export const KINDS = ["runtime", "type-only", "test"];
export const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const TEST_DIRS = new Set(["test", "tests", "__tests__", "__mocks__", "fixtures", "__fixtures__",
  "test-fixtures", "test-support", "acceptance", "bench", "e2e"]);
const TEST_NAME = /\.(?:test|spec|test-support|difftest|bench)\.(?:[cm]?[jt]s|[jt]sx)$|^(?:vitest|jest)\.[\w.]+$/;

export function isTestFile(file) {
  const parts = file.split("/");
  return TEST_NAME.test(parts.at(-1)) || parts.slice(0, -1).some((part) => TEST_DIRS.has(part));
}

const owner = (file, packages) => packages.find((name) => file.startsWith(`${name}/`));

// Another package's installed dependency is one provider, whatever file of it
// the specifier reaches: installs differ between machines, the debt does not.
function provider(file) {
  const match = /^(.*?\/node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(file);
  return match ? match[1] : file;
}

// A shared package is source only. The npm packages its package.json declares as
// peerDependencies resolve from the consuming application's installed
// dependencies, wherever that install is: such an import is no pair.
function declaredPeer(base, shared, consumer, imported) {
  const installed = /\/node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(imported);
  if (!installed) return false;
  const types = /^@types\/(.+)$/.exec(installed[1]);
  const name = types ? (types[1].includes("__") ? `@${types[1].replace("__", "/")}` : types[1]) : installed[1];
  const dir = consumer.split("/").slice(0, 2).join("/");
  if (!dir.startsWith(`${shared}/`)) return false;
  const manifest = path.join(base, dir, "package.json");
  if (!existsSync(manifest)) return false;
  return Object.hasOwn(JSON.parse(readFileSync(manifest, "utf8")).peerDependencies ?? {}, name);
}

/**
 * @param {{root: string, files: string[], packages?: string[], shared?: string, bridge?: string,
 *   forbiddenDirections?: string[][]}} input
 *   `files` are source files relative to `root`/`bridge`, with forward slashes.
 * @returns `pairs` between applications, `forbidden`: imports of an
 *   application's file from the shared modules or along a forbidden direction,
 *   and `unlisted`: imports of a shared package by an entry its package.json
 *   does not export.
 */
export function collectPairs({
  root, files, packages = PACKAGES, shared = SHARED, bridge = BRIDGE, forbiddenDirections = FORBIDDEN_DIRECTIONS,
}) {
  const barred = new Set(forbiddenDirections.map(([from, to]) => `${from}\0${to}`));
  const base = realpathSync.native(path.join(root, bridge));
  const prefix = `${base.replaceAll("\\", "/")}/`;
  const resolver = new Resolver([...packages, shared].map((name) => path.join(base, name)));
  const found = new Map();
  const forbidden = new Map();
  const opaque = [];
  const unresolved = [];
  const unlisted = [];
  const entries = packageEntries(path.join(base, shared));

  for (const consumer of files.filter((file) => SOURCE.test(file)).sort()) {
    const from = owner(consumer, [...packages, shared]);
    if (!from) continue;
    const absolute = path.join(base, consumer);
    const scan = moduleReferences(absolute, readFileSync(absolute, "utf8"),
      { verbatim: resolver.verbatim(absolute) });
    if (scan.opaque > 0) opaque.push({ consumer, count: scan.opaque });
    const test = isTestFile(consumer);
    for (const reference of scan.references) {
      const entry = unlistedEntry(reference.specifier, entries);
      if (entry) unlisted.push({ consumer, specifier: reference.specifier });
      for (const target of resolver.resolve(reference.specifier, absolute)) {
        // Case-insensitive file systems accept a path that differs only in case.
        if (target.file.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) continue;
        const imported = provider(target.file.slice(prefix.length));
        const to = owner(imported, packages);
        if (!to || to === from) continue;
        if (from === shared && declaredPeer(base, shared, consumer, imported)) continue;
        if (!target.exists) unresolved.push({ consumer, imported });
        const key = `${consumer}\0${imported}`;
        const kind = test ? "test" : reference.typeOnly ? "type-only" : "runtime";
        const into = from === shared || barred.has(`${from}\0${to}`) ? forbidden : found;
        if (into.get(key)?.kind !== "runtime") into.set(key, { consumer, imported, kind });
      }
    }
  }
  return {
    pairs: sortPairs([...found.values()]), forbidden: sortPairs([...forbidden.values()]), opaque, unresolved, unlisted,
  };
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function sortPairs(pairs) {
  return pairs.toSorted((a, b) => order(a.consumer, b.consumer) || order(a.imported, b.imported));
}

export function serializeBaseline(pairs) {
  const rows = sortPairs(pairs).map((pair) =>
    `    ${JSON.stringify([pair.kind, pair.consumer, pair.imported])}`);
  return `{\n  "version": 1,\n  "pairs": [\n${rows.join(",\n")}\n  ]\n}\n`;
}

export function parseBaseline(text) {
  const data = JSON.parse(text);
  if (data.version !== 1 || !Array.isArray(data.pairs)) throw new Error("Unsupported baseline format");
  const seen = new Set();
  return data.pairs.map((row) => {
    const [kind, consumer, imported] = row;
    const key = `${consumer}\0${imported}`;
    if (!Array.isArray(row) || row.length !== 3 || !KINDS.includes(kind) || seen.has(key)) {
      throw new Error(`Invalid or repeated baseline entry: ${JSON.stringify(row)}`);
    }
    seen.add(key);
    return { kind, consumer, imported };
  });
}

/** Exact comparison: the baseline must list every pair, with its kind, and nothing else. */
export function compare(pairs, baseline) {
  const listed = new Map(baseline.map((pair) => [`${pair.consumer}\0${pair.imported}`, pair]));
  const added = [];
  const changed = [];
  for (const pair of pairs) {
    const key = `${pair.consumer}\0${pair.imported}`;
    const known = listed.get(key);
    listed.delete(key);
    if (!known) added.push(pair);
    else if (known.kind !== pair.kind) changed.push({ ...pair, was: known.kind });
  }
  return { added, changed, stale: sortPairs([...listed.values()]) };
}

const direction = (pair, packages) =>
  `${owner(pair.consumer, packages)} -> ${owner(pair.imported, packages)}`;

/** Per direction: counts of each kind. */
export function countByDirection(pairs, packages = PACKAGES) {
  const counts = new Map();
  for (const pair of pairs) {
    const key = direction(pair, packages);
    const row = counts.get(key) ?? { runtime: 0, "type-only": 0, test: 0 };
    row[pair.kind] += 1;
    counts.set(key, row);
  }
  return new Map([...counts].sort(([a], [b]) => order(a, b)));
}

/**
 * The list may only shrink. A renamed file replaces one entry by another, so the
 * limit is a count per direction: no more pairs, no more production pairs and no
 * more runtime pairs than the earlier baseline had.
 */
export function growth(pairs, earlier, packages = PACKAGES) {
  const before = countByDirection(earlier, packages);
  const problems = [];
  for (const [key, now] of countByDirection(pairs, packages)) {
    const was = before.get(key) ?? { runtime: 0, "type-only": 0, test: 0 };
    const limits = [
      ["runtime", now.runtime, was.runtime],
      ["production (runtime + type-only)", now.runtime + now["type-only"], was.runtime + was["type-only"]],
      ["all", now.runtime + now["type-only"] + now.test, was.runtime + was["type-only"] + was.test],
    ];
    for (const [name, count, limit] of limits) {
      if (count > limit) problems.push(`${key}: ${name} pairs ${limit} -> ${count}`);
    }
  }
  return problems;
}

export function report(pairs, packages = PACKAGES, top = 15) {
  const lines = ["direction | runtime | type-only | test | all"];
  const total = { runtime: 0, "type-only": 0, test: 0 };
  for (const [key, row] of countByDirection(pairs, packages)) {
    lines.push(`${key} | ${row.runtime} | ${row["type-only"]} | ${row.test} | ${row.runtime + row["type-only"] + row.test}`);
    for (const kind of KINDS) total[kind] += row[kind];
  }
  lines.push(`total | ${total.runtime} | ${total["type-only"]} | ${total.test} | ${pairs.length}`, "",
    "imported file | consumers | runtime | type-only | test");
  const providers = new Map();
  for (const pair of pairs) {
    const row = providers.get(pair.imported) ?? { runtime: 0, "type-only": 0, test: 0 };
    row[pair.kind] += 1;
    providers.set(pair.imported, row);
  }
  const size = (row) => row.runtime + row["type-only"] + row.test;
  const ranked = [...providers].sort(([a, x], [b, y]) => size(y) - size(x) || order(a, b));
  for (const [file, row] of ranked.slice(0, top)) {
    lines.push(`${file} | ${size(row)} | ${row.runtime} | ${row["type-only"]} | ${row.test}`);
  }
  return lines.join("\n");
}
