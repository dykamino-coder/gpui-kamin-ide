// @vitest-environment jsdom
// The switch is one for the application: the host keeps it, not the page of a project.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'

const setLayout = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ setLayout }) }))

import { activeTabId } from '../../signals/tabs'
import { attachActiveFile, hostEditorSelection, hydrateAttachActiveFile } from '../../signals/file-viewer'
import { AttachActiveFileSwitch } from './AttachActiveFileSwitch'

it('starts as the host kept it, and a choice made since is not taken back', () => {
  const root = document.createElement('div')
  hydrateAttachActiveFile(undefined)
  expect(attachActiveFile.value).toBe(false)
  hydrateAttachActiveFile(true)
  expect(attachActiveFile.value).toBe(true)
  activeTabId.value = 'a'
  hostEditorSelection.value = { tabId: 'a', selection: { path: 'C:\\p\\a.ts', startLine: 1, endLine: 1, text: '' } }
  act(() => render(<AttachActiveFileSwitch />, root))
  const button = root.querySelector('button')!
  expect(button.getAttribute('role')).toBe('switch')
  expect(button.getAttribute('aria-checked')).toBe('true')
  act(() => button.click())
  expect(setLayout).toHaveBeenCalledExactlyOnceWith({ attachActiveFile: false })
  hydrateAttachActiveFile(true)
  expect(attachActiveFile.value).toBe(false)
  act(() => render(null, root))
})
