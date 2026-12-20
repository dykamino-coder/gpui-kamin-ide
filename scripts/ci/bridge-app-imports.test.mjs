import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BRIDGE, collectPairs, compare, growth, isTestFile, parseBaseline, serializeBaseline,
} from "./bridge-app-imports/pairs.mjs";
import { moduleReferences } from "./bridge-app-imports/references.mjs";
import { isArtifact, parseDeclared, splitDeclared } from "./bridge-app-imports/declared.mjs";

const CLI = fileURLToPath(new URL("./bridge-app-imports.mjs", import.meta.url));
const BASELINE = "scripts/ci/bridge-app-imports.baseline.json";
const LIMITS = "server/src/shared/limits.ts";

// Two applications with the settings the real ones use: the server keeps every
// import it is written with, the extension erases unused ones and has an alias.
const TREE = {
  "server/tsconfig.json": JSON.stringify({
    compilerOptions: { module: "Preserve", moduleResolution: "bundler", verbatimModuleSyntax: true },
    include: ["src"],
  }),
  [LIMITS]: "export const LIMIT = 1\nexport type Limit = number\nexport class Box {}\n",
  "server/src/local.ts": "import { LIMIT } from './shared/limits'\nexport const local = LIMIT\n",
  "extension/tsconfig.json": JSON.stringify({
    compilerOptions: {
      module: "ESNext", moduleResolution: "Bundler",
      paths: { "@limits": ["../server/src/shared/limits.ts"], "@contracts/*": ["../server/src/shared/*"] },
    },
    include: ["src"],
  }),
  "extension/src/own.ts": "export const own = 1\n",
};

