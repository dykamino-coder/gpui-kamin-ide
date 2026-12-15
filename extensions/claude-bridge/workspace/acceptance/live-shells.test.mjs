import assert from 'node:assert/strict'
import test from 'node:test'
import { watchShells, verifyCommandView, taskShellEvidence } from './live-shells.mjs'
import { completionReceipt, recordContract } from './report.mjs'

const marker = '12345678-1234-1234-1234-123456789abc'
function sample({ tab = 'a', reader = '11', sleeper = 12, error = false, seen = true } = {}) {
  let emit, detached = false
  const watch = watchShells({ tab: 'a', first: 'first', second: 'second',
    bridge: { onMcpActivity(fn) { emit = fn; return () => { detached = true } } } })
  function pair(toolName, input, text, source = 'a') {
    const call = { requestId: toolName, toolName, input }
    if (seen) emit(source, { ...call, status: 'pending' })
    emit(source, { ...call, status: 'completed', result: { content: [{ text }], isError: error } })
  }
  pair('PowerShell', { command: 'first', run_in_background: true }, 'Background process started (bash_id: 11, pid: 101).')
  pair('BashOutput', { bash_id: reader }, 'proof=' + marker, tab)
  pair('Bash', { command: 'second', run_in_background: true }, 'Background process started (bash_id: 12, pid: 102).')
  pair('KillShell', { bash_id: sleeper }, 'Killed background shell 12.')
  const done = watch.done()
  const result = watch.finish(marker)
  assert.equal(detached, true)
  return done && result.read && result.stopped
}

test('background evidence binds successful output and cancellation to the right tab and handles', () => {
  assert.ok(sample())
  for (const bad of [{ tab: 'b' }, { reader: marker }, { reader: 12 }, { sleeper: 11 }, { error: true }, { seen: false }])
    assert.equal(sample(bad), false)
})

test('server task evidence requires ordered calls, separate UUIDs and a successful paired output in this turn', () => {
  const sleeper = 'aaaaaaaa-1111-4444-8888-123456789abc'
  const call = (name, input, text = 'ok') => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: name, name: 'mcp__bridge__' + name, input }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: name, content: text }] } },
  ]
  const rows = [{ type: 'user', message: { content: 'current nonce' } },
    ...call('PowerShell', { command: 'first', run_in_background: true }),
    ...call('BashOutput', { bash_id: marker }, 'proof=secret'),
    ...call('Bash', { command: 'second', run_in_background: true }),
    ...call('KillShell', { bash_id: sleeper })]
  const run = rows => taskShellEvidence({ rows, nonce: 'nonce', expected: 'secret', first: 'first', second: 'second' })
  assert.deepEqual(run(rows), { reader: marker, sleeper })
  const later = [{ type: 'user', message: { content: 'task notification' } },
    { type: 'assistant', message: { content: 'noted' } }]
  assert.deepEqual(run([...rows, ...later]), { reader: marker, sleeper })
  for (const mutate of [
    r => { r[4].message.content[0].is_error = true },
    r => { r[3].agentId = 'child' },
    r => { r[4].message.content[0].tool_use_id = 'wrong' },
    r => { r[4].message.content[0].content = 'proof=wrong' },
    r => { r[1].message.content[0].input.command = 'wrong' },
    r => { r[7].message.content[0].input.bash_id = marker },
    r => { r[3].message.content[0].input.bash_id = '11' },
    r => { r.push(r[0]) },
    r => { r.splice(3, 0, { type: 'user', message: { content: 'another turn' } }) },
  ]) {
    const bad = structuredClone(rows)
    mutate(bad)
    assert.equal(run(bad), null)
  }
})

test('live command view requires the correct tab, both terminal states, retained output and removal', async () => {
  const rows = [{ id: 'shell:11', command: 'first', background: true, status: 'completed', exitCode: 0 },
    { id: 'shell:12', command: 'second', background: true, status: 'stopped' }]
  async function run(fault) {
    const listeners = new Set()
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
    const bridge = { onCommandsSnapshot: subscribe, onCommandOutput: subscribe,
      commandAction(tab, action, id) {
        const data = action === 'output' ? { id: fault === 'id' ? 'shell:12' : id, output: fault === 'empty' ? '' : 'proof=' + marker }
          : { commands: action === 'clear' && fault !== 'clear' ? [] : fault === 'missing' ? rows.slice(0, 1) : rows }
        for (const fn of listeners) fn(fault === 'tab' ? 'elsewhere' : tab, data)
      } }
    const result = await verifyCommandView({ tab: 'a', reader: '11', sleeper: '12', first: 'first', second: 'second',
      expected: marker, bridge, timeout: 5 })
    assert.equal(listeners.size, 0)
    return result
  }
  assert.equal(await run(), 'ok')
  for (const fault of ['tab', 'missing']) assert.equal(await run(fault), 'SHELL_VIEW_LIST')
  for (const fault of ['id', 'empty']) assert.equal(await run(fault), 'SHELL_VIEW_OUTPUT')
  assert.equal(await run('clear'), 'SHELL_VIEW_CLEAR')
})

test('a foreground shell alone cannot certify client background tools', () => {
  const result = { name: 'bash', status: 'PASS' }
  const ids = () => completionReceipt({ metrics: {}, results: [result] }).checks.map(c => c.id)
  recordContract(result, 'bash-side-effect')
  assert.ok(!ids().includes('capability:tool:KillShell'))
  recordContract(result, 'client-background-shells')
  assert.ok(!ids().includes('capability:api:commandAction'))
  recordContract(result, 'task-shell-view')
  assert.ok(ids().includes('capability:api:commandAction'))
  for (const id of ['tool:BashOutput', 'handler:readBackgroundOutput', 'tool:KillShell', 'handler:killBackgroundShell'])
    assert.ok(!ids().includes('capability:' + id))
  recordContract(result, 'client-shell-view')
  assert.ok(ids().includes('capability:api:commandAction'))
  assert.ok(ids().includes('capability:event:commands:output'))
  for (const name of ['tool:BashOutput', 'tool:PowerShell', 'handler:killBackgroundShell', 'handler:bashExecute'])
    assert.ok(ids().includes('capability:' + name))
  result.status = 'FAIL'
  assert.ok(!ids().includes('capability:tool:KillShell'))
})
