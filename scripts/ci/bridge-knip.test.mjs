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
  assert.deepEqual(addedIssues(["new"], ["old"]), ["new"]);
  assert.deepEqual(addedIssues([], ["old"]), []);
});
