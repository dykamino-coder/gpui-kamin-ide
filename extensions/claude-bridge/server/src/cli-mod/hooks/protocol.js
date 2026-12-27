// The private protocol between this module and the Bridge server, shared by
// both sides: the module builds its requests here and the server reads them
// here. Plain JS with no imports beyond version.js, so the module ships it as
// is and the CLI needs nothing else installed.
import { CLI_MOD_VERSION } from './version.js'

/** The envelope's version; a request with another one is refused (409). */
export const CLI_MOD_PROTOCOL = 1

/** Every route the server answers. */
export const CLI_MOD_ROUTES = [
  '/hello',
  '/poll',
  '/compaction',
  '/hooks/prepare',
  '/hooks/restore',
  '/hooks/release',
  '/hooks/wait',
]

/** Why this module drops a prompt the person stopped; the CLI stores it with the prompt's end. */
export const STOPPED_BEFORE_RUN = 'Stopped before it ran.'

/** @typedef {{session: string, instance: string, version: string}} ModuleIdentity */

/** A request's body: this module's identity, then the route's own fields.
 * @param {ModuleIdentity} identity @param {Record<string, unknown>} [fields] */
export function moduleRequestBody(identity, fields = {}) {
  return JSON.stringify({
    protocol: CLI_MOD_PROTOCOL,
    session: identity.session,
    instance: identity.instance,
    version: identity.version,
    ...fields,
  })
}

/** One request to the server over its socket.
 * @param {import('claude-code').EngineInterface} $
 * @param {ModuleIdentity & {socketPath: string}} state @param {string} route @param {Record<string, unknown>} [fields] */
export function moduleRequest($, state, route, fields) {
  return $.http.fetch(`http://bridge${route}`, {
    socketPath: state.socketPath,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: moduleRequestBody(state, fields),
  })
}

/** An answer's JSON (the caller has checked its status).
 * @param {{text: string}} response */
export function readModuleAnswer(response) {
  return JSON.parse(response.text)
}

/** A request body the server accepts from its module, or null: the protocol,
 * the session it serves, the pinned version and a bounded instance id. Throws
 * on a body that is not JSON.
 * @param {string} body @param {string} session
 * @returns {(ModuleIdentity & Record<string, any>) | null} */
export function readModuleRequest(body, session) {
  const data = JSON.parse(body)
  if (
    !data ||
    typeof data !== 'object' ||
    data.protocol !== CLI_MOD_PROTOCOL ||
    data.session !== session ||
    data.version !== CLI_MOD_VERSION ||
    typeof data.instance !== 'string' ||
    !data.instance ||
    data.instance.length > 128
  )
    return null
  return data
}
