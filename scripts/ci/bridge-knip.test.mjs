import assert from "node:assert/strict";
import test from "node:test";
import { addedIssues, issueKeys } from "./bridge-knip.mjs";

test("issue identity ignores location and normalizes paths and duplicate order", () => {
  const report = (file, line, names) => ({
    files: ["src\\dead.ts"],
    issues: [
      {
        file,
        owners: [{ name: "owner" }],
        exports: [{ name: "unused", line }],
        duplicates: [names.map((name) => ({ name }))],
      },
    ],
  });
  assert.deepEqual(
    issueKeys(report("src\\lib.ts", 2, ["a", "b"])),
    issueKeys(report("src/lib.ts", 90, ["b", "a"])),
  );
});

test("removing an old issue does not pay for a new issue", () => {
  const old = '["src/lib.ts","exports","old"]';
  const added = '["src/lib.ts","exports","new"]';
  assert.deepEqual(addedIssues([added], [old]), [added]);
  assert.deepEqual(addedIssues([], [old]), []);
});

test("using part of an unused file does not introduce its remaining dead exports", () => {
  const baseline = ['["src/shared.ts","files"]'];
  const remaining = '["src/shared.ts","exports","remaining"]';
  const type = '["src/shared.ts","types","UnusedType"]';
  const added = '["src/live.ts","exports","regression"]';
  const file = '["src/new.ts","files"]';
  assert.deepEqual(addedIssues([remaining, type, added, file], baseline), [
    added,
    file,
  ]);
});
