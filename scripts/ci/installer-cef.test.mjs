import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { registryUnits } from "./installer-cache.mjs";

test("the CEF build script must export fresh runtime files on a cache hit", () => {
  const root = join("target", "release", "build");
  const item = name => ({
    package_id: "registry+https://example.invalid/index#" + name + "@1.0.0",
    reason: "build-script-executed",
    out_dir: join(root, name, "0123456789abcdef", "out"),
  });
  const messages = ["cef-dll-sys", "quote"].map(name => JSON.stringify(item(name))).join("\n");
  assert.deepEqual([...registryUnits(messages, root)], [join("quote", "0123456789abcdef")]);
});
