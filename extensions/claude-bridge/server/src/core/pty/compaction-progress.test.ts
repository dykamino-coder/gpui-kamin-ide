import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { CompactionWindow } from '../proxy/compaction-window'

const shown: boolean[] = []
vi.mock('./session-io', () => ({
  sendToClient: (_ws: unknown, frame: { entry: { __streaming: boolean } }) => void shown.push(frame.entry.__streaming),
}))
const { beginCompaction, endCompaction, resendCompaction, showReportedCompaction } =
  await import('./compaction-progress')

let session: PtySession
let cli: CompactionWindow
beforeEach(() => {
  shown.length = 0
  session = { id: 's', engine: 'claude' } as PtySession
  cli = new CompactionWindow()
  showReportedCompaction(session, cli)
})

it('shows a compaction from its start, before the model wrote a word of the summary', () => {
  cli.report(null, true)
  expect(shown).toEqual([true])
  // A page that attaches meanwhile sees it too.
  resendCompaction(session)
  expect(shown).toEqual([true, true])
  cli.report(null, true)
  expect(shown).toHaveLength(2)
})

it.each([
  ['the summary is written', () => cli.answered(undefined)],
  ['the CLI reports the end', () => cli.report(null, false)],
  ['the turn ends or the CLI stops', () => cli.close()],
])('hides it once when %s', (_name, end) => {
  cli.report(null, true)
  end()
  cli.report(null, false)
  cli.close()
  expect(shown).toEqual([true, false])
  resendCompaction(session)
  expect(shown).toHaveLength(2)
})

it("does not show an agent's compaction as the chat's", () => {
  cli.report('agent-1', true)
  cli.report('agent-1', false)
  expect(shown).toEqual([])
  cli.report(null, true)
  cli.answered('agent-1')
  expect(shown).toEqual([true])
})

it('leaves the indicator of a /compact to the command that began it', () => {
  const command = {}
  beginCompaction(session, command)
  cli.report(null, true)
  cli.report(null, false)
  expect(shown).toEqual([true])
  endCompaction(session, command)
  expect(shown).toEqual([true, false])
})
