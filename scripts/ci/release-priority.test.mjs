import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RELEASE_CHANGE_PATHS } from "../release/provenance.mjs";
import { checkReleasePriority, releaseDiff } from "./release-priority.mjs";

const now = Date.parse("2026-01-01T10:00:00Z");
const repo = "example/project";
const base = { ref: "main", sha: "a".repeat(40), repo: { id: 3 } };
const head = { sha: "b".repeat(40), repo: base.repo };
const release = {
  number: 42, state: "open", draft: false, title: "chore(release): coordinated update",
  created_at: new Date(now).toISOString(), base, head,
};
const files = RELEASE_CHANGE_PATHS.map(filename => ({
  filename, status: "modified",
  patch: filename === "Cargo.toml"
    ? ' [workspace.package]\n-version = "1.0.1"\n+version = "1.0.2"\n edition = "2024"'
    : filename.endsWith("/package.json") ? '-  "version": "2.1.0",\n+  "version": "2.1.1",' : "",
}));
const comparison = { files, merge_base_commit: { sha: base.sha } };
function api(pulls, diff = comparison) {
  return async path => {
    if (path.startsWith(`${repo}/pulls?`)) return pulls;
    assert.equal(path, `${repo}/compare/${base.sha}...${head.sha}`);
    return diff;
  };
}

test("reserve the window only for a coordinated version diff", () => {
  assert.ok(releaseDiff(files));
  assert.ok(!releaseDiff(files.slice(1)));
  assert.ok(!releaseDiff([...files, { filename: "src/feature.ts" }]));
  for (const patch of ["", undefined, '-  "version": "2.1.1",\n+  "version": "2.1.0",']) {
    assert.ok(!releaseDiff(files.map(f => f.filename.endsWith("/package.json") ? { ...f, patch } : f)));
  }
});

test("a ready release takes priority over both older and newer changes and a second release", async () => {
  const get = api([{ ...release, number: 43 }, release]);
  await checkReleasePriority(repo, 42, get, now);
  for (const n of [22, 43, 49]) {
    await assert.rejects(checkReleasePriority(repo, n, get, now), /#42.*12:00:00.000Z/);
  }
});

test("draft, closed, fork, unrelated base, ordinary title and expired window need no comparison", async () => {
  const others = [
    { draft: true }, { state: "closed" }, { head: { ...head, repo: { id: 4 } } },
    { base: { ...base, ref: "dev" } }, { title: "docs(release): explain updates" },
    { created_at: "2026-01-01T08:00:00Z", updated_at: release.created_at },
  ].map(fields => ({ ...release, ...fields }));
  await checkReleasePriority(repo, 22, async path => {
    assert.match(path, /pulls\?/);
    return others;
  }, now);
});

test("a stale release or a misleading title does not stall other work", async () => {
  await checkReleasePriority(repo, 22, api([release], { ...comparison, files: [] }), now);
  await checkReleasePriority(repo, 22, api([release], { ...comparison, merge_base_commit: { sha: "old" } }), now);
});

test("look beyond the first page and fail visibly on GitHub errors", async () => {
  const first = Array.from({ length: 100 }, () => ({ ...release, draft: true }));
  const get = async path => path.endsWith("&page=1") ? first : api([release])(path);
  await assert.rejects(checkReleasePriority(repo, 1, get, now), /#42/);
  await assert.rejects(checkReleasePriority(repo, 1, async () => { throw new Error("unavailable"); }), /unavailable/);
  await assert.rejects(checkReleasePriority(repo, 0, get), /positive/);
});

test("the metadata workflow invokes priority even for an otherwise valid PR", () => {
  const dir = mkdtempSync(join(tmpdir(), "priority-"));
  const file = join(dir, "event.json");
  try {
    // An invalid ID reaches the guard but stops it before any network call.
    const body = "## Summary\nUpdate docs\n## Validation\nReviewed\n## Risks\nDocs only";
    writeFileSync(file, JSON.stringify({ pull_request: { number: 0, title: "docs: update", body } }));
    const result = spawnSync(process.execPath, ["scripts/ci/pr-metadata.mjs", "--event", file], {
      env: { ...process.env, GITHUB_REPOSITORY: repo, GITHUB_ACTIONS: "true",
        GITHUB_EVENT_PATH: file, RELEASE_CANDIDATE: "false" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /positive pull request number/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
