// A server that does not answer: the chat stays connected and says so to its views.
import { expect, it } from 'vitest'
import type { ExtendedConnectionState } from '../host/connection-state.js'
import { tabCoreHost } from '../host/tab-core-host.js'

it('names the silence of the server in the state of the chat, and takes it back', () => {
  const connection = { state: { status: 'authenticated', sessionId: 's', inputBytes: 5 } as ExtendedConnectionState }
  const tab = { tabId: 'a', connection, window: {}, ports: {}, setState: (state: ExtendedConnectionState) => { connection.state = state } }
  const host = tabCoreHost(tab as never)
  host.silent!(true)
  expect(connection.state).toEqual({ status: 'authenticated', sessionId: 's', inputBytes: 5, transportFailure: 'timeout' })
  host.silent!(false)
  expect(connection.state).toEqual({ status: 'authenticated', sessionId: 's', inputBytes: 5, transportFailure: undefined })
})
