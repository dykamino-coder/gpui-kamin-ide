import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetCodexThread } from './codex-forget'

const THREAD = '01a240a2-7212-7011-aaf9-3d01e759420d'
let home = ''

function rollout(root = 'sessions'): string {
  const file = path.join(home, root, '2026', '12', '04', `rollout-2026-12-04T10-38-37-${THREAD}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{}\n')
  return file
}

beforeEach(() => {
  home = testDirectorySync(path.join(os.tmpdir(), 'codex-forget-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

describe('forgetCodexThread', () => {
  it("deletes a stored thread through codex's own thread/delete", async () => {
    const file = rollout()
    const request = vi.fn(async () => {
      fs.rmSync(file)
      return {}
    })
    await forgetCodexThread(home, THREAD, request)
    expect(request).toHaveBeenCalledExactlyOnceWith('thread/delete', { threadId: THREAD })
  })

  it('does not start codex for a conversation it never stored', async () => {
    const request = vi.fn(async () => ({}))
    await forgetCodexThread(home, THREAD, request)
    await forgetCodexThread(home, '../../etc', request)
    expect(request).not.toHaveBeenCalled()
  })

  it('fails the deletion while codex still keeps the thread, archived or not', async () => {
    rollout('archived_sessions')
    const request = vi.fn(async () => {
      throw new Error('thread has an attached writer')
    })
    await expect(forgetCodexThread(home, THREAD, request)).rejects.toThrow(
      'Codex could not delete this conversation from its home; try again.',
    )
    // An answer without the deletion is not a deletion either.
    await expect(forgetCodexThread(home, THREAD, async () => ({}))).rejects.toThrow('try again')
  })
})
