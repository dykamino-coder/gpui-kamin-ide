import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fixture, original } from './fixtures/delivery.js'

// A page whose own queue outlived a chat asks for a chat of its own for the
// draft. The browser host is the shared one: it finds the folder, keeps what
// the person has to know with the draft, and says it again after a restart.
test('the draft of a closed chat whose folder is gone opens in the workspace, and is told of after a restart', async t => {
  const f = await fixture(t)
  let host = await f.start()
  const project = fs.realpathSync(f.root), gone = path.join(project, 'gone')
  const id = await host.invoke('tab:create', { cwd: gone, backgroundDraft: true, engine: 'claude', model: 'claude-gone-9-9', effort: 'low' })
  const chat = (await host.invoke('tab:list')).find((row: any) => row.id === id)
  assert.deepEqual([chat.cwd, chat.engine, chat.model, chat.effort], [project, 'claude', 'claude-gone-9-9', 'low'])
  assert.equal((await host.invoke('workspace:draft:update', id, 0, original)).accepted, true)
  const told = () => host.wait(frame => frame.channel === 'workspace:draft:notice' && frame.args[0] === id, 'notice')
  const expected = [id, `The folder ${gone} is gone. This draft is now in ${project}. ` +
    'The original chat closed before delivery was confirmed. Check the conversation before sending this draft.',
  { engine: 'claude', model: 'claude-gone-9-9' }]
  assert.deepEqual((await told()).args, expected)

  await host.kill()
  host = await f.start()
  assert.deepEqual((await host.invoke('workspace:draft:get', id)).value, original)
  assert.deepEqual((await told()).args, expected)

  await host.invoke('workspace:draft:dismiss', id)
  assert.deepEqual((await host.wait(frame => frame.channel === 'workspace:draft:notice' && !frame.args[1], 'dismissed')).args.slice(0, 2), [id, ''])
  await host.kill()
  host = await f.start()
  assert.deepEqual((await host.invoke('workspace:draft:get', id)).value, original)
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.ok(!host.frames.some(frame => frame.channel === 'workspace:draft:notice'))
  assert.deepEqual(f.sent(), [])
})