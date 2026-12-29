// Whatever name ends a sleeping chat's list, it ends under all of them: a list
// that outlives the wake calls an accepted message lost, and it goes out twice.
import type { WebSocket } from 'ws'
import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import { endSleepWindow, keepSleepWindow, publishOpeningWindow } from './sleep-window'

let nextToken = 0
type Names = [conversation: string, cli: string, resumed: string]

const chat = (tokenId: string, [id, cliConversationId, resumeConversationId]: Names) =>
  ({
    tokenId,
    conversation: { id },
    cliConversationId,
    launchConfig: { resumeConversationId },
  }) as unknown as PtySession

/** The generation an opening by these names is told. */
function opened(tokenId: string, names: string[], asleep = true): string {
  let frame = ''
  const ws = { readyState: 1, bufferedAmount: 0, send: (text: string) => void (frame = text) } as unknown as WebSocket
  publishOpeningWindow(ws, { tokenId, sessionId: 'session', names, asleep })
  return (JSON.parse(frame) as { receiptWindow: string }).receiptWindow
}

it('a name that repeats keeps the list under the others too, and any of them ends it', () => {
  const token = `t${nextToken++}`
  keepSleepWindow(chat(token, ['X', 'Y', 'X']))
  const generation = opened(token, ['X'])
  expect(opened(token, ['Y'])).toBe(generation)
  endSleepWindow(chat(token, ['Y', 'Y', 'Y']))
  expect(opened(token, ['X'])).not.toBe(generation)
})

it('a name first heard at an opening ends the list as well', () => {
  const token = `t${nextToken++}`
  keepSleepWindow(chat(token, ['X', 'X', 'X']))
  const generation = opened(token, ['Z', 'X'])
  endSleepWindow(chat(token, ['Z', 'Z', 'Z']))
  expect(opened(token, ['X'])).not.toBe(generation)
})

it('an opening that starts the engine ends every list its names hold', () => {
  const token = `t${nextToken++}`
  keepSleepWindow(chat(token, ['X', 'X', 'X']))
  keepSleepWindow(chat(token, ['Y', 'Y', 'Y']))
  const second = opened(token, ['Y'])
  opened(token, ['X', 'Y'], false)
  expect(opened(token, ['Y'])).not.toBe(second)
})
