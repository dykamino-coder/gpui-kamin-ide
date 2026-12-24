import assert from "node:assert/strict";
import { checkClaudeModeReceipts } from "./claude-mode-receipts.mjs";
import { collapseRight, pinInCollapsedRight } from "./console-layout.mjs";
import { checkPermissionConsoleShortcut } from "./console-shortcut.mjs";
import { clickElement, menuOption, expandGroup, openConsoleGroup, permissionTrigger } from "./cef-input.mjs";

const modeNames = { default: "Manual", manual: "Manual", plan: "Plan", acceptEdits: "Accept edits",
  auto: "Auto", dontAsk: "Deny on prompt", bypassPermissions: "Bypass permissions" };

export async function checkEngineMenus(driver, tab, receipts = false) {
  const { step, web, report } = driver;
  // Only export synthetic mode information; never export tab objects, IPC replies or credentials.
  async function state() {
    const { value } = await web(`const t=(await window.bridgeCmd.raw('listTabs')).find(t => t.id ===
        window.bridgeCmd.state().activeTabId);
      const panel=document.querySelector('.perm-menu.visible [data-menu-row][aria-expanded="true"] + [role="menu"]:not([hidden])');
      const options=Array.from(panel?.querySelectorAll('[data-menu-item]') ?? []);
      const name=el=>el.querySelector('.perm-option-name')?.textContent.trim();
      return {sameTab:t?.id === ${JSON.stringify(tab)}, engine:t?.engine, connected:t?.status === 'connected',
        ready:window.bridgeCmd.state().promptReady, session:t?.sessionId, requested:t?.claudePermissions?.requested,
        model:t?.model, native:t?.claudePermissions?.selected ?? null,
        nativeAvailable:t?.claudePermissions?.available ?? null, codex:t?.codexCollaboration?.selected,
        group:panel?.getAttribute('aria-label'),
        options:options.map(name),
        currentOptions:options.filter(el=>el.getAttribute('aria-checked')==='true').map(name)}`);
    return value;
  }
  async function inspect(engine, name) {
    await step(name + "-engine", async () => {
      const row = await state();
      assert.ok(row.sameTab && row.connected && row.ready && row.engine === engine);
    }, true);
    await openConsoleGroup(driver, name);
    await step(name + "-engine-options", async () => {
      const { group, options, currentOptions, native, codex } = await state();
      assert.equal(group, "Console (CLI)");
      assert.ok(options.includes("Manual") && options.includes("Plan"));
      if (engine === "codex") {
        assert.ok(["default", "plan"].includes(codex));
        assert.ok(currentOptions.includes(codex === "plan" ? "Plan next turn" : "Work on task"));
      } else {
        assert.ok(options.includes("Change mode in Console") && !options.includes("Work on task"));
        if (native) assert.ok(currentOptions.includes(modeNames[native]));
      }
      report.engineMenus.push({ engine, label: currentOptions.join(", "), source: engine === "codex" ?
        "codex-collaboration" : native ? "claude-receipt" : "no-observed-mode" });
    }, true);
    await expandGroup(driver, name + "-tools", "bridge-tools");
    await step(name + "-tools-options", async () => {
      const { group, options, currentOptions } = await state();
      assert.equal(group, "Bridge tools");
      assert.deepEqual(options, ["Manual", "Plan", "Accept edits", "Deny on prompt", "Bypass permissions"]);
      assert.equal(currentOptions.length, 1);
    }, true);
    await clickElement(driver, name + "-close", permissionTrigger);
  }
  async function switchModel(name, model) {
    // The model dropdown is right-aligned; the permissions dropdown is left-aligned.
    const modelButton = "Array.from(document.querySelectorAll('button.perm-trigger')).filter(el=>el.getClientRects().length).at(-1)";
    await clickElement(driver, name + "-model-open", modelButton);
    await expandGroup(driver, name + "-provider", model === "GPT Fake" ? "codex" : "claude");
    if (model === "Opus 5.6") {
      await step(name + "-claude-generations", async () => {
        const { options } = await state();
        for (const family of ["Opus", "Sonnet"]) {
          assert.ok(options.includes(family + " 5.6"));
          assert.ok(!options.includes(family + " 5.5"));
        }
      }, true);
    }
    await clickElement(driver, name + "-choose-model", menuOption(model));
  }
  report.engineMenus = [];
  await inspect("codex", "initial-codex");
  await switchModel("first-opus", "Opus 5.6");
  await inspect("claude", "first-claude");
  if (receipts) await checkClaudeModeReceipts(driver, state, tab);
  await switchModel("return-codex", "GPT Fake");
  await inspect("codex", "returned-codex");
  await switchModel("return-opus", "Opus 5.6");
  await inspect("claude", "returned-claude");
  if (receipts) await checkClaudeModeReceipts(driver, state, tab, true);
  await collapseRight(driver, "first-console");
  for (const name of ["first-console-command", "repeat-console-command", "pinned-console-command"]) {
    if (name === "pinned-console-command") await pinInCollapsedRight(driver);
    await checkPermissionConsoleShortcut(driver, name);
  }
}
