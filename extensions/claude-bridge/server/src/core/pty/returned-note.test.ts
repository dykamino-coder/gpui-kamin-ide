// A prompt with Bridge's hidden note that /rewind puts back into Claude's composer
// (INC-2026-0330): the real module joined to the server, with the CLI's own events.
import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { withContextBlock, withLeadingContextBlock } from '../engine/context-block'
import { fixture } from './cli-mod-module.test-support'
import { forgetLiveModelSwitch, noteLiveModelSwitch, peekModelSwitchNote } from './model-switch-note'

const NOTE = '[Bridge system note: Model switched from Opus to Haiku.]'
const block = (note: string) => `<bridge-context>\n${note}\n</bridge-context>`
const WORDS = 'look at\n/work/a.txt'

let session: PtySession
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture(true)
  session = (f.control as unknown as { session: PtySession }).session
  forgetLiveModelSwitch(session)
})
const settle = async () => {
  for (let i = 0; i < 4; i++) await f.tick()
}
const shows = async (text: string, kind = 'engine') => {
  await f.run('prompt.change', { text, cursor: text.length, origin: { kind } })
  await settle()
  return (await f.composer()).text
}
const waiting = () => peekModelSwitchNote(session, '')?.text

it('leaves only the words of the person after /rewind, and the next message carries the note', async () => {
  expect(await shows(withContextBlock(WORDS, block(NOTE)))).toBe(WORDS)
  expect(waiting()).toBe(block(NOTE))
})

it('carries the note once when the same message is rewound twice', async () => {
  for (let i = 0; i < 2; i++) expect(await shows(withContextBlock(WORDS, block(NOTE)))).toBe(WORDS)
  expect(waiting()?.split(NOTE)).toHaveLength(2)
})

it('keeps a newer note that waits already', async () => {
  noteLiveModelSwitch(session, 'a newer note')
  await shows(withContextBlock(WORDS, block(NOTE)))
  expect(waiting()).toContain('a newer note')
  expect(waiting()).toContain(NOTE)
})

it('hides the note of a prompt recalled from the history, which the model has read', async () => {
  expect(await shows(withContextBlock(WORDS, block(NOTE)), 'history')).toBe(WORDS)
  expect(waiting()).toBeUndefined()
})

it('takes out a note before the words too', async () => {
  expect(await shows(withLeadingContextBlock(WORDS, block('a command')))).toBe(WORDS)
})

it.each([
  ['the marks of a note without its signature', `${WORDS}\n\n${block(NOTE)}`],
  ['a note somebody changed', withContextBlock(WORDS, block(NOTE)).replace('Haiku', 'Other')],
])('leaves %s to the person', async (_name, text) => {
  expect(await shows(text)).toBe(text)
  expect(waiting()).toBeUndefined()
})

it('leaves what the person typed after the prompt came back', async () => {
  const text = withContextBlock(WORDS, block(NOTE))
  await f.run('prompt.change', { text, cursor: text.length, origin: { kind: 'engine' } })
  expect(await shows(`mine ${text}`, 'plugin')).toBe(`mine ${WORDS}`)
})

it('does not touch the note of a message on its way into the composer', async () => {
  const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
  f.transport.terminalDelivery = { needs: () => true, send }
  const text = withContextBlock(WORDS, block(NOTE))
  f.control!.submit(text, 'one')
  await vi.waitFor(async () => {
    await settle()
    expect(send).toHaveBeenCalledOnce()
  })
  expect(await shows(text)).toBe(text)
  expect(waiting()).toBeUndefined()
})

it.each([
  ['from the menu of /rewind', true, true],
  ['pasted by the person', false, false],
])('carries the note again for a folded prompt %s, and leaves it there', async (_name, menu, again) => {
  const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
  f.transport.terminalDelivery = { needs: () => true, send }
  const text = withContextBlock(WORDS, block(NOTE))
  f.control!.submit(text, 'one')
  await vi.waitFor(async () => {
    await settle()
    expect(send).toHaveBeenCalledOnce()
  })
  const lines = text.split('\n').length - 1
  await shows(`[Pasted text #1 +${lines} lines]`)
  await f.run('prompt.submit', { text, origin: { kind: 'composer' } }, () => ({}))
  await f.turn('a', text)
  await f.run('turn.complete', { turnId: 'a', isAborted: false })
  await settle()
  if (menu) f.dialog(true)
  await settle()
  const shown = `[Pasted text #2 +${lines} lines]`
  await f.run('prompt.change', { text: shown, cursor: 0, origin: { kind: 'engine' } })
  f.dialog(false)
  await settle()
  expect((await f.composer()).text).toBe(shown)
  expect(waiting()).toBe(again ? block(NOTE) : undefined)
})
