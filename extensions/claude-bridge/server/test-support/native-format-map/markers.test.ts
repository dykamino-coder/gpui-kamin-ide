import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import map from './data/markers.json'
import snapshot from './data/managed-cli.json'
import { extractMarkers, markerProblems, observedMarkers, type MarkerMap } from './markers.js'
import { engines } from './model.js'

const markers = map as MarkerMap

describe('text markers of the installed clients', () => {
  it.each(engines)('were reviewed for the %s version the record structure describes', (engine) => {
    const { version, fingerprint } = snapshot.engines[engine]
    expect(markers[engine]).toMatchObject({ version, fingerprint })
    expect(
      markerProblems(engine, [...markers[engine].modelOnly, ...markers[engine].unrelated], markers[engine]),
    ).toEqual([])
  })

  it.each(
    engines.flatMap((engine) => Object.entries(markers[engine].chat).map(([name, kind]) => [engine, name, kind])),
  )('%s <%s> draws as %s', (_, name, kind) => {
    // The CLI repeats a paste's id in its closing tag.
    const id = name === 'pasted_content' ? ' id="1"' : ''
    const content = `<${name}${id}>\ntext\n</${name}${id}>`
    expect(conversationRecordKind({ type: 'user', message: { content } })).toBe(kind)
  })

  it('reads closing tags, tags with attributes and tag lists, without HTML', () => {
    const text = String.raw`</new-notice> <paste_like id="1"> <team-note\s+from="([^"]+)" ^<(?:wake|relay|bash-)\b <div class="x"></div>`
    expect(extractMarkers(Buffer.from(text))).toEqual(['new-notice', 'paste_like', 'relay', 'team-note', 'wake'])
  })

  it('reports a new name, a name that is gone and a double decision', () => {
    const reviewed = {
      version: '1',
      fingerprint: 'a',
      chat: { wake: 'system' as const },
      modelOnly: ['old'],
      unrelated: [],
    }
    expect(markerProblems('claude', ['wake', 'new-notice'], reviewed)).toEqual([
      'claude: marker <new-notice> has no decision',
      'claude: marker <old> is gone from the client',
    ])
    expect(markerProblems('claude', ['wake'], { ...reviewed, modelOnly: ['wake'] })).toEqual([
      'claude: marker <wake> has two decisions',
    ])
  })

  it('lists the tags that open stored user text and nothing of the text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'markers-'))
    try {
      const rows = [
        { type: 'user', message: { content: 'Lead line:\n<peer-note from="a">secret</peer-note>' } },
        { type: 'attachment', attachment: { prompt: '<queued-note>\nsecret' } },
        { type: 'user', message: { content: [{ type: 'text', text: 'see <inline-tag> here' }] } },
        { type: 'assistant', message: { content: '<not-user>' } },
      ]
      await writeFile(join(dir, 'chat.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n{broken`)
      expect(await observedMarkers(dir)).toEqual(['peer-note', 'queued-note'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
