import type { LocalQueueItem, QueueEntry } from './index.js'

export const receiptTime = Date.parse('2026-12-15T10:00:00Z')
const item = (id: string, content = 'same'): LocalQueueItem => ({
  id,
  content,
  engine: 'codex',
  enqueuedAt: receiptTime,
  notBefore: receiptTime,
  afterOrd: 0,
})
const row = (uuid: string, _ord: number, content = 'same', extra: Partial<QueueEntry> = {}): QueueEntry => ({
  type: 'user',
  uuid,
  _ord,
  timestamp: new Date(receiptTime).toISOString(),
  message: { content },
  engine: 'codex',
  ...extra,
})
interface ReceiptCase {
  name: string
  items: LocalQueueItem[]
  batches: { entries: QueueEntry[]; confirmed: string[]; reconnect?: boolean }[]
}

// The same raw records exercise each application's real receipt path.
export const receiptCases: ReceiptCase[] = [
  {
    name: 'assistant before the user record',
    items: [item('one')],
    batches: [
      { entries: [row('reply', 1, 'same', { type: 'assistant' })], confirmed: [] },
      { entries: [row('reply', 1, 'same', { type: 'assistant' }), row('a', 2)], confirmed: ['one'] },
    ],
  },
  {
    name: 'two identical sends need two distinct records',
    items: [item('one'), item('two')],
    batches: [
      { entries: [row('a', 1)], confirmed: ['one'] },
      { entries: [row('a', 1), row('b', 2)], confirmed: ['one', 'two'] },
    ],
  },
  {
    name: 'old history after an engine change',
    items: [item('one')],
    batches: [
      {
        entries: [row('old', 1, 'same', { engine: 'claude', timestamp: new Date(receiptTime - 60000).toISOString() })],
        confirmed: [],
      },
      { entries: [row('other-engine', 2, 'same', { engine: 'claude' }), row('new', 3)], confirmed: ['one'] },
    ],
  },
  {
    name: 'reconnect retains the first record claim',
    items: [item('one'), item('two')],
    batches: [
      { entries: [row('a', 1)], confirmed: ['one'] },
      { entries: [row('a', 1)], confirmed: ['one'], reconnect: true },
      { entries: [row('a', 1), row('b', 2)], confirmed: ['one', 'two'] },
    ],
  },
  {
    name: 'repeated packet cannot reassign a UUID with a new ordinal',
    items: [item('one'), item('two')],
    batches: [
      { entries: [row('a', 1), row('a', 2)], confirmed: ['one'] },
      { entries: [row('a', 3)], confirmed: ['one'] },
      { entries: [row('a', 3), row('b', 4)], confirmed: ['one', 'two'] },
    ],
  },
  {
    name: 'explicit send identity takes precedence over changed text',
    items: [item('one'), item('two')],
    batches: [
      { entries: [row('b', 1, 'CLI transformed text', { submissionId: 'two' })], confirmed: ['two'] },
      {
        entries: [row('b', 1, 'CLI transformed text', { submissionId: 'two' }), row('a', 2)],
        confirmed: ['one', 'two'],
      },
    ],
  },
  {
    name: 'common pasted-input and whitespace normalization',
    items: [item('one', 'hello world')],
    batches: [
      {
        entries: [row('a', 1, '<pasted_content id="p">\nhello\n world\n</pasted_content id="p">')],
        confirmed: ['one'],
      },
    ],
  },
  {
    // Claude Code 2.1.354: a picture pasted while it works.
    name: 'words with a picture given to a running turn',
    items: [item('one', '[Image #1] what is in it')],
    batches: [
      {
        entries: [
          row('said', 1, '', {
            type: 'attachment',
            message: undefined,
            attachment: {
              type: 'queued_command',
              prompt: [
                { type: 'text', text: '[Image #1] what is in it' },
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
              ],
            },
          }),
        ],
        confirmed: ['one'],
      },
    ],
  },
  ...(['agentId', 'subagentId', 'isMeta', 'isSidechain'] as const).map((flag) => ({
    name: `${flag} does not acknowledge a main send`,
    items: [item('one')],
    batches: [
      { entries: [row('child', 1, 'same', { [flag]: flag.endsWith('Id') ? 'child' : true })], confirmed: [] },
      { entries: [row('main', 2)], confirmed: ['one'] },
    ],
  })),
]
export {
  wireCases,
  degradedWireCases,
  otherFamilyFrames,
  invalidWireCases,
  refusedWireCases,
  degradedReceiptCases,
  unusableReceiptCases,
} from './wire-fixtures.js'
export { blockedPrompt, stoppedPrompt, unquotedEnding, type EndingRow } from './prompt-ending-fixtures.js'
export { legacyReceiptKeys, legacyStates, legacyRequestKeys, legacyActionKeys } from './legacy-1.0.179.js'
