// Puts a folder of a chat's working directory aside, so that what the person is
// shown is what gets installed.
import fs from 'node:fs'
import path from 'node:path'
import { EXTENSION_LEFT_OUT, EXTENSION_MAX_BYTES, EXTENSION_MAX_FILES } from '@kamin/bridge-contracts/component-limits'
import { inside } from '../plugins/source'
import { settleLinks } from './repository'

/** Copies `folder` into `place`, an empty folder. Answers the copy. */
export async function copyFromWorkspace(folder: string, cwd: string, place: string): Promise<string> {
  const root = await fs.promises.realpath(cwd)
  const from = await fs.promises.realpath(path.resolve(root, folder)).catch(() => null)
  if (!from || !(await fs.promises.stat(from)).isDirectory()) throw new Error(`There is no folder ${folder} in the working directory.`)
  if (!inside(root, from)) throw new Error('Only a folder of the working directory can be installed. For another one the user has Customize in KBridge.')
  const to = path.join(place, path.basename(from))
  let files = 0
  let bytes = 0
  await fs.promises.cp(from, to, {
    recursive: true, verbatimSymlinks: true,
    // Counted before it is copied: the folder can be the whole project.
    filter: async (source) => {
      if (EXTENSION_LEFT_OUT.includes(path.basename(source))) return false
      const stat = await fs.promises.lstat(source)
      if (stat.isDirectory()) return true
      if (!stat.isFile() && !stat.isSymbolicLink()) return false
      bytes += stat.size
      if (++files > EXTENSION_MAX_FILES) throw new Error(`The folder has more than ${EXTENSION_MAX_FILES} files.`)
      if (bytes > EXTENSION_MAX_BYTES) throw new Error(`The folder is larger than ${EXTENSION_MAX_BYTES / 1024 / 1024} MB.`)
      return true
    },
  })
  await settleLinks(await fs.promises.realpath(to), await fs.promises.realpath(to))
  return to
}
