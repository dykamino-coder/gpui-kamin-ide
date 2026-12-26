// Tells whether something is still what the person was shown.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/types'

export const changedMeanwhile = () => new Error('It is no longer what the user was shown. Nothing was changed. Ask again.')

/** Of the names and the bytes of every file in it, or of the one file. A link that leads to no file counts by where it leads. */
export async function treePrint(root: string): Promise<string> {
  const hash = createHash('sha256')
  const add = async (file: string, linked: boolean): Promise<void> => {
    const isFile = !linked || (await fs.promises.stat(file).catch(() => null))?.isFile()
    const bytes = isFile ? await fs.promises.readFile(file) : Buffer.from(await fs.promises.readlink(file))
    hash.update(`${path.relative(root, file)}\0${bytes.length}\0`).update(bytes)
  }
  const walk = async (folder: string): Promise<void> => {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) await walk(file)
      else await add(file, entry.isSymbolicLink())
    }
  }
  if ((await fs.promises.stat(root)).isDirectory()) await walk(root)
  else await add(root, false)
  return hash.digest('hex')
}

/** Of what a connector starts or calls. One that was removed and added again has another id. */
export function connectorPrint({ id, type, url, headers, command, args, env, workingDirectory, oauth }: Partial<ExternalMcpServerConfig>): string {
  return createHash('sha256').update(JSON.stringify([id, type, url, headers, command, args, env, workingDirectory, oauth])).digest('hex')
}
