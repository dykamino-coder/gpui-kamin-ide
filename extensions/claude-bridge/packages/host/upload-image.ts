import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { imageMime, MAX_REOPEN_IMAGE_BYTES } from '@kamin/bridge-contracts/attachment-formats'
export { imageExtensions, imageMime } from '@kamin/bridge-contracts/attachment-formats'

export function imageRoot(storage: string, name: string): string | undefined {
  return imageMime(name) ? path.join(storage, 'chat-images') : undefined
}

// History is untrusted. Only reopen a committed Bridge upload in client storage,
// the browser workspace's upload directory or the old temporary location.
export async function uploadImage(file: string, storage: string, workspace?: string): Promise<string | null> {
  const mime = typeof file === 'string' && imageMime(file)
  if (!mime) return null
  const bytes = await readCommittedUpload(file, storage, workspace)
  return bytes && 'data:' + mime + ';base64,' + bytes.toString('base64')
}

export async function readCommittedUpload(file: string, storage: string, workspace?: string): Promise<Buffer | null> {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file !== path.normalize(file)) return null
  const name = path.basename(file)
  const dir = path.dirname(path.dirname(file))
  const root = path.dirname(dir)
  if (/[:\\/\x00-\x1f]/.test(name) || !/^bridge-upload-[a-f0-9]{64}$/.test(path.basename(dir))) return null
  if (file !== path.join(dir, 'payload', name)) return null
  if (root !== imageRoot(storage, file) && root !== os.tmpdir() &&
      (!workspace || root !== path.join(workspace, '.bridge-uploads'))) return null
  try {
    const meta = path.join(dir, 'result.json')
    for (const location of [root, dir, path.dirname(file)]) {
      if (!(await fs.lstat(location)).isDirectory()) return null
    }
    const record = await fs.lstat(meta)
    if (!record.isFile() || record.size > 2048) return null
    const manifest = JSON.parse(await fs.readFile(meta, 'utf8'))
    if (manifest.name !== name) return null
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size > MAX_REOPEN_IMAGE_BYTES) return null
    const bytes = await fs.readFile(file)
    if (createHash('sha256').update(bytes).digest('hex') !== manifest.digest) return null
    return bytes
  } catch { return null }
}
