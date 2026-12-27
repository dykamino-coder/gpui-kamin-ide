import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, nodeCommand, until } from './terminal-fixture.js'

test('a queued terminal snapshot cannot stop live output or resize on another page', async t => {
  const f = await fixture(t)
  const fast = f.attach()
  const ptyId = await fast.spawn('shared')
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const order: string[] = []
  const slow = f.backend.attach({ async postMessage(frame) {
    if (frame.kind === 'event' && typeof frame.channel === 'string') {
      order.push(frame.channel)
      if (frame.channel === 'workspace:terminal-state') await blocked
    }
    return true
  } })
  const sync = slow.receive({ kind: 'send', channel: 'workspace:terminal-sync', args: ['shared'] })
  try {
    await until(() => order.includes('workspace:terminal-state'))
    order.splice(0, order.indexOf('workspace:terminal-state'))
    // The marker must come from the child, not from the shell echoing the input.
    const marker = 'continued-output'
    await fast.send('pty:write', { ptyId, data: nodeCommand("console.log('continued-'+'output')") })
    const resize = fast.send('pty:resize', { ptyId, cols: 93, rows: 30 })
    await until(() => fast.frames.some(frame => frame.channel === 'pty:data' && JSON.stringify(frame.args).includes(marker)),
      'A stalled snapshot on another page blocked live PTY output')
    await resize
    await fast.send('workspace:terminal-sync', 'shared')
    const state = fast.frames.find(frame => frame.channel === 'workspace:terminal-state')
    assert.match(JSON.stringify(state?.args), /continued-output/)
    assert.equal((state?.args as { cols: number }[])[0]!.cols, 93)
    assert.equal(order[0], 'workspace:terminal-state')
    assert.ok(order.includes('pty:data'))
  } finally {
    release()
    await sync
    slow.dispose()
  }
})
