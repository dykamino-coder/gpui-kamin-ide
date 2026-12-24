import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionConfig } from '../types/pty'

const at = vi.hoisted(() => ({ root: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => at.root }))
vi.mock('../conversation/native-paths', () => ({ transcriptPathOf: (dir: string, id: string) => `${dir}/${id}.jsonl` }))

import { claudeModeForResume } from './claude-mode-resume'
import { retainModeSelection } from './permission-selections'

beforeEach(() => void (at.root = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-resume-'))))
afterEach(() => fs.rmSync(at.root, { recursive: true, force: true }))

const resume = (rows: object[], config: SessionConfig = {}) => {
  fs.writeFileSync(path.join(at.root, 'chat.jsonl'), rows.map((row) => JSON.stringify(row) + '\n').join(''))
  return claudeModeForResume('owner', { resumeConversationId: 'chat', ...config }, 'chat', at.root, (id) => id)
}
const prompt = (permissionMode: string) => ({ type: 'user', permissionMode })

// Live: a chat left in Manual without a saved pick came back in Bypass and ran
// a command without asking, while it still showed Manual.
it('starts a chat without a saved pick in the mode it last ran in', () => {
  expect(resume([prompt('bypassPermissions'), prompt('default'), { type: 'assistant' }])).toBe('default')
  expect(resume([prompt('default'), { type: 'permission-mode', permissionMode: 'plan' }])).toBe('plan')
})

it('leaves the default launch to Bypass, an unknown mode and a chat without a record', () => {
  expect(resume([prompt('default'), prompt('bypassPermissions')])).toBeUndefined()
  expect(resume([prompt('auto')])).toBeUndefined()
  expect(resume([{ type: 'assistant' }])).toBeUndefined()
})

it("does not take a subagent's mode or argue with the owner's launch flags", () => {
  expect(resume([prompt('acceptEdits'), { ...prompt('default'), isSidechain: true }])).toBe('acceptEdits')
  expect(resume([prompt('default')], { extraArgs: ['--permission-mode', 'plan'] })).toBeUndefined()
})

it('prefers the saved pick', () => {
  retainModeSelection('owner', 'chat', 'acceptEdits', [])
  expect(resume([prompt('default')])).toBe('acceptEdits')
})
