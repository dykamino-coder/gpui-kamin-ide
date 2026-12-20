// W12: only a few consoles keep a live xterm; the output of the others waits
// as text, bounded, and is drawn when their console is shown again.
import { afterEach, expect, it } from 'vitest'
import {
  COLD_OUTPUT_LIMIT,
  WARM_TERMINALS,
  dropColdOutput,
  holdColdOutput,
  restartColdOutput,
  takeColdOutput,
  warmTerminalTabs,
} from './terminal-cold'
import { terminalSnapshots } from './terminal-snapshots'

afterEach(() => {
  for (const id of ['a', 'b', 'c', 'd', 'e']) { dropColdOutput(id); terminalSnapshots.close(id) }
  warmTerminalTabs(null, [])
})

it('mounts the shown console and the few shown before it, nothing else', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  expect(warmTerminalTabs('a', ids)).toEqual(['a'])
  warmTerminalTabs('b', ids)
  warmTerminalTabs('c', ids)
  expect(warmTerminalTabs('d', ids)).toEqual(['d', 'c', 'b'])
  expect(WARM_TERMINALS).toBe(3)
  expect(warmTerminalTabs('b', ids), 'showing one again moves it to the front').toEqual(['b', 'd', 'c'])
  expect(warmTerminalTabs('b', ['b', 'c']), 'a closed tab leaves the list').toEqual(['b', 'c'])
  expect(warmTerminalTabs(null, ['b', 'c'])).toEqual(['b', 'c'])
})

it('keeps the output of a console that is not mounted, in order and with its marks', () => {
  holdColdOutput('a', 'one', 4)
  holdColdOutput('a', 'two')
  expect(takeColdOutput('a')).toEqual({ chunks: [{ data: 'one', mark: 4 }, { data: 'two' }], lost: false })
  expect(takeColdOutput('a'), 'taken once').toBeUndefined()
})

it('stops holding past its limit and says so; the stale snapshot goes too', () => {
  const writer = terminalSnapshots.attach('b', () => 'old screen')
  writer.markDirty()
  writer.detach()
  expect(terminalSnapshots.get('b')).toBe('old screen')
  holdColdOutput('b', 'x'.repeat(COLD_OUTPUT_LIMIT))
  holdColdOutput('b', 'y')
  holdColdOutput('b', 'more after the loss')
  expect(takeColdOutput('b')).toEqual({ chunks: [], lost: true })
  expect(terminalSnapshots.get('b')).toBeUndefined()
})

it('a restarted session starts its held output from a clean screen', () => {
  holdColdOutput('c', 'old process')
  restartColdOutput('c', '\r\nSession exited with code 1\r\n')
  expect(takeColdOutput('c'), 'the exit shows under the old screen until new output').toEqual({
    chunks: [{ data: 'old process' }, { data: '\r\nSession exited with code 1\r\n' }], lost: false, needsClear: true })
  const writer = terminalSnapshots.attach('c', () => 'old screen')
  writer.markDirty()
  writer.detach()
  restartColdOutput('c')
  holdColdOutput('c', 'new process')
  expect(takeColdOutput('c')).toEqual({ chunks: [{ data: 'new process' }], lost: false })
  expect(terminalSnapshots.get('c'), 'the old screen is not restored under the new process').toBeUndefined()
})

it('a closed tab leaves nothing held', () => {
  holdColdOutput('d', 'data')
  dropColdOutput('d')
  expect(takeColdOutput('d')).toBeUndefined()
})

it('bounds tiny fragments, preserves their order and retains the last cumulative mark', () => {
  const expected = 'abcd'.repeat(8192)
  for (let i = 0; i < expected.length; i++) holdColdOutput('a', expected[i]!, i + 1)
  for (let i = 1; i <= 512; i++) holdColdOutput('a', '', expected.length + i)
  const held = takeColdOutput('a')!
  expect(held.lost).toBe(false)
  expect(held.chunks).toHaveLength(256)
  expect(held.chunks.map(chunk => chunk.data).join('')).toBe(expected)
  expect(held.chunks[0]?.mark).toBe(128)
  expect(held.chunks.at(-1)?.mark).toBe(expected.length + 512)
})

it('keeps the last mark across unstamped output and resets the group on process replacement', () => {
  for (let i = 0; i < 127; i++) holdColdOutput('a', 'old', i)
  restartColdOutput('a')
  holdColdOutput('a', 'new', 200)
  for (let i = 0; i < 127; i++) holdColdOutput('a', '.')
  expect(takeColdOutput('a')).toEqual({ chunks: [{ data: 'new' + '.'.repeat(127), mark: 200 }], lost: false })
})
