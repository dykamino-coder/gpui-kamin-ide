import { root, rows, chat, stepLine } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AntigravityTranscript } from './antigravity-transcript'

describe('Antigravity transcript projection', () => {
  it.each(['legacy', 'preview', 'full'] as const)(
    'binds the cursor to the full native source after %s projection',
    async (source) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      const complete = Array.from({ length: 120 }, (_, i) => `MARK_${i.toString().padStart(3, '0')} `).join('')
      fs.writeFileSync(
        preview,
        stepLine('PLANNER_RESPONSE', {
          step_index: 1,
          content: 'MARK_000 <truncated 3810 bytes>',
          truncated_fields: ['content'],
        }),
      )
      fs.writeFileSync(full, stepLine('PLANNER_RESPONSE', { step_index: 1, content: complete }))
      new AntigravityTranscript(source === 'full' ? full : preview, output, 'native', () => {}).drain()
      if (source === 'legacy') {
        const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
        delete cursor.source
        fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      }
      await new AntigravityTranscript(full, output, 'native', () => {}).restore()
      await new AntigravityTranscript(full, output, 'native', () => {}).restore()
      expect(chat(output).map((row) => row.message.content[0].text)).toEqual([complete])
    },
  )

  it.each(['none', 'before replacement', 'after replacement', 'before checkpoint'] as const)(
    'preserves main-format cursor observations when migrating full history (%s interruption)',
    async (interruption) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      fs.writeFileSync(preview, stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'preview '.repeat(600) }))
      fs.writeFileSync(full, stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'complete native answer' }))
      const old = new AntigravityTranscript(preview, output, 'native', () => {})
      old.cost(1.25, false)
      old.cost(2.5, true)
      old.context(12345)
      old.title('Keep this title')
      old.thinkingDisplay(false)
      const observations = rows(output).filter((entry) => entry.type !== 'assistant')
      const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      delete cursor.source // The format written by main before source tracking.
      fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      if (interruption !== 'none') {
        const rename = fs.renameSync
        const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (to === output && interruption === 'before replacement') throw new Error('interrupted migration')
          if (to === `${output}.cursor` && interruption === 'before checkpoint')
            throw new Error('interrupted migration')
          rename(from, to)
          if (to === output && interruption === 'after replacement') throw new Error('interrupted migration')
        })
        try {
          await expect(new AntigravityTranscript(full, output, 'native', () => {}).restore()).rejects.toThrow(
            'interrupted migration',
          )
        } finally {
          fault.mockRestore()
        }
      }
      await new AntigravityTranscript(full, output, 'native', () => {}).restore()
      await new AntigravityTranscript(full, output, 'native', () => {}).restore()
      expect(rows(output).filter((entry) => entry.type !== 'assistant')).toEqual(observations)
      expect(
        rows(output)
          .filter((entry) => entry.type === 'assistant')
          .map((entry) => entry.message.content[0].text),
      ).toEqual(['complete native answer'])
      expect(JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))).toMatchObject({
        source: full,
        costUsd: 2.5,
        contextTokens: 12345,
        title: 'Keep this title',
        thinkingExpanded: false,
      })
    },
  )

  it.each([false, true])(
    'keeps foreign chain entries at their native anchor across source migration (indexless=%s)',
    async (indexless) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      const native = (complete: boolean) =>
        [0, 1]
          .map((index) => {
            const row = JSON.parse(
              stepLine('PLANNER_RESPONSE', {
                step_index: index,
                content: `${index}: ${complete ? 'full answer '.repeat(40) : 'preview'}`,
              }),
            )
            if (indexless) delete row.step_index
            return JSON.stringify(row) + '\n'
          })
          .join('')
      fs.writeFileSync(preview, native(false))
      fs.writeFileSync(full, native(true))
      new AntigravityTranscript(preview, output, 'native', () => {}).drain()
      const [first, second] = rows(output)
      const note = { type: 'system', uuid: 'bridge-note', parentUuid: first.uuid, content: 'Bridge explanation' }
      const future = { type: 'future-entry', uuid: 'bridge-future', parentUuid: note.uuid, content: 'Keep me' }
      const existing = [first, note, future, { ...second, parentUuid: future.uuid }]
      fs.writeFileSync(output, existing.map((row) => JSON.stringify(row) + '\n').join(''))
      const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      cursor.output = fs.statSync(output).size
      delete cursor.source
      fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      for (let reopen = 0; reopen < 2; reopen++) {
        await new AntigravityTranscript(full, output, 'native', () => {}).restore()
        const result = rows(output)
        expect(result.map((row) => row.uuid)).toEqual(existing.map((row) => row.uuid))
        expect(result.slice(1, 3)).toEqual([note, future])
        expect(result[3].parentUuid).toBe(future.uuid)
        expect(result[3].message.content[0].text).toContain('full answer')
      }
    },
  )

  it('continues the full native parent chain including turns made outside Bridge', async () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    const q1 = stepLine('USER_INPUT', { step_index: 0, content: 'Q1' })
    fs.writeFileSync(preview, q1)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    fs.writeFileSync(
      full,
      q1 +
        stepLine('USER_INPUT', { step_index: 1, content: 'Q2' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 2, content: 'A2' }),
    )
    const migrated = new AntigravityTranscript(full, output, 'native', () => {})
    await migrated.restore()
    fs.appendFileSync(full, stepLine('USER_INPUT', { step_index: 3, content: 'Q3' }))
    migrated.drain()
    const result = chat(output)
    expect(result.map((row) => row.message.content[0].text)).toEqual(['Q1', 'Q2', 'A2', 'Q3'])
    expect(result.map((row) => row.parentUuid)).toEqual([null, ...result.slice(0, -1).map((row) => row.uuid)])
  })

  it('preserves manual compact metadata across full-source migration', async () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    const line = stepLine('CHECKPOINT', { step_index: 0, content: '' })
    fs.writeFileSync(preview, line)
    fs.writeFileSync(full, line)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    const original = rows(output)
    expect(original).toHaveLength(1)
    original[0].compactMetadata = { trigger: 'manual', preTokens: 123 }
    fs.writeFileSync(output, original.map((row) => JSON.stringify(row) + '\n').join(''))
    const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
    cursor.output = fs.statSync(output).size
    fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
    await new AntigravityTranscript(full, output, 'native', () => {}).restore()
    expect(rows(output)[0].compactMetadata).toEqual(original[0].compactMetadata)
  })
})

