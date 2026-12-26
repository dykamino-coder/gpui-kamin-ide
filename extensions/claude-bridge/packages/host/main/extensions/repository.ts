// Downloads a plugin or a skill from a Git repository of no marketplace. The
// checkout is thrown away after the install: an update downloads a new one.
import fs from 'node:fs'
import path from 'node:path'
import { EXTENSION_MAX_BYTES, EXTENSION_MAX_FILES } from '@kamin/bridge-contracts/component-limits'
import type { GitPlace } from '@kamin/bridge-contracts/extension-item'
import { redactUrlsInText } from '../marketplace/url-auth'
import { checkOut, gitSource, head, inside, type GitSource } from '../plugins/source'

/** Runs no hook, neither of the repository nor of a template of the person. `ssh`
 *  is there for those whose own Git settings turn an https address into one. */
const CONFIG = ['core.hooksPath=/dev/null', 'protocol.allow=never', 'protocol.https.allow=always', 'protocol.ssh.allow=always']
  .flatMap((one) => ['-c', one])

export interface Repository { place: GitPlace; source: GitSource }
export interface Downloaded { folder: string; commit: string }

/** Only the parts of the address that are known, so nothing else gets into the list of plugins. */
export function repositoryOf({ git, ref, path: folder }: GitPlace): Repository {
  const url = URL.parse(typeof git === 'string' ? git.trim() : '')
  if (url?.protocol !== 'https:') throw new Error('Give the https address of a Git repository.')
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Leave names, tokens and everything after ? or # out of the address. Git on the computer of the host signs in by its own settings.')
  }
  const source = gitSource({ source: 'git', url: url.href, ref, path: folder })
  if (source.kind !== 'git') throw new Error(source.kind === 'unavailable' ? source.error : 'Give the https address of a Git repository.')
  return { source, place: { git: url.href, ...(ref ? { ref } : {}), ...(source.subdir ? { path: source.subdir } : {}) } }
}

/** Downloads into `place`, an empty folder. */
export async function download({ source }: Repository, place: string, onPercent?: (percent: number) => void): Promise<Downloaded> {
  // The folder can become the name of the plugin or the skill.
  const top = path.join(place, path.posix.basename(source.url).replace(/\.git$/, '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.]+$/g, '') || 'repository')
  await fs.promises.mkdir(top)
  let told = -1
  const progress = (text: string) => {
    const percent = Number([...text.matchAll(/Receiving objects:\s+(\d+)%/g)].at(-1)?.[1] ?? -1)
    if (percent > told) onPercent?.(told = percent)
  }
  let commit: string
  try {
    await checkOut(top, source, source.url, { config: CONFIG, ...(source.subdir ? {} : { onStderr: progress }) })
    commit = await head(top)
    if (told < 100) onPercent?.(100) // Git says nothing of a small download
  } catch (error) {
    throw new Error(`The repository was not downloaded. ${reason(error)}`)
  }
  await fs.promises.rm(path.join(top, '.git'), { recursive: true, force: true })
  const root = await fs.promises.realpath(top)
  const folder = await fs.promises.realpath(path.join(root, source.subdir ?? '')).catch(() => null)
  if (!folder || !inside(root, folder) || !(await fs.promises.stat(folder)).isDirectory()) {
    throw new Error(`The repository has no folder ${source.subdir}.`)
  }
  await settleLinks(root, folder)
  return { folder, commit }
}

/** What Git gave as the reason, without the lines of its progress. */
function reason(error: unknown): string {
  const { stderr, message } = error as { stderr?: string; message?: string }
  if (/ENOENT/.test(message ?? '')) return 'Git is not installed on the computer of the host.'
  const lines = (stderr ?? '').split(/[\r\n]+/).filter((line) => /^(?:fatal|error|remote: (?:error|fatal|repository))/i.test(line))
  const said = redactUrlsInText(lines.join(' ') || message || String(error)).slice(0, 500)
  return /could not read (?:Username|Password)|Authentication failed/i.test(said)
    ? `${said} It does not exist, or Git on the computer of the host has to be signed in to see it.` : said
}

/** Puts the file in the place of a link to it. A link that leads out of the
 *  repository would bring a file of this computer, so it goes, as one to a folder. */
export async function settleLinks(root: string, folder: string): Promise<void> {
  let files = 0
  let bytes = 0
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) { await walk(file); continue }
      if (entry.isSymbolicLink()) {
        const target = await fs.promises.realpath(file).catch(() => null)
        await fs.promises.unlink(file)
        if (!target || !inside(root, target) || !(await fs.promises.stat(target)).isFile()) continue
        await fs.promises.copyFile(target, file)
      }
      bytes += (await fs.promises.stat(file)).size
      if (++files > EXTENSION_MAX_FILES) throw new Error(`The repository has more than ${EXTENSION_MAX_FILES} files. Name the folder of the plugin or the skill as its path.`)
      if (bytes > EXTENSION_MAX_BYTES) throw new Error(`The repository is larger than ${EXTENSION_MAX_BYTES / 1024 / 1024} MB. Name the folder of the plugin or the skill as its path.`)
    }
  }
  await walk(folder)
}
