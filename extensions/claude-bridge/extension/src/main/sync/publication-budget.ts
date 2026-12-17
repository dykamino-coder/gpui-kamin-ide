import type { SyncUserData, SyncProjectData } from '@kamin/bridge-host/shared/sync-types'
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

export class PublicationBudget {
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
      throw new Error('Sync snapshot exceeds server limits even without optional skill resources')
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
