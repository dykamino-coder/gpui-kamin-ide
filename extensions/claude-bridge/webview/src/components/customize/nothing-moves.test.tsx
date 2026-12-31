// @vitest-environment jsdom
// What arrives later has its place from the start: nothing on these pages is pushed away.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  prompt: (_text: string): void => {},
  sync: (_view: unknown): void => {},
}))
vi.mock('../../hooks/useBridge', () => {
  const bridge = {
    getBasePrompt: () => new Promise<string>((resolve) => { host.prompt = resolve }),
    getHomeSync: () => new Promise((resolve) => { host.sync = resolve }),
    getConfig: () => new Promise(() => {}),
  }
  return { useBridge: () => bridge }
})

import { BasePromptEditor } from './settings/BasePromptEditor'
import { SyncedDataPanel } from './sync/SyncedDataPanel'

const root = document.createElement('div')
afterEach(async () => { await act(() => render(null, root)) })

it('the base prompt has its field while it is read, and takes no words before', async () => {
  await act(() => render(<BasePromptEditor />, root))
  const field = root.querySelector('textarea')!
  expect([field.disabled, field.value, root.querySelector('button')!.disabled]).toEqual([true, '', true])
  await act(async () => { host.prompt('Be brief.') })
  expect(root.querySelector('textarea')).toBe(field)
  expect([field.disabled, field.value, root.querySelector('button')!.disabled]).toEqual([false, 'Be brief.', false])
})

it('the synced files come with the switches above them, not before', async () => {
  await act(() => render(<SyncedDataPanel />, root))
  expect(root.textContent).not.toContain('Sync base')
  await act(async () => { host.sync({ enabled: true, off: [], categories: [] }) })
  expect(root.textContent).toContain('Send skills')
  expect(root.textContent, 'its value is still to come').toContain('Sync base')
})
