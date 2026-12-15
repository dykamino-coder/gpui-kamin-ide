import { isSafeModelId } from '../../server/src/shared/model-id.js'

/** Engine ids are short lowercase tokens (the server registry's keys). */
const ENGINE_ID = /^[a-z][a-z0-9_-]{0,63}$/
export function isAgentEngine(value: unknown): value is string {
  return typeof value === 'string' && ENGINE_ID.test(value)
}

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
