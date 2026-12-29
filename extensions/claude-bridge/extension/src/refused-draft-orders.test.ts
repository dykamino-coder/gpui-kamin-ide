// A refused message comes back into the input it was sent from. The page's own
// clear after Send may still be on its way when the refusal arrives; that clear
// was taken for newer typing and the input stayed empty. Here the real page
// client and the real host store go through every order the frames can take.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { WorkspaceDraft, WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn) },
}))
// The store's memory decides the order of revisions; the disk only slows hundreds of runs down.
vi.mock('../../packages/host/state-writer', async importOriginal => ({
  ...await importOriginal<typeof import('../../packages/host/state-writer')>(), replaceFile: async () => {},
}))
import { registerDraftsIPC } from '../../packages/host/main/ipc/drafts'
import { acceptSent } from '../../packages/host/main/sent-draft'

const TEXT = 'refuse this'
const draft = (text: string): WorkspaceDraft => ({ text, attachments: [] })
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
/** `type`: the input holds exactly this now; `add`: typed behind what it holds. */
type Step = { type: string } | { add: string } | 'send'
interface Outcome { input: string; stored: string; status: string; kept: string[]; reached: boolean; order: string[] }

let dir: string
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refused-orders-')) })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
let runs = 0
/** One run: at every step `choices` picks which of the possible things happens next. */
async function run(steps: Step[], choices: number[], drops: boolean, escape: boolean): Promise<Outcome & { widths: number[] }> {
  const tab = `tab-${++runs}`
  // One ordered channel each way, as the page's transport is.
  let toPage: Array<() => void> = []
  let toHost: Array<() => void> = []
  const kept: string[] = []
  const call = async (channel: string, ...args: unknown[]) => structuredClone(await ipc.handlers.get(channel)!({}, ...args))
  const drafts = registerDraftsIPC({
    storageDir: () => path.join(dir, tab), config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic' }),
    published: (id, state) => { const sent = structuredClone(state); toPage.push(() => client.observe(id, sent as never)) },
    tabIds: () => [tab], savedRestore: () => undefined, keptNotice: () => {},
    keepRestore: (_tab, _id, value) => { kept.push(value.text) },
  })
  const client = new WorkspaceDraftClient({
    get: async id => await call('workspace:draft:get', id) as WorkspaceDraftState,
    update: (id, base, value, over) => new Promise(resolve => toHost.push(async () => {
      const reply = await call('workspace:draft:update', id, base, value, over)
      toPage.push(() => resolve(reply as never))
    })),
  })
  let input = ''
  client.watch(tab, value => { input = value.text })
  await settle()
  const todo = [...steps]
  let reached = false, refusable = false, connected = true, dropped = !drops
  const page = (): void => {
    const step = todo.shift()!
    if (step === 'send') toHost.push(async () => {
      refusable = reached = await acceptSent({ accept: () => true, submissionDraft: () => undefined }, drafts, 'pty-submit-text', [tab, TEXT, 'm1']) === true
    })
    input = step === 'send' ? '' : 'add' in step ? input + step.add : step.type
    client.save(tab, draft(input))
  }
  const refuse = async () => {
    refusable = false
    if (escape) await drafts.returnQueue(tab, [draft(TEXT)], ['m1'])
    else await drafts.observe({ kind: 'event', channel: 'session:submission',
      args: [tab, { id: 'm1', state: 'cancelled', rejected: true, text: TEXT, restore: draft(TEXT) }] } as HostFrame)
    if (!connected) toPage = []
  }
  const order: string[] = [], widths: number[] = []
  for (let i = 0; ; i++) {
    const next: Array<[string, () => void]> = []
    if (todo.length && connected) next.push(['page acts', page])
    if (toHost.length) next.push(['host reads', () => toHost.shift()!()])
    if (refusable) next.push(['refused', refuse])
    if (toPage.length) next.push(['page reads', () => toPage.shift()!()])
    if (!dropped && !todo.length) next.push(['link lost', () => { dropped = true; connected = false; toHost = []; toPage = []; client.disconnected() }])
    if (!connected) next.push(['link back', () => { connected = true; client.refresh() }])
    if (!next.length) break
    widths.push(next.length)
    const [name, act] = next[choices[i] ?? 0]!
    order.push(name)
    await act()
    await settle()
  }
  const { value } = await call('workspace:draft:get', tab) as WorkspaceDraftState
  return { input, stored: value.text, status: client.status(tab), kept, reached, order, widths }
}

/** Every order there is, or `most` of them spread over all, the same ones each time. */
async function everyOrder(steps: Step[], check: (out: Outcome) => void, drops = false, escape = false, most = Infinity): Promise<number> {
  const open: number[][] = [[]]
  let count = 0, seed = 1
  const next = () => most === Infinity ? open.pop() : open.splice((seed = seed * 48271 % 2147483647) % open.length, 1)[0]
  for (let choices = next(); choices && count < most; choices = open.length ? next() : undefined) {
    const out = await run(steps, choices, drops, escape)
    count++
    for (let i = choices.length; i < out.widths.length; i++)
      for (let c = 1; c < out.widths[i]!; c++) open.push([...choices, ...Array<number>(i - choices.length).fill(0), c])
    check(out)
  }
  return count
}
const back = (out: Outcome): void => {
  if (out.reached) expect(out).toMatchObject({ input: TEXT, stored: TEXT, status: 'saved', kept: [] })
}

it('the refused message is in the input again, whatever order the frames arrive in', async () => {
  expect(await everyOrder([{ type: TEXT }, 'send'], back)).toBeGreaterThan(50)
})
it('a half-typed text still being saved at the send does not come back beside it', async () => {
  expect(await everyOrder([{ type: 'refuse' }, { type: TEXT }, 'send'], back)).toBeGreaterThan(50)
})
it('a page that lost its link around the refusal gets the message back when it returns', async () => {
  expect(await everyOrder([{ type: TEXT }, 'send'], back, true)).toBeGreaterThan(50)
})
it.each([false, true])('text typed after the send is stored, and the refused message is in front of it or beside it (link lost: %s)', async drops => {
  await everyOrder([{ type: TEXT }, 'send', { add: 'typed after' }], out => {
    expect(out, JSON.stringify(out)).toMatchObject({ status: 'saved', stored: out.input })
    expect(out.input.endsWith('typed after'), JSON.stringify(out)).toBe(true)
    if (out.reached) expect([out.input, ...out.kept].filter(text => text.includes(TEXT)), JSON.stringify(out)).toHaveLength(1)
  }, drops, false, 200)
}, 60_000)
it('what the person took back is in front of the text typed meanwhile, in every order', async () => {
  await everyOrder([{ type: TEXT }, 'send', { add: 'typed after' }], out => {
    if (!out.reached) return
    expect(out, JSON.stringify(out)).toMatchObject({ status: 'saved', kept: [], stored: out.input })
    expect(out.input.replace('\n', '')).toBe(TEXT + 'typed after')
  }, false, true, 200)
}, 60_000)
