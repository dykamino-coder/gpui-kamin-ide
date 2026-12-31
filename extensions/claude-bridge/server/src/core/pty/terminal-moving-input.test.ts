import { afterEach, expect, it, vi } from 'vitest'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import { TerminalInputScreen } from './terminal-input-screen'

vi.mock('./antigravity-catalog', () => ({
  lastAntigravityModels: () => [{ id: 'model-low', name: 'model (Low)' }],
}))
const screens: TerminalInputScreen[] = []
afterEach(() => screens.splice(0).forEach((screen) => screen.dispose()))
const frame = '\x1b[H\x1b[2Jhistory\r\n────────\r\n> \r\n────────\r\nesc to cancel model · low'
const paint = async (screen: TerminalInputScreen, data: string) => {
  screen.output(data)
  await new Promise<void>((resolve) => screen.flush(resolve))
}
async function fixture() {
  const screen = new TerminalInputScreen(antigravityInputGrammar)
  screens.push(screen)
  screen.resize(120, 24)
  await paint(screen, frame)
  expect(screen.current).toMatchObject({ kind: 'busy', complete: true })
  return screen
}

it('retains the busy editor through repeated insertions and deletions in one packet', async () => {
  const screen = await fixture()
  await paint(screen, '\x1b[2;1H\x1b[2Ltool one\r\ntool two\x1b[2;1H\x1b[M\x1b[6;1H\x1b[2Kesc to cancel model · low')
  expect(screen.current).toMatchObject({ kind: 'busy', complete: true, panel: 0, returned: 0 })
  expect(screen.lines.slice(2, 6)).toEqual(['────────', '>', '────────', 'esc to cancel model · low'])
})

// agy rewrites only changed rows: two tool rows above the editor make its old
// bottom rule the new top rule, which it skips with a bare line feed.
it('keeps the busy editor moved by a redraw that skips an unchanged rule', async () => {
  const screen = await fixture()
  await paint(
    screen,
    '\x1b[2;1Htool\x1b[K\r\nWorking\x1b[K\r\n\n> \x1b[K\r\n────────\x1b[K\r\nesc to cancel model · low\x1b[K',
  )
  expect(screen.lines.slice(1, 7)).toEqual([
    'tool',
    'Working',
    '────────',
    '>',
    '────────',
    'esc to cancel model · low',
  ])
  expect(screen.current).toMatchObject({ kind: 'busy', complete: true })
})

it('does not keep rows of a frame already published as incomplete', async () => {
  const screen = await fixture()
  await paint(screen, '\x1b[3;1H\x1b[2Kes')
  expect(screen.current.complete).toBe(false)
  await paint(
    screen,
    '\x1b[2;1Htool\x1b[K\r\nWorking\x1b[K\r\n\n> \x1b[K\r\n────────\x1b[K\r\nesc to cancel model · low\x1b[K',
  )
  expect(screen.current.complete).toBe(false)
})

it.each(['', '\x1b[7;1H\x1b[2Kesc to cancel model · low'])(
  'does not revive a partial editor moved in the same packet (%s)',
  async (footer) => {
    const screen = await fixture()
    await paint(screen, '\x1b[3;1H\x1b[2Kes\x1b[2;1H\x1b[2Ltool\r\noutput' + footer)
    expect(screen.current.complete).toBe(false)
    await paint(screen, '\x1b[5;1H\x1b[2K> \x1b[7;1H\x1b[2Kesc to cancel model · low')
    expect(screen.current.complete).toBe(false)
    await paint(screen, frame)
    expect(screen.current).toMatchObject({ kind: 'busy', complete: true })
  },
)

it('does not retain a clipped editor or one split by the scrolling region', async () => {
  const screen = await fixture()
  await paint(screen, '\x1b[2;1H\x1b[22L')
  expect(screen.current.complete).toBe(false)
  await paint(screen, frame + '\x1b[3;24r\x1b[3;1H\x1b[L')
  expect(screen.current.complete).toBe(false)
})

it.each(['Keyboard: esc Exit', 'Keyboard: ↑↓ Navigate enter Select esc Cancel'])(
  'recognises controls over a retained status and returns after a split repaint (%s)',
  async (control) => {
    const screen = await fixture()
    await paint(screen, '\x1b[5;1H\x1b[L' + control)
    expect(screen.current).toMatchObject({ kind: 'panel', complete: true })
    await paint(screen, '\x1b[5;1H\x1b[J')
    expect(screen.current.kind).toBe('panel')
    await paint(screen, '? for shortcuts model · low')
    expect(screen.current).toMatchObject({ kind: 'composer', complete: true, returned: 1 })
  },
)

it('does not close a panel or grant a returned composer from retained rows', async () => {
  const screen = await fixture()
  await paint(screen, '\x1b[H\x1b[2J> choose\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel')
  expect(screen.current.kind).toBe('panel')
  await paint(screen, '\x1b[1;1H\x1b[2Loutput\r\nmore output')
  expect(screen.current).toMatchObject({ kind: 'panel', complete: false, returned: 0 })
})

it('does not grant a complete frame during synchronized movement', async () => {
  const screen = await fixture()
  await paint(screen, '\x1b[?2026h\x1b[2;1H\x1b[2Ltool\r\noutput')
  expect(screen.current.complete).toBe(false)
  await paint(screen, '\x1b[?2026l\x1b[7;1H\x1b[2Kesc to cancel model · low')
  expect(screen.current.complete).toBe(false)
})
