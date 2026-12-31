import fs from 'node:fs/promises'
import { retryHeld } from '@kamin/bridge-client/node'

export function moveFolder(from: string, to: string): Promise<void> {
  return retryHeld(() => fs.rename(from, to), 5000, to)
}
