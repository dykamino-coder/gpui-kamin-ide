import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

async function install(owned, name, peer, manifest) {
  const installer = await readFile(new URL('./install-plugin.cjs', import.meta.url), 'utf8')
  const script = await readFile(new URL('../test/fixtures/' + peer, import.meta.url), 'utf8')
  await owned.exec(installer, JSON.stringify({ name, script, manifest }))
}

export async function verifyLsp(page, owned, root, session, hover) {
  const trace = join(root, randomUUID() + '.jsonl')
  await install(owned, 'acceptance-lsp', 'lsp-server.cjs', { lspServers: {
    proof: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/peer.cjs'],
      extensionToLanguage: { '.proof': 'plaintext' }, env: { BRIDGEWEB_LSP_TRACE: trace }, restartOnCrash: false },
  } })
  const styles = await page.evaluate(() => window.kaminBridge.listOutputStyles())
  check(styles.some(s => s.name === 'brief' && s.description === 'Short replies' &&
    s.source === 'plugin:acceptance-lsp'), 'PLUGIN_STYLE')
  const list = async () => (await page.evaluate(() => window.kaminBridge.listLspServers()))
    .find(row => row.id === 'acceptance-lsp@local/proof')
  const restart = async () => {
    check((await page.evaluate(() => window.kaminBridge.restartLspServers())).ok, 'LSP_RESTART')
    check((await list())?.initialized === false, 'LSP_DISCOVERY')
  }
  await restart()
  const id = await session()
  const file = join(root, randomUUID() + '.proof')
  const uri = pathToFileURL(file).href
  const pids = new Set()
  for (const method of ['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didOpen']) {
    const value = randomUUID()
    await owned.write(file, value)
    const afterRestart = method === 'textDocument/didOpen' && pids.size > 0
    await hover(id, { file, line: 0, character: 0 }, value, afterRestart)
    const records = (await owned.read(trace)).trim().split('\n').map(line => JSON.parse(line))
    const last = records.findLast(row => row.method === 'textDocument/hover')
    check(last?.cwd === root && last.params.textDocument.uri === uri && (await list())?.initialized, 'LSP_HOVER')
    const update = records.findLast(row => row.method === method && row.pid === last.pid)
    check(update?.params.textDocument.uri === uri &&
      (update.params.textDocument.text ?? update.params.contentChanges?.[0]?.text) === value, 'LSP_DOCUMENT')
    if (afterRestart) {
      for (const name of ['definition', 'references']) {
        const call = records.findLast(row => row.pid === last.pid && row.method === 'textDocument/' + name)
        check(call?.params.textDocument.uri === uri && call.params.position.line === 0 &&
          call.params.position.character === 0, 'LSP_POSITION')
        if (name === 'references') check(call.params.context?.includeDeclaration === true, 'LSP_DECLARATION')
      }
    }
    pids.add(last.pid)
    if (method === 'textDocument/didChange') {
      check(pids.size === 1, 'LSP_REUSE')
      await restart()
    }
  }
  check(pids.size === 2, 'LSP_NEW_PROCESS')
}

export async function verifyMonitors(page, owned, root, session, notification) {
  await install(owned, 'acceptance-monitor', 'monitor.cjs', { monitors: [
    { name: 'watch', command: 'exec node "${CLAUDE_PLUGIN_ROOT}/peer.cjs"', when: 'always' },
    { name: 'invalid', command: 'echo ${user_config.unset}', when: 'always' },
  ] })
  const events = await page.evaluateHandle(() => {
    const api = window.kaminBridge
    const rows = { created: [], closed: [], started: [], stopped: [], errors: [], output: [], status: [] }
    const unsubscribe = [
      api.onTabCreated(tab => rows.created.push(tab.id)),
      api.onTabClosed(id => rows.closed.push(id)),
      api.onMonitorStarted(row => rows.started.push(row)),
      api.onMonitorStopped(row => rows.stopped.push(row.id)),
      api.onMonitorError(row => rows.errors.push(row)),
      api.onMonitorOutput(row => rows.output.push(row)),
      api.onMonitorStatus(row => rows.status.push(row)),
    ]
    return { rows, stop: () => unsubscribe.forEach(off => off()) }
  })
  try {
    await verifyMonitorEvents(page, owned, root, session, notification, events)
  } finally {
    await events.evaluate(events => events.stop()).finally(() => events.dispose())
  }
}

