// Read the stream as the CLI would. A single buffered response containing all
// progress notifications after completion must fail this check.
import { expect } from 'vitest'
import { mkdir, truncate, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function verifySearchProgress(
  root: string,
  input: { pattern: string },
  post: (method: string, params: unknown, id: number) => Promise<Response>,
  full: boolean,
) {
  const search = path.join(root, 'slow-search')
  const depth = full ? 28 : 3
  const last = path.join(search, ...Array<string>(depth).fill('d'))
  await mkdir(last, { recursive: true })
  // Both synchronous walks have a 4 MiB budget. A sparse binary forces the
  // asynchronous path without requiring thousands of real files.
  const large = path.join(search, 'a.bin')
  await writeFile(large, '')
  await truncate(large, 4 * 1024 * 1024 + 1)
  await writeFile(path.join(last, 'answer.ts'), input.pattern)
  const token = 'progress-0'
  const started = performance.now()
  const response = await post(
    'tools/call',
    {
      name: 'Grep',
      arguments: { ...input, path: search },
      _meta: { progressToken: token },
    },
    501,
  )
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let previous = 0
  let step = 0
  let finished = false
  const times: number[] = []
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const elapsed = Math.round(performance.now() - started)
      const event = JSON.parse(line.slice(6))
      expect(finished).toBe(false)
      expect(elapsed - previous).toBeLessThan(40_000)
      previous = elapsed
      if (event.method === 'notifications/progress') {
        expect(event.params.progressToken).toBe(token)
        expect(event.params.progress).toBeGreaterThan(step)
        step = event.params.progress
        times.push(elapsed)
        continue
      }
      expect(event.id).toBe(501)
      expect(event.result?.isError).not.toBe(true)
      expect(event.result.content[0].text).toContain('answer.ts')
      expect(event.result.content[0].text).toContain('ripgrep is not installed')
      finished = true
    }
  }
  expect(finished).toBe(true)
  expect(times.length).toBeGreaterThanOrEqual(full ? 12 : 1)
  expect(previous).toBeGreaterThan(full ? 300_000 : 25_000)
  console.log(JSON.stringify({ progressMs: times, finishedMs: previous }))
}