it('keeps serving another chat while replaying and drops an unfinished replacement', async () => {
  const preview = path.join(root, 'transcript.jsonl')
  const full = path.join(root, 'transcript_full.jsonl')
  const output = path.join(root, 'old.jsonl')
  const other = path.join(root, 'other.jsonl')
  fs.writeFileSync(preview, stepLine('USER_INPUT', { content: 'first', step_index: 0 }))
  const old = new AntigravityTranscript(preview, output, 'first', () => {})
  old.title('retained')
  const before = fs.readFileSync(output)
  const snapshot = fs.readFileSync(output + '.cursor')
  const steps = fs.readFileSync(output + '.steps')
  const lines = Array.from({ length: 384 }, (_, step_index) =>
    stepLine('PLANNER_RESPONSE', { content: 'x'.repeat(16384), step_index }),
  ).join('')
  fs.writeFileSync(full, lines)
  const rename = fs.renameSync
  const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === output + '.ready') throw new Error('stop before publish')
    rename(from, to)
  })
  let ticks = 0
  let active = true
  const service = () => {
    if (!active) return
    if (!ticks) new AntigravityTranscript(preview, other, 'second', () => {}).drain()
    ticks++
    setImmediate(service)
  }
  setImmediate(service)
  try {
    await expect(new AntigravityTranscript(full, output, 'first', () => {}).restore()).rejects.toThrow(
      'stop before publish',
    )
  } finally {
    active = false
    fault.mockRestore()
  }
  expect(ticks).toBeGreaterThan(2)
  expect(chat(other)[0].message.content[0].text).toBe('first')
  expect(fs.readFileSync(output)).toEqual(before)
  expect(fs.readFileSync(output + '.cursor')).toEqual(snapshot)
  expect(fs.readFileSync(output + '.steps')).toEqual(steps)
  expect(fs.existsSync(output + '.ready')).toBe(false)
  expect(fs.readdirSync(root).some((name) => name.includes('.migrate-'))).toBe(false)
})
