// The loopback Bridge starts the checkout-only CLI with the production PTY flags.
// Its real child process reports permission_mode in UserPromptSubmit/Stop hooks.
import assert from "node:assert/strict";
import { clickElement, menuOption, openConsoleGroup, permissionTrigger } from "./cef-input.mjs";

const names = { bypassPermissions: "Bypass permissions", default: "Manual", plan: "Plan" };

export async function checkClaudeModeReceipts(driver, state, tab, returned = false) {
  const { web, step, report } = driver;
  report.claudeReceipts ??= [];
  const prefix = returned ? "returned" : "first";
  async function turn(mode) {
    const label = names[mode], marker = "native-mode-" + prefix + "-" + mode;
    await step(marker + "-prompt-ready", async () => {
      const row = await state();
      assert.ok(row.sameTab && row.engine === "claude" && row.connected && row.ready);
    }, true);
    await step(marker + "-submit", async () => {
      const { value } = await web(`return window.bridgeCmd.send(${JSON.stringify("/fake-note " + marker)}, window.bridgeCmd.state().activeTabId)`);
      assert.equal(value, tab);
    });
    await step(marker + "-receipt", async () => {
      const row = await state();
      assert.ok(row.sameTab && row.connected && row.engine === "claude" && row.ready);
      assert.equal(row.native, mode);
      const { value } = await web(`return Array.from(document.querySelectorAll('.jsonl-entry-assistant'))
        .some(el=>el.textContent.includes(${JSON.stringify("noted: " + marker)}))`);
      assert.equal(value, true);
    }, true);
    await openConsoleGroup(driver, marker);
    await step(marker + "-checked-item", async () => {
      const row = await state();
      assert.ok(row.currentOptions.includes(label) && row.options.includes("Change mode in Console"));
      assert.equal(row.group, "Console (CLI)");
      report.claudeReceipts.push({ phase: prefix, label, mode, source: "synthetic-cli-turn-hook" });
    }, true);
    await clickElement(driver, marker + "-close", permissionTrigger);
  }
  async function change(oldMode, mode) {
    const before = await state();
    assert.equal(before.native, oldMode);
    await openConsoleGroup(driver, "change-to-" + mode);
    await clickElement(driver, "change-to-" + mode + "-choose", menuOption(names[mode]));
    await step("change-to-" + mode + "-restarted-launch-mode", async () => {
      const row = await state();
      assert.ok(row.sameTab && row.connected && row.session && row.session !== before.session);
      assert.equal(row.requested, mode);
      // Bridge publishes the mode from the new CLI launch arguments before
      // its first prompt. The following turn checks the CLI receipt as well.
      assert.equal(row.native, mode);
    }, true);
  }
  if (returned) {
    await turn("plan");
    return;
  }
  await turn("bypassPermissions");
  await change("bypassPermissions", "default");
  await turn("default");
  await change("default", "plan");
  await turn("plan");
}
