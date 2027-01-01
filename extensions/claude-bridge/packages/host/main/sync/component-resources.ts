import fs from 'node:fs'
import path from 'node:path'
import { PublicationBudget } from './publication-budget'
import { readTextCached, type CachedText } from '../utils/file-read-cache'
import {
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  COMPONENT_MAX_FILE_BYTES,
  isPublishableResource,
  type ResourceBudget,
} from '@kamin/bridge-contracts/component-limits'
import { errorText } from '@kamin/bridge-contracts/error-text'

// Component publication preserves UTF-8 BOMs and rejects NULs anywhere,
// including beyond the prefix checked by the interactive Read tool.
export async function componentText(file: string, stat: fs.Stats): Promise<string | undefined> {
  return componentContent(await readTextCached(file, stat))
}

export function componentContent({ content, binary, encoding }: CachedText): string | undefined {
  if (binary || content.includes('\0') || encoding === 'utf16le' || encoding === 'utf16be') return
  return encoding === 'utf8bom' ? '\ufeff' + content : content
}

// Explicit manifest roots can still point inside a dependency. Only
// implicit traversal skips installed packages and Git metadata.
export const SKIPPED_DIRECTORIES = ['.git', 'node_modules']
export function skipComponentDirectory(name: string): boolean {
  return SKIPPED_DIRECTORIES.includes(name)
}

export type ComponentResources = Record<string, { text: string; source: string }>

/** One visible line per component that could not be published as a whole. */
export function skippedComponent(what: string, reason: unknown): void {
  console.warn(`[sync] Skipped ${what}: ${errorText(reason)}`)
}

// Never expose a partial set when a directory fails or exceeds its limits.
// The root itself may be a link (an installed skill); links inside it are not followed.
export async function componentResources(
  root: string,
  entrypoint?: string,
  budget?: ResourceBudget,
  previous?: Promise<void>,
): Promise<{ files: ComponentResources; bytes: number }> {
  const result: ComponentResources = {}
  let bytes = 0
  let accepted = 0
  let count = 0
  const files: string[] = []
  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && skipComponentDirectory(entry.name)) continue
      if (dir === root && entrypoint && entry.name.toLowerCase() === entrypoint.toLowerCase()) continue
      const source = path.join(dir, entry.name)
      const relative = path.relative(root, source).split(path.sep).join('/')
      if (entry.isSymbolicLink() || !isPublishableResource(relative)) continue
      if (++count > COMPONENT_MAX_ENTRIES) throw new Error(`more than ${COMPONENT_MAX_ENTRIES} entries`)
      if (entry.isDirectory()) await walk(source)
      else if (entry.isFile()) files.push(relative)
    }
  }
  try {
    // A component over the entry limit publishes no resources. Validate
    // the bounded list first, before opening any of its files.
    await walk(root)
    for (const relative of files.sort()) {
      const source = path.join(root, relative)
      const stat = await fs.promises.lstat(source)
      if (!stat.isFile() || stat.size > COMPONENT_MAX_FILE_BYTES) continue
      // Cap speculative text at 256 KiB per reader. A large folder waits
      // for earlier reservations before it can occupy the rest of the batch.
      if (previous && bytes + stat.size > 256 * 1024) {
        await previous
        previous = undefined
      }
      const text = await componentText(source, stat)
      if (text === undefined) continue
      bytes += Buffer.byteLength(text)
      if (bytes > COMPONENT_MAX_BYTES) throw new Error(`more than ${COMPONENT_MAX_BYTES} bytes of text`)
      accepted++
      if (budget && !budget.canFit(bytes, accepted)) throw new Error('publication resource budget exhausted')
      result[relative] = { text, source }
    }
  } catch (error) {
    skippedComponent(`resources of ${root}`, error)
    return { files: {}, bytes: 0 }
  }
  return { files: result, bytes }
}

// Read in bounded batches, then allocate the shared budget in path order.
// Neither I/O latency nor a rejected component changes the next one's priority.
export async function attachSkillResources(
  skills: Record<string, string>,
  sources: Record<string, string>,
  budget: ResourceBudget,
  prefix = 'skills/',
): Promise<void> {
  const keys = Object.keys(skills).filter(key => key.includes('/')).sort()
  const width = 16
  for (let i = 0; i < keys.length; i += width) {
    // Permit four large sets in flight. Small resources can still use
    // all 16 readers. The ordered commits release completed sets promptly.
    const turns: Promise<void>[] = []
    let previous = Promise.resolve()
    for (const key of keys.slice(i, i + width)) {
      const file = sources[prefix + key]!
      const root = path.dirname(file)
      const read = componentResources(root, path.basename(file), budget, turns.at(-4))
      previous = previous.then(async () => {
        const { files, bytes } = await read
        const entries = Object.entries(files)
        if (!budget.reserve(bytes, entries.length)) {
          skippedComponent(`resources of ${root}`, 'publication resource budget exhausted')
          return
        }
        const dir = path.posix.dirname(key)
        const added: string[] = []
        for (const [relative, resource] of entries) {
          const target = dir + '/' + relative
          if (Object.hasOwn(skills, target)) continue
          added.push(target)
          skills[target] = resource.text
          sources[prefix + target] = resource.source
        }
        if (added.length && budget instanceof PublicationBudget) budget.record(skills, added)
      })
      turns.push(previous)
    }
    await previous
  }
}
