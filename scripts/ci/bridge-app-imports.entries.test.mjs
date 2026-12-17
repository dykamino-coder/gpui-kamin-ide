import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BRIDGE, collectPairs } from "./bridge-app-imports/pairs.mjs";

const manifest = (exports) => `${JSON.stringify({ name: "@bridge/contract", exports })}\n`;

test("a shared package is imported only by an entry it exports, and lists each one", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bridge-app-entries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    "packages/contract/package.json": manifest({ ".": "./index.ts", "./part": "./part.ts" }),
    "packages/contract/index.ts": "export const one = 1\n",
    "packages/contract/part.ts": "export const part = 1\n",
    "packages/contract/inner.ts": "export const inner = 1\n",
    "extension/src/use.ts": "import { one } from '@bridge/contract'\nimport { part } from '@bridge/contract/part'\n"
      + "import { inner } from '@bridge/contract/inner'\nexport const all = [one, part, inner]\n",
  };
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, BRIDGE, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const names = Object.keys(files);
  assert.deepEqual(collectPairs({ root, files: names }).unlisted,
    [{ consumer: "extension/src/use.ts", specifier: "@bridge/contract/inner" }]);
  writeFileSync(path.join(root, BRIDGE, "packages/contract/package.json"), manifest({ "./*": "./*.ts" }));
  assert.throws(() => collectPairs({ root, files: names }), /exports the wildcard \.\/\*/);
  // A packed package exports its dist; the repository's deep imports are not checked against it.
  writeFileSync(path.join(root, BRIDGE, "packages/contract/package.json"),
    `${JSON.stringify({ name: "@bridge/contract", exports: { ".": "./dist/index.js" }, files: ["dist"] })}\n`);
  assert.deepEqual(collectPairs({ root, files: names }).unlisted, []);
});
