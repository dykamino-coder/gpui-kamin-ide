#!/usr/bin/env node
// Measure the embedding libraries a GitHub Release attaches (pack-embedding.mjs):
// packed and unpacked size, cold import time, and for the chat client the heap
// and sockets of idle sessions against a silent local WebSocket server.
//   node scripts/release/library-metrics.mjs --tarballs <dir> [--baseline <dir> ...]
//     [--runs 7] [--sessions 10] [--idle-ms 3000] [--json]
// <dir> holds kaminide-bridge-{workspace-host,browser-client,client}-<version>.tgz
// (pack-embedding.mjs --out, or a release's assets). Each tarball is installed
// into a scratch project with npm (its dependencies come from the registry or
// the npm cache) and measured there, never from the checkout. The output is a
// Markdown table, one column per directory (named by the directory and the
// package version), so a release can be compared with the checkout.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LIBRARIES = [
  { id: 'workspace-host', file: /^kaminide-bridge-workspace-host-(.+)\.tgz$/, name: '@kaminide/bridge-workspace-host' },
  { id: 'browser-client', file: /^kaminide-bridge-browser-client-(.+)\.tgz$/, name: '@kaminide/bridge-browser-client' },
  { id: 'client', file: /^kaminide-bridge-client-(.+)\.tgz$/, name: '@kamin/bridge-client', sessions: true },
]

function options(argv) {
  const result = { tarballs: null, baselines: [], runs: 7, sessions: 10, idleMs: 3000, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const value = () => {
      const next = argv[(i += 1)]
      if (!next) throw new Error(`${argv[i - 1]} needs a value`)
      return next
    }
    if (argv[i] === '--tarballs') result.tarballs = path.resolve(value())
    else if (argv[i] === '--baseline') result.baselines.push(path.resolve(value()))
    else if (argv[i] === '--runs') result.runs = Number(value())
    else if (argv[i] === '--sessions') result.sessions = Number(value())
    else if (argv[i] === '--idle-ms') result.idleMs = Number(value())
    else if (argv[i] === '--json') result.json = true
    else throw new Error(`Unknown argument: ${argv[i]}`)
  }
  if (!result.tarballs) throw new Error('Usage: library-metrics.mjs --tarballs <dir> [--baseline <dir> ...]')
  for (const key of ['runs', 'sessions', 'idleMs'])
    if (!Number.isSafeInteger(result[key]) || result[key] < 1) throw new Error(`--${key} must be a positive integer`)
  return result
}

function npm(args, cwd) {
  const cli = process.env.npm_execpath
  const [command, prefix] = cli && cli.endsWith('.js') ? [process.execPath, [cli]] : ['npm', []]
  return execFileSync(command, [...prefix, ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: command === 'npm' && process.platform === 'win32',
  })
}

function walk(dir) {
  let bytes = 0
  let files = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const inner = walk(full)
      bytes += inner.bytes
      files += inner.files
    } else {
      bytes += fs.statSync(full).size
      files += 1
    }
  }
  return { bytes, files }
}

function sizes(tarball, scratch) {
  const dir = fs.mkdtempSync(path.join(scratch, 'unpack-'))
  execFileSync('tar', ['-xzf', tarball, '-C', dir])
  return { packed: fs.statSync(tarball).size, ...walk(dir) }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

// Each run is a new process, so the module graph is read and compiled cold.
function coldImport(project, name, runs) {
  const code = `const t = performance.now(); await import(${JSON.stringify(name)}); process.stdout.write(String(performance.now() - t))`
  const times = []
  for (let i = 0; i < runs; i += 1) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: project, encoding: 'utf8' })
    if (run.status !== 0) throw new Error(`import of ${name} failed: ${run.stderr.trim().split('\n').at(-1)}`)
    times.push(Number(run.stdout))
  }
  return { median: median(times), min: Math.min(...times) }
}

