import { engineInfo } from '../signals/agent'

/** The icon of an agent as the server's registry names it: the engine-switch
 *  dividers in the chat and the amounts of the cost chip use the same one, so
 *  a sum reads as its agent's. An unknown or missing engine is the legacy one. */
export function engineIcon(engine: unknown): string {
  return `fas ${engineInfo(engine).icon}`
}

/** The name the chat shows for an agent. */
export function engineName(engine: unknown): string {
  return engineInfo(engine).name
}
