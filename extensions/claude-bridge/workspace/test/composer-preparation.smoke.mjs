import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { WorkspaceAuth, startWorkspaceServer, createAppAssetHandler, withWorkspaceShell } from '../dist/index.js'

// Production browser UI, real picker/MediaRecorder paths, synthetic bridge replies.
// No CLI credentials or external transcription service are used.
for (const engine of ['claude', 'codex', 'antigravity']) {
  test(`${engine}: preparation disables Send without losing Enter; completion requires a new Enter`, { timeout: 60000 }, async t => {
    const tab = { id: `preparation-${engine}`, engine, status: 'connected', cwd: '/workspace', sessionTitle: `${engine} — composer preparation` }
    const replies = {
      'get-version': 'fixture', 'get-config': { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace', whisperUrl: 'http://fixture.invalid' },
      'tab:list': [tab], 'tab:list-snapshot': { revision: 1, tabs: [tab] }, 'tab:get-active': tab.id, 'tabs:restore-state': [], 'session:get-saved': [],
      'layout:get': {}, 'skills:list': [], 'vscode:is-available': false, 'mcp:status': [],
      'get-editor-selection': null, 'bridge:server-version': null, 'get-machine-id': 'preparation-fixture',
      'hooks:list-pending-plugin-approvals': [], 'base-prompt:get': '', 'notifications:get': {},
      'view:start': { config: { serverUrl: 'ws://fixture.invalid', token: '[fixture]', cwd: '/workspace', whisperUrl: 'http://fixture.invalid' }, tabs: [tab], persisted: [], activeTabId: tab.id },
      'bridge:server-fetch': { ok: false, status: 404, data: null },
    }
    let view, picker, transcription, droppedFile
    let draft = { revision: 0, value: { text: '', attachments: [] } }
    const sent = []
    const interrupts = []
    const reply = (frame, result) => view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result })
    const ready = () => view.postMessage({ kind: 'event', channel: 'session:activity', args: [tab.id, { hookDriven: true, isWorking: false, promptReady: true }] })
    const server = await startWorkspaceServer({ port: 0,
      auth: new WorkspaceAuth('preparation-fixture-token', async () => ({ id: 'preparation' })),
      backend: withWorkspaceShell({ attach(attached) {
        view = attached
        return { async receive(frame) {
          // The page can release a queued send only after the host identifies its destination.
          if (frame.kind === 'send' && frame.channel === 'workspace:sync') {
            await view.postMessage({ kind: 'event', channel: 'workspace:snapshot-start', args: [[tab], tab.id] })
            await view.postMessage({ kind: 'event', channel: 'tab:list-changed', args: [[tab]] })
            await view.postMessage({ kind: 'event', channel: 'workspace:snapshot-end', args: [] })
            return
          }
          if (frame.kind === 'invoke') {
            if (frame.channel === 'open-file-dialog') { picker = frame; return }
            if (frame.channel === 'whisper:transcribe') { transcription = frame; return }
            if (frame.channel === 'save-dropped-file') { droppedFile = frame; return }
            let result = replies[frame.channel] ?? null
            if (frame.channel === 'workspace:draft:get') result = draft
            if (frame.channel === 'workspace:draft:update') {
              draft = { revision: frame.args[1] + 1, value: { ...draft.value, ...frame.args[2] } }
              result = { accepted: true, state: draft }
            }
            await reply(frame, result)
          }
          if (frame.kind === 'send' && frame.channel === 'pty-submit-text') sent.push(frame)
          if (frame.kind === 'send' && frame.channel === 'session:interrupt') interrupts.push(frame)
          if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') {
            setTimeout(() => {
              void view.postMessage({ kind: 'event', channel: 'jsonl-entries', args: [tab.id, [{ type: 'user', uuid: 'preparation-user', timestamp: '2026-12-04T14:30:00Z', message: { role: 'user', content: 'Composer readiness check.' } }]] })
              void view.postMessage({ kind: 'event', channel: 'jsonl-status', args: [tab.id, { status: 'watching', replayComplete: true }] })
              void ready()
            }, 100)
          }
        }, dispose() {} }
      } }), serveApp: await createAppAssetHandler(fileURLToPath(new URL('../../webview/dist/browser/', import.meta.url))),
    })
    t.after(() => server.close())
    const browser = await chromium.launch({ headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
    t.after(() => browser.close())
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark', permissions: ['microphone'] })
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort())
    const page = await context.newPage()
    await page.goto(server.origin)
    await page.locator('#workspace-token').fill('preparation-fixture-token')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    const field = page.locator('#prompt-input')
    const chat = page.getByRole('region', { name: 'KBridge Chat', exact: true })
    const send = chat.locator('.send-btn')
    const checkOpacity = async disabled => {
      const opacity = await send.evaluate(async button => {
        await Promise.all(button.getAnimations().filter(a => a.transitionProperty === 'opacity').map(a => a.finished))
        return Number(getComputedStyle(button).opacity)
      })
      if (disabled) assert.ok(opacity < 1)
      else assert.equal(opacity, 1)
    }
    await field.waitFor()
    await field.fill('Review this file')
    await chat.getByRole('button', { name: 'Attach files or folder' }).click()
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.draft-operations')?.textContent.includes('Choosing file…'))
    assert.ok(picker)
    assert.equal(await send.isDisabled(), true)
    await checkOpacity(true)
    await field.press('Enter')
    assert.equal(await field.inputValue(), 'Review this file')
    assert.equal(sent.length, 0)
    const panel = page.locator('.ws-panel-content').filter({ has: page.locator('#content-area') })
    const screenshot = async state => {
      if (process.env.BRIDGEWEB_ACC_CONTAINER) await panel.screenshot({ path: `/reports/round5-${engine}-${state}.png` })
    }
    await screenshot('file')
    await reply(picker, [{ path: '/workspace/proof.txt', name: 'proof.txt', ext: 'txt' }])
    await page.waitForFunction(() => !document.querySelector('[aria-label="KBridge Chat"] .send-btn').disabled)
    assert.equal(sent.length, 0)
    await chat.locator('.voice-btn').click()
    await chat.locator('.voice-btn.recording').waitFor()
    await page.waitForFunction(() => document.querySelector('.draft-operations')?.textContent.includes('Recording…'))
    assert.equal(await send.isDisabled(), true)
    await screenshot('recording')
    // Let the real MediaRecorder produce a decodable audio segment.
    await page.waitForTimeout(350)
    await chat.locator('.voice-btn.recording').click()
    await chat.locator('.voice-btn.processing').waitFor()
    await page.waitForFunction(() => document.querySelector('.draft-operations')?.textContent.includes('Transcribing…'))
    assert.equal(await send.isDisabled(), true)
    await checkOpacity(true)
    await field.press('Enter')
    assert.equal(await field.inputValue(), 'Review this file')
    assert.equal(sent.length, 0)
    await screenshot('transcribing')
    // The recording and resampling finish before the held transcription reply.
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000
      const check = () => transcription ? resolve() : Date.now() > deadline ? reject(new Error('Transcription invoke missing')) : setTimeout(check, 20)
      check()
    })
    await reply(transcription, { text: 'and the dictated details' })
    await page.waitForFunction(() => !document.querySelector('[aria-label="KBridge Chat"] .send-btn').disabled && document.querySelector('#prompt-input').value.includes('dictated details'))
    assert.equal(sent.length, 0)
    assert.equal(await page.locator('.draft-operations').count(), 0)
    await checkOpacity(false)
    await screenshot('ready')
    await field.press('Enter')
    await page.waitForFunction(() => document.querySelector('#prompt-input').value === '')
    // An invoke crossing the browser socket can arrive after the DOM clears.
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(sent.length, 1)
    assert.ok(JSON.stringify(sent[0]).includes('/workspace/proof.txt'))
    assert.ok(JSON.stringify(sent[0]).includes('and the dictated details'))
    // A ready attachment and a second real drop in progress must not take Stop
    // away from an ongoing response when the composer text is empty.
    picker = undefined
    await ready()
    await chat.getByRole('button', { name: 'Attach files or folder' }).click()
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.draft-operations')?.textContent.includes('Choosing file…'))
    assert.ok(picker)
    await reply(picker, [{ path: '/workspace/ready.txt', name: 'ready.txt', ext: 'txt' }])
    await page.waitForFunction(() => !document.querySelector('.draft-operations'))
    await view.postMessage({ kind: 'event', channel: 'session:activity', args: [tab.id, { hookDriven: true, isWorking: true, promptReady: false }] })
    await field.evaluate(element => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['still loading'], 'transcript-invoice.txt', { type: 'text/plain' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    })
    await page.waitForFunction(() => document.querySelector('.draft-operations')?.textContent.includes('Attaching file…') && document.querySelector('[aria-label="KBridge Chat"] .send-btn')?.getAttribute('aria-label') === 'Stop')
    assert.ok(droppedFile)
    assert.equal(await send.isDisabled(), false)
    await screenshot('stop')
    await send.click()
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(interrupts.length, 1)
    assert.equal(sent.length, 1)
    await reply(droppedFile, '/workspace/transcript-invoice.txt')
  })
}
