import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { bash } from "./workflow-bash.mjs";
import { validatePrMetadata } from "./pr-metadata.mjs";
import { taskCard, validateRuntimeAcceptance } from "./runtime-acceptance.mjs";

const read = (name) => readFileSync(`.github/workflows/${name}.yml`, "utf8").replaceAll("\r\n", "\n");
const quality = read("pr-checks");
const metadata = read("pr-metadata");
const cache = read("cargo-cache");
const triggers = (text) => text.split("\non:\n")[1].split(/\n\S/)[0];

test("only metadata reruns on edits, including the body-dependent gates", () => {
  assert.doesNotMatch(triggers(quality), /\bedited\b/);
  assert.match(triggers(metadata), /opened, synchronize, reopened, edited, ready_for_review/);
  for (const script of ["runtime-acceptance.mjs", "release-notes.mjs", "verify-release-notes-prs.mjs"]) {
    assert.match(metadata, new RegExp(script.replaceAll(".", "\\.")));
    assert.ok(!quality.includes(script));
  }
  assert.match(metadata, /export RELEASE_CANDIDATE=.*jq -r '\.release'/);
  assert.match(metadata, /pull-requests: read/);
  assert.match(metadata, /pr-metadata\.mjs --event "\$GITHUB_EVENT_PATH"/);
  assert.match(metadata, /--previous-tag/);
  assert.match(quality, /installer_candidate="\$release_candidate"/);
  assert.doesNotMatch(quality, /pull_request\.body/);
});

