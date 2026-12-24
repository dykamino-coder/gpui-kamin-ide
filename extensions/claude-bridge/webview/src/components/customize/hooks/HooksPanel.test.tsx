// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { HooksPanel } from './HooksPanel'
import { matchDescription, sampleTool } from './hook-display'

const root = document.createElement('div')
const api = vi.hoisted(() => ({
  hooksList: async () => ({ hooks: {} }),
  hooksGetLibrary: async () => ({ templates: [] }),
  hooksGetLog: vi.fn(async () => ({ entries: [] })),
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
afterEach(() => {
  act(() => render(null, root))
  vi.clearAllMocks()
})

it('indicates the active view and distinguishes failures from an empty log', async () => {
  await act(async () => { render(<HooksPanel />, root) })
  const views = root.querySelector('[aria-label="Hook views"]')!
  const buttons = [...views.querySelectorAll('button')]
  const select = async (label: string) => {
    await act(async () => { buttons.find(b => b.textContent === label)!.click() })
    expect(views.querySelectorAll('[aria-pressed=true]')).toHaveLength(1)
    expect(views.querySelector('[aria-pressed=true]')!.textContent).toBe(label)
  }
  expect(views.querySelector('[aria-pressed=true]')!.textContent).toBe('Active')
  expect(api.hooksGetLog).not.toHaveBeenCalled()
  await select('Library')
  await vi.waitFor(() => expect(root.textContent).toContain('No templates available.'))
  api.hooksGetLog.mockRejectedValueOnce(new Error('Unavailable'))
  await select('Log')
  await vi.waitFor(() => expect(root.textContent).toContain('Could not load the hook log.'))
  await select('Active')
  await select('Log')
  await vi.waitFor(() => expect(root.textContent).toContain('No hook executions yet.'))
  await select('Active')
})

it('keeps unfamiliar expressions literal and uses a real tool name for a sample', () => {
  expect(matchDescription('PreToolUse', '.*')).toBe('All tools')
  expect(matchDescription('PostToolUse', '^Edit.*')).toContain('^Edit.*')
  expect(matchDescription('SessionStart', '.*')).not.toContain('tools')
  expect(sampleTool('.*')).toBe('Read')
  expect(sampleTool('Write|Read')).toBe('Write')
})
