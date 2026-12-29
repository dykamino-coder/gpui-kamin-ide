// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { HookEditor } from './HookEditor'

const root = document.createElement('div')
const hooksSave = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => ({ hooksSave }) }))

afterEach(() => {
  act(() => render(null, root))
  vi.clearAllMocks()
})

function open(event: string) {
  const initial = { event, handler: { type: 'command', command: 'echo ok' } }
  act(() => render(<HookEditor initial={initial} onSave={vi.fn()} onCancel={vi.fn()} />, root))
}

it.each([
  ['PostToolUse', 'Native', 'Bridge', 'Native'],
  ['PermissionRequest', 'Native', 'Bridge', 'Bridge'],
  ['TaskCreated', 'Native', 'Bridge', 'Bridge'],
  ['TaskCompleted', 'Native', 'Bridge', 'Bridge'],
  ['TeammateIdle', 'Native', 'Bridge', 'Bridge'],
  ['FileChanged', 'Native', 'Unavailable', 'Unavailable'],
  ['Elicitation', 'Native', 'Bridge', 'Bridge'],
  ['ElicitationResult', 'Native', 'Bridge', 'Bridge'],
  ['MessageDisplay', 'Native', 'Bridge', 'Bridge'],
  ['UserPromptExpansion', 'Native', 'Bridge', 'Bridge'],
  ['PostToolBatch', 'Native', 'Unavailable', 'Unavailable'],
  ['BridgeReconnect', 'Bridge', 'Bridge', 'Bridge'],
  ['MicAudioDetected', 'Unavailable', 'Unavailable', 'Unavailable'],
  ['AutoUpdateAvailable', 'Unavailable', 'Unavailable', 'Unavailable'],
])('shows execution support for %s', (event, claude, codex, agy) => {
  open(event)
  expect(root.textContent).toContain('Claude · ' + claude)
  expect(root.textContent).toContain('ChatGPT · ' + codex)
  expect(root.textContent).toContain('Antigravity · ' + agy)
})

it('shows the limit of every engine that runs the event in part or not at all', () => {
  open('Elicitation')
  const limit = (engine: string) => root.querySelector(`[data-hook-limit="${engine}"]`)?.textContent ?? ''
  expect(root.textContent).toContain('ChatGPT · Bridge (limited)')
  expect(root.textContent).toContain('Antigravity · Bridge (limited)')
  expect(limit('Antigravity')).toContain('the chat that asks is known')
  expect(limit('Claude')).toContain('the client relays its question')
  act(() => render(null, root))
  open('FileChanged')
  expect(root.textContent).not.toContain('(limited)')
  expect(limit('ChatGPT').length).toBeGreaterThan(20)
  expect(limit('Claude')).toBe('')
})

it('sends the original selection and does not tokenize literal arguments again', async () => {
  const args = [' a b ', '', 'line one\\nline two']
  const original = { event: 'Stop', matcher: 'old', handler: { type: 'command', command: 'node', args } }
  const index = { matcherIdx: 1, handlerIdx: 2 }
  act(() => render(<HookEditor initial={{ ...original, index }} onSave={vi.fn()} onCancel={vi.fn()} />, root))
  const save = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')
  await act(async () => { save!.click() })
  expect(hooksSave).toHaveBeenCalledWith(expect.objectContaining({ original, index, handler: expect.objectContaining({ args }) }))
})

it('preserves an unrecognized event in the selector and save request', async () => {
  open('LegacyEvent')
  expect(root.querySelector('button')?.textContent).toContain('LegacyEvent')
  expect(root.textContent).toContain('Unknown event')
  const save = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')
  await act(async () => { save!.click() })
  expect(hooksSave).toHaveBeenCalledWith(expect.objectContaining({ event: 'LegacyEvent' }))
})

it('saves an edited hook with the fields the form does not show, and names no default it did not have', async () => {
  const saved = async (handler: Record<string, unknown>) => {
    act(() => render(null, root))
    act(() => render(<HookEditor initial={{ event: 'Stop', handler, index: { matcherIdx: 0, handlerIdx: 0 } }} onSave={vi.fn()} onCancel={vi.fn()} />, root))
    const save = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')
    await act(async () => { save!.click() })
    return (hooksSave.mock.calls.at(-1) as unknown as [{ handler: unknown }])[0].handler
  }
  const http = { type: 'http', url: 'https://example.test/hook', headers: { 'X-Team': '$TEAM' }, allowedEnvVars: ['TEAM'], timeout: 5 }
  expect(await saved(http)).toEqual(http)
  const command = { type: 'command', command: 'echo ok', statusMessage: 'Checking', once: true }
  expect(await saved(command)).toEqual(command)
  const prompt = { type: 'prompt', prompt: 'Is it safe?', model: 'claude-haiku-5-5' }
  expect(await saved(prompt)).toEqual(prompt)
})
it('keeps fields labelled and updates the tab and exec switches without saving', () => {
  act(() => render(<HookEditor onSave={vi.fn()} onCancel={vi.fn()} />, root))
  const exec = root.querySelector<HTMLButtonElement>('[role="switch"]')!
  act(() => exec.click())
  expect(exec.getAttribute('aria-checked')).toBe('true')
  const prompt = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(el => el.textContent === 'prompt')!
  act(() => prompt.click())
  expect(prompt.getAttribute('aria-selected')).toBe('true')
  for (const field of root.querySelectorAll<HTMLInputElement>('textarea, input:not([type=hidden])')) {
    expect(field.labels?.length).toBeGreaterThan(0)
  }
  expect(hooksSave).not.toHaveBeenCalled()
})