// A silent WebSocket server (ws, a workspace-host dependency, installed beside
// the client): it accepts every session socket and never answers, so a session
// stays connected and idle after its hello. The probe counts the sockets each
// session opened and the ones still open at the end.
const PROBE = `
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
const [sessions, idleMs] = process.argv.slice(2).map(Number)
const gc = () => { globalThis.gc(); globalThis.gc() }
const mem = () => { gc(); const m = process.memoryUsage(); return { heap: m.heapUsed, rss: m.rss } }
let upgrades = 0
const paths = {}
const open = new Set()
const server = createServer((_, res) => res.writeHead(404).end())
new WebSocketServer({ server }).on('connection', (socket, req) => {
  upgrades += 1
  const where = new URL(req.url, 'http://x').pathname
  paths[where] = (paths[where] ?? 0) + 1
  open.add(socket)
  socket.on('close', () => open.delete(socket))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const bare = mem()
const { BridgeSession } = await import('@kamin/bridge-client')
const imported = mem()
const serverUrl = 'http://127.0.0.1:' + server.address().port
const chats = Array.from({ length: sessions }, () => new BridgeSession({ serverUrl, token: 'metrics', cwd: process.cwd() }))
for (const chat of chats) chat.connect()
await new Promise((resolve) => setTimeout(resolve, idleMs))
const idle = mem()
const result = { bare, imported, idle, sessions, upgrades, open: open.size, paths }
for (const chat of chats) chat.close()
for (const socket of open) socket.terminate()
server.close()
process.stdout.write(JSON.stringify(result))
`

function idleSessions(project, sessions, idleMs) {
  fs.writeFileSync(path.join(project, 'probe.mjs'), PROBE)
  const run = spawnSync(process.execPath, ['--expose-gc', 'probe.mjs', String(sessions), String(idleMs)], {
    cwd: project, encoding: 'utf8', timeout: idleMs + 60_000,
  })
  if (run.status !== 0) throw new Error(`idle probe failed: ${run.stderr.trim().split('\n').at(-1)}`)
  const r = JSON.parse(run.stdout)
  return {
    importHeap: r.imported.heap - r.bare.heap,
    sessionHeap: (r.idle.heap - r.imported.heap) / r.sessions,
    sessionRss: (r.idle.rss - r.imported.rss) / r.sessions,
    connectionsPerSession: r.upgrades / r.sessions,
    openPerSession: r.open / r.sessions,
    paths: r.paths,
  }
}

function measure(dir, settings) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-library-metrics-'))
  const found = {}
  try {
    const names = fs.readdirSync(dir)
    for (const library of LIBRARIES) {
      const file = names.find((name) => library.file.test(name))
      if (!file) continue
      const tarball = path.join(dir, file)
      const project = fs.mkdtempSync(path.join(scratch, `${library.id}-`))
      fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
      npm(['install', '--no-audit', '--no-fund', '--loglevel=error', tarball, ...(library.sessions ? ['ws@^8'] : [])], project)
      found[library.id] = {
        version: library.file.exec(file)[1],
        ...sizes(tarball, scratch),
        import: coldImport(project, library.name, settings.runs),
        ...(library.sessions ? idleSessions(project, settings.sessions, settings.idleMs) : {}),
      }
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
  return { dir, libraries: found }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`
const ROWS = [
  ['packed', (m) => kb(m.packed)],
  ['unpacked', (m) => kb(m.bytes)],
  ['files', (m) => String(m.files)],
  ['cold import, median (min)', (m) => `${m.import.median.toFixed(1)} ms (${m.import.min.toFixed(1)})`],
  ['heap after import', (m) => (m.importHeap === undefined ? '' : kb(m.importHeap))],
  ['heap per idle session', (m) => (m.sessionHeap === undefined ? '' : kb(m.sessionHeap))],
  ['RSS per idle session', (m) => (m.sessionRss === undefined ? '' : kb(m.sessionRss))],
  ['sockets opened per session', (m) => (m.connectionsPerSession === undefined ? '' : m.connectionsPerSession.toFixed(1))],
  ['sockets open per idle session', (m) => (m.openPerSession === undefined ? '' : m.openPerSession.toFixed(1))],
]

function table(results) {
  const lines = []
  for (const library of LIBRARIES) {
    const columns = results.filter((r) => r.libraries[library.id])
    if (!columns.length) continue
    lines.push(`### ${library.name}`, '')
    lines.push(`| | ${columns.map((r) => `${path.basename(r.dir)} (${r.libraries[library.id].version})`).join(' | ')} |`)
    lines.push(`| --- |${columns.map(() => ' ---: |').join('')}`)
    for (const [label, cell] of ROWS) {
      const cells = columns.map((r) => cell(r.libraries[library.id]))
      if (cells.some(Boolean)) lines.push(`| ${label} | ${cells.join(' | ')} |`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

const settings = options(process.argv.slice(2))
const results = [...settings.baselines, settings.tarballs].map((dir) => measure(dir, settings))
process.stdout.write(settings.json ? `${JSON.stringify({ node: process.version, platform: process.platform, results }, null, 2)}\n`
  : `Node ${process.version}, ${process.platform}, ${settings.runs} cold imports, ${settings.sessions} idle sessions for ${settings.idleMs} ms.\n\n${table(results)}`)
