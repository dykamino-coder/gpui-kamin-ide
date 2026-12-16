// A real network fault against a real Bridge server: the client's link runs
// through a TCP relay that, mid-session, stops carrying bytes either way but
// keeps both sockets open (a half-open link after sleep, a VPN or NAT drop). A
// message sent into the dead link must still be read exactly once: the
// client's liveness probe (`session:ping`, answered by this server) detects
// the silence, the link reconnects, resumes the session and re-sends.
import { port } from './session-codex-fixture.test-support'
import net from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { BridgeSession, type SessionState } from '@kamin/bridge-client'

interface Relay {
  url: string
  /** Stop carrying bytes on every open connection; new connections work. */
  blackhole(): void
  connections(): number
  close(): Promise<void>
}

async function relay(target: number): Promise<Relay> {
  const live = new Set<{ dead: boolean; ends: net.Socket[] }>()
  let opened = 0
  const server = net.createServer((client) => {
    opened += 1
    const upstream = net.connect(target, '127.0.0.1')
    const link = { dead: false, ends: [client, upstream] }
    live.add(link)
    client.on('data', (bytes) => link.dead || upstream.write(bytes))
    upstream.on('data', (bytes) => link.dead || client.write(bytes))
    const end = () => {
      live.delete(link)
      client.destroy()
      upstream.destroy()
    }
    // A black-holed link never reports its end to the other side.
    client.on('close', () => link.dead || end())
    upstream.on('close', () => link.dead || end())
    client.on('error', () => {})
    upstream.on('error', () => {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port: own } = server.address() as net.AddressInfo
  return {
    url: `http://127.0.0.1:${own}`,
    blackhole: () => {
      for (const link of live) link.dead = true
    },
    connections: () => opened,
    close: async () => {
      for (const link of live) for (const end of link.ends) end.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

let cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const step of cleanup.reverse()) await step()
  cleanup = []
})

it('a message sent into a half-open link is detected in seconds, re-sent after the resume and read once', async () => {
  const path = await relay(port)
  cleanup.push(() => path.close())
  const session = new BridgeSession({
    serverUrl: path.url,
    token: 'tok-a',
    cwd: '/work/project',
    engine: 'codex',
    // Short windows so the test runs in seconds; production is 10 s / 25 s.
    heartbeat: { intervalMs: 300, deadMs: 1_200 },
  })
  cleanup.push(() => session.close())
  const states: SessionState['status'][] = []
  session.onState((state) => states.push(state.status))
  session.connect()
  const { sessionId } = await session.ready(20_000)
  const first = session.submit('before the fault')!
  expect((await session.settled(first, 20_000)).state).toBe('read')
  // The probe kept the healthy quiet link alive well past the dead window.
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  expect(path.connections()).toBe(1)

  path.blackhole()
  const faultAt = Date.now()
  const id = session.submit('into the dead link')!
  const final = await session.settled(id, 20_000)
  expect(final).toMatchObject({ id, text: 'into the dead link', state: 'read' })
  // Detected by the client, not by a 120 s settle timeout or a TCP keepalive.
  expect(Date.now() - faultAt).toBeLessThan(8_000)
  expect(path.connections()).toBe(2)
  expect(session.sessionId).toBe(sessionId)
  expect(states.filter((status) => status === 'disconnected')).toHaveLength(1)
  // Read exactly once: the history holds the message one time.
  const records = new Promise<unknown[]>((resolve) => {
    const off = session.history.onPage(({ kind, page }) => {
      if (kind !== 'segment') return
      off()
      resolve(page.records)
    })
  })
  expect(session.history.segment('', '')).toBe(true)
  const said = (await records).filter((record) => JSON.stringify(record).includes('into the dead link'))
  // The user's message once, and the scripted engine's echo of it once.
  expect(said.map((record) => (record as { type: string }).type).sort()).toEqual(['assistant', 'user'])
}, 60_000)
