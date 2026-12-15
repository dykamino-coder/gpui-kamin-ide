import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// Exercise the reusable projection alongside the app's own bridge connection.
async function project(page, cwd) {
  const bundle = await build({
    write: false, bundle: true, format: 'esm', platform: 'browser',
    stdin: {
      resolveDir: fileURLToPath(new URL('../../webview/', import.meta.url)),
      contents: [
        "export { attachWorkspaceTerminal } from './src/browser/workspace-terminal'",
        "export { createBrowserSocket } from './src/browser/browser-socket'",
        "export { Terminal } from '@xterm/xterm'",
      ].join('\n'),
    },
  })
  await page.route('**/term.js', route => route.fulfill({ body: bundle.outputFiles[0].text, contentType: 'text/javascript' }))
  await page.evaluate(async cwd => {
    const { attachWorkspaceTerminal, createBrowserSocket, Terminal } = await import('/term.js')
    const terminal = new Terminal({ allowProposedApi: true })
    terminal.open(document.body.appendChild(document.createElement('div')))
    window.screenLines = () => Array.from({ length: terminal.buffer.active.length },
      (_, i) => terminal.buffer.active.getLine(i).translateToString(true)).join('\n')
    const api = createBrowserSocket({
      url: location.origin.replace('http:', 'ws:') + '/bridge',
      onState(state) {
        if (state !== 'connected' || window.projection) return
        window.projection = attachWorkspaceTerminal({
          api, bridge: window.kaminBridge, terminal, cwd, tabId: 'fixture-tty',
          onIdentity(id) { window.identity = id },
          onProfile(id) { window.profile = id },
        })
        api.onHostMessage(frame => {
          if (frame.channel === 'workspace:terminal-removed') window.removed = frame.args[0]
        })
      },
    })
    window.projectionSocket = api
    api.connect()
  }, cwd)
}

