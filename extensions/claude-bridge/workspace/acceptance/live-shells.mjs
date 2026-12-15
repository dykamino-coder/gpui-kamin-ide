import { randomUUID } from 'node:crypto'
import { complete, transcript, turn, used } from './browser.mjs'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

// A client-owned shell has a numeric handle. A task UUID belongs to the server
// and cannot prove execution of the client's polling or cancellation handlers.
export function watchShells({ tab, first, second, bridge = window.kaminBridge }) {
  const pending = new Map()
  let reader, sleeper, value, stopped = false
  const stop = bridge.onMcpActivity((id, call) => {
    if (id !== tab || !call.requestId) return
    const { toolName, input, requestId, status, result } = call
    if (status === 'pending') { pending.set(requestId, toolName); return }
    if (pending.get(requestId) !== toolName || !pending.delete(requestId) || status !== 'completed' || result?.isError) return
    const text = result?.content?.map(c => c.text).join('\n') ?? ''
    const handle = text.match(/Background process started \(bash_id: (\d+),/)?.[1]
    if (input?.run_in_background === true && handle) {
      if (toolName === 'PowerShell' && input.command === first) reader = handle
      if (toolName === 'Bash' && input.command === second) sleeper = handle
    }
    if (reader && toolName === 'BashOutput' && String(input?.bash_id) === reader) {
      const marker = text.match(/proof=([a-f0-9-]{36})/)?.[1]
      if (marker) value = marker
    }
    if (sleeper && reader !== sleeper && toolName === 'KillShell' && String(input?.bash_id) === sleeper &&
        text.includes('Killed background shell ' + sleeper + '.')) stopped = true
  })
  return { done: () => !!value && stopped, finish(expected) { stop(); return { read: value === expected, stopped, reader, sleeper } } }
}

// Claude can route both background commands through MCP Tasks. Prove that
// route from this turn's paired tool calls, then verify the same UUIDs in
// the host's task view. They cannot certify the client's numeric handlers.
export function taskShellEvidence({ tab, nonce, expected, first, second, rows = window.__jsonlEntries?.[tab] ?? [] }) {
  const main = rows.filter(r => !r.agentId && !r.isSidechain)
  const prompt = r => {
    if (r.type !== 'user' || r.isMeta) return ''
    const content = r.message?.content
    return typeof content === 'string' ? content : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('')
  }
  // Claude may append another user/assistant pair after the expected reply.
  // Never borrow tool evidence from either neighbouring turn.
  const start = main.findIndex(r => prompt(r).includes(nonce))
  if (start < 0) return null
  const next = main.findIndex((r, i) => i > start && prompt(r).trim())
  if (next >= 0 && main.slice(next).some(r => prompt(r).includes(nonce))) return null
  const turn = main.slice(start + 1, next < 0 ? undefined : next)
  const blocks = type => turn.filter(r => r.type === type).flatMap(r =>
    Array.isArray(r.message?.content) ? r.message.content : [])
  const results = new Map(blocks('user').filter(b => b.type === 'tool_result' && b.tool_use_id && !b.is_error)
    .map(b => [b.tool_use_id, JSON.stringify(b.content ?? '')]))
  const calls = blocks('assistant').filter(b => b.type === 'tool_use' && b.id && results.has(b.id))
  const is = (b, name) => b.name === name || b.name?.endsWith('__' + name)
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  const launch = (name, command) => calls.findIndex(b =>
    is(b, name) && b.input?.run_in_background === true && b.input.command === command)
  const pwsh = launch('PowerShell', first)
  const bash = launch('Bash', second)
  if (pwsh < 0 || bash <= pwsh) return null
  const reader = calls.slice(pwsh + 1, bash).find(b => is(b, 'BashOutput') &&
    uuid.test(b.input?.bash_id) && results.get(b.id).includes('proof=' + expected))?.input.bash_id
  const sleeper = calls.slice(bash + 1).find(b => is(b, 'KillShell') && uuid.test(b.input?.bash_id))?.input.bash_id
  return reader && sleeper && reader !== sleeper ? { reader, sleeper } : null
}

// Run in the attached page. A tool reply alone does not prove that the task
// list or the non-consuming output viewer can still reach the local shell.
export async function verifyCommandView({ tab, reader, sleeper, first, second, expected, tasks = false, bridge = window.kaminBridge, timeout = 5000 }) {
  const readId = tasks ? reader : 'shell:' + reader
  const stoppedId = tasks ? sleeper : 'shell:' + sleeper
  function request(subscribe, action, id, matches) {
    return new Promise((resolve, reject) => {
      const off = subscribe((source, data) => {
        if (source === tab && matches(data)) finish(true)
      })
      const timer = setTimeout(() => finish(false), timeout)
      function finish(ok) { clearTimeout(timer); off(); resolve(ok) }
      try { bridge.commandAction(tab, action, id) }
      catch (error) { clearTimeout(timer); off(); reject(error) }
    })
  }
  const snapshots = cb => bridge.onCommandsSnapshot(cb)
  if (!await request(snapshots, 'list', 'refresh', ({ commands }) =>
    commands.some(c => c.id === readId && c.background && c.command === first && c.status === 'completed' && c.exitCode === 0) &&
    commands.some(c => c.id === stoppedId && c.background && c.command === second && c.status === 'stopped'))) return 'SHELL_VIEW_LIST'
  if (!await request(cb => bridge.onCommandOutput(cb), 'output', readId, data =>
    data.id === readId && !data.error && data.output?.includes('proof=' + expected))) return 'SHELL_VIEW_OUTPUT'
  if (!await request(snapshots, 'clear', '', ({ commands }) =>
    !commands.some(c => c.id === readId || c.id === stoppedId))) return 'SHELL_VIEW_CLEAR'
  return 'ok'
}

export async function verifyBackground({ page, owned }) {
  const nonce = 'acceptance-' + randomUUID()
  const root = '/workspace/bridgeweb-acc-bg'
  const expected = randomUUID()
  const first = 'node ' + root + '-value.cjs'
  const second = 'node ' + root + '-sleep.cjs'
  await owned.write(root + '-value.cjs', "console.log('proof=" + expected + "')")
  await owned.write(root + '-sleep.cjs', `require('fs').writeFileSync('${root}.pid', String(process.pid));setTimeout(()=>{},120000)`)
  const tab = await page.evaluate(() => window.bridgeCmd.state().activeTabId)
  const listener = await page.evaluateHandle(watchShells, { tab, first, second })
  let result, tasks, proof
  try {
    await turn(page, [
      'Use only these Bridge tools in order. Use the exact command strings, without wrappers.',
      '1. Call PowerShell with run_in_background=true and command "' + first + '".',
      '2. Call BashOutput using its bash_id until you see proof=UUID. Remember that UUID.',
      '3. Call Bash with run_in_background=true and command "' + second + '".',
      '4. Use KillShell with the SECOND bash_id to stop that process.',
      'Return one plain text line. Replace UUID with the proof value from step 2, without the proof= prefix.',
      'Use one space, no Markdown, no quotes and no final period. Exact format:',
      'UUID ' + nonce + ':ok',
    ].join('\n'))
    const snapshot = await transcript(page, nonce, expected)
    complete(snapshot)
    proof = snapshot.proof
    for (const name of ['PowerShell', 'BashOutput', 'Bash', 'KillShell']) used(snapshot, name)
    tasks = await page.evaluate(taskShellEvidence, { tab, nonce, expected, first, second })
    if (!tasks) await page.waitForFunction(o => o.done(), listener, { timeout: 5000 })
      .catch(error => { if (error.name !== 'TimeoutError') throw error })
  } finally {
    try { result = await listener.evaluate((o, expected) => o.finish(expected), expected) }
    finally { await listener.dispose() }
  }
  if (!tasks) {
    check(result.read, 'SHELL_OUTPUT')
    check(result.stopped, 'SHELL_STOP')
  }
  check(proof === 'exact', proof === 'format' ? 'SHELL_REPLY_FORMAT' : proof === 'wrong' ? 'SHELL_REPLY_VALUE' : 'SHELL_REPLY_OWNER')
  const pid = (await owned.read(root + '.pid')).trim()
  check(/^[1-9]\d*$/.test(pid), 'SHELL_PID')
  await poll(async () => (await owned.exec(`process.stdout.write(String(require('fs').existsSync('/proc/${pid}')))`)) === 'false',
    { timeout: 5000, code: 'SHELL_STILL_RUNNING' })
  const { reader, sleeper } = tasks ?? result
  const view = await page.evaluate(verifyCommandView, { tab, first, second, expected, reader, sleeper, tasks: !!tasks })
  check(view === 'ok', view)
  return tasks ? 'task-shell-view' : 'client-shell-view'
}
