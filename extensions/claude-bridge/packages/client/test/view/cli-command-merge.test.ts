// A CLI local command (/model, /context, …) is one block: its echo and its
// output. Live 1.0.164: a message sent right after Bridge switched the model was
// merged into the "/model" bubble, which draws only the command tags, so the
// message vanished from the chat. The echo itself rendered as a USER message.
import { describe, expect, it } from 'vitest'
import { isCommandAnswer, foldTurnSteps, mergeConsecutiveCliEntries, type ChatRow } from '../../chat-view.js'

const at = (s: number) => new Date(Date.UTC(2026, 11, 9, 1, 35, s)).toISOString()
const user = (uuid: string, content: string, s: number, extra: Record<string, unknown> = {}): ChatRow =>
  ({ type: 'user', uuid, timestamp: at(s), message: { role: 'user', content }, ...extra }) as unknown as ChatRow

const command = user('c1', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-sonnet-5-5</command-args>', 25, { promptId: 'p-model' })
const stdout = user('c2', '<local-command-stdout>Set model to Sonnet 5.5</local-command-stdout>', 25, { promptId: 'p-model' })

const textOf = (e: ChatRow): string => {
  const c = (e as { content?: unknown; message?: { content?: unknown } }).message?.content ?? (e as { content?: unknown }).content
  return typeof c === 'string' ? c : ''
}

describe('CLI command rows in the chat', () => {
  it('leaves no step for six Bridge reloads, including at a page break', () => {
    const automatic = Array.from({ length: 6 }, (_, index) => [
      user('echo' + index, '<command-name>/reload-skills</command-name>', index, { bridgeMaintenance: true }),
      user('result' + index, '<local-command-stdout>Reloaded skills: 8 skills available</local-command-stdout>', index, { bridgeMaintenance: true }),
    ]).flat()
    const typed = user('mine', '/reload-skills', 7, { submissionId: 'send' })
    const answer = user('after', 'My next message', 8)
    expect(mergeConsecutiveCliEntries([...automatic, typed, answer])).toEqual([typed, answer])
    expect(mergeConsecutiveCliEntries(automatic.slice(1, -1))).toEqual([])
    expect(mergeConsecutiveCliEntries([{ ...typed, bridgeMaintenance: true }])).toEqual([{ ...typed, bridgeMaintenance: true }])
  })

  it('retains an unattributed local reload once and keeps raw user text and warnings', () => {
    const local = (uuid: string, content: string) =>
      ({ uuid, content, timestamp: at(5), type: 'system', subtype: 'local_command' }) as ChatRow
    const echo = local('echo', '/reload-skills')
    const done = local('output', 'Reloaded skills: 8 skills available')
    const quoted = user('words', 'Reloaded skills: 8 skills available', 5)
    const typed = user('typed', '/reload-skills', 5)
    const warning = { ...done, level: 'warning', bridgeMaintenance: true }
    const rows = mergeConsecutiveCliEntries([echo, done, quoted, typed, warning])
    expect(rows).toEqual([{ ...echo, content: done.content }, quoted, typed, warning])
    expect(mergeConsecutiveCliEntries([echo, { ...done, timestamp: at(12) }])).toHaveLength(2)
    expect(mergeConsecutiveCliEntries([echo, warning])).toHaveLength(2)
  })

  it('keeps both a manual reload and an unexpected result from a maintenance command', () => {
    const echo = user('echo', '<command-name>/reload-skills</command-name>', 5)
    const done = user('output', '<local-command-stdout>Reloaded skills: 8 skills available</local-command-stdout>', 5)
    const failed = user('error', '<local-command-stderr>Reload failed</local-command-stderr>', 5)
    expect(mergeConsecutiveCliEntries([echo, done])).toHaveLength(1)
    expect(mergeConsecutiveCliEntries([{ ...echo, bridgeMaintenance: true }, failed])).toEqual([failed])
    expect(isCommandAnswer(mergeConsecutiveCliEntries([echo, failed])[0]!)).toBe(true)
  })

  it('keeps a message that follows a command within two seconds as its own bubble', () => {
    const message = user('m1', 'LIVE-164 item1c: reply with one word: beta', 26, { promptId: 'p-user' })
    const out = mergeConsecutiveCliEntries([command, stdout, message])
    const own = out.find((e) => (e as { uuid?: string }).uuid === 'm1')
    expect(own?.type).toBe('user')
    expect(textOf(own!)).toContain('reply with one word: beta')
    expect(out.filter((e) => textOf(e).includes('beta'))).toHaveLength(1)
  })

  it('keeps a message apart even without prompt ids (older CLI rows)', () => {
    const plain = (e: ChatRow) => ({ ...e, promptId: undefined }) as ChatRow
    const message = user('m1', 'next message', 26)
    const out = mergeConsecutiveCliEntries([plain(command), plain(stdout), message])
    expect(out.map((e) => (e as { uuid?: string }).uuid)).toContain('m1')
  })

  it('shows a local command with its output as one system line, not a user message', () => {
    const out = mergeConsecutiveCliEntries([command, stdout])
    expect(out).toHaveLength(1)
    expect(out[0]!.type).toBe('system')
    expect(textOf(out[0]!)).toContain('/model')
    expect(textOf(out[0]!)).toContain('Set model to Sonnet 5.5')
  })

  const expansion = (uuid: string, text: string, promptId: string): ChatRow =>
    ({ type: 'user', uuid, timestamp: at(25), isMeta: true, promptId, message: { role: 'user', content: [{ type: 'text', text }] } }) as unknown as ChatRow

  it('shows a command from a file as the message the person typed, without the file', () => {
    const echo = user('f1', '<command-message>my.check</command-message>\n<command-name>/my.check</command-name>\n<command-args>src now</command-args>', 25, { promptId: 'p-file' })
    const out = mergeConsecutiveCliEntries([echo, expansion('f2', 'Check the folder.\n**Bridge sync note:** synced', 'p-file')])
    expect(out.map((e) => e.type)).toEqual(['user', 'user'])
    expect(textOf(out[0]!)).toBe('/my.check src now')
    const { rows } = foldTurnSteps(out, { working: false })
    expect(rows.map((row) => row.type)).toEqual(['user', 'turn_steps'])
  })

  it('keeps the word on an unknown command in view', () => {
    const unknown = { type: 'system', subtype: 'informational', level: 'warning', uuid: 'n1', timestamp: at(26), content: 'Unknown command: /upper' } as unknown as ChatRow
    expect(isCommandAnswer(unknown)).toBe(true)
    expect(isCommandAnswer({ ...unknown, content: 'Update available' } as unknown as ChatRow)).toBe(false)
  })

  const ran = (name: string, output: string) => mergeConsecutiveCliEntries([
    user('r1', `<command-name>${name}</command-name>\n<command-args></command-args>`, 25, { promptId: 'p' }),
    user('r2', `<local-command-stdout>${output}</local-command-stdout>`, 25, { promptId: 'p' }),
  ])[0]!

  it('keeps the answer of a command in view, out of the folded steps', () => {
    const failed = ran('/resume', 'Session \u001b[1mno-such-chat\u001b[22m was not found.')
    const step = { type: 'assistant', uuid: 'a1', timestamp: at(26), message: { content: [{ type: 'tool_use', id: 't', name: 'Read' }] } } as unknown as ChatRow
    const { rows } = foldTurnSteps([user('q', 'Hello', 20), step, failed, { ...step, uuid: 'a2' } as ChatRow], { working: false })
    expect(rows.map((row) => row.type)).toEqual(['user', 'turn_steps', 'system', 'turn_steps'])
  })

  it('leaves out what the reader did not ask or already sees', () => {
    expect(isCommandAnswer(ran('/context', '\u001b[1mContext usage\u001b[22m'))).toBe(true)
    for (const [name, output] of [['/clear', ''], ['/reload-skills', 'Reloaded skills: 45 skills available'], ['/compact', 'Compacted (ctrl+o to see full summary)']])
      expect(isCommandAnswer(ran(name!, output!)), name).toBe(false)
    expect(isCommandAnswer(ran('/compact', 'Not enough messages to compact.'))).toBe(true)
  })
})