async function verifyMonitorEvents(page, owned, root, session, notification, events) {
  const tab = await session()
  const id = tab + '/acceptance-monitor@local/watch'
  const monitor = async () => (await page.evaluate(() => window.kaminBridge.listMonitors())).find(m => m.id === id)
  const log = () => page.evaluate(id => window.kaminBridge.getMonitorLog(id), id)
  await poll(async () => (await monitor())?.status === 'running', { code: 'MONITOR_RUNNING' })
  let pid
  await poll(async () => {
    const rows = (await owned.read(join(root, 'monitor-trace.jsonl'))).trim().split('\n').filter(Boolean)
    const trace = rows.length && JSON.parse(rows.at(-1))
    if (!trace || trace.cwd !== root || trace.project !== root || !Number.isSafeInteger(trace.pid)) return false
    pid = trace.pid
    return (await log()).some(e => e.stream === 'meta' && e.text.includes('pid=' + pid + ':'))
  }, { code: 'MONITOR_TRACE' })
  const marker = randomUUID()
  const control = join(root, 'monitor-' + pid + '.json')
  await owned.write(control + '.new', JSON.stringify({ stdout: marker, stderr: 'Диагностика 📎', exit: 7 }))
  await owned.exec(`require('node:fs').renameSync(${JSON.stringify(control + '.new')}, ${JSON.stringify(control)})`)
  await poll(async () => (await monitor())?.exitCode === 7, { code: 'MONITOR_EXIT' })
  const output = await log()
  for (const [stream, text] of [['stdout', marker], ['stderr', 'Диагностика 📎']]) {
    check(output.filter(row => row.stream === stream && row.text === text).length === 1, 'MONITOR_OUTPUT')
  }
  check(output.at(-1)?.stream === 'meta' && output.at(-1)?.text.includes('exited code=7'), 'MONITOR_ORDER')
  await notification(tab, marker)
  await page.evaluate(tab => window.kaminBridge.closeTab(tab), tab)
  await poll(() => events.evaluate(({ rows }, { tab, id }) =>
    rows.closed.includes(tab) && rows.stopped.includes(id), { tab, id }), { code: 'MONITOR_CLOSE' })
  const removed = await page.evaluate(async tab => !(await window.kaminBridge.listTabs()).some(t => t.id === tab), tab)
  check(removed && !await monitor() && !(await log()).length, 'MONITOR_RELEASE')
  // Keep raw plugin output inside the page. Match each delivered line against
  // the host sequence, even when stdout and stderr arrive in a different order.
  check(await events.evaluate(({ rows }, { tab, id, lines }) => {
    const once = (values, match) => values.filter(match).length === 1
    const status = rows.status.filter(row => row.id === id)
    return once(rows.created, value => value === tab) && once(rows.closed, value => value === tab) &&
      once(rows.started, row => row.id === id && row.tabId === tab &&
        row.monitorName === 'watch' && row.pluginId === 'acceptance-monitor@local') &&
      once(rows.errors, row => row.tabId === tab && row.pluginId === 'acceptance-monitor@local' &&
        row.monitorName === 'invalid' && row.error.includes('cannot reference')) &&
      lines.every(line => once(rows.output, row => row.id === id && row.entry.stream === line.stream &&
        row.entry.seq === line.seq && row.entry.text === line.text)) &&
      status.length === 1 && status[0].status === 'exited' && status[0].exitCode === 7 &&
      once(rows.stopped, value => value === id)
  }, { tab, id, lines: output.filter(row => row.stream !== 'meta') }), 'MONITOR_EVENTS')
}
