import path from 'node:path'
import { isPublishableResource } from '@kamin/bridge-contracts/component-limits'

export function isSkill(file: string): boolean {
  return path.basename(file).toLowerCase() === 'skill.md'
}

/** Group synchronized files once, retaining traversal order. A nested skill
 * is a resource of the outermost skill, even if it precedes its entrypoint. */
export function componentIndex(root: string, files: string[], kind: 'commands' | 'skills') {
  const candidates: string[] = []
  const resourcesByFolder = new Map<string, string[]>()
  const allowed = (base: string, file: string) =>
    isPublishableResource(path.relative(base, file).split(path.sep).join('/'))
  if (kind === 'commands') {
    for (const file of files) if (file.endsWith('.md') && allowed(root, file)) candidates.push(file)
    return { candidates, resourcesByFolder }
  }

  const folders = new Set(files.filter(isSkill).map((file) => path.dirname(file)))
  const owners = new Map<string, string | undefined>()
  function owner(dir: string): string | undefined {
    if (owners.has(dir)) return owners.get(dir)
    const parent = path.dirname(dir)
    const outer = dir === root || parent === dir ? undefined : owner(parent)
    const result = outer ?? (folders.has(dir) ? dir : undefined)
    owners.set(dir, result)
    return result
  }
  for (const file of files) {
    const dir = path.dirname(file)
    const folder = owner(dir)
    if ((isSkill(file) && dir === folder) || (dir === root && file.endsWith('.md'))) candidates.push(file)
    if (!folder || !allowed(folder, file)) continue
    const group = resourcesByFolder.get(folder)
    if (group) group.push(file)
    else resourcesByFolder.set(folder, [file])
  }
  return { candidates, resourcesByFolder }
}
