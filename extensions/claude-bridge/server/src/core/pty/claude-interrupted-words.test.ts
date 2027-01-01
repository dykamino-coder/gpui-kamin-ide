import 'reflect-metadata'
import fs from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RenderModels, type ChatRow } from '@kamin/bridge-client/chat-view'
import * as logging from '../logging'
import {
  line,
  prompt,
  prose,
  read,
  reply,
  start,
  stored,
  streamEntry,
  visible,
} from './interrupted-preview.test-support'
import { interruptedTurn, noticesBefore, withBridgeNotices } from './restart-notice'
import { forgetStream, streamDelta } from './stream-delivery'

const service = (...types: string[]) => types.map((type) => line({ type, sessionId: 'native' })).join('')
const attachment = (uuid: string, parentUuid: string, type = 'total_tokens_reminder') =>
  line({ type: 'attachment', uuid, parentUuid, isSidechain: false, attachment: { type } })
const request = service('api-request-blob', 'api-request')
const usage = service('cost-state', 'last-prompt', 'api-request-route')
const close = service('custom-title', 'ai-title', 'mode', 'permission-mode', 'session-owner', 'atis-latch')
const frame = { ...reply('stub', null, 'first '), __streaming: true }

// Order of the four 2.1.354 journals. The request may be observed on either side of the attachments.
it.each([
  ['R', '', service('api-request-blob') + request + attachment('t', 'q'), usage],
  ['K', attachment('p1', 'q', 'plan_mode') + attachment('t', 'p1'), request, usage],
  [
    'P',
    request,
    attachment('d', 'q', 'deferred_tools_delta') + attachment('a1', 'd', 'agent_listing_delta') + attachment('t', 'a1'),
    usage + close,
  ],
  ['Q', attachment('t', 'q') + service('api-request'), service('last-prompt'), close + usage],
])(
  'keeps the interrupted words once across the next message and restarts (%s)',
  async (name, before, during, after) => {
    const { file, s } = start()
    const sent: string[] = []
    s.ws!.send = (raw: string) => {
      sent.push(raw)
    }
    fs.appendFileSync(file, before)
    streamEntry(s, frame, 'ONE')
    fs.appendFileSync(file, during)
    streamDelta(s, { msgId: 'msg_live', blockIdx: 0, kind: 'text', appendText: 'second' })
    const save = interruptedTurn(s, name === 'K' || name === 'R' ? 'chat_closed' : 'app_closed', true)!
    forgetStream(s, 'msg_live')
    fs.appendFileSync(file, after)
    const original = fs.readFileSync(file)
    save()
    const notice = JSON.parse(sent.at(-1)!).entries[0]
    expect(notice).toMatchObject({ parentUuid: 'q', interruptedPreview: { question: 'q', text: 'first second' } })
    expect(notice).not.toHaveProperty('proof')
    expect(await noticesBefore(file, original.length)).toEqual([notice])
    expect(prose(visible(file))).toBe('wholefirst second')
    expect(fs.readFileSync(file)).toEqual(original)

    const live = [...read(file), notice] as ChatRow[]
    const model = new RenderModels()
    expect(prose(model.get('open', live, [], 0, 1).visibleMerged)).toBe('wholefirst second')
    fs.appendFileSync(
      file,
      request +
        line(prompt('next', 't', 'TWO')) +
        attachment('t2', 'next') +
        line(reply('a2', 't2', 'next reply', 'end_turn', 'msg_next')),
    )
    const continued = [...live, ...read(file).slice(live.length - 1)] as ChatRow[]
    const shown = model.get('open', continued, [], 0, 2).visibleMerged
    for (const rows of [shown, visible(file), visible(file)]) {
      expect(prose(rows)).toBe('wholefirst secondnext reply')
      expect(rows.findIndex((r) => r.message?.id === 'msg_live')).toBeLessThan(rows.findIndex((r) => r.uuid === 'next'))
    }
  },
)

it.each(['before', 'after'])('prefers the native row written %s the notice', (when) => {
  const { s, file } = start()
  fs.appendFileSync(file, attachment('t', 'q'))
  streamEntry(s, frame, 'ONE')
  const cut = interruptedTurn(s, 'chat_closed', true)!
  if (when === 'after') cut()
  fs.appendFileSync(file, line(reply('final', 't', 'official', 'end_turn')))
  if (when === 'before') cut()
  expect(prose(visible(file))).toBe('wholeofficial')
})

