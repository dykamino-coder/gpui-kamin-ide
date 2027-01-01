// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import { FolderNotice } from './FolderNotice'
import { tabs } from '../../signals/tabs'

const root = document.createElement('div')
afterEach(() => { act(() => render(null, root)) })
const chat = (folderLost?: { reason: 'gone' | 'away'; instead: string }) =>
  act(() => { tabs.value = [{ id: 't1', cwd: 'C:\\work\\shop', folderName: 'shop', status: 'connected', folderLost } as never] })

it('says that the folder of the chat is not there, and where the agent works, until it is back', () => {
  chat({ reason: 'gone', instead: 'C:\\Users\\me' })
  act(() => render(<FolderNotice tabId="t1" />, root))
  expect(root.textContent).toBe('The folder shop is gone. You can write here, but until it is back the agent works in your home folder.')
  expect([...root.querySelectorAll('[data-tooltip]')].map(e => e.getAttribute('data-tooltip'))).toEqual(['C:\\work\\shop', 'C:\\Users\\me'])
  chat({ reason: 'away', instead: 'C:\\Users\\me' })
  expect(root.textContent).toContain('The folder shop is not available now, its disk may be disconnected.')
  chat()
  expect(root.textContent).toBe('')
})
