import { engineInfo } from '../signals/agent'

/** The name the chat shows for an agent. */
export function engineName(engine: unknown): string {
  return engineInfo(engine).name
}
