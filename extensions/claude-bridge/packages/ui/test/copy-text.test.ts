// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { copyText } from '../copy-text'

function browser(writeText: ((text: string) => Promise<void>) | null, command: boolean): string[] {
  const taken: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText ? { writeText } : undefined })
  document.execCommand = vi.fn(() => {
    if (command) taken.push((document.activeElement as HTMLTextAreaElement).value)
    return command
  })
  return taken
}
afterEach(() => {
  document.body.replaceChildren()
})

it('copies on a page over plain http, where the clipboard API does not exist', async () => {
  const taken = browser(null, true)
  await copyText(document, 'the token')
  expect(taken).toEqual(['the token'])
  expect(document.querySelector('textarea')).toBeNull()
})

it('rejects when neither way took the text', async () => {
  browser(null, false)
  await expect(copyText(document, 'x')).rejects.toThrow('did not let the page copy')
  browser(() => Promise.reject(new Error('Document is not focused')), false)
  await expect(copyText(document, 'x')).rejects.toThrow('Document is not focused')
})

it('selects the text inside an open dialog, because the page behind it is inert', async () => {
  browser(null, true)
  const dialog = document.body.appendChild(document.createElement('dialog'))
  const button = dialog.appendChild(document.createElement('button'))
  button.focus()
  const added = vi.spyOn(dialog, 'appendChild')
  await copyText(document, 'x')
  expect(added).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(button)
})
