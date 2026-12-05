// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { restoreOwnedDraft } from '../../lib/draft-owner'
import { sendMessageToTab } from '../../lib/send-message'
import { NavigationPanel } from './NavigationPanel'
import type { NavigationPanel as Panel } from '../../../shared/navigation'

vi.mock('../../lib/draft-owner', () => ({ restoreOwnedDraft: vi.fn() }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: vi.fn() }))

let root: HTMLDivElement
const draft = {
  text: 'exact original\n────\n[BUG]',
  attachments: [{ path: '/workspace/image.png', name: 'image.png', ext: 'png' }],
}
const offer: Panel = {
  title: 'Return',
  detail: 'Returned',
  restore: {
    requestId: 'operation',
    draft,
    acknowledge: '/rewind acknowledge operation',
  },
}
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  activeTabId.value = 'owner'
  window.kaminBridge = {} as Window['kaminBridge']
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.resetAllMocks()
})
const mount = (panel: Panel) => act(() => render(<NavigationPanel panel={panel} />, root))

it('replay and observer mounts only display the offer; explicit restoration acknowledges after durable success', async () => {
  mount(offer)
  expect(restoreOwnedDraft).not.toHaveBeenCalled()
  expect(sendMessageToTab).not.toHaveBeenCalled()
  vi.mocked(restoreOwnedDraft).mockResolvedValue(true)
  await act(async () => root.querySelector('button')!.click())
  expect(restoreOwnedDraft).toHaveBeenCalledExactlyOnceWith('owner', draft, 'operation')
  expect(sendMessageToTab).toHaveBeenCalledExactlyOnceWith(window.kaminBridge, 'owner', '/rewind acknowledge operation')
})

it.each([false, 'failure'])('does not acknowledge a changed or unsaved draft (%s)', async (result) => {
  mount(offer)
  if (result === false) vi.mocked(restoreOwnedDraft).mockResolvedValue(false)
  else vi.mocked(restoreOwnedDraft).mockRejectedValue(new Error('disk full'))
  await act(async () => root.querySelector('button')!.click())
  expect(sendMessageToTab).not.toHaveBeenCalled()
  expect(root.querySelector('button')!.disabled).toBe(false)
  expect(root.querySelector('[role=status]')).not.toBeNull()
})

it('navigates choices with arrows and cancels the durable picker with Escape without restoring input', () => {
  mount({
    title: 'Choose',
    detail: 'Boundary',
    choices: [
      { label: 'first', command: '/rewind pick first' },
      { label: 'middle', command: '/rewind pick middle' },
    ],
    cancel: '/rewind cancel picker',
  })
  const buttons = root.querySelectorAll('button')
  buttons[0]!.focus()
  act(() => { buttons[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  expect(document.activeElement).toBe(buttons[1])
  act(() => buttons[1]!.click())
  expect(sendMessageToTab).toHaveBeenLastCalledWith(window.kaminBridge, 'owner', '/rewind pick middle')
  act(() => { buttons[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(sendMessageToTab).toHaveBeenLastCalledWith(window.kaminBridge, 'owner', '/rewind cancel picker')
  expect(restoreOwnedDraft).not.toHaveBeenCalled()
})
