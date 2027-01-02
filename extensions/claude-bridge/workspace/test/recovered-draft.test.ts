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
  { engine: 'claude', model: 'claude-gone-9-9' }, [gone, project]]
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
// The folder went away while the chat still had a draft: the chat cannot open at
// the next start, and nobody else knew of its draft. In KaminIDE the chat opens.
for (const [what, conversation] of [['a new chat', undefined], ['a chat with a history', '00000000-0000-4000-8000-000000000009']] as const) {
  test(`the draft of ${what} whose folder is gone at the start is shown in a chat that opens`, async t => {
    const f = await fixture(t)
    const project = fs.realpathSync(f.root), sub = path.join(project, 'sub')
    fs.mkdirSync(sub)
    let host = await f.start()
    const choice = { engine: 'claude', model: 'claude-gone-9-9', effort: 'low' }
    const old = await host.invoke('tab:create', { cwd: sub, ...choice })
    assert.equal((await host.invoke('workspace:draft:update', old, 0, original)).accepted, true)
    host.send('tab:switch', old)
    const file = path.join(project, 'storage', 'workspace-sessions.json')
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const end = Date.now() + 5000; saved().active !== old; await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end)
    await host.kill()
    if (conversation) for (const at of [file, file + '.bak']) {
      const state = saved()
      for (const tab of state.tabs) if (tab.id === old) tab.conversationId = conversation
      fs.writeFileSync(at, JSON.stringify(state))
    }
    fs.rmSync(sub, { recursive: true })

    const notice = `The folder ${sub} is gone. This draft is now in ${project}. ` +
      'The original chat could not be opened. Check this draft before sending.'
    host = await f.start({ resumes: false })
    const { args } = await host.wait(frame => frame.channel === 'workspace:draft:notice', 'notice')
    assert.deepEqual(args.slice(1), [notice, { engine: 'claude', model: 'claude-gone-9-9' }, [sub, project]])
    const chat = (await host.invoke('tab:list')).find((row: any) => row.id === args[0])
    assert.deepEqual([chat.cwd, chat.engine, chat.model, chat.effort], [project, 'claude', 'claude-gone-9-9', 'low'])
    assert.deepEqual((await host.invoke('workspace:draft:get', chat.id)).value, original)
    // The person was in that chat: it is the one on the screen.
    assert.equal(await host.invoke('tab:get-active'), chat.id)
    // The report of the start names that chat, so a page that shows it does not say the same twice.
    host.send('workspace:sync')
    const report = (await host.wait(frame => frame.channel === 'workspace:snapshot-start' && frame.args[2], 'start report')).args[2]
    assert.deepEqual([report.skipped, report.reasons, report.notices], [1, { [report.drafts[chat.id]]: 1 }, []])
    assert.match(report.drafts[chat.id], /^ENOENT/)

    // It is an ordinary chat from now on, and the next start does not copy it.
    for (const end = Date.now() + 5000; saved().active !== chat.id; await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end)
    const count = (await host.invoke('tab:list')).length
    await host.kill()
    host = await f.start({ resumes: false })
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal((await host.invoke('tab:list')).length, count)
    assert.deepEqual((await host.invoke('workspace:draft:get', chat.id)).value, original)
    // Only a chat with a history is worth another try: it opens when its folder is back.
    await host.kill()
    fs.mkdirSync(sub)
    host = await f.start({ resumes: false })
    assert.equal((await host.invoke('tab:list')).some((row: any) => row.id === old), !!conversation)
    assert.deepEqual((await host.invoke('workspace:draft:get', chat.id)).value, original)
    assert.deepEqual(f.sent(), [])
  })
}