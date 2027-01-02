//! Синтетический переход между журналами одинакового размера. Из server в отдельном процессе на случай:
// node --import tsx src/core/pty/antigravity-migration-bench.test-support.ts 50 images
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { AntigravityTranscript } from './antigravity-transcript'

const size = Number(process.argv[2])
const images = process.argv[3] === 'images'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bench-'))
const preview = path.join(dir, 'transcript.jsonl')
const full = path.join(dir, 'transcript_full.jsonl')
const output = path.join(dir, 'out')
function generate(file: string, letter: string) {
  const media = images ? [{ uri: 'data:image/png;base64,' + Buffer.alloc(9216, 42).toString('base64') }] : undefined
  const fd = fs.openSync(file, 'w')
  try {
    for (let i = 0; i < size * 64; i++) {
      const row = { type: 'PLANNER_RESPONSE', status: 'DONE', step_index: i, content: '', media }
      row.content = letter.repeat(16383 - JSON.stringify(row).length)
      fs.writeFileSync(fd, JSON.stringify(row) + '\n')
    }
  } finally {
    fs.closeSync(fd)
  }
}
try {
  generate(preview, 'a')
  generate(full, 'b')
  const old = new AntigravityTranscript(preview, output, 'synthetic', () => {})
  do {
    old.drain()
  } while (!old.caughtUp)
  await turn()
  let last = performance.now()
  const start = last
  let cpu = process.threadCpuUsage()
  let maxCpu = 0
  let gap = 0
  let measuring = true
  function tick() {
    const now = performance.now()
    const nextCpu = process.threadCpuUsage()
    maxCpu = Math.max(maxCpu, nextCpu.user - cpu.user + nextCpu.system - cpu.system)
    cpu = nextCpu
    gap = Math.max(gap, now - last)
    last = now
    if (measuring) setImmediate(tick)
  }
  setImmediate(tick)
  const next = new AntigravityTranscript(full, output, 'synthetic', () => {})
  await next.restore?.()
  next.drain()
  measuring = false
  await turn()
  if (!next.caughtUp) throw new Error('Incomplete migration')
  console.log({
    size,
    images,
    ms: Math.round(last - start),
    gapMs: gap.toFixed(2),
    maxCpuMs: maxCpu / 1000,
    peakMiB: Math.ceil(process.resourceUsage().maxRSS / 1024),
  })
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
