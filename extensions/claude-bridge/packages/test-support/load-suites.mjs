// Full Bridge package suites under bounded CPU contention. Invoke through the
// build-slot wrapper: workspace/pretest scripts also build their fixtures.
// Each package installs setup.mjs itself. Keep the coordinator outside that
// sandbox so its persistent evidence survives the package's fixture cleanup.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

if (!isMainThread) {
  const stop = new Int32Array(workerData)
  const started = process.threadCpuUsage()
  parentPort.postMessage('ready')
  while (!Atomics.load(stop, 0)) {
    const until = performance.now() + 75
    while (performance.now() < until) Math.sqrt(Math.random())
    Atomics.wait(stop, 0, 0, 25)
  }
  parentPort.postMessage(process.threadCpuUsage(started))
} else {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    npm: { type: 'string' },
    logs: { type: 'string' },
    rounds: { type: 'string', default: '1' },
    workers: { type: 'string', default: '4' },
    suite: { type: 'string', multiple: true },
  } })
  if (!values.npm || !values.logs) throw new Error('Required: --npm <npm-cli.js> --logs <directory>')
  const rounds = Number(values.rounds), count = Number(values.workers)
  if (![rounds, count].every(n => Number.isInteger(n) && n > 0)) throw new Error('Positive rounds/workers required')
  const suites = values.suite ?? ['server', 'extension', 'webview', 'workspace']
  if (suites.some(s => !['server', 'extension', 'webview', 'workspace'].includes(s))) throw new Error('Unknown suite')
  fs.mkdirSync(values.logs, { recursive: true })
  const stop = new Int32Array(new SharedArrayBuffer(4))
  const exits = []
  const evidence = { node: process.version, started: new Date().toISOString(), workers: count, busyMs: 75, idleMs: 25, requestedSuites: suites, filters: positionals, suites: [], cpu: [] }
  try {
    for (let i = 0; i < count; i++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: stop.buffer })
      exits.push(once(worker, 'exit'))
      await once(worker, 'message')
      worker.on('message', usage => evidence.cpu.push(usage))
    }
    for (let round = 1; round <= rounds; round++) {
      let failed = false
      for (const suite of suites) {
        const log = path.resolve(values.logs, `${round}-${suite}.log`)
        const fd = fs.openSync(log, 'w')
        const start = Date.now()
        console.log(`START round=${round} suite=${suite} log=${log}`)
        let code
        try {
          const args = [path.resolve(values.npm), 'test']
          if (suite !== 'workspace') args.push('--', '--reporter=default')
          args.push(...positionals)
          const child = spawn(process.execPath, args, {
            cwd: fileURLToPath(new URL(`../../${suite}/`, import.meta.url)),
            stdio: ['ignore', fd, fd], windowsHide: true, env: process.env,
          })
          console.log(`PID round=${round} suite=${suite} pid=${child.pid}`)
          ;[code] = await once(child, 'close')
        } finally { fs.closeSync(fd) }
        evidence.suites.push({ round, suite, code, ms: Date.now() - start, log })
        console.log(`END round=${round} suite=${suite} code=${code} ms=${Date.now() - start}`)
        if (code !== 0) failed = true
      }
      if (failed) { process.exitCode = 1; break }
    }
  } finally {
    Atomics.store(stop, 0, 1)
    Atomics.notify(stop, 0)
    await Promise.all(exits)
    fs.writeFileSync(path.join(values.logs, 'summary.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
}