test('shared terminal survives page replacement and retires once', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('terminal', {
    open: {
      ids: ['api:shellsList', 'invoke:shells:list', 'api:ptySpawn', 'invoke:pty:spawn', 'route:pty:spawn'],
      assertion: 'Concurrent requests for the same tab return the same live shell with the selected profile',
    },
    io: {
      ids: ['api:ptyWrite', 'send:pty:write', 'route:pty:write', 'api:ptyResize', 'send:pty:resize',
        'api:onPtyData', 'event:pty:data', 'forward:workspace/src/terminals.ts#channel'],
      assertion: 'Real shell reports the resized geometry, working directory and computed output via browser data events',
    },
    restore: {
      ids: ['send:workspace:terminal-sync', 'route:workspace:terminal-sync', 'event:workspace:terminal-state',
        'route:workspace:terminal-state', 'route:pty:data'],
      assertion: 'The xterm projection recovers prior output and identity in a fresh page and renders subsequent output',
    },
    reconnect: {
      ids: ['route:bridge:reconnected'],
      assertion: 'The same xterm recovers output missed while suspended exactly once, resumes input and reports removal while offline',
    },
    exit: {
      ids: ['api:onPtyExit', 'event:pty:exit', 'route:pty:exit'],
      assertion: 'A natural exit renders its status, disables input and arrives once even after explicit removal',
    },
    disconnect: {
      ids: ['route:disconnect', 'route:tab:disconnect', 'route:tab:close'],
      assertion: 'Tab disconnect and close each retire only their own shell. Global disconnect retires the survivor once.',
    },
    kill: {
      ids: ['api:ptyKill', 'send:pty:kill', 'route:pty:kill', 'route:workspace:terminal-removed', 'event:workspace:terminal-removed'],
      assertion: 'Explicit removal disables the live replacement terminal and sends one forced exit for its new identity',
    },
  })
  const fixture = await previewFixture(t, { terminals: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  context.setDefaultTimeout(6000)
  const first = await context.newPage()
  await fixture.openPage(first)
  const opts = { cwd: fixture.root, tabId: 'fixture-tty', cols: 80, rows: 24, shellId: 'sh' }
  let id
  await evidence.prove('open', async () => {
    const result = await first.evaluate(async opts => {
      const b = window.kaminBridge
      const shells = await b.shellsList()
      const pair = await Promise.all([b.ptySpawn(opts), b.ptySpawn(opts)])
      return { shells, pair }
    }, opts)
    assert.ok(result.shells.some(s => s.id === 'sh'))
    assert.equal(result.pair[0].profile.id, 'sh')
    id = result.pair[0].ptyId
    assert.ok(id)
    assert.equal(result.pair[1].ptyId, id)
  })
  await evidence.prove('io', async () => {
    await first.evaluate(id => {
      const b = window.kaminBridge
      window.output = ''
      b.onPtyData(e => { if (e.ptyId === id) window.output += e.data })
      b.ptyResize(id, 93, 31)
      b.ptyWrite(id, 'stty size; pwd; printf "mark-%s\\n" 789\r')
    }, id)
    await first.waitForFunction(() => window.output.includes('mark-789'))
    const data = await first.evaluate(() => window.output)
    assert.match(data, /31 93/)
    assert.ok(data.includes(fixture.root))
  })
  await first.close()
  const page = await context.newPage()
  await fixture.openPage(page)
  await evidence.prove('restore', async () => {
    await project(page, fixture.root)
    await page.waitForFunction(id => window.identity === id && window.screenLines().includes('mark-789'), id)
    assert.equal(await page.evaluate(() => window.profile), 'sh')
    await page.evaluate(id => {
      window.exits = []
      window.kaminBridge.onPtyExit(({ ptyId, exitCode }) => window.exits.push([ptyId, exitCode]))
      window.kaminBridge.ptyWrite(id, 'echo $((123+456))\r')
    }, id)
    await page.waitForFunction(() => window.screenLines().includes('579'))
  })
  async function suspend() {
    await page.evaluate(() => window.projectionSocket.suspend())
    await page.waitForFunction(() => window.identity === null && window.screenLines().includes('Connection lost'))
  }
  async function resume() {
    await page.evaluate(() => window.projectionSocket.resume())
  }
  await suspend()
  await page.evaluate(id => {
    window.whileAway = ''
    const b = window.kaminBridge
    b.onPtyData(e => { if (e.ptyId === id) window.whileAway += e.data })
    b.ptyWrite(id, 'printf "away-%s\\n" 913\r')
  }, id)
  await page.waitForFunction(() => window.whileAway.includes('away-913'))
  assert.ok(!await page.evaluate(() => window.screenLines().includes('away-913')))
  await resume()
  await page.waitForFunction(id => window.identity === id && window.screenLines().includes('away-913'), id)
  await page.evaluate(() => window.kaminBridge.ptyWrite(window.identity, 'printf "back-%s\\n" 831\r'))
  await page.waitForFunction(() => window.screenLines().includes('back-831'))
  const recovered = await page.evaluate(() => window.screenLines())
  for (const marker of ['mark-789', 'away-913', 'back-831']) assert.equal(recovered.split(marker).length, 2)
  assert.ok(!recovered.includes('Connection lost'))
  await evidence.prove('exit', async () => {
    await page.evaluate(id => window.kaminBridge.ptyWrite(id, 'exit 7\r'), id)
    await page.waitForFunction(() => window.identity === null && window.screenLines().includes('[shell exited: 7]'))
    await page.evaluate(id => window.kaminBridge.ptyKill(id), id)
    await page.waitForFunction(id => window.removed?.ptyId === id && window.exits.length, id)
    assert.deepEqual(await page.evaluate(() => window.exits), [[id, 7]])
  })
  await evidence.prove('kill', async () => {
    await page.evaluate(() => window.projection.selectShell('sh'))
    await page.waitForFunction(id => window.identity && window.identity !== id, id)
    const next = await page.evaluate(() => window.identity)
    await page.evaluate(id => window.kaminBridge.ptyKill(id), next)
    await page.waitForFunction(next => window.removed?.ptyId === next && window.identity === null && window.exits.length >= 2, next)
    assert.deepEqual(await page.evaluate(() => window.exits), [[id, 7], [next, -1]])
  })
  await evidence.prove('reconnect', async () => {
    await page.evaluate(() => window.projection.selectShell('sh'))
    await page.waitForFunction(() => window.identity)
    const removed = await page.evaluate(() => window.identity)
    await suspend()
    await page.evaluate(id => window.kaminBridge.ptyKill(id), removed)
    await page.waitForFunction(id => window.exits.some(([ptyId]) => ptyId === id), removed)
    await resume()
    await page.waitForFunction(() => window.screenLines().includes('Terminal no longer available'))
    assert.equal(await page.evaluate(() => window.identity), null)
  })
  await evidence.prove('disconnect', async () => {
    const [left, right] = await page.evaluate(async opts => {
      const bridge = window.kaminBridge
      window.exits.length = 0
      const left = await bridge.ptySpawn({ ...opts, tabId: 'left' })
      const right = await bridge.ptySpawn({ ...opts, tabId: 'right' })
      bridge.disconnectTab('left')
      return [left.ptyId, right.ptyId]
    }, opts)
    assert.notEqual(left, right)
    await page.waitForFunction(() => window.exits.length === 1)
    assert.deepEqual(await page.evaluate(() => window.exits), [[left, -1]])
    await page.evaluate(id => {
      const bridge = window.kaminBridge
      window.alive = ''
      bridge.onPtyData(e => { if (e.ptyId === id) window.alive += e.data })
      bridge.ptyWrite(id, 'echo $((532+87))\r')
    }, right)
    await page.waitForFunction(() => window.alive.includes('619'))
    const closed = await page.evaluate(async opts => {
      const { ptyId } = await window.kaminBridge.ptySpawn({ ...opts, tabId: 'third' })
      window.kaminBridge.closeTab('third')
      return ptyId
    }, opts)
    await page.waitForFunction(() => window.exits.length === 2)
    assert.deepEqual(await page.evaluate(() => window.exits), [[left, -1], [closed, -1]])
    await page.evaluate(() => window.kaminBridge.disconnect())
    await page.waitForFunction(() => window.exits.length === 3)
    assert.deepEqual(await page.evaluate(() => window.exits), [[left, -1], [closed, -1], [right, -1]])
  })
  await writeFixture(t, browser, 'terminal', { checks: evidence.finish() })
})
