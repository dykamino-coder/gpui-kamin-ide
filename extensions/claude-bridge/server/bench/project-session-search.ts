// Manual load test: npx tsx bench/project-session-search.ts [mixed|large] [1|4] [sparse|dense]
// Run each case in a fresh process so peak RSS is comparable. Needs ~270 MiB of temporary space.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { addConversation, at, ctxFor, makeLayout, user } from '../src/core/project-sessions/fixtures.test-support'
import { runProjectSessionTool } from '../src/core/project-sessions/tools'

const [shape = 'mixed', count = '1', density = 'sparse'] = process.argv.slice(2)
assert(shape === 'mixed' || shape === 'large')
assert(count === '1' || count === '4')
assert(density === 'sparse' || density === 'dense')
const mib = 1024 * 1024
const id = 'aaaaaaaa-0000-4000-8000-000000000001'
const token = '6f1c2d7e-0000-4000-8000-000000000001'
const cwd = '/project'
const layout = makeLayout()

function seed() {
  const { file } = addConversation(layout, token, cwd, id, [])
  const row = (text: string) => JSON.stringify(user(text, at(0))) + '\n'
  // Dense rows have the first query word and all the letters of the second.
  const phrase = 'Профиль и доступ к разделам. Пользователь, настройка администратора и редактора. '
  const padding = (large: boolean) =>
    density === 'dense' ? phrase.repeat(large ? 34500 : 17) : 'x'.repeat(large ? 4 * mib : 1980)
  const filler =
    shape === 'large'
      ? row(padding(true)) + row('Сообщение проекта')
      : row('Сообщение проекта ' + padding(false)).repeat(256)
  const block = Buffer.from(filler)
  const fd = fs.openSync(file, 'w')
  try {
    for (let bytes = 0; bytes < 270 * mib; bytes += block.length) fs.writeFileSync(fd, block)
    fs.writeFileSync(fd, row('Профиль роли в сайдбаре'))
  } finally {
    fs.closeSync(fd)
  }
  return fs.statSync(file).size
}

async function search(bytes: number, hit: boolean) {
  const query = hit ? 'профиль роли' : 'несуществующая строка'
  const ctx = ctxFor(layout, token, cwd, { signal: AbortSignal.timeout(60_000) })
  let cursor: string | null = null
  let pages = 0,
    scanned = 0,
    results = 0
  do {
    const result = await runProjectSessionTool(
      'project_session_search',
      { session_ids: [id], query, cursor },
      ctx,
      () => {},
    )
    assert(!result.isError, result.content[0]?.text)
    const page = JSON.parse(result.content[1]!.text)
    assert.equal(page.oversized_rows + page.truncated_entries, 0)
    scanned += page.scanned_bytes
    results += page.results
    cursor = page.next_cursor
    assert(++pages <= 40, 'cursor failed to advance')
  } while (cursor)
  assert.equal(scanned, bytes)
  assert.equal(results, hit ? 1 : 0)
  return pages
}

const delay = monitorEventLoopDelay({ resolution: 5 })
try {
  const bytes = seed()
  const start = performance.now()
  delay.enable()
  // Settle every reader before removing the temporary directory, also on Windows.
  const runs = await Promise.allSettled(Array.from({ length: Number(count) }, (_, i) => search(bytes, i % 2 === 0)))
  const pages = runs.map((run) => {
    if (run.status === 'rejected') throw run.reason
    return run.value
  })
  console.log(
    JSON.stringify({
      platform: process.platform,
      node: process.version,
      shape,
      density,
      bytes,
      pages,
      elapsedMs: Math.round(performance.now() - start),
      peakProcessMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      maxLoopMs: Math.round(delay.max / 1e6),
    }),
  )
} finally {
  delay.disable()
  fs.rmSync(layout.root, { recursive: true, force: true })
}
