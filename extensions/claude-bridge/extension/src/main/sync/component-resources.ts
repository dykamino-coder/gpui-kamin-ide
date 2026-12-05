import fs from 'node:fs'
import path from 'node:path'
import {
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  COMPONENT_MAX_FILE_BYTES,
  createResourceBudget,
  isPublishableResource,
  type ResourceBudget,
} from '../../../../server/src/shared/component-limits'

export type ComponentResources = Record<string, { text: string; source: string }>

/** One visible line per component that could not be published as a whole. */
export function skippedComponent(what: string, reason: unknown): void {
  console.warn(`[sync] Skipped ${what}: ${reason instanceof Error ? reason.message : String(reason)}`)
}

/**
 * Publish one component's bounded text resources with their policy path. Never
 * follows links and never publishes hidden files or key material. Never throws:
 * a component over its limits, over the publication budget, or with an
 * unreadable folder publishes its entrypoint only, with one log line.
 */
export async function componentResources(
  root: string,
  budget: ResourceBudget = createResourceBudget(),
): Promise<ComponentResources> {
  const result: ComponentResources = {}
  let bytes = 0
  let count = 0
  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const source = path.join(dir, entry.name)
      const relative = path.relative(root, source).split(path.sep).join('/')
      if (entry.isSymbolicLink() || !isPublishableResource(relative)) continue
      if (++count > COMPONENT_MAX_ENTRIES) throw new Error(`more than ${COMPONENT_MAX_ENTRIES} entries`)
      if (entry.isDirectory()) await walk(source)
      else if (entry.isFile()) {
        const stat = await fs.promises.stat(source)
        if (stat.size > COMPONENT_MAX_FILE_BYTES) continue
        const buffer = await fs.promises.readFile(source)
        if (buffer.includes(0)) continue
        bytes += buffer.length
        if (bytes > COMPONENT_MAX_BYTES) throw new Error(`more than ${COMPONENT_MAX_BYTES} bytes of text`)
        result[relative] = { text: buffer.toString('utf8'), source }
      }
    }
  }
  try {
    if ((await fs.promises.lstat(root)).isSymbolicLink()) throw new Error('component root is a symbolic link')
    await walk(root)
  } catch (error) {
    skippedComponent(`resources of ${root}`, error)
    return {}
  }
  if (!budget.reserve(bytes, Object.keys(result).length)) {
    skippedComponent(`resources of ${root}`, 'publication resource budget exhausted')
    return {}
  }
  return result
}
