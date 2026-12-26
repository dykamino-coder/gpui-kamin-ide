//! Verify deletion across all native identities of the same chat.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi, onTestFinished } from 'vitest'
import { computeProjectSlug } from '../conversation/native-paths'
const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

it.each(['outside', 'missing', 'archive'])(
  'purges previous IDs but reports a skipped %s segment',
  { timeout: 60000 },
  async (kind) => {
    vi.resetModules()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lineage-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    holder.dataDir = path.join(home, 'data')
    onTestFinished(() => {
      vi.unstubAllEnvs()
      fs.rmSync(home, { recursive: true, force: true })
    })
    const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      CONV = 'chat',
      OTHER = 'other'
    const claude = (...parts: string[]) => path.join(home, '.claude', ...parts)
    function write(file: string, text: string) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
    }
    const historyLine = (sessionId: string, display: string) => JSON.stringify({ sessionId, display })
    const dir = claude('bridge-sessions', TOKEN, 'shared')
    const settingsDir = claude('bridge-sessions', TOKEN, 'part')
    const slug = claude('projects', computeProjectSlug(settingsDir))
    const skipped = claude('bridge-sessions', kind === 'outside' ? 'someone-else' : TOKEN, 'skipped')
    if (kind !== 'missing') fs.mkdirSync(skipped, { recursive: true })
    const preserved = claude('projects', computeProjectSlug(skipped), OTHER + '.jsonl')
    write(preserved, 'preserved')
    if (kind === 'archive')
      write(path.join(holder.dataDir, 'transcripts', OTHER, 'meta.json'), JSON.stringify({ slug: 'elsewhere' }))
    const prior = 'earlier-native'
    const nativeId = 'current-native'
    const row = '{"type":"user","uuid":"u"}\n'
    fs.mkdirSync(settingsDir, { recursive: true })
    write(
      path.join(dir, 'conversation.json'),
      JSON.stringify({
        version: 1,
        id: CONV,
        dir,
        active: 0,
        segments: [
          { engine: 'claude', settingsDir, nativeId, previousNativeIds: [prior, prior] },
          { engine: 'claude', settingsDir: skipped, nativeId: OTHER },
        ],
      }),
    )
    write(claude('projects', computeProjectSlug(dir), CONV + '.jsonl'), row)
    for (const id of [prior, nativeId]) write(path.join(slug, id + '.jsonl'), row)
    const bak = path.join(slug, prior + '.jsonl.bak-1-tail-0')
    write(bak, row)
    const other = historyLine(OTHER, 'keep')
    write(claude('history.jsonl'), [historyLine(prior, 'remove'), other, ''].join('\n'))
    const { deleteSessionByConversationId } = await import('./session-core')
    const { conversationOf } = await import('./conversation-removal')
    expect((await conversationOf(TOKEN, prior)).id).toBe(CONV)
    const { holdOpening } = await import('./conversation-gate')
    const release = holdOpening(TOKEN, prior)
    try {
      await expect(deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toMatchObject({ code: 'active' })
    } finally {
      release()
    }
    expect(fs.existsSync(bak)).toBe(true)
    const result = await deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expect(result).toMatchObject({ skipped: 1, ids: [CONV, nativeId, prior] })
    expect(fs.readFileSync(preserved, 'utf8')).toBe('preserved')
    expect(fs.existsSync(dir)).toBe(false)
    expect.soft(fs.existsSync(bak)).toBe(false)
    expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).toBe(other + '\n')
  },
)
