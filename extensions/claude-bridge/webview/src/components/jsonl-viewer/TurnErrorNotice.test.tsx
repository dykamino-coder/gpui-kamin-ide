// @vitest-environment jsdom
// A turn the engine ended on an error is one notice in the chat, the same for
// every engine: Claude writes it as an assistant API-error message, ChatGPT and
// Antigravity as an error-level system row; a spent quota reads "Usage limit".
import { afterEach, describe, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlEntry } from './JsonlEntry'
import { foldTurnSteps } from './turn-steps'
import { projectLiveTurn } from './live-turn'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))

const at = '2026-12-10T12:00:00.000Z'
const claude = (text: string, error: string): JsonlEntryData => ({
  type: 'assistant', uuid: 'c', timestamp: at, isApiErrorMessage: true, error,
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] },
})
const system = (engine: string, content: string, error?: string): JsonlEntryData =>
  ({ type: 'system', uuid: engine, timestamp: at, engine, level: 'error', content, ...(error ? { error } : {}) }) as JsonlEntryData

const QUOTA: Array<[string, JsonlEntryData, string]> = [
  ['claude', claude("You've hit your weekly limit · resets 7am (UTC)", 'rate_limit'), "You've hit your weekly limit · resets 7am (UTC)"],
  ['codex', system('codex', 'You have hit your usage limit.', 'rate_limit'), 'You have hit your usage limit.'],
  ['antigravity', system('antigravity', 'Model quota exhausted (RESOURCE_EXHAUSTED)', 'rate_limit'), 'Model quota exhausted (RESOURCE_EXHAUSTED)'],
]

function shown(entry: JsonlEntryData): HTMLElement {
  act(() => render(<JsonlEntry entry={entry} />, root))
  return root
}

describe('the notice of a turn that ended on an error', () => {
  it.each(['claude', 'codex', 'antigravity'])('%s: a restart stays visible during and after work, with a continuation action', (engine) => {
    const notice = { ...system(engine, 'The server restarted, so this turn was interrupted.'), subtype: 'turn_interrupted', reason: 'server_restart' }
    const rows: JsonlEntryData[] = [
      { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'Run the build' } },
      { type: 'assistant', uuid: 'thought', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Checking' }] } },
      notice,
    ]
    expect(foldTurnSteps(rows, { working: false }).rows).toContain(notice)
    expect(projectLiveTurn(rows, true)).toContain(notice)
    const input = document.createElement('textarea')
    input.id = 'prompt-input'
    document.body.append(root, input)
    try {
      const button = shown(notice).querySelector<HTMLButtonElement>('.turn-error button')
      expect(button?.textContent).toBe('Continue conversation')
      act(() => button!.click())
      expect(document.activeElement).toBe(input)
      expect(input.value).toBe('')
    } finally {
      input.remove()
      root.remove()
    }
  })

  it.each(QUOTA)('%s: a spent quota is one "Usage limit" notice with the engine text', (_engine, entry, text) => {
    const notice = shown(entry).querySelector<HTMLElement>('.turn-error')
    expect(notice).not.toBeNull()
    expect(notice!.dataset.errorKind).toBe('rate_limit')
    expect(notice!.querySelector('.turn-error-title')?.textContent).toBe('Usage limit')
    expect(notice!.querySelector('.turn-error-text')?.textContent).toBe(text)
    expect(root.querySelectorAll('.turn-error')).toHaveLength(1)
    // Nothing else repeats it: no role caption, no badge.
    expect(root.textContent).not.toMatch(/System|Provider usage limit/)
  })

  it('shows another error the same way, without a title it does not have', () => {
    for (const entry of [system('codex', 'stream disconnected', 'unknown'), system('antigravity', 'old row without kind'), claude('API Error: 500', 'server_error')]) {
      const notice = shown(entry).querySelector<HTMLElement>('.turn-error')
      expect(notice).not.toBeNull()
      expect(notice!.querySelector('.turn-error-title')).toBeNull()
    }
  })
})
