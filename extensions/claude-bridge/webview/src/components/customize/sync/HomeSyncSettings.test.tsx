// @vitest-environment jsdom
// Customize → Synced data: the upload of ~/.kbridge can be turned off as a
// whole or per category, and the panel shows where the files go.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const bridge = vi.hoisted(() => ({ getHomeSync: vi.fn(), setHomeSync: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { HomeSyncSettings, type HomeSyncView } from './HomeSyncSettings'

const categories = [{ id: 'agents', label: 'Agents' }, { id: 'skills', label: 'Skills' }]
let view: HomeSyncView
let root: HTMLDivElement
const onChanged = vi.fn()

beforeEach(() => {
  view = { enabled: true, off: [], categories, server: 'bridge.example:8443' }
  bridge.getHomeSync.mockReset().mockImplementation(async () => view)
  bridge.setHomeSync.mockReset().mockImplementation(async (patch: Partial<HomeSyncView>) => {
    view = { ...view, ...patch }
    return view
  })
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  render(null, root)
  root.remove()
})

const switches = () => [...root.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

it('names the server and turns a single category off', async () => {
  await act(() => render(<HomeSyncSettings onKnown={() => {}} onChanged={onChanged} />, root))
  await flush()
  expect(root.textContent).toContain('to bridge.example:8443')
  expect(switches().map(item => item.textContent)).toEqual([expect.stringMatching(/^Send .*Keys and sign-ins of Bridge stay on this computer/), 'Agents', 'Skills'])
  await act(() => switches()[2]!.click())
  await flush()
  expect(bridge.setHomeSync).toHaveBeenLastCalledWith({ off: ['skills'] })
  expect(switches()[2]!.getAttribute('aria-checked')).toBe('false')
  expect(onChanged).toHaveBeenCalled()
})

it('turned off hides the categories and shows a failed removal', async () => {
  await act(() => render(<HomeSyncSettings onKnown={() => {}} onChanged={onChanged} />, root))
  await flush()
  bridge.setHomeSync.mockImplementationOnce(async () => ({ ...view, enabled: false, error: 'the server did not remove its copy: 500' }))
  await act(() => switches()[0]!.click())
  await flush()
  expect(bridge.setHomeSync).toHaveBeenLastCalledWith({ enabled: false })
  expect(switches()).toHaveLength(1)
  expect(root.textContent).toContain('the server did not remove its copy: 500')
})

it('renders nothing where the host has no such setting', async () => {
  bridge.getHomeSync.mockRejectedValue(new Error('No handler'))
  await act(() => render(<HomeSyncSettings onKnown={() => {}} onChanged={onChanged} />, root))
  await flush()
  expect(root.innerHTML).toBe('')
})
