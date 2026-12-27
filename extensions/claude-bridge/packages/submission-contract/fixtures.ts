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

// Rows of Claude Code 2.1.354: a line that is a picture's path becomes a tag in front of the words.
const upload = '/work/.bridge-uploads/bridge-upload-' + 'ab'.repeat(32) + '/payload/'
const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
const pictureCases: ReceiptCase[] = [
  ['words and a picture', `look\n${upload}p.png`, '[Image #7] look', 1],
  ['words and two pictures', `look\n${upload}p.png\n${upload}q.JPG`, '[Image #1] [Image #2] look', 2],
  ['words on two lines and a name with spaces', `look\nat it\n${upload}my photo 1.png`, '[Image #1] look\nat it', 1],
  ['a file and a picture', `look\n${upload}n.txt\n${upload}p.png`, `[Image #1] look\n${upload}n.txt`, 1],
  ['a picture the CLI could not read', `look\n${upload}p.png\n${upload}q.png`, `[Image #1] look\n${upload}q.png`, 1],
].map(([name, sent, stored, count]) => ({
  name: `${name}`,
  items: [item('one', `${sent}`)],
  batches: [
    {
      entries: [
        row('other', 1, '', { message: { content: [{ type: 'text', text: '[Image #1] look there' }, picture] } }),
        row('more', 2, '', {
          message: { content: [{ type: 'text', text: '[Image #1] [Image #2] [Image #3] look' }, picture, picture, picture] },
        }),
        row('elsewhere', 2.5, '', { message: { content: 'look\n/elsewhere/p.png' } }),
        row('named', 2.7, '', { message: { content: [{ type: 'text', text: `${stored}` }, picture] } }),
        row('files', 2.8, '', {
          isMeta: true,
          parentUuid: 'named',
          message: { content: Array.from({ length: Number(count) }, () => ({ type: 'text', text: '[Image: source: /elsewhere/p.png]' })) },
        }),
        row('elsewhere two', 2.6, '', { message: { content: '[Image #1] look\n/elsewhere/q.png' } }),
      ],
      confirmed: [],
    },
    {
      entries: [
        row('stored', 3, '', {
          message: { content: [{ type: 'text', text: `${stored}` }, ...Array.from({ length: Number(count) }, () => picture)] },
        }),
      ],
      confirmed: ['one'],
    },
  ],
}))

// Rows of Claude Code 2.1.354: a command from a file is recorded by its name, whatever letters it has.
const commandCases: ReceiptCase[] = ['my.check', 'проверка', 'one[two]', 'a+b'].map((name) => ({
  name: `command from the file ${name}`,
  items: [item('one', `/${name} src`)],
  batches: [
    { entries: [row('other', 1, `<command-message>${name}2</command-message>\n<command-name>/${name}2</command-name>`)], confirmed: [] },
    {
      entries: [row('stored', 2, `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>src</command-args>`)],
      confirmed: ['one'],
    },
  ],
}))

// The same raw records exercise each application's real receipt path.
export const receiptCases: ReceiptCase[] = [
  ...commandCases,
  {
    name: 'one picture twice is not the two that were sent',
    items: [item('one', `look\n${upload}p.png\n${upload}q.png`)],
    batches: [
      {
        entries: [
          row('twice', 1, '', { message: { content: `look\n${upload}p.png\n${upload}p.png` } }),
          row('swapped', 2, '', { message: { content: `look\n${upload}q.png\n${upload}p.png` } }),
          row('twice, one read', 3, '', { message: { content: `[Image #1] look\n${upload}p.png\n${upload}p.png` } }),
          row('twice, both read', 4, '', { message: { content: '[Image #2] [Image #3] look' } }),
          row('its files', 5, '', {
            isMeta: true,
            parentUuid: 'twice, both read',
            message: { content: [1, 2].map(() => ({ type: 'text', text: `[Image: source: ${upload}p.png]` })) },
          }),
        ],
        confirmed: [],
      },
      {
        entries: [
          row('stored', 6, '', { message: { content: '[Image #4] [Image #5] look' } }),
          row('its own files', 7, '', {
            isMeta: true,
            parentUuid: 'stored',
            message: { content: ['p', 'q'].map((name) => ({ type: 'text', text: `[Image: source: ${upload}${name}.png]` })) },
          }),
        ],
        confirmed: ['one'],
      },
    ],
  },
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
  ...pictureCases,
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
