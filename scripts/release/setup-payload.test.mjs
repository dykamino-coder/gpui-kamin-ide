import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import { createZstdDecompress } from "node:zlib";
import { extract } from "tar";
import { packSetup } from "./setup-payload.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "kamin-setup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = join(dir, "stub.exe");
  const output = join(dir, "setup.exe");
  writeFileSync(stub, "MZ-stub");
  writeFileSync(output, "previous");
  return { dir, stub, output, dist: join(dir, "dist") };
}

test("the installer footer bounds exactly one extractable tar.zst after the stub", async (t) => {
  const { dir, stub, output, dist } = fixture(t);
  mkdirSync(join(dist, "locales"), { recursive: true });
  // Exercise multiple input chunks and zstd jobs even on incompressible data.
  const data = randomBytes(16 * 1024 * 1024);
  writeFileSync(join(dist, "locales", "en-US.pak"), data);
  writeFileSync(join(dist, "kaminide-setup.exe"), readFileSync(stub));
  await packSetup(stub, dist, output);
  const exe = readFileSync(output);
  assert.equal(exe.subarray(-8).toString(), "KMNSETUP");
  const size = Number(exe.readBigUInt64LE(exe.length - 16));
  const start = exe.length - 16 - size;
  assert.deepEqual(exe.subarray(0, start), readFileSync(stub));
  const cwd = join(dir, "installed");
  mkdirSync(cwd);
  await pipeline([exe.subarray(start, -16)], createZstdDecompress(), extract({ cwd, strict: true }));
  assert.deepEqual(readFileSync(join(cwd, "locales", "en-US.pak")), data);
  assert.deepEqual(readFileSync(join(cwd, "kaminide-setup.exe")), readFileSync(stub));
});

test("packaging failure preserves the last installer and leaves no partial output", async (t) => {
  const { dir, stub, output, dist } = fixture(t);
  const before = readdirSync(dir);
  await assert.rejects(packSetup(stub, dist, output), { code: "ENOENT" });
  assert.equal(readFileSync(output, "utf8"), "previous");
  assert.deepEqual(readdirSync(dir), before);
});

test("inventory precedes every installed file", async (t) => {
  const { dir, stub, output, dist } = fixture(t);
  mkdirSync(join(dist, "runtime"), { recursive: true });
  writeFileSync(join(dist, "runtime", "host.js"), "a");
  await packSetup(stub, dist, output);
  const cwd = join(dir, "verify");
  mkdirSync(cwd);
  const files = [];
  const exe = readFileSync(output);
  await pipeline([exe.subarray(readFileSync(stub).length, -16)], createZstdDecompress(),
    extract({ cwd, strict: true, onReadEntry(entry) { files.push(entry.path); } }));
  assert.equal(files[0], ".kamin-payload.json");
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, files[0]), "utf8")), ["runtime/host.js"]);
  assert.deepEqual(readdirSync(dist), ["runtime"]);
});
