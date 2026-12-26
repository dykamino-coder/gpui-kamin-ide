import { isAgentEngine } from '@kamin/bridge-client/protocol'
import { isSafeModelId } from './model-id.js'

export { isAgentEngine } from '@kamin/bridge-client/protocol'

/** Omitting the engine targets the current one. An invalid id must never do that. */
export function isModelSelection(model: unknown, engine: unknown): engine is string | undefined {
  return isSafeModelId(model) && (engine === undefined || isAgentEngine(engine))
}

/** A registry proves catalog support even if reading the main agent failed.
 *  An error alone tells neither client anything about the server version. */
export function registrySupport(data?: { engines?: unknown; defaultEngine?: unknown }): boolean | null {
  if (Array.isArray(data?.engines)) return true
  return isAgentEngine(data?.defaultEngine) ? false : null
}
