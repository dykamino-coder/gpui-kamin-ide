// ESM imports must retain the same extension ownership as CommonJS imports.
import { spawnSync } from "node:child_process"
import { it, expect } from "vitest"

it("scopes real ESM vscode imports and disabling one owner preserves the other", () => {
  const script = `
    import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const { installEsmVscodeHook } = require('./src/exthost/esm-vscode-hook.ts');
    const { Webviews } = require('./src/exthost/api/webview.ts');
    const root = mkdtempSync(join(tmpdir(), 'kamin-esm-owner-'));
    try {
      const events = [];
      const views = new Webviews((channel, payload) => { events.push({channel, payload}); return true });
      const api = owner => ({ window: { createWebviewPanel: (type, title, col, options) => views.createPanel(type, title, col, options, root, undefined, owner) } });
      const a = api('owner.a'), b = api('owner.b');
      installEsmVscodeHook(parent => parent.endsWith('a.mjs') ? a : b);
      const source = 'import { window } from "vscode"; export const panel = window.createWebviewPanel("preview", "Preview", 1, {});';
      writeFileSync(join(root, 'a.mjs'), source); writeFileSync(join(root, 'b.mjs'), source);
      const first = await import(pathToFileURL(join(root, 'a.mjs')).href);
      const second = await import(pathToFileURL(join(root, 'b.mjs')).href);
      const creates = events.filter(e => e.channel === 'kamin:webview:create');
      assert.deepEqual(creates.map(e => e.payload.ownerExtId), ['owner.a', 'owner.b']);
      let firstClosed = false, secondClosed = false;
      first.panel.onDidDispose(() => firstClosed = true);
      second.panel.onDidDispose(() => secondClosed = true);
      views.disposeForExtension('owner.a', root);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(firstClosed, true); assert.equal(secondClosed, false);
      second.panel.title = 'Still alive';
      assert(events.some(e => e.channel === 'kamin:webview:title' && e.payload.title === 'Still alive'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  `
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { cwd: process.cwd(), encoding: "utf8" })
  expect(result.status, result.stderr || result.stdout).toBe(0)
})
