import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { transcriptHasTurns } from './codex-transcript-state'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-empty-chat-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

function transcript(name: string, lines: string[]): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return file
}

describe('codex chat without a turn', () => {
  it('is empty with no transcript or only notices', () => {
    expect(transcriptHasTurns(path.join(dir, 'missing.jsonl'))).toBe(false)
    expect(transcriptHasTurns(transcript('notice.jsonl', ['{"type":"system","engine":"codex","content":"x"}']))).toBe(
      false,
    )
  })

  it('had a turn once a user or assistant entry is there', () => {
    expect(transcriptHasTurns(transcript('user.jsonl', ['{"type":"system"}', '{"type":"user"}']))).toBe(true)
    expect(transcriptHasTurns(transcript('assistant.jsonl', ['{"type":"assistant"}']))).toBe(true)
  })

  it('stops at a recent turn without reading the full file or its earlier pages', () => {
    const file = transcript('large.jsonl', ['{"type":"system"}\n'.repeat(160000), '{"type":"assistant"}'])
    const whole = vi.spyOn(fs, 'readFileSync')
    const reads = vi.spyOn(fs, 'readSync')
    try {
      expect(transcriptHasTurns(file)).toBe(true)
      expect(whole).not.toHaveBeenCalled()
      expect(reads).toHaveBeenCalledTimes(1)
    } finally {
      reads.mockRestore()
      whole.mockRestore()
    }
  })

  it('never calls an unreadable transcript empty', () => {
    expect(transcriptHasTurns(transcript('torn.jsonl', ['{"type":"sys']))).toBe(true)
  })
})