it.each(['branch', 'rewrite and append', 'new turn', 'wrong request', 'queued'])(
  'explains a refusal without the words (%s)',
  (mode) => {
    const { s, file } = start()
    const log = vi.spyOn(logging, 'warnLog').mockImplementation(() => {})
    try {
      fs.appendFileSync(file, attachment('t', 'q'))
      streamEntry(s, frame, mode === 'wrong request' ? 'TWO' : 'ONE')
      if (mode === 'branch') fs.appendFileSync(file, attachment('other', 'a'))
      if (mode === 'rewrite and append')
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('ONE', 'TWO') + usage)
      if (mode === 'new turn') fs.appendFileSync(file, line(prompt('next', 't', 'TWO')))
      if (mode === 'queued')
        fs.appendFileSync(
          file,
          line({
            type: 'attachment',
            uuid: 'next',
            parentUuid: 't',
            attachment: { type: 'queued_command', prompt: 'TWO' },
          }),
        )
      interruptedTurn(s, 'app_closed', true)!()
      expect(prose(visible(file))).not.toContain('first')
      expect(log).toHaveBeenCalledWith(expect.any(String), { sessionId: s.id, reason: expect.any(String) })
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/ONE|TWO|first |native\.jsonl/)
    } finally {
      log.mockRestore()
    }
  },
)

it('a blocked socket cannot transfer a shared stream id to another call', () => {
  const { s, file } = start()
  const ws = s.ws as unknown as { bufferedAmount: number }
  ws.bufferedAmount = 32 * 1024 * 1024
  streamEntry(s, frame, 'ONE')
  fs.appendFileSync(file, line(prompt('next', 'q', 'TWO')))
  streamEntry(s, frame, 'TWO')
  ws.bufferedAmount = 0
  interruptedTurn(s, 'chat_closed', true)!()
  expect(prose(visible(file))).toBe('whole')
})

it('accepts a stream parent in the proven chain and declines a foreign one', () => {
  for (const parentUuid of ['p1', 'a']) {
    const { s, file } = start()
    fs.appendFileSync(file, attachment('p1', 'q', 'plan_mode') + attachment('t', 'p1'))
    streamEntry(s, { ...frame, parentUuid }, 'ONE')
    interruptedTurn(s, 'chat_closed', true)!()
    expect(prose(visible(file))).toBe(parentUuid === 'p1' ? 'wholefirst ' : 'whole')
  }
})

it.each(['changed', 'missing', 'wrong parent', 'torn'])('reports a failed replay check without prose (%s)', (mode) => {
  const { s, file } = start()
  streamEntry(s, frame, 'ONE')
  interruptedTurn(s, 'chat_closed', true)!()
  const original = stored(file)
  const sidecar = file + '.bridge-notices.jsonl'
  const saved = JSON.parse(fs.readFileSync(sidecar, 'utf8'))
  if (mode === 'changed') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('ONE', 'TWO'))
  if (mode === 'missing') delete saved.proof
  if (mode === 'wrong parent') saved.parentUuid = 'p'
  if (mode === 'torn') fs.appendFileSync(file, '{')
  fs.writeFileSync(sidecar, line(saved))
  const log = vi.spyOn(logging, 'warnLog').mockImplementation(() => {})
  try {
    const rows = withBridgeNotices(file, original)
    expect(rows.find((row) => row.uuid === saved.uuid)).not.toHaveProperty('interruptedPreview')
    expect(log).toHaveBeenCalledWith('Interrupted reply preview was not restored', {
      sessionId: s.id,
      reason: {
        changed: 'journal-rewritten',
        missing: 'missing-proof',
        'wrong parent': 'wrong-parent',
        torn: 'unfinished-journal',
      }[mode],
    })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/ONE|TWO|first |native\.jsonl/)
  } finally {
    log.mockRestore()
  }
})

it('keeps only reasons and pseudonymous ids in the ordinary lifecycle journal', () => {
  const { s, file } = start()
  vi.stubEnv('BRIDGE_LIFECYCLE_LOG_DIR', dirname(file))
  try {
    streamEntry(s, frame, 'NOT SENT')
    interruptedTurn(s, 'chat_closed', true)!()
    forgetStream(s, 'msg_live')
    fs.appendFileSync(file, line(prompt('next', 'q', 'NEXT')))
    streamEntry(s, frame, 'NEXT')
    interruptedTurn(s, 'chat_closed', true)!()
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('NEXT', 'TWO'))
    visible(file)
    const raw = fs.readFileSync(join(dirname(file), 'lifecycle.jsonl'), 'utf8')
    expect(raw).not.toMatch(/NOT SENT|ONE|NEXT|TWO|first |native\.jsonl|"session":"session"/)
    const events = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(events).toMatchObject([
      { event: 'interrupted_preview_declined', reason: 'request-mismatch' },
      { event: 'interrupted_preview_saved' },
      { event: 'interrupted_preview_hidden', reason: 'journal-rewritten' },
    ])
  } finally {
    vi.unstubAllEnvs()
  }
})
