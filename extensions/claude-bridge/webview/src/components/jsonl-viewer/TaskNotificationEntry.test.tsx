// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { TaskNotificationEntry } from './TaskNotificationEntry'

const root = document.createElement('div')
afterEach(() => act(() => render(null, root)))
const envelope = (status: string) =>
  `<task-notification><task-id>9c1d</task-id><status>${status}</status><summary>MCP task 9c1d (user-tools/PowerShell) ${status}.</summary><result>Task cancelled: Task was cancelled by the server</result></task-notification>`
const show = (text: string) => act(() => render(<TaskNotificationEntry text={text} />, root))

// Owner report (1.0.182): a cancelled MCP task showed its raw XML in a human-side bubble.
it.each([
  ['cancelled', 'task-notification-status cancelled'],
  ['paused', 'task-notification-status'],
])('renders a %s envelope as the folded notice, never raw XML', (status, cls) => {
  show(envelope(status))
  expect(root.querySelector('.task-notification-summary')?.textContent).toBe('PowerShell')
  const badge = root.querySelector('.task-notification-status')
  expect(badge?.textContent).toBe(status)
  expect(badge?.className).toBe(cls)
  expect(root.textContent).not.toContain('<task-notification>')
})

it('offers details for a malformed envelope', () => {
  show('<task-notification><task-id>9c1d</task-id><status></status></task-notification>')
  expect(root.querySelector('.task-notification-status')).toBeNull()
  expect(root.textContent).toContain('Task update')
  expect(root.textContent).not.toContain('<task-id>')
})
