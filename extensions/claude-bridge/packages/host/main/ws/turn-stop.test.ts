// A Stop belongs to the turn of its chat: what became of it is told to every view,
// and only the server can say it. A wait that ran out is no answer.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

let manager: ConnectionManager
let publish: ReturnType<typeof vi.fn>
let socket: { send: ReturnType<typeof vi.fn> }
const session = () => (manager as any).session
const connect = () => {
  socket = { readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() } as never
  session().link.adopt(socket)
}
const says = (frame: object) => session().dispatchMessage({ sessionId: 'live', ...frame })
const work = (isWorking: boolean) => says({ type: 'session:activity', hookDriven: true, isWorking, promptReady: !isWorking })
const held = () => says({ type: 'session:open-requests', elicitations: [], mcpCalls: [] })
const cut = () => { session().link.adopt(null); session().setState({ status: 'connecting' }) }
const back = (created: object) => { connect(); says({ type: 'session:created', reattached: true, ...created }) }
/** The names the Stops went under, in the order they were sent. */
const sent = () => socket.send.mock.calls.map(([raw]) => JSON.parse(raw)).filter(f => f.type === 'session:interrupt').map(f => f.stopId)
/** What the views were told since the last look: of the work, and of the Stop. */
const told = () => publish.mock.calls.splice(0).flatMap(([channel, , d]) =>
  channel === 'session:stop' ? [`stop ${d}`]
    : channel === 'session:activity' ? [`${d.isWorking ? 'works' : 'idle'}${d.unconfirmed ? '?' : ''}`] : [])

beforeEach(() => {
  vi.useFakeTimers()
  publish = vi.fn()
  manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any, { webContents: { send: publish } } as any, 'tab')
  connect()
  says({ type: 'session:created', lastStop: null })
  work(true)
  told()
})
afterEach(() => { manager.dispose(); vi.useRealTimers() })

it('a Stop that arrived is never called lost, however long the server takes to say that the agent has stopped', () => {
  manager.interruptSession()
  const [id] = sent()
  cut()
  expect(told()).toEqual(['stop asked', 'stop lost'])
  back({ lastStop: id })
  expect(told()).toEqual(['stop asked', 'works?'])
  vi.advanceTimersByTime(60_000)
  expect(told()).toEqual([])
  work(true) // the turn is still ending
  work(false)
  expect(told()).toEqual(['works', 'stop null', 'idle'])
})

it('a Stop that did not arrive is called lost only when the server says that the agent works', () => {
  manager.interruptSession()
  cut()
  back({ lastStop: null })
  expect(told()).toEqual(['stop asked', 'stop lost', 'works?'])
  vi.advanceTimersByTime(60_000)
  expect(told()).toEqual([])
  work(true)
  expect(told()).toEqual(['stop missed', 'works'])
  // The connection goes again: nobody knows, until the server speaks.
  cut()
  back({ lastStop: 'of-an-earlier-turn' })
  expect(told()).toEqual(['stop lost', 'works?'])
  held() // all it holds, and nothing of the turn: that one runs on
  expect(told()).toEqual(['stop missed', 'works'])
  manager.interruptSession()
  work(false)
  expect(told()).toEqual(['stop asked', 'stop null', 'idle'])
})

it('an older server that stays silent answers no Stop', () => {
  manager.interruptSession()
  cut()
  back({})
  vi.advanceTimersByTime(1000)
  expect(told()).toEqual(['stop asked', 'stop lost', 'works?', 'works'])
  work(true)
  expect(told()).toEqual(['stop missed', 'works'])
})

it('pressed again while nobody knows of the first: either may be the one that arrived', () => {
  manager.interruptSession()
  const [first] = sent()
  cut()
  manager.escapeSession()
  back({ lastStop: first })
  expect(told()).toEqual(['stop asked', 'stop lost', 'stop asked', 'works?'])
})

it('it ends with the turn, with its process, and with the word of the person who read it', () => {
  const lose = () => { manager.interruptSession(); cut(); back({ lastStop: null }); work(true); told() }
  lose()
  manager.dismissStop()
  work(true)
  expect(told()).toEqual(['stop null', 'works'])
  lose()
  cut()
  connect()
  says({ type: 'session:created', sessionId: 'another' })
  expect(told()).toEqual(['stop lost', 'stop null', 'idle'])
  manager.interruptSession() // nothing runs
  expect(told().filter(line => line.startsWith('stop'))).toEqual([])
})