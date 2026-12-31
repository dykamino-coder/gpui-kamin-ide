import { expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: () => {}, on: () => {} } }))

import { pageHostOf, settle, submissionsFor } from './bridge-host.test-support'
import { catchUp, resyncParts } from './catch-up'

// A chat nobody shows settles its messages in silence: its rows go to no page.
// The page that saw such a message on its way showed "Sending…" for ever (live 30.12).

const row = { type: 'user', uuid: 'u', message: { content: 'a letter' } }

async function zenPage() {
  const f = pageHostOf()
  const submissions = await submissionsFor((channel, ...args) => { f.host.broadcast(channel, ...args) })
  f.file({ submissions })
  f.host.setResyncHandler(views => { f.host.runResync(views, send => { catchUp(f.host as never, views, resyncParts('tab'), send) }) })
  let hold: Promise<boolean> | undefined
  const seen: Array<{ channel: string; args: any[] }> = []
  const page = f.attach('chat', { one: { chat: () => 'tab' } }, async frame => {
    if (hold && !await hold) return false
    seen.push(frame)
    return true
  })
  const show = async (on: boolean) => { f.host.setWebviewVisible(page.view as never, on); await settle() }
  await show(true)
  const receipt = async (state: string, more = {}) => { f.host.broadcast('session:submission', 'tab', { id: 'm', state, text: 'a letter', ...more }); await settle() }
  await receipt('sending')
  return {
    show, receipt,
    /** The rows of a chat that is muted. */
    quietRow: () => { submissions.withheldRows('tab', [row]) },
    refuse: (on: boolean) => { hold = on ? Promise.resolve(false) : undefined },
    ends: () => seen.filter(({ channel, args }) => channel === 'session:submission' && args[1].id === 'm' && args[1].committed).length,
  }
}

it('a page shown again hears how a message ended that was read while nobody showed its chat', async () => {
  const p = await zenPage()
  await p.show(false)
  await p.receipt('read', { uuid: 'u' })
  p.quietRow()
  expect(p.ends()).toBe(0)
  await p.show(true)
  expect(p.ends()).toBe(1)
  await p.show(false)
  await p.show(true)
  expect(p.ends(), 'once').toBe(1)
})

it('a page that saw the message read, but not its row, hears the end too', async () => {
  const p = await zenPage()
  await p.receipt('read', { uuid: 'u' })
  await p.show(false)
  p.quietRow()
  await p.show(true)
  expect(p.ends()).toBe(1)
})

it('an end the page did not take is told again', async () => {
  const p = await zenPage()
  await p.show(false)
  await p.receipt('read', { uuid: 'u' })
  p.quietRow()
  p.refuse(true)
  await p.show(true)
  expect(p.ends()).toBe(0)
  await p.show(false)
  p.refuse(false)
  await p.show(true)
  expect(p.ends()).toBe(1)
})

it('a page that heard the end while it was shown is not told again', async () => {
  const p = await zenPage()
  await p.receipt('read', { uuid: 'u', committed: true })
  expect(p.ends()).toBe(1)
  await p.show(false)
  await p.show(true)
  expect(p.ends()).toBe(1)
})