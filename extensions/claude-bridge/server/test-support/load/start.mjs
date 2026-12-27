import { beforeEach, inject } from 'vitest'
import { basename, join } from 'node:path'
import { readdirSync, watch, writeFileSync } from 'node:fs'

// Run once per isolated file, after its server and executor beforeAll hooks.
// Watch before publishing readiness and check immediately as several file
// notifications can coalesce. The existing hook deadline bounds a missing peer.
const { dir, files, workers } = inject('gate')
const expected = files.map((file) => basename(file))
let started = false
beforeEach(async ({ task, signal }) => {
  if (started) return
  const name = basename(task.file.filepath)
  if (!expected.includes(name)) throw new Error('Unexpected load worker ' + name)
  const start = performance.now()
  if (workers > 1) {
    const ready = Promise.withResolvers()
    const check = () => {
      try {
        const present = new Set(readdirSync(dir))
        if (present.has('aborted')) ready.reject(new Error('Another file ended before reaching the load barrier'))
        else if (expected.every((file) => present.has(file))) ready.resolve()
      } catch (error) {
        ready.reject(error)
      }
    }
    const watcher = watch(dir, { signal }, check)
    watcher.on('error', ready.reject)
    watcher.on('close', () => ready.reject(new Error('Incomplete load barrier for ' + name)))
    try {
      writeFileSync(join(dir, name), '', { flag: 'wx' })
      check()
      await ready.promise
    } finally {
      watcher.close()
    }
  }
  started = true
  console.log(
    JSON.stringify({ file: name, pid: process.pid, readyMs: Math.round(performance.now() - start), start: Date.now() }),
  )
})
