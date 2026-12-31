// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ reachable: false, asked: 0 }))
vi.mock('./SettingsPanels', () => {
  page.asked++
  if (!page.reachable) throw new Error('Failed to fetch dynamically imported module')
  return { Navigation: () => <p>Settings</p>, Content: () => null }
})
import { workspaceLink } from '../../signals/lost-link'
import { useSettingsPanels } from './DeferredPanels'

const root = document.createElement('div')
const Settings = () => <>{useSettingsPanels(true, true, () => {}).navigation}</>
afterEach(() => act(() => render(null, root)))

it('settings opened without a connection load when it is back', async () => {
  act(() => workspaceLink('silent'))
  await act(async () => render(<Settings />, root))
  await vi.waitFor(() => expect(root.textContent).toContain('Panel unavailable'))
  const { asked } = page
  page.reachable = true
  await act(async () => workspaceLink('open'))
  await vi.waitFor(() => expect(root.textContent).toBe('Settings'))
  expect(page.asked).toBe(asked + 1)
})
