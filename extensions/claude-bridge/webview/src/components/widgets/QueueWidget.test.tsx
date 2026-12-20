// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { localQueue } from '../../signals/queue'
import { submissions, type Submission } from '../../signals/submissions'
import { QueueWidget } from './QueueWidget'

// Live 10.12: /rewind in Antigravity opens the CLI's own picker in the hidden
// terminal. The chat showed only "Cleared once the CLI picks up the message"
// for two minutes; the host's words and the way to the picker never showed.

let root: HTMLDivElement
const bridge = { openPermissionConsole: vi.fn(), submissionAction: vi.fn(), interruptSession: vi.fn(), dismissQueued: vi.fn(async () => {}) }
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  activeTabId.value = 'tab'
  window.kaminBridge = bridge as unknown as Window['kaminBridge']
  localQueue.value = new Map([['tab', [{ id: 'rw', content: '/rewind', enqueuedAt: 0, afterOrd: 0, hostOwned: true }]]])
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  localQueue.value = new Map()
  submissions.value = new Map()
  vi.resetAllMocks()
})

const receipt = (extra: Partial<Submission>) =>
  ({ id: 'rw', text: '/rewind', state: 'fallback', ...extra }) as Submission

it('a held command shows what the host says and reaches the panel the CLI opened', () => {
  submissions.value = new Map([['tab', [receipt({ warning: 'Rewind: choose a point', dialogEpoch: 'd:1' })]]])
  act(() => render(<QueueWidget />, root))
  expect(root.textContent).toContain('Rewind: choose a point')
  const buttons = [...root.querySelectorAll('button')]
  buttons.find((button) => button.textContent === 'Open terminal')!.click()
  expect(bridge.openPermissionConsole).toHaveBeenCalledWith('tab')
  buttons.find((button) => button.textContent?.startsWith('Close panel'))!.click()
  expect(bridge.submissionAction).toHaveBeenCalledWith('tab', 'rw', 'close-dialog', 'd:1')
})

it('without a panel the held command shows its words and no terminal actions', () => {
  submissions.value = new Map([['tab', [receipt({ warning: 'Waiting for the CLI' })]]])
  act(() => render(<QueueWidget />, root))
  expect(root.textContent).toContain('Waiting for the CLI')
  expect(root.textContent).not.toContain('Open terminal')
})

// Live 20.12 (1.0.188 round): an image sent with no text while a turn ran
// showed its local upload path in the queue row. The row reads like the title
// and the notification do: an attachment by its name, never by its path.
it('a queued attachment shows its name and never its path', () => {
  const upload = 'C:\\Users\\someone\\AppData\\Local\\Temp\\bridge-upload-ab12cd\\payload\\'
  const folder = '/tmp/chat-folders/0f8fad5b-d9cb-469f-a165-70867728950e/Отчёты за год/'
  const queue = (content: string) => {
    localQueue.value = new Map([['tab', [{ id: 'q', content, enqueuedAt: 0, afterOrd: 0 }]]])
    act(() => render(<QueueWidget />, root))
  }
  queue(`${upload}снимок экрана.png`)
  expect(root.textContent).toContain('снимок экрана.png')
  expect(root.textContent).not.toContain('bridge-upload')
  expect(root.querySelector('.fa-paperclip')).not.toBeNull()

  queue(`look at these\n${upload}report.docx\n${folder}`)
  expect(root.textContent).toContain('look at these')
  expect(root.textContent).toContain('report.docx')
  expect(root.textContent).toContain('Отчёты за год')
  expect(root.textContent).not.toContain('chat-folders')
  expect(root.textContent).not.toContain('payload')

  queue('a note that mentions C:\\work\\notes.png in words')
  expect(root.textContent).toContain('C:\\work\\notes.png')
  expect(root.querySelector('.fa-paperclip')).toBeNull()
})
