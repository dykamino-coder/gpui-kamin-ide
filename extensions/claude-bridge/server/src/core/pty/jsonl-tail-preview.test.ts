import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { describe, it, expect, afterEach } from 'vitest'
import { writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

type Tagged = JsonlEntry & { _pos?: number; _posEnd?: number; _ord?: number }

/** A transcript comfortably past the 512KB preview window. */
function bigTranscript(file: string): { lines: number } {
  const rows: string[] = []
  let length = -1
  const append = (row: string) => {
    rows.push(row)
    length += row.length + 1
  }
  let n = 0
  while (length < 900_000) {
    n++
    append(
      JSON.stringify({
        type: n % 2 ? 'user' : 'assistant',
        uuid: `u-${String(n)}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
        message: { role: n % 2 ? 'user' : 'assistant', content: 'x'.repeat(400) },
      }),
    )
    // Every 10th row is uuid-less bookkeeping — the kind the preview must skip.
    if (n % 10 === 0) append(JSON.stringify({ type: 'system', subtype: 'turn_duration', content: '' }))
  }
  writeFileSync(file, rows.join('\n') + '\n')
  return { lines: rows.length }
}

describe('JsonlWatcher — tail preview', () => {
  const dirs: string[] = []
  const watchers: JsonlWatcher[] = []
  afterEach(() => {
    for (const w of watchers.splice(0)) w.stop()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function setup() {
    const dir = testDirectorySync(join(tmpdir(), 'jsonl-preview-'))
    dirs.push(dir)
    const file = join(dir, 'big.jsonl')
    bigTranscript(file)
    const batches: Tagged[][] = []
    const first = Promise.withResolvers<void>()
    const complete = Promise.withResolvers<void>()
    let replayComplete = false
    const w = new JsonlWatcher(
      Date.now(),
      (es) => {
        if (!batches.length) {
          expect(replayComplete).toBe(false)
          first.resolve()
        }
        batches.push(es as Tagged[])
        return true
      },
      (status) => {
        if (status.replayComplete) {
          replayComplete = true
          complete.resolve()
        }
      },
    )
    watchers.push(w)
    ;(w as unknown as { filePath: string }).filePath = file
    return { w, batches, first: first.promise, complete: complete.promise }
  }

  it('delivers the newest records before the full parse finishes', async () => {
    const { w, batches, first: delivered, complete } = setup()
    w.replayAll()
    await delivered
    expect(batches.length).toBeGreaterThan(0)
    const first = batches[0]!
    expect(first.length).toBeGreaterThan(0)
    // The tail, not the head.
    const nums = first.map((e) => Number(String(e.uuid).slice(2)))
    expect(Math.min(...nums)).toBeGreaterThan(100)
    await complete
  })

  it('classifies arbitrary JSON values before accessing transcript fields', async () => {
    const { w, batches } = setup()
    const preview = w as unknown as {
      filePath: string
      emitTailPreview(size: number, live: () => boolean, signal: AbortSignal): Promise<void>
    }
    const rows = [
      null,
      false,
      7,
      'text',
      { type: 'file-history-snapshot', uuid: 'skip' },
      { type: 'assistant', uuid: 'accepted' },
    ]
    const content = 'x'.repeat(600_000) + '\n' + rows.map((row) => JSON.stringify(row) + '\n').join('')
    writeFileSync(preview.filePath, content)
    await preview.emitTailPreview(Buffer.byteLength(content), () => true, new AbortController().signal)
    expect(batches.flat().map((row) => row.uuid)).toEqual(['accepted'])
  })

  it('previews only uuid-bearing records', async () => {
    // A uuid-less row is deduped by `_ord` alone, and the authoritative pass
    // numbers `_ord` differently — previewing one would duplicate it on screen.
    const { w, batches, first, complete } = setup()
    w.replayAll()
    await first
    expect(batches[0]!.every((e) => typeof e.uuid === 'string' && e.uuid.length > 0)).toBe(true)
    await complete
  })

  it('tags exact byte offsets so a mirrored preview record stays valid', async () => {
    const { w, batches, first, complete } = setup()
    w.replayAll()
    await first
    for (const e of batches[0]!) {
      expect(typeof e._pos).toBe('number')
      expect(e._posEnd).toBeGreaterThan(e._pos!)
    }
    await complete
  })

  it('numbers the full pass strictly above every preview _ord', async () => {
    // A collision would make the client's `_ord` dedup drop a DIFFERENT record
    // that was never displayed.
    const { w, batches, complete } = setup()
    w.replayAll()
    await complete
    expect(batches.length).toBeGreaterThan(1)
    const previewMax = Math.max(...batches[0]!.map((e) => e._ord ?? -1))
    const laterOrds = batches
      .slice(1)
      .flat()
      .map((e) => e._ord ?? -1)
      .filter((o) => o >= 0)
    expect(laterOrds.length).toBeGreaterThan(0)
    expect(Math.min(...laterOrds)).toBeGreaterThan(previewMax)
  })
})
