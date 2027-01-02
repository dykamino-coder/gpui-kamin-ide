import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = (name) => readFileSync(`.github/workflows/${name}.yml`, "utf8").replaceAll("\r\n", "\n");

test("only manual Windows runs repeat the test build for cache diagnostics", () => {
  const quality = workflow("pr-checks");
  assert.match(quality, /^  workflow_dispatch:/m);
  const job = quality.split("\n  rust-windows:\n")[1].split(/\n  [\w-]+:\n/)[0];
  const steps = job.split(/^      - /m);
  const report = steps.find((step) => step.includes("cargo-live-target.mjs"));
  assert.match(report, /^        if: github.event_name == 'workflow_dispatch'$/m);
  assert.match(report, /cargo test --workspace --no-run --message-format=json > \$live/);
  assert.match(report, /--live "test=\$live"/);
  const regular = steps.filter((step) => step !== report).join("\n");
  assert.doesNotMatch(regular, /--no-run|live-test\.jsonl/);
  assert.match(regular, /run: cargo test --workspace --no-fail-fast --timings -v/);
  assert.match(regular, /if: always\(\)[\s\S]*name: windows-rust-timings/);
  assert.match(regular, /python scripts\/check_event_routing.py/);
});

test("the main cache producer still builds the test inventory before pruning", () => {
  assert.match(workflow("cargo-cache"),
    /cargo test --workspace --no-run --message-format=json-render-diagnostics > \$live[\s\S]+cargo-live-target\.mjs .*--live "test=.*live-test\.jsonl" --prune/);
});
