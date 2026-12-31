import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { addedIssues, issueKeys } from "./bridge-knip.mjs";

// Run from an application's knip step, which owns this dependency.
const KNIP = path.resolve("node_modules/knip/bin/knip.js");

test("production profile reports an export used only by a test and ratchets new exports", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "bridge-knip-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(path.join(cwd, "src"));
  // Bridge's packages name `node --test` in a script; Knip's Node plugin would
  // then take every test for an entry and find nothing dead behind it.
  writeFileSync(
    path.join(cwd, "package.json"),
    '{"type":"module","scripts":{"test:smoke":"node --test"}}',
  );
  writeFileSync(
    path.join(cwd, "knip.json"),
    JSON.stringify({
      entry: ["src/index.ts"],
      project: ["src/**/*.ts", "!**/*.test.ts"],
      include: ["files", "exports", "types", "duplicates"],
      vitest: false,
      node: false,
    }),
  );
  writeFileSync(
    path.join(cwd, "src/index.ts"),
    "import { live } from './lib.js'; console.log(live);\n",
  );
  writeFileSync(
    path.join(cwd, "src/lib.test.ts"),
    "import { testOnly } from './lib.js'; console.log(testOnly);\n",
  );
  const scan = () => {
    const result = spawnSync(
      process.execPath,
      [
        KNIP,
        "--reporter",
        "json",
        "--no-progress",
        "--no-config-hints",
        "--no-exit-code",
      ],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return issueKeys(JSON.parse(result.stdout));
  };
  const source = "export const live = 1; export const testOnly = 2;\n";
  writeFileSync(path.join(cwd, "src/lib.ts"), source);
  const baseline = scan();
  assert.ok(baseline.includes('["src/lib.ts","exports","testOnly"]'));
  assert.ok(!baseline.some((key) => key.includes("lib.test.ts")));
  assert.deepEqual(addedIssues(scan(), baseline), []);
  writeFileSync(
    path.join(cwd, "src/lib.ts"),
    `${source}export const regression = 3;\n`,
  );
  assert.deepEqual(addedIssues(scan(), baseline), [
    '["src/lib.ts","exports","regression"]',
  ]);
});
