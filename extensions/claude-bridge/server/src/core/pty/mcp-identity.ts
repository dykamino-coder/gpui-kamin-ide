import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, createHmac, randomBytes } from 'node:crypto'

export const taskRoot = path.join(os.homedir(), '.claude', 'bridge-mcp')
let keyPromise: Promise<Buffer> | undefined
async function identityKey(): Promise<Buffer> {
  keyPromise ??= (async () => {
    await fs.mkdir(taskRoot, { recursive: true, mode: 0o700 })
    const file = path.join(taskRoot, 'identity-key')
    try {
      await fs.writeFile(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const key = await fs.readFile(file)
    if (key.length !== 32) throw new Error('Invalid MCP identity key')
    return key
  })().catch((error) => {
    keyPromise = undefined
    throw error
  })
  return keyPromise
}
export async function mcpIdentity(tokenId: string, settingsDir: string): Promise<{ id: string; token: string }> {
  const id = createHash('sha256')
    .update(JSON.stringify([tokenId, path.resolve(settingsDir)]))
    .digest('hex')
  return {
    id,
    token: createHmac('sha256', await identityKey())
      .update(id)
      .digest('hex'),
  }
}
