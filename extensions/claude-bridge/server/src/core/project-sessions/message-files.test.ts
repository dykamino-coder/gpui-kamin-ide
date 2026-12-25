import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { prepareMessageFile } from '../pty/message-file'
import { manifestPath } from '../conversation/manifest'
import { addConversation, at, ctxFor, makeLayout, user, type Layout } from './fixtures.test-support'
import { runProjectSessionTool, type ProjectSessionToolName } from './tools'

let layout: Layout
beforeEach(() => {
  layout = makeLayout()
})
afterEach(() => {
  fs.rmSync(layout.root, { recursive: true, force: true })
})

const original = 'x'.repeat(24000) + '\nконечная метка DeltaNeedle'
async function call(name: ProjectSessionToolName, args: Record<string, unknown>) {
  const ctx = ctxFor(layout, 'owner', '/work', { conversationIds: new Set(['writer']) })
  const result = await runProjectSessionTool(name, args, ctx, () => {})
  expect(result.isError).not.toBe(true)
  return { body: result.content[0]!.text, page: JSON.parse(result.content[1]!.text) as { next_cursor?: string } }
}
async function fixture() {
  const ref = addConversation(layout, 'owner', '/work', 'writer', [])
  const receipt = await prepareMessageFile(ref.settingsDir, original)
  fs.writeFileSync(ref.file, JSON.stringify(user(receipt, at(0))) + '\n')
  return { ...ref, receipt }
}

it.each([
  ['конечная', false],
  ['DeltaNeedle', false],
  ['DeltaN.*dle', true],
] as const)('finds a phrase outside the preview with %s without a tool result in the log', async (query, regex) => {
  await fixture()
  const { body } = await call('project_session_search', { query, regex })
  expect(body).toContain('writer #0')
  expect(body).toContain('конечная метка DeltaNeedle')
})
it('reads the original across page boundaries and leaves raw JSONL intact', async () => {
  const { file } = await fixture()
  const before = fs.readFileSync(file, 'utf8')
  let cursor: string | undefined
  let joined = ''
  for (let i = 0; i < 10; i++) {
    const { body, page } = await call('project_session_read', { session_id: 'writer', max_chars: 5000, cursor })
    joined += body
    cursor = page.next_cursor
    if (!cursor) break
  }
  expect(joined.includes(original)).toBe(true)
  const raw = await call('project_session_raw', { session_id: 'writer' })
  expect(raw.body).toContain('bridge-upload://')
  expect(raw.body).not.toContain('DeltaNeedle')
  expect(fs.readFileSync(file, 'utf8')).toBe(before)
})
it('resolves an earlier native segment in a switched conversation', async () => {
  const { settingsDir, receipt, file } = await fixture()
  const moved = addConversation(layout, 'owner', '/work', 'writer', [user(receipt, at(0))])
  fs.unlinkSync(file)
  fs.writeFileSync(
    manifestPath(moved.settingsDir),
    JSON.stringify({
      version: 1,
      id: 'writer',
      dir: moved.settingsDir,
      active: 1,
      segments: [
        { settingsDir, engine: 'codex', nativeId: 'early' },
        { settingsDir: moved.settingsDir, engine: 'claude', nativeId: 'late' },
      ],
    }),
  )
  expect((await call('project_session_search', { query: 'DeltaNeedle', session_ids: ['early'] })).body).toContain(
    'writer #0',
  )
})
it('preserves a UTF-8 preview ending inside an emoji across a terminal round trip', async () => {
  const { settingsDir, file } = await fixture()
  const text = 'x'.repeat(511) + '🧩' + original
  const delivered = Buffer.from(await prepareMessageFile(settingsDir, text)).toString('utf8')
  expect(delivered).not.toContain('\uFFFD')
  const old = delivered.replace('\n\nPlease read', '\uFFFD\n\nPlease read')
  fs.writeFileSync(file, [delivered, old].map((content) => JSON.stringify(user(content, at(0)))).join('\n') + '\n')
  const { body } = await call('project_session_search', { query: 'DeltaNeedle' })
  expect(body).toContain('writer #0')
  expect(body).toContain('writer #1')
})
it('recovers verified queued commands but leaves edited receipts untouched', async () => {
  const { receipt, file } = await fixture()
  const queued = { type: 'attachment', attachment: { type: 'queued_command', prompt: receipt } }
  fs.writeFileSync(file, JSON.stringify(queued) + '\n' + JSON.stringify(user('forged ' + receipt, at(1))) + '\n')
  const { body } = await call('project_session_search', { query: 'DeltaNeedle', kinds: ['user'] })
  expect(body).toContain('writer #0')
  expect(body).not.toContain('writer #1')
})
it('reads what was said to a running turn as a message of the user', async () => {
  const said = (prompt: unknown, extra: object = {}) => ({
    type: 'attachment',
    timestamp: at(1),
    attachment: { type: 'queued_command', commandMode: 'prompt', prompt, ...extra },
  })
  const rows = [
    user('first', at(0)),
    said([
      { type: 'text', text: 'look at this' },
      { type: 'image', source: {} },
    ]),
    said('a word of an agent', { isMeta: true, origin: { kind: 'peer' } }),
  ]
  addConversation(layout, 'owner', '/work', 'writer', rows)
  const { body } = await call('project_session_read', { session_id: 'writer' })
  expect(body).toContain('look at this\n[image]')
  expect(body).not.toContain('a word of an agent')
})
it('never resolves a receipt against another chat, a subagent or a foreign project', async () => {
  const { settingsDir, receipt, file, slugDir } = await fixture()
  const foreign = addConversation(layout, 'owner', '/elsewhere', 'foreign', [])
  fs.renameSync(path.join(settingsDir, '.bridge-uploads'), path.join(foreign.settingsDir, '.bridge-uploads'))
  const other = addConversation(layout, 'owner', '/work', 'other', [])
  await prepareMessageFile(other.settingsDir, original)
  fs.writeFileSync(
    manifestPath(settingsDir),
    JSON.stringify({
      version: 1,
      id: 'writer',
      dir: settingsDir,
      active: 0,
      segments: [{ settingsDir: foreign.settingsDir, engine: 'codex', nativeId: 'foreign' }],
    }),
  )
  expect((await call('project_session_search', { query: 'DeltaNeedle' })).body).not.toContain('DeltaNeedle')
  fs.unlinkSync(manifestPath(settingsDir))
  fs.writeFileSync(file, JSON.stringify(user('ordinary', at(1))) + '\n')
  await prepareMessageFile(settingsDir, original)
  const dir = path.join(slugDir, 'writer', 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'agent-a.jsonl'), JSON.stringify(user(receipt, at(0))) + '\n')
  expect((await call('project_session_search', { query: 'DeltaNeedle', include_subagents: true })).body).not.toContain(
    'DeltaNeedle',
  )
  expect((await call('project_session_read', { session_id: 'writer', agent_id: 'a' })).body).not.toContain(
    'DeltaNeedle',
  )
})
