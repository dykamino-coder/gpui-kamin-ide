import type { SyncUserData, SyncProjectData } from '@kamin/bridge-contracts/sync-types'
import { createResourceBudget, SYNC_MAX_BODY_BYTES, SYNC_MAX_NODES } from '@kamin/bridge-contracts/component-limits'

type Snapshot = SyncUserData | SyncProjectData
type Files = Record<string, string>

// The server counts each value, including containers and the extra source
// path paired with each resource. Object properties with undefined disappear.
function nodes(value: unknown): number {
  if (!value || typeof value !== 'object') return 1
  let count = 1
  for (const child of Object.values(value)) {
    if (child !== undefined || Array.isArray(value)) count += nodes(child)
  }
  return count
}

// Both maps already contain the component entrypoint, so every added
// property costs one comma in addition to its quoted key, colon and value.
function propertyBytes(key: string, value: string): number {
  return Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(value)) + 2
}

// Preserve hooks, settings and plugin code. When even the entrypoints are
// over budget, omit whole skill directories, largest first. Keep their
// provenance in step and never leave a resource without its entrypoint.
function reduceSkills(data: Snapshot, bytes: number, count: number): string[] {
  const groups = []
  for (const { skills, componentSources } of [data, ...Object.values(data.plugins ?? {})]) {
    const roots = new Map<string, string[]>()
    for (const key of Object.keys(skills)) {
      const root = key.split('/', 1)[0]!
      if (!roots.has(root)) roots.set(root, [])
      roots.get(root)!.push(key)
    }
    for (const [root, keys] of roots) {
      let size = 0
      let entries = 0
      for (const key of keys) {
        size += propertyBytes(key, skills[key]!)
        entries++
        const path = 'skills/' + key
        if (componentSources?.[path] !== undefined) {
          size += propertyBytes(path, componentSources[path])
          entries++
        }
      }
      groups.push({ root, keys, skills, componentSources, size, entries })
    }
  }
  const omitted: string[] = []
  for (const group of groups.sort((a, b) => b.size - a.size)) {
    if (bytes <= SYNC_MAX_BODY_BYTES && count <= SYNC_MAX_NODES) break
    for (const key of group.keys) {
      delete group.skills[key]
      delete group.componentSources?.['skills/' + key]
    }
    bytes -= group.size
    count -= group.entries
    omitted.push(group.root)
  }
  // Property sizes include commas. Recheck the actual wire before sending.
  return omitted
}

export class PublicationBudget {
  omitted: string[] = []
  private readonly limits = createResourceBudget()
  readonly reserve = this.limits.reserve
  readonly canFit = this.limits.canFit
  private groups = new Map<Files, string[][]>()

  record(files: Files, keys: string[]): void {
    const groups = this.groups.get(files) ?? []
    groups.push(keys)
    this.groups.set(files, groups)
  }

  // Usually a single serialization suffices. Only oversized uploads need
  // per-group wire accounting for escaping, path lengths and node overhead.
  serialize(data: Snapshot): string {
    const body = JSON.stringify(data)
    let bytes = Buffer.byteLength(body)
    // Even the shortest array of single-digit values needs two bytes per child.
    let count = bytes < SYNC_MAX_NODES * 2 ? 0 : nodes(data)
    if (bytes <= SYNC_MAX_BODY_BYTES && count <= SYNC_MAX_NODES) return body

    const pending = []
    for (const { skills, componentSources } of [data, ...Object.values(data.plugins ?? {})]) {
      if (!componentSources) continue
      for (const keys of this.groups.get(skills) ?? []) {
        let size = 0
        for (const key of keys) {
          size += propertyBytes(key, skills[key]!) + propertyBytes('skills/' + key, componentSources['skills/' + key]!)
        }
        bytes -= size
        count -= keys.length * 2
        pending.push({ skills, componentSources, keys, size })
      }
    }
    if (bytes > SYNC_MAX_BODY_BYTES || count > SYNC_MAX_NODES) {
      for (const { skills, componentSources, keys } of pending) {
        for (const key of keys) {
          delete skills[key]
          delete componentSources['skills/' + key]
        }
      }
      this.omitted = reduceSkills(data, bytes, count)
      const reduced = JSON.stringify(data)
      if (Buffer.byteLength(reduced) <= SYNC_MAX_BODY_BYTES && nodes(data) <= SYNC_MAX_NODES) return reduced
      throw new Error('Sync snapshot exceeds server limits even without optional skills')
    }
    for (const { skills, componentSources, keys, size } of pending) {
      if (bytes + size <= SYNC_MAX_BODY_BYTES && count + keys.length * 2 <= SYNC_MAX_NODES) {
        bytes += size
        count += keys.length * 2
        continue
      }
      console.warn('[sync] Skipped skill resources exceeding the server upload limit:', keys[0])
      for (const key of keys) {
        delete skills[key]
        delete componentSources['skills/' + key]
      }
    }
    return JSON.stringify(data)
  }
}
