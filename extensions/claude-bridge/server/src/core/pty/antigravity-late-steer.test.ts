import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_STEER_KEY, LateSteer } from './antigravity-late-steer'
import type { InputSurface } from './terminal-input-screen'

function fixture(kind: InputSurface['kind'] = 'composer') {
  const listeners = new Set<() => void>()
  const surface = (draft: string, shown = kind): InputSurface => ({
    kind: shown,
    revision: 0,
    panel: 0,
    returned: 0,
    draft,
    complete: true,
  })
  const screen = {
    current: surface('also check the tests'),
    pasteRow: undefined as string | undefined,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const write = vi.fn()
  const steer = new LateSteer(screen, write)
  const show = (draft: string, shown?: InputSurface['kind']) => {
    screen.current = surface(draft, shown)
    for (const listener of listeners) listener()
  }
  steer.turn(true)
  return { screen, write, steer, show }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it.each(['before', 'after'])('sends the text a steer left behind when the turn ended %s the key', (when) => {
  const f = fixture()
  if (when === 'before') f.steer.turn(false)
  f.steer.input(AGY_STEER_KEY)
  if (when === 'after') f.steer.turn(false)
  vi.advanceTimersByTime(1000)
  expect(f.write.mock.calls).toEqual([['\r']])
})

it('reads the editor row while the paste hides the footer', () => {
  const f = fixture()
  f.screen.current = { ...f.screen.current, kind: 'unknown', complete: false, draft: undefined }
  f.screen.pasteRow = 'also check the tests'
  f.steer.input(AGY_STEER_KEY)
  f.steer.turn(false)
  vi.advanceTimersByTime(1000)
  expect(f.write.mock.calls).toEqual([['\r']])
})

it('presses nothing after a steer the turn took, whose composer empties late', () => {
  const f = fixture()
  f.steer.input(AGY_STEER_KEY)
  f.steer.turn(false)
  vi.advanceTimersByTime(100)
  f.show('')
  vi.advanceTimersByTime(1000)
  expect(f.write).not.toHaveBeenCalled()
})

it.each([
  ['the turn still runs', () => {}],
  ['the person typed since', (f: ReturnType<typeof fixture>) => (f.steer.input('x'), f.steer.turn(false))],
  [
    'the composer shows another text',
    (f: ReturnType<typeof fixture>) => (f.show('also check the tests now'), f.steer.turn(false)),
  ],
  ['a panel took the keys', (f: ReturnType<typeof fixture>) => (f.steer.turn(false), f.show('', 'panel'))],
  ['another turn started', (f: ReturnType<typeof fixture>) => (f.steer.turn(true), f.steer.turn(false))],
])('presses nothing when %s', (_, change) => {
  const f = fixture()
  f.steer.input(AGY_STEER_KEY)
  change(f)
  vi.advanceTimersByTime(1000)
  expect(f.write).not.toHaveBeenCalled()
})

it('keeps the text through answers of the terminal, which are no keys', () => {
  const f = fixture()
  f.steer.input(AGY_STEER_KEY)
  f.steer.input('\x1b]7501;?\x1b\\')
  f.steer.turn(false)
  vi.advanceTimersByTime(1000)
  expect(f.write.mock.calls).toEqual([['\r']])
})

it('takes back a text left by a turn the person stopped, and nothing else', () => {
  const f = fixture()
  f.steer.input(AGY_STEER_KEY)
  vi.advanceTimersByTime(1000)
  expect(f.steer.takeBack()).toBe(true)
  expect(f.write.mock.calls).toEqual([['\x15']])
  f.show('another text')
  expect(f.steer.takeBack()).toBe(false)
})

it.each([
  ['also check the tests', 'also check  the tests'],
  ['one\ntwo', '[Pasted text #3 +2 lines]'],
])('knows the pasted text %j when the screen shows an older one at the key', (body, row) => {
  const f = fixture()
  f.steer.input(`\x1b[200~${body}\x1b[201~`)
  f.show('the message before')
  f.steer.input(AGY_STEER_KEY)
  f.steer.turn(false)
  f.show(row)
  vi.advanceTimersByTime(1000)
  expect(f.write.mock.calls).toEqual([['\r']])
})

it('does not say whether the text is left while the screen shows no composer', () => {
  const f = fixture()
  expect(f.steer.takeBack()).toBe(false)
  f.steer.input(AGY_STEER_KEY)
  f.screen.current = { ...f.screen.current, kind: 'unknown', complete: false }
  expect(f.steer.takeBack()).toBeUndefined()
  expect(f.write).not.toHaveBeenCalled()
  f.show('')
  expect(f.steer.takeBack()).toBe(false)
})
