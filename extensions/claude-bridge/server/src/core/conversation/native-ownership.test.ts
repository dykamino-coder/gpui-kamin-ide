import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { EngineDriver } from '../pty/engine-driver'
import type { PtySession } from '../types/pty'
import { forgetSwitchTurn, observeSwitchTurn, settleSwitchTurn } from '../pty/switch-turn'
import { foreignTo } from './continuation'
import { readLogEntries, UnifiedLog } from './unified-log'
import fixture from './fixtures/compaction-ownership.json'

const dirs: string[] = []
afterEach(() => {
  UnifiedLog.resetForTests()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function returnedDelta(engine: AgentEngineId, compactions: number, missed: boolean) {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'native-ownership-'))
  dirs.push(dir)
  const session = {
    id: `bridge-${engine}`,
    engine,
    cliConversationId: 'bridge-conversation',
    settingsDir: dir,
  } as PtySession
  // Public conversation identity differs from the opened native identity.
  const driver = { id: engine, openedNativeId: () => 'native-session' } as unknown as EngineDriver
  const log = path.join(dir, 'unified.jsonl')
  const own = [
    {
      type: 'assistant',
      uuid: 'own-answer',
      sessionId: 'native-session',
      engine,
      message: { id: 'own-message', role: 'assistant', content: 'An ordinary native answer.' },
    },
    { type: 'progress', uuid: 'own-service', sessionId: 'native-session', engine },
    ...fixture.native.slice(0, compactions * 2).map((entry) => ({ ...entry, engine })),
  ] as JsonlEntry[]
  for (const entry of fixture.streams.slice(0, compactions))
    observeSwitchTurn({ type: 'streaming:entry', sessionId: session.id, entry })
  const recovered = (await settleSwitchTurn(session, driver, null, undefined, false)).entries
  forgetSwitchTurn(session.id)
  expect(recovered).toHaveLength(compactions)
  const foreign = missed ? (fixture.foreign as JsonlEntry[]) : []
  UnifiedLog.of(log).append([...own, ...recovered, ...foreign])
  UnifiedLog.resetForTests()
  const items = readLogEntries(log)
  // Retrying/reloading and native ID succession cannot change ownership.
  const target = { engine, nativeId: 'successor-native', previousNativeIds: ['native-session'] }
  const delta = foreignTo(target, items)
  expect(foreignTo(target, items)).toEqual(delta)
  expect(items).toHaveLength(own.length + recovered.length + foreign.length)
  return delta.map(({ entry }) => entry.uuid)
}

describe('native origin survives recovery, compaction and repeated returns', () => {
  for (const engine of ['claude', 'codex', 'antigravity'] as const)
    for (const compactions of [0, 1, 2])
      for (const missed of [false, true])
        it(`${engine}: ${compactions} native compactions, foreign turns=${missed}`, async () => {
          expect(await returnedDelta(engine, compactions, missed)).toEqual(
            missed ? fixture.foreign.map((entry) => entry.uuid) : [],
          )
        })

  it('replays the sanitized real two-compaction window without returning its streamed summaries', async () => {
    expect(await returnedDelta('claude', 2, true)).toEqual(['foreign-question', 'foreign-answer'])
  })
})
