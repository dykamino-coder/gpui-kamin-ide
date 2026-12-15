import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

function verifyReplies(payload, rows, cols) {
  const expected = '\x1b]4;1;rgb:1212/3434/5656\x1b\\\x1b]4;1;rgb:f3f3/8b8b/a8a8\x1b\\' +
    '\x1b]10;rgb:cfcf/d4d4/e2e2\x1b\\\x1b]11;rgb:0b0b/0c0c/0f0f\x1b\\\x1b]12;rgb:f5f5/e0e0/dcdc\x1b\\' +
    '\x1b[0n\x1b[8;' + rows + ';' + cols + 't\x1b[3;7R'
  check(payload === JSON.stringify(expected), 'TERMINAL_QUERY_REPLIES')
}

export async function verifyDisconnect({ page, context, owned }, root, open) {
  const tabId = 'acceptance-' + randomUUID()
  const opts = { tabId, cwd: root, shellId: 'sh', cols: 80, rows: 24 }
  const spawn = p => p.evaluate(async opts => (await window.kaminBridge.ptySpawn(opts)).ptyId, opts)
  check(await page.evaluate(async () => (await window.kaminBridge.shellsList()).some(s => s.id === 'sh')), 'TERMINAL_SHELLS')
  const first = await spawn(page)
  check(first, 'DISCONNECT_SPAWN')
  await page.evaluate(first => {
    const b = window.kaminBridge
    window.terminalProbe = ''
    b.onPtyData(({ ptyId, data }) => {
      if (ptyId === first) window.terminalProbe = (window.terminalProbe + data).slice(-4096)
    })
    b.ptyWrite(first, 'printf "bridge-pty-%s\\\\n" 789\r')
  }, first)
  await page.waitForFunction(() => window.terminalProbe.includes('bridge-pty-789'), null, { timeout: 10000 })
  const script = tabId + '.mjs'
  await owned.write(root + '/' + script, await readFile(new URL('./terminal-probe.mjs', import.meta.url), 'utf8'))
  const verify = async (suffix, rows, cols) => {
    const path = root + '/' + tabId + suffix
    await poll(async () => !!await owned.read(path), { timeout: 12_000, code: 'TERMINAL_QUERY_TIMEOUT' })
    verifyReplies(await owned.read(path), rows, cols)
  }
  await page.evaluate(({ first, script, tabId }) => window.kaminBridge.ptyWrite(first,
    `node ${script} ${tabId}.online\r`), { first, script, tabId })
  await verify('.online', 24, 80)
  await page.evaluate(first => window.kaminBridge.ptyResize(first, 111, 37), first)
  const marker = randomUUID()
  const trigger = tabId + '.go'
  const result = tabId + '.result'
  // The command cannot finish before the last browser page closes.
  await page.evaluate(({ first, command }) => window.kaminBridge.ptyWrite(first, command), {
    first, command: `proof=${marker}; i=0; while [ ! -f ${trigger} ] && [ "$i" -lt 200 ]; do sleep .1; i=$((i+1)); done; test -f ${trigger} && node ${script} ${tabId}.offline && printf %s "$proof" > ${result}\r`,
  })
  await page.close()
  check(context.pages().length === 0, 'DISCONNECT_OPEN_VIEW')
  await owned.write(root + '/' + trigger, 'go')
  await poll(async () => await owned.read(root + '/' + result) === marker, { code: 'DISCONNECT_OFFLINE_COMMAND' })

  await verify('.offline', 37, 111)
  check(context.pages().length === 0, 'TERMINAL_QUERY_OPEN_VIEW')
  const next = await context.newPage()
  let connection
  next.on('websocket', ws => { if (new URL(ws.url()).pathname === '/bridge') connection = ws })
  await open(next)
  check(await spawn(next) === first, 'DISCONNECT_REATTACH')
  await next.evaluate(({ first, tabId }) => {
    const bridge = window.kaminBridge
    window.terminalExits = []
    bridge.onPtyExit(({ ptyId, exitCode }) => {
      if (ptyId === first) window.terminalExits.push(exitCode)
    })
    bridge.disconnectTab(tabId)
  }, { first, tabId })
  await next.waitForFunction(() => window.terminalExits.length > 0, null, { timeout: 10000 })
  const replacement = await spawn(next)
  check(replacement && first !== replacement, 'DISCONNECT_REPLACEMENT')
  await next.evaluate(id => {
    const b = window.kaminBridge
    window.killedExits = []
    b.onPtyExit(({ ptyId, exitCode }) => {
      if (ptyId === id) window.killedExits.push(exitCode)
    })
    b.ptyKill(id)
  }, replacement)
  await next.waitForFunction(() => window.killedExits.length, null, { timeout: 10000 })
  const second = await spawn(next)
  check(second && first !== second && second !== replacement, 'KILL_REPLACEMENT')
  check(await next.evaluate(() => window.killedExits.length === 1 && window.killedExits[0] === -1), 'KILL_SINGLE_EXIT')
  await next.evaluate(({ second, file }) => window.kaminBridge.ptyWrite(second,
    `printf %s "$$" > ${file}\r`), { second, file: tabId + '.pid' })
  await poll(async () => /^[1-9]\d*$/.test(await owned.read(root + '/' + tabId + '.pid')), { code: 'SHUTDOWN_ACTIVE_PTY' })
  check(await next.evaluate(() => window.terminalExits.length === 1 && window.terminalExits[0] === -1),
    'DISCONNECT_SINGLE_EXIT')
  check(connection && !connection.isClosed(), 'SHUTDOWN_SOCKET_OPEN')
  const socket = connection
  await owned.stop()
  await poll(() => socket.isClosed(), { timeout: 5000, code: 'SHUTDOWN_SOCKET_CLOSE' })
}