function tree(files) {
  const root = mkdtempSync(path.join(tmpdir(), "bridge-app-imports-"));
  const all = { ...TREE, ...files };
  for (const [name, text] of Object.entries(all)) {
    const file = path.join(root, BRIDGE, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return { root, files: Object.keys(all) };
}

function pairsOf(files) {
  const { root, files: names } = tree(files);
  try {
    return collectPairs({ root, files: names }).pairs
      .map((pair) => `${pair.kind}: ${pair.consumer} -> ${pair.imported}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const one = (source, kind, name = "extension/src/use.ts") => {
  assert.deepEqual(pairsOf({ [name]: source }), [`${kind}: ${name} -> ${LIMITS}`], source);
};

test("a relative path that climbs out of the package is a runtime pair", () => {
  one("import { LIMIT } from '../../server/src/shared/limits'\nexport const x = LIMIT\n", "runtime");
  one("import '../../server/src/shared/limits.js'\n", "runtime");
  one("const limits = require('../../server/src/shared/limits')\nexport default limits\n", "runtime");
});

test("an alias and a re-spelled path resolve to the same final file", () => {
  one("import { LIMIT } from '@limits'\nexport const x = LIMIT\n", "runtime");
  one("import { LIMIT } from '@contracts/limits'\nexport const x = LIMIT\n", "runtime");
  one("import { LIMIT as a } from '@limits'\nimport { LIMIT as b } from './../../server/src/../src/shared/limits.ts'\n"
    + "export const x = [a, b]\n", "runtime");
});

test("dynamic imports are runtime pairs", () => {
  one("export const load = () => import('../../server/src/shared/limits')\n", "runtime");
  one("export const load = () => import(`@limits`)\n", "runtime");
});

test("re-exports are pairs, type-only when they export types alone", () => {
  one("export { LIMIT } from '@limits'\n", "runtime");
  one("export * from '../../server/src/shared/limits'\n", "runtime");
  one("export * as limits from '../../server/src/shared/limits'\n", "runtime");
  one("export type { Limit } from '@limits'\n", "type-only");
  one("export { type Limit } from '@limits'\n", "type-only");
});

test("type-only references are detected and told apart from value uses", () => {
  one("import type { Limit } from '@limits'\nexport const x: Limit = 1\n", "type-only");
  one("import { type Limit } from '@limits'\nexport const x: Limit = 1\n", "type-only");
  one("import { Limit, Box } from '@limits'\nexport function f(a: Limit, b: Box): typeof LIMIT[] { return [] }\n"
    + "declare const LIMIT: number\n", "type-only");
  one("export const x: import('../../server/src/shared/limits').Limit = 1\n", "type-only");
  one("import { Box } from '@limits'\nexport interface Mine extends Box {}\n", "type-only");
  one("import { Box } from '@limits'\nexport class Mine extends Box {}\n", "runtime");
  one("import { Box } from '@limits'\nexport { Box }\n", "runtime");
  one("import { Limit, LIMIT } from '@limits'\nexport const x: Limit = LIMIT\n", "runtime");
  one("import type { Limit } from '@limits'\nexport const load = () => import('@limits')\n"
    + "export type L = Limit\n", "runtime");
});

test("verbatimModuleSyntax keeps an import that is not marked as a type", () => {
  const files = {
    "extension/src/shared/kinds.ts": "export type Kind = 'a'\n",
    "server/src/plain.ts": "import { Kind } from '../../extension/src/shared/kinds'\nexport type K = Kind\n",
    "server/src/marked.ts": "import type { Kind } from '../../extension/src/shared/kinds'\nexport type K = Kind\n",
  };
  assert.deepEqual(pairsOf(files), [
    "type-only: server/src/marked.ts -> extension/src/shared/kinds.ts",
    "runtime: server/src/plain.ts -> extension/src/shared/kinds.ts",
  ]);
});

test("tests and fixtures are a separate kind, including mocks and file URLs", () => {
  one("import { LIMIT } from '@limits'\nexport const x = LIMIT\n", "test", "extension/src/use.test.ts");
  one("import type { Limit } from '@limits'\nexport type L = Limit\n", "test", "extension/test/fixtures/data.ts");
  one("vi.mock('../../server/src/shared/limits')\n", "test", "extension/src/mocked.spec.ts");
  one("export const url = new URL('../../server/src/shared/limits.ts', import.meta.url)\n", "test",
    "extension/acceptance/probe.ts");
  assert.deepEqual(pairsOf({ "extension/acceptance/any.test.ts":
    "export const load = (name: string) => import(new URL(`../../server/src/${name}`, import.meta.url).href)\n" }),
  ["test: extension/acceptance/any.test.ts -> server/src/*"]);
  assert.equal(isTestFile("webview/src/lib/storage.ts"), false);
  assert.equal(isTestFile("server/test-support/client.ts"), true);
});

test("imports inside a package, packages and comments are not pairs", () => {
  assert.deepEqual(pairsOf({
    "extension/src/use.ts": "import { own } from './own'\nimport fs from 'node:fs'\nimport x from 'preact'\n"
      + "// import '../../server/src/shared/limits'\nexport const text = \"import('@limits')\"\n"
      + "export const all = [own, fs, x]\n",
  }), []);
});

test("a shared module is free to import from, and imports no application", () => {
  const files = {
    "packages/contract/package.json": "{\"name\":\"@bridge/contract\",\"exports\":{\".\":\"./index.ts\"}}\n",
    "packages/contract/index.ts": "export { part } from './part.js'\nexport type { Limit } from '../../server/src/shared/limits'\n",
    "packages/contract/part.ts": "import { LIMIT } from '../../server/src/shared/limits'\nexport const part = LIMIT\n",
    "packages/contract/clean.ts": "export { part } from './part.js'\n",
    "extension/src/use.ts": "import { part } from '../../packages/contract/index.js'\nexport const x = part\n",
  };
  const { root, files: names } = tree(files);
  try {
    const { pairs, forbidden } = collectPairs({ root, files: names });
    assert.deepEqual(pairs, []);
    assert.deepEqual(forbidden.map((pair) => `${pair.kind}: ${pair.consumer} -> ${pair.imported}`), [
      `type-only: packages/contract/index.ts -> ${LIMITS}`,
      `runtime: packages/contract/part.ts -> ${LIMITS}`,
    ]);
    // The command refuses it in a check and in an update alike.
    const run = (...args) => spawnSync(process.execPath, [CLI, "--root", root, ...args], { encoding: "utf8" });
    execFileSync("git", ["-C", root, "init", "-q"]);
    for (const result of [run(), run("--update")]) {
      assert.equal(result.status, 1);
      assert.match(result.stdout, /FORBIDDEN runtime: packages\/contract\/part\.ts -> server\/src\/shared\/limits\.ts/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the workspace imports no file of the extension, tests included", () => {
  const files = {
    "workspace/tsconfig.json": JSON.stringify({ compilerOptions: { module: "ESNext", moduleResolution: "Bundler" }, include: ["src", "test"] }),
    "workspace/src/runtime.ts": "import { own } from '../../extension/src/own'\nexport const x = own\n",
    "workspace/test/host.test.ts": "import type { own } from '../../extension/src/own'\nexport type O = typeof own\n",
    "workspace/src/limits.ts": "import { LIMIT } from '../../server/src/shared/limits'\nexport const y = LIMIT\n",
  };
  const { root, files: names } = tree(files);
  try {
    const { pairs, forbidden } = collectPairs({ root, files: names });
    // Another direction stays a pair the list records.
    assert.deepEqual(pairs.map((pair) => `${pair.kind}: ${pair.consumer} -> ${pair.imported}`),
      [`runtime: workspace/src/limits.ts -> ${LIMITS}`]);
    assert.deepEqual(forbidden.map((pair) => `${pair.kind}: ${pair.consumer} -> ${pair.imported}`), [
      "runtime: workspace/src/runtime.ts -> extension/src/own.ts",
      "test: workspace/test/host.test.ts -> extension/src/own.ts",
    ]);
    const run = (...args) => spawnSync(process.execPath, [CLI, "--root", root, ...args], { encoding: "utf8" });
    execFileSync("git", ["-C", root, "init", "-q"]);
    for (const result of [run(), run("--update")]) {
      assert.equal(result.status, 1);
      assert.match(result.stdout, /FORBIDDEN runtime: workspace\/src\/runtime\.ts -> extension\/src\/own\.ts/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shared package reaches an application's install only for a declared peer", () => {
  const files = {
    "packages/host/package.json": JSON.stringify({ name: "@bridge/host", exports: {}, peerDependencies: { ws: "^8", "@scope/kit": "^1" } }),
    "packages/host/tsconfig.json": JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "Bundler", paths: { "*": ["../../extension/node_modules/@types/*", "../../extension/node_modules/*"] } },
      include: ["*.ts"],
    }),
    "extension/node_modules/@types/ws/package.json": "{\"name\":\"@types/ws\",\"types\":\"index.d.ts\"}",
    "extension/node_modules/@types/ws/index.d.ts": "export declare class WebSocket {}\n",
    "extension/node_modules/@scope/kit/package.json": "{\"name\":\"@scope/kit\",\"types\":\"index.d.ts\"}",
    "extension/node_modules/@scope/kit/index.d.ts": "export declare const kit: number\n",
    "extension/node_modules/yaml/package.json": "{\"name\":\"yaml\",\"types\":\"index.d.ts\"}",
    "extension/node_modules/yaml/index.d.ts": "export declare const parse: (s: string) => unknown\n",
    "packages/host/socket.ts": "import { WebSocket } from 'ws'\nimport { kit } from '@scope/kit'\nexport const s = [WebSocket, kit]\n",
    "packages/host/config.ts": "import { parse } from 'yaml'\nexport const p = parse\n",
  };
  const { root, files: names } = tree(files);
  try {
    const { forbidden } = collectPairs({ root, files: names });
    assert.deepEqual(forbidden.map((pair) => `${pair.kind}: ${pair.consumer} -> ${pair.imported}`), [
      "runtime: packages/host/config.ts -> extension/node_modules/yaml",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("references are read from syntax, with non-literal dynamic imports counted", () => {
  const scan = moduleReferences("a.ts", "const name = 'x'\nexport const load = () => import(name)\n"
    + "/// <reference path=\"./types.d.ts\" />\n");
  assert.equal(scan.opaque, 1);
  assert.deepEqual(scan.references, []);
  assert.deepEqual(moduleReferences("a.ts", "/// <reference path=\"./types.d.ts\" />\nexport {}\n").references
    .map((reference) => reference.form), ["reference-path"]);
});

test("the baseline is exact and can only shrink", () => {
  const pair = (kind, consumer, imported = LIMITS) => ({ kind, consumer, imported });
  const listed = [pair("runtime", "extension/src/a.ts"), pair("type-only", "extension/src/b.ts")];
  assert.deepEqual(parseBaseline(serializeBaseline(listed)), listed);
  assert.throws(() => parseBaseline(serializeBaseline([listed[0], listed[0]])), /repeated/);
  const now = [pair("runtime", "extension/src/b.ts"), pair("runtime", "extension/src/c.ts")];
  const result = compare(now, listed);
  assert.deepEqual(result.added.map((p) => p.consumer), ["extension/src/c.ts"]);
  assert.deepEqual(result.changed.map((p) => `${p.was}>${p.kind}`), ["type-only>runtime"]);
  assert.deepEqual(result.stale.map((p) => p.consumer), ["extension/src/a.ts"]);
  assert.deepEqual(growth(now, listed), ["extension -> server: runtime pairs 1 -> 2"]);
  assert.deepEqual(growth([pair("runtime", "extension/src/renamed.ts"), listed[1]], listed), []);
  assert.deepEqual(growth([...listed, pair("test", "webview/src/a.test.ts")], listed),
    ["webview -> server: all pairs 0 -> 1"]);
});

test("the command fails on a new import, on a stale entry and on a list that grew", (t) => {
  const use = "extension/src/use.ts";
  const { root } = tree({ [use]: "import { LIMIT } from '@limits'\nexport const x = LIMIT\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t",
    "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
  const run = (...args) => spawnSync(process.execPath, [CLI, "--root", root, ...args], { encoding: "utf8" });
  const write = (name, text) => writeFileSync(path.join(root, BRIDGE, name), text);
  const commit = () => { git("add", "-A"); git("commit", "-q", "-m", "state"); };
  mkdirSync(path.join(root, path.dirname(BASELINE)), { recursive: true });
  git("init", "-q");

  assert.match(run().stdout, /NEW runtime: extension\/src\/use\.ts -> server\/src\/shared\/limits\.ts/);
  assert.equal(run("--update").status, 0);
  assert.equal(run().status, 0);
  commit();

  // The same import behind another alias is still a new pair for another file.
  write("extension/src/own.ts", "export { LIMIT } from '@contracts/limits'\n");
  const added = run();
  assert.equal(added.status, 1);
  assert.match(added.stdout, /NEW runtime: extension\/src\/own\.ts -> server\/src\/shared\/limits\.ts/);
  const refused = run("--update");
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /GROWTH extension -> server: runtime pairs 1 -> 2/);

  // Writing the entry by hand passes the exact comparison, not the comparison with the base.
  const grown = parseBaseline(readFileSync(path.join(root, BASELINE), "utf8"));
  grown.push({ kind: "runtime", consumer: "extension/src/own.ts", imported: LIMITS });
  writeFileSync(path.join(root, BASELINE), serializeBaseline(grown));
  assert.equal(run().status, 0);
  const ratchet = run("--base", "HEAD");
  assert.equal(ratchet.status, 1);
  assert.match(ratchet.stdout, /GROWTH since HEAD: extension -> server: runtime pairs 1 -> 2/);
  git("checkout", "-q", "--", ".");

  // A removed import leaves a stale entry; a renamed consumer keeps the count.
  write(use, "export const x = 1\n");
  const stale = run("--base", "HEAD");
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /STALE runtime: extension\/src\/use\.ts -> server\/src\/shared\/limits\.ts/);
  git("checkout", "-q", "--", ".");
  renameSync(path.join(root, BRIDGE, use), path.join(root, BRIDGE, "extension/src/moved.ts"));
  assert.equal(run().status, 1);
  assert.equal(run("--update").status, 0);
  assert.equal(run("--base", "HEAD").status, 0);
  write("extension/src/moved.ts", "export const x = 1\n");
  assert.equal(run("--update").status, 0);
  assert.match(readFileSync(path.join(root, BASELINE), "utf8"), /"pairs": \[\n\n {2}\]/);
});

test("declared links: integration and artifacts by reason, code links stay with the ratchet", () => {
  const pair = (kind, consumer, imported) => ({ kind, consumer, imported });
  const link = (kind, consumer, imported, reason = "a reason long enough") => ({ kind, consumer, imported, reason });
  const text = (links) => JSON.stringify({ version: 1, links });
  assert.equal(isArtifact("webview/dist/browser"), true);
  assert.equal(isArtifact("webview/package.json"), true);
  assert.equal(isArtifact("webview/src/distance.ts"), false);
  assert.throws(() => parseDeclared(text([link("integration", "a.test.ts", LIMITS, "short")])), /reason/);
  assert.throws(() => parseDeclared(text([link("artifact", "a.test.ts", LIMITS)])), /does not match its target/);
  assert.throws(() => parseDeclared(text([link("integration", "a.test.ts", "webview/package.json")])), /does not match/);
  assert.throws(() => parseDeclared(text([link("code", "a.test.ts", LIMITS)])), /Invalid/);
  const twice = link("integration", "a.test.ts", LIMITS);
  assert.throws(() => parseDeclared(text([twice, twice])), /repeated/);

  const declared = parseDeclared(text([
    link("integration", "extension/acceptance/run.test.ts", LIMITS),
    link("artifact", "workspace/test/page.smoke.mjs", "webview/dist/browser"),
    link("integration", "extension/acceptance/gone.test.ts", LIMITS),
    link("integration", "extension/src/use.ts", LIMITS),
  ]));
  const result = splitDeclared([
    pair("test", "extension/acceptance/run.test.ts", LIMITS),
    pair("test", "workspace/test/page.smoke.mjs", "webview/dist/browser"),
    pair("test", "workspace/test/other.smoke.mjs", "webview/package.json"),
    pair("test", "webview/src/a.test.ts", LIMITS),
    pair("runtime", "extension/src/use.ts", LIMITS),
  ], declared);
  assert.deepEqual([result.integration.length, result.artifacts.length], [1, 1]);
  // A declared production pair stays a link of the ratchet and is reported.
  assert.deepEqual(result.links.map((p) => p.consumer), ["webview/src/a.test.ts", "extension/src/use.ts"]);
  assert.deepEqual(result.problems, [
    "UNDECLARED artifact: workspace/test/other.smoke.mjs -> webview/package.json (add it to scripts/ci/bridge-app-imports.declared.json with a reason)",
    "DECLARED integration is a runtime pair; only tests may be declared: extension/src/use.ts -> server/src/shared/limits.ts",
    "STALE declared integration: extension/acceptance/gone.test.ts -> server/src/shared/limits.ts",
  ]);
});

test("the command prints the three counts and fails on an undeclared artifact", (t) => {
  const smoke = "extension/test/page.smoke.mjs";
  const { root } = tree({
    "server/package.json": "{}\n",
    [smoke]: "export const page = new URL('../../server/package.json', import.meta.url)\n",
    "extension/test/limits.test.ts": "import { LIMIT } from '@limits'\nexport const x = LIMIT\n",
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [CLI, "--root", root, ...args], { encoding: "utf8" });
  execFileSync("git", ["-C", root, "init", "-q"]);
  mkdirSync(path.join(root, path.dirname(BASELINE)), { recursive: true });
  const undeclared = run("--update");
  assert.equal(undeclared.status, 1);
  assert.match(undeclared.stdout, /UNDECLARED artifact: extension\/test\/page\.smoke\.mjs -> server\/package\.json/);
  writeFileSync(path.join(root, "scripts/ci/bridge-app-imports.declared.json"), JSON.stringify({
    version: 1,
    links: [{ kind: "artifact", consumer: smoke, imported: "server/package.json", reason: "reads the server's manifest" }],
  }));
  assert.equal(run("--update").status, 0);
  const passed = run();
  assert.equal(passed.status, 0);
  assert.match(passed.stdout, /SUMMARY code-links=1 integration=0 artifacts=1 baseline=1 /);
});