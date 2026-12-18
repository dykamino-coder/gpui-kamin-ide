// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { prepareJsonlRow } from './JsonlEntry'
import { liveTurn } from './live-turn'
import { selectDrawableWindow } from './render-window'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

it('one skipped row never mounts a height-changing slot beside the live turn', () => {
  const prompt: JsonlEntryData = { type: 'user', uuid: 'p', message: { role: 'user', content: 'Work' } }
  const empty: JsonlEntryData = { type: 'assistant', uuid: 'empty', __streaming: true,
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }
  let status: Element | null = null
  for (const skipped of [[], [empty], []]) {
    const rows = [prompt, ...skipped, liveTurn([], 'live-turn:p')]
    const win = selectDrawableWindow(rows, 2, entry => {
      const draw = prepareJsonlRow({ entry })
      return draw ? { entry, draw } : null
    })
    expect(win.nullRows).toBe(skipped.length)
    expect(win.drawn).toHaveLength(2)
    expect(win.drawn.map(row => row.value.entry.uuid)).toEqual(['p', 'live-turn:p'])
    act(() => render(<>{win.drawn.map(({ value }) => <div key={value.entry.uuid} data-row-key={value.entry.uuid}>{value.draw()}</div>)}</>, root))
    const current = root.querySelector('[role="status"]')!
    if (status) expect(current).toBe(status)
    status = current
    expect(current.parentElement!.style.height).toBe('56px')
    expect(root.children).toHaveLength(2)
    expect(root.querySelector('[data-row-key="empty"]')).toBeNull()
  }
})
