// @vitest-environment jsdom
// Exercise the guide with the names a chat can display.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { CLIENT_TOOLS } from '@kamin/bridge-contracts/client-tools'
import { UserTools } from './UserTools'

it('lists the whole contract and filters by qualified name, effect and engine', () => {
  const root = document.createElement('div')
  act(() => render(<UserTools />, root))
  const names = () => [...root.querySelectorAll('code')].map(node => node.textContent)
  expect(names().sort()).toEqual(Object.keys(CLIENT_TOOLS).sort())
  expect(root.textContent).not.toContain('All listed engines')
  expect(root.textContent).toContain('Requires PowerShell')
  const input = root.querySelector('input')!
  function find(value: string) {
    input.value = value
    act(() => { input.dispatchEvent(new Event('input')) })
  }
  find('mcp__user-tools__preview_mount')
  expect(names()).toEqual(['preview_mount'])
  find('READ')
  expect(names()).toEqual(['Read'])
  find('writes files')
  expect(names()).toContain('NotebookEdit')
  find('ToolSearch')
  expect(root.textContent).toContain('outside Bridge')
  const [group, select] = root.querySelectorAll('select')
  select.selectedIndex = 1
  act(() => { select.dispatchEvent(new Event('change')) })
  expect(names()).toEqual([])
  expect(root.textContent).toContain('No tools match')
  find('')
  expect(names()).toContain('Read')
  expect(names()).not.toContain('ToolSearch')
  group.value = 'files'
  act(() => { group.dispatchEvent(new Event('change')) })
  expect(names()).toContain('Read')
  expect(names()).not.toContain('Bash')
  act(() => render(null, root))
})

it('labels absent executors and excludes them from the engine offer', async () => {
  const root = document.createElement('div')
  const host = window.kaminBridge
  Object.assign(window, { kaminBridge: { getHostTools: async () => ['Read', 'Bash'] } })
  try {
    await act(async () => render(<UserTools />, root))
    await act(async () => { await Promise.resolve() })
    const row = (name: string) => [...root.querySelectorAll('code')].find(e => e.textContent === name)?.closest('li')
    expect(row('PowerShell')?.textContent).toContain('Unavailable on this host')
    expect(row('Bash')?.textContent).not.toContain('Unavailable')
    const select = root.querySelectorAll('select')[1]
    select.selectedIndex = 1
    act(() => { select.dispatchEvent(new Event('change')) })
    expect(row('PowerShell')).toBeUndefined()
    expect(row('Read')).toBeTruthy()
  } finally {
    act(() => render(null, root))
    window.kaminBridge = host
  }
})
