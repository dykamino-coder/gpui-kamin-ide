// @vitest-environment jsdom
// The first frame of a page comes before the host has said whether its tools are loading.
import { afterEach, expect, it } from 'vitest'
import { act } from 'preact/test-utils'
import { field, mount, openTab } from './input-bar.test-support'
import { mcpLoading } from '../../signals/connection'

const before = mcpLoading.peek()
afterEach(() => { mcpLoading.value = before })

it('a ready chat offers to type, and to queue only once the host says its tools are loading', async () => {
  openTab('first-frame')
  await mount()
  expect(field().placeholder).toMatch(/^Type your message/)
  await act(() => { mcpLoading.value = true })
  expect(field().placeholder).toContain('queue')
  await act(() => { mcpLoading.value = false })
  expect(field().placeholder).toMatch(/^Type your message/)
})