test("green metadata cannot survive deleting required runtime evidence", async () => {
  const headSha = "a".repeat(40);
  const card = await taskCard("BR-31");
  const body = `## Task
BR-31: verify delivery.
## Summary
Wake the delivery pump.
## Validation
Automated tests and the recorded Windows scenario passed.
## Risks and limitations
Acceptance covers the recorded delivery scenario only.
## Versioning
Release versions: unchanged
## Runtime acceptance
- Task: BR-31
- Windows runtime merge gate: passed
- Candidate: ${headSha}
- Scenario: Reveal Agents view without pointer input after renderer reap.
- Observed: Rows appeared within one second without a forced repaint.
- Evidence: https://github.com/example/evidence/tree/${headSha}/br-31
`;
  const validate = (body) => {
    validatePrMetadata({ title: "fix(shell): wake delivery", body });
    validateRuntimeAcceptance({ body, files: ["crates/shell/src/web/mod.rs"], headSha, card });
  };
  validate(body);
  assert.throws(() => validate(body.replace(/^- Evidence:.*$/m, "")), /task-specific runtime evidence/);
  assert.throws(() => validate(body.split("## Runtime acceptance")[0]), /requires ## Runtime acceptance/);
});

test("release intent stays source-classified and removing release notes fails metadata", () => {
  const input = { title: "chore(release): prepare release", release: true,
    repository: "example/repo" };
  const body = `## Task
Publish the coordinated version change.
## Release notes
### Shipped changes
- Ship the accepted change ([#12](https://github.com/example/repo/pull/12)).
### Verification and limitations
- Automated checks passed; acceptance is limited to the stated scenario.
`;
  validatePrMetadata({ ...input, body });
  assert.throws(() => validatePrMetadata({ ...input, body: "## Task\nPublish the coordinated version change." }), /Release notes/);
  assert.throws(() => validatePrMetadata({ ...input,
    body: body.replace("- Automated checks passed; acceptance is limited to the stated scenario.", "") }), /verification bullets/);
});

test("only the independent main push workflow saves Cargo caches", () => {
  assert.doesNotMatch(quality, /actions\/cache\/save@/);
  assert.doesNotMatch(triggers(cache), /pull_request|workflow_dispatch|workflow_run/);
  assert.match(triggers(cache), /push:\n    branches: \[main\]/);
  assert.equal((cache.match(/if: github.event_name == 'push' && github.ref == 'refs\/heads\/main'/g) ?? []).length, 4);
  for (const namespace of ["windows-cargo-lint-v3", "windows-cargo-test-v3", "windows-vendor-gpui-v1"]) {
    const key = `${namespace}-\${{ hashFiles('rust-toolchain.toml') }}-\${{ hashFiles('Cargo.lock') }}-\${{ github.sha }}`;
    assert.ok(quality.includes(key));
    assert.ok(cache.includes(key));
  }
  // A running warmer finishes its upload; a newer push waits instead of cancelling it.
  assert.match(cache, /cancel-in-progress: false/);
  assert.match(read("docker"), /workflows: \["pull request checks"\]/);
  const baseline = read("main-baseline");
  assert.match(baseline, /key: windows-cargo-inputs-v1-/);
  assert.doesNotMatch(baseline, /actions\/cache\/save@|^            target$/m);
});

test("cache scope avoids docs and warms only affected products", () => {
  const run = cache.split("        run: |\n")[1].split("\n  # The lint and test jobs")[0]
    .replace(/^          /gm, "");
  // Run the real scope script; stub only git's external diff and output location.
  const directory = mkdtempSync(join(tmpdir(), "kamin-cache-scope-"));
  const output = join(directory, "output.txt");
  try {
    for (const [path, workspace, standalone] of [
      ["docs/README.md", false, false],
      ["crates/html/src/lib.rs", true, false],
      ["vendor/gpui/src/lib.rs", true, true],
      ["Cargo.toml", true, true],
      [".github/workflows/pr-checks.yml", true, true],
    ]) {
      writeFileSync(output, "");
      const script = `git() { printf '%s\\n' "$CHANGED_PATH"; }
${run}
`;
      const result = spawnSync(bash, ["-c", script], { encoding: "utf8",
        env: { ...process.env, PUSH_BEFORE: "a".repeat(40), RUNNER_TEMP: directory.replaceAll("\\", "/"),
          GITHUB_OUTPUT: output.replaceAll("\\", "/"), CHANGED_PATH: path } });
      assert.equal(result.status, 0, result.stderr);
      const flags = readFileSync(output, "utf8");
      assert.match(flags, new RegExp(`workspace=${workspace}`), path);
      assert.match(flags, new RegExp(`standalone=${standalone}`), path);
    }
  } finally {
    rmSync(join(directory, "cache-files.txt"), { force: true });
    rmSync(output, { force: true });
    rmdirSync(directory);
  }
});

test("cache pruning keeps every unit the build reports and entries without a unit hash", () => {
  const directory = mkdtempSync(join(tmpdir(), "kamin-cache-live-"));
  const target = join(directory, "debug");
  const live = join(directory, "live.jsonl");
  const entries = {
    "deps/libkept-1111111111111111.rlib": true,
    "deps/libkept-1111111111111111.rmeta": true,
    "deps/kept-1111111111111111.d": true,
    "deps/tests-2222222222222222.exe": true,
    "deps/libold-3333333333333333.rlib": false,
    "deps/libold-3333333333333333.rmeta": false,
    ".fingerprint/kept-1111111111111111/lib-kept": true,
    ".fingerprint/old-3333333333333333/lib-old": false,
    "build/script-4444444444444444/out/generated.rs": true,
    "build/script-5555555555555555/build_script_build-5555555555555555.exe": true,
    "build/script-6666666666666666/out/generated.rs": false,
    "examples/demo-7777777777777777.exe": false,
    "build/quote/8888888888888888/out/build_script_build.exe": true,
    "build/quote/9999999999999999/out/generated.rs": true,
    "build/quote/aaaaaaaaaaaaaaaa/out/build_script_build.exe": false,
    "build/quote/other/file": true,
    "build/app/bbbbbbbbbbbbbbbb/out/app.d": true,
    "libcef.dll": true,
  };
  try {
    for (const path of Object.keys(entries)) {
      mkdirSync(join(target, path, ".."), { recursive: true });
      writeFileSync(join(target, path), "x");
    }
    const unit = (filenames, extra = {}) => JSON.stringify({ reason: "compiler-artifact", filenames, ...extra });
    writeFileSync(live, [
      "not json: progress line",
      unit(["C:\\target\\debug\\build\\quote/8888888888888888\\out\\build_script_build.exe"]),
      JSON.stringify({ reason: "build-script-executed", out_dir: "target/debug/build/quote/9999999999999999/out" }),
      unit(["target/debug/app.exe"], { executable: "target/debug/app.exe" }),
      unit([join(target, "deps/libkept-1111111111111111.rlib"), join(target, "deps/libkept-1111111111111111.rmeta")]),
      unit([join(target, "deps/tests-2222222222222222.exe")], { executable: join(target, "deps/tests-2222222222222222.exe"), fresh: true }),
      unit([join(target, "build/script-5555555555555555/build_script_build-5555555555555555.exe")]),
      JSON.stringify({ reason: "build-script-executed", out_dir: join(target, "build/script-4444444444444444/out") }),
      "",
    ].join("\n"));
    const result = spawnSync(process.execPath, ["scripts/ci/cargo-live-target.mjs", "--dir", target,
      "--live", `test=${live}`, "--prune"], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
    assert.equal(result.status, 0, result.stderr);
    for (const [path, kept] of Object.entries(entries)) {
      assert.equal(existsSync(join(target, path)), kept, path);
    }
    assert.match(result.stdout, /dead entries: 6\./);

    writeFileSync(live, "only progress\n");
    const empty = spawnSync(process.execPath, ["scripts/ci/cargo-live-target.mjs", "--dir", target,
      "--live", `test=${live}`, "--prune"], { encoding: "utf8" });
    assert.notEqual(empty.status, 0, "a build list without units must not prune the cache");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("standalone cache prunes removed packages only after the complete fork run", () => {
  const job = cache.split("\n  standalone:")[1].split("\n  installer:")[0];
  assert.match(job, /check_vendor_gpui\.py --jobs 4 --live-output .*live-gpui\.jsonl"[\s\S]+if: steps\.build-cache\.outputs\.cache-hit != 'true'[\s\S]+cargo-live-target\.mjs --dir target\/vendor-gpui\/debug --live "gpui=.*live-gpui\.jsonl" --standalone --prune[\s\S]+actions\/cache\/save@/);
  const directory = mkdtempSync(join(tmpdir(), "kamin-gpui-"));
  const live = join(directory, "live.jsonl");
  const run = () => spawnSync(process.execPath, ["scripts/ci/cargo-live-target.mjs",
    "--dir", directory, "--live", `gpui=${live}`, "--standalone", "--prune"],
  { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
  try {
    const paths = ["gpui/1111111111111111", "gpui/2222222222222222", "old/3333333333333333",
      "gpui/4444444444444444", "old/unknown"].map((p) => join(directory, "build", p, "out"));
    for (const path of paths) mkdirSync(path, { recursive: true });
    const unit = (path, extra = {}) => JSON.stringify({ reason: "compiler-artifact", fresh: true, filenames: [path], ...extra });
    writeFileSync(live, unit("unknown/layout.exe"));
    assert.notEqual(run().status, 0);
    assert.ok(paths.every((path) => existsSync(path)));
    const local = { package_id: "path+file:///vendor/gpui" };
    writeFileSync(live, [
      unit(join(paths[0], "check.rmeta"), { package_id: "registry+index#gpui" }),
      unit(join(paths[1], "build.exe"), { ...local, target: { kind: ["custom-build"] } }),
      unit(join(paths[3], "tests.exe"), { ...local, target: { kind: ["lib"] } }),
    ].join("\n"));
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(paths.map((path) => existsSync(path)), [true, true, false, false, true]);
    assert.match(run().stdout, /Pruned 0 dead entries/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("byte summary measures the archive inputs without traversing junctions", () => {
  const directory = mkdtempSync(join(tmpdir(), "kamin-cache-bytes-"));
  const cargo = join(directory, ".cargo");
  const registry = join(cargo, "registry");
  const target = join(directory, "target");
  const summary = join(directory, "summary.md");
  try {
    mkdirSync(registry, { recursive: true });
    mkdirSync(target);
    writeFileSync(join(registry, "source"), "abc");
    writeFileSync(join(target, "compiled"), "1234567");
    symlinkSync(registry, join(target, "link"), "junction");
    const result = spawnSync(process.execPath, ["scripts/ci/cargo-cache-size.mjs", target], {
      encoding: "utf8", env: { ...process.env, USERPROFILE: directory, HOME: directory,
        GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(result.status, 0, result.stderr);
    const report = readFileSync(summary, "utf8");
    assert.match(report, /registry: 3 bytes/);
    assert.match(report, /git: 0 bytes/);
    assert.match(report, /target: 7 bytes/);
    assert.equal(readFileSync(join(registry, "source"), "utf8"), "abc");
  } finally {
    for (const path of [join(target, "link"), join(target, "compiled"), join(registry, "source"), summary]) {
      rmSync(path, { force: true });
    }
    for (const path of [target, registry, cargo, directory]) rmdirSync(path);
  }
});

test("installer cache ignores workspace version bumps and isolates registry units", async () => {
  const { registryKey, registryUnits } = await import("./installer-cache.mjs");
  const lock = readFileSync("Cargo.lock", "utf8");
  const key = registryKey(lock);
  assert.equal(registryKey(lock.replace(/(name = "kamin-search"\r?\nversion = )".*"/, '$1"99.0.0"')), key);
  assert.notEqual(registryKey(lock.replace(/checksum = ".*"/, 'checksum = "other"')), key);
  const root = join(tmpdir(), "target", "release", "build");
  const unit = join("quote", "0123456789abcdef");
  const directory = join(root, unit, "out");
  const registry = "registry+https://example.invalid#index";
  const artifact = (id, ...filenames) => ({ reason: "compiler-artifact", package_id: id, filenames });
  const messages = [
    artifact(registry, join(directory, "lib.rlib"), join(directory, "lib.rmeta")),
    { reason: "build-script-executed", package_id: registry, out_dir: directory },
    artifact("path+file:///checkout", join(root, "app", "aaaaaaaaaaaaaaaa", "out", "app.exe")),
    artifact(registry, join(root, "..", "other", "bbbbbbbbbbbbbbbb", "out", "file")),
    artifact(registry, join(root, "..", "KaminIDE.exe")),
  ].map((entry) => JSON.stringify(entry)).join("\n");
  assert.deepEqual([...registryUnits(messages, root)], [unit]);
});

test("both Windows installers restore registry units, only main saves after packaging", () => {
  const installer = quality.split("\n  windows-installer:")[1].split("\n  release-dry-run:")[0];
  assert.match(installer, /installer-cache\.mjs restore[\s\S]+cargo build --release --locked/);
  const warm = cache.split("\n  installer:")[1];
  const key = installer.match(/key: installer-registry-v1-.*/)[0];
  assert.ok(warm.includes(key));
  assert.match(warm, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(warm, /lookup-only: true/);
  assert.match(warm, /installer-cache\.mjs stage[\s\S]+actions\/cache\/save@[\da-f]{40}/);
  assert.doesNotMatch(warm, /path: target\/release/);
});

test("Windows packaging uses a fresh setup stub from the same workspace build", () => {
  const step = quality.split("Build the native shell and installer")[1].split("      - name:")[0];
  assert.match(step, /test ! -e target\/release\/kaminide-setup\.exe\s+cargo build --release --locked --workspace --timings\s+test -s target\/release\/kaminide-setup\.exe\s+KAMIN_SETUP_STUB=1 node scripts\/build_setup_rust\.mjs/);
});
