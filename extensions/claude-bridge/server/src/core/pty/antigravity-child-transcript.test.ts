import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { AntigravityChildTranscript } from './antigravity-child-transcript'
import { registeredTimerCounts } from '../utils/registered-timers'
import { observeAntigravityChild, observeAntigravitySubagents } from '../hooks/antigravity-subagent-hooks'
import type { AntigravityTranscript } from './antigravity-transcript'
import type { PtySession } from '../types/pty'
import { subagentTranscriptPath } from './subagent-transcript-path'

vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn() }))

it.each(['normal', 'EIO', 'incomplete'])(
  'finishes the verified child without another hook after Stop (%s)',
  async (mode) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-reader-')))
    let stopped = false
    try {
      const parent = randomUUID(),
        child = randomUUID()
      const file = (id: string) => path.join(dir, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
      const log = file(child)
      fs.mkdirSync(path.dirname(log), { recursive: true })
      const owner = { input: file(parent), output: path.join(dir, parent + '.jsonl') }
      const projection = new AntigravityChildTranscript(owner, parent, child, 'reviewer', () => stopped)
      const session = {
        id: parent,
        engine: 'antigravity',
        get teardown() {
          return stopped
        },
      } as unknown as PtySession
      const receipt = {
        conversationId: parent,
        toolCall: { id: 'call', name: 'invoke_subagent', args: { TypeName: 'reviewer' } },
        result: 'Created the following subagent:\n' + JSON.stringify({ conversationId: child }),
      }
      const childStopped = vi.fn()
      const transcript = { ...owner, childStopped } as unknown as AntigravityTranscript
      const hook = (event: string) =>
        observeAntigravityChild(
          session,
          { conversationId: child, fullyIdle: true },
          { nativeId: parent, transcript },
          event,
        )
      if (mode === 'EIO') {
        observeAntigravitySubagents(session, 'PreToolUse', receipt, {})
        observeAntigravitySubagents(session, 'PostToolUse', receipt, {})
      }
      const first = (sender: string) =>
        JSON.stringify({
          status: 'DONE',
          step_index: 0,
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content:
            '<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=' +
            sender +
            ' priority=HIGH content=Review sender=' +
            parent +
            ' priority=HIGH',
        }) + '\n'
      fs.writeFileSync(log, first(randomUUID()))
      projection.update()
      await setImmediate()
      expect(await subagentTranscriptPath(owner.output, child)).toBeNull()
      fs.writeFileSync(log, first(parent))
      const add = (index: number, content: string) =>
        fs.appendFileSync(
          log,
          JSON.stringify({ step_index: index, type: 'PLANNER_RESPONSE', status: 'DONE', content }) + '\n',
        )
      add(1, 'First')
      if (mode === 'EIO') hook('PreInvocation')
      else {
        projection.update()
        projection.update()
      }
      await setImmediate()
      const published = await subagentTranscriptPath(owner.output, child)
      expect(published).toBeTruthy()
      expect(fs.readFileSync(published!, 'utf8')).toContain('First')
      if (mode === 'EIO') {
        const read = fs.readSync
        let failed = false
        vi.spyOn(fs, 'readSync').mockImplementation(
          new Proxy(read, {
            apply(target, self, args) {
              if (!failed && Number(args[4]) > 0) {
                failed = true
                throw Object.assign(new Error('EIO'), { code: 'EIO' })
              }
              return Reflect.apply(target, self, args)
            },
          }),
        )
      }
      if (mode === 'incomplete') fs.appendFileSync(log, '{"step_index":2,"type":"PLANNER_RESPONSE",')
      else add(2, 'CHILDREADY')
      if (mode === 'EIO') hook('Stop')
      else projection.update(true)
      await setImmediate()
      if (mode !== 'normal') {
        expect(fs.readFileSync(published!, 'utf8')).not.toContain('CHILDREADY')
        if (mode === 'incomplete') fs.appendFileSync(log, '"status":"DONE","content":"CHILDREADY"}\n')
        await vi.waitFor(() => expect(fs.readFileSync(published!, 'utf8')).toContain('CHILDREADY'))
      }
      if (mode === 'EIO') expect(childStopped).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => {
        expect(registeredTimerCounts().byKind['core.pty.antigravity-child-transcript']).toBeUndefined()
      })
      const text = fs.readFileSync(published!, 'utf8')
      expect(text.match(/First/g)).toHaveLength(1)
      expect(text.match(/CHILDREADY/g)).toHaveLength(1)
      expect(fs.existsSync(owner.output)).toBe(false)
    } finally {
      stopped = true
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)
