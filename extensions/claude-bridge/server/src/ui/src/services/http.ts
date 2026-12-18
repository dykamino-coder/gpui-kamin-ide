// The dashboard's one HTTP client: every route is a declared Bridge route
// (@kamin/bridge-contracts/http-routes), called with the signed-in token.
import { BridgeHttp, type HttpAnswer, type RouteArgs } from '@kamin/bridge-client/transport/http'
import type { HttpRouteName } from '@kamin/bridge-contracts/http-routes'

export const TOKEN_KEY = 'dashboard_session_token'
/** The server's own error text of an answer, else its status. */
export const answerError = (answer: HttpAnswer): string => {
  const said = (answer.data as { error?: unknown } | null)?.error
  return typeof said === 'string' && said ? said : `HTTP ${answer.status}`
}

/** Called with every 401 answer (the session ended). */
let signedOut: () => void = () => {}
export function onSignedOut(handler: () => void): void {
  signedOut = handler
}

let client: BridgeHttp | undefined
/** The client, made at first use: a module may load before there is a page.
 *  Dashboard work (health probes, statistics rebuilds, sign-ins) may take minutes. */
export function http(): BridgeHttp {
  return (client ??= new BridgeHttp(globalThis.location?.origin ?? 'http://localhost', undefined, {
    bearer: () => {
      try {
        return localStorage.getItem(TOKEN_KEY)
      } catch {
        return null // storage blocked
      }
    },
    timeoutMs: 300_000,
  }))
}

/** A 401 answer signs the dashboard out. */
export function noteStatus(status: number): void {
  if (status === 401) signedOut()
}

/** A route's answer, read whole. */
export async function callRoute<N extends HttpRouteName>(name: N, ...args: RouteArgs<N>): Promise<HttpAnswer> {
  const answer = await http().call(name, ...args)
  noteStatus(answer.status)
  return answer
}

/** A route's JSON (the caller names its shape); an error status throws its text. */
export async function callJson<N extends HttpRouteName>(name: N, ...args: RouteArgs<N>): Promise<unknown> {
  const answer = await callRoute(name, ...args)
  if (!answer.ok) throw new Error(answerError(answer))
  return answer.data
}
