//! Filter only malformed records. Extension values and unknown fields are opaque.
import { type Fields, type Repair, record } from "../store-recovery.js"

type Check = (v: unknown, key: string) => boolean
function filter(data: Fields, key: string, keep: Check, invalid: () => void): void {
  const map = data[key]
  if (!record(map)) { invalid(); data[key] = {}; return }
  for (const [k, value] of Object.entries(map)) {
    if (!keep(value, k)) { invalid(); Reflect.deleteProperty(map, k) }
  }
}

function rows(data: Fields, key: string, keep: (row: Fields) => boolean, invalid: () => void): void {
  const items = data[key]
  if (!Array.isArray(items)) { invalid(); data[key] = []; return }
  data[key] = items.filter((row: unknown) => {
    if (record(row) && keep(row)) return true
    invalid()
    return false
  })
}

export const repairSessions: Repair = (data, invalid) => {
  rows(data, "projects", p => typeof p.id === "string" && (p.folderPath == null || typeof p.folderPath === "string"), invalid)
  rows(data, "sessions", s => typeof s.id === "string" && typeof s.projectId === "string" && typeof s.name === "string", invalid)
  if (data.activeSessionId != null && typeof data.activeSessionId !== "string") { invalid(); delete data.activeSessionId }
  if ("bridgeImported" in data && typeof data.bridgeImported !== "boolean") { invalid(); delete data.bridgeImported }
}

export const repairWorkspace: Repair = (data, invalid) => {
  if (data.path !== null && typeof data.path !== "string") { invalid(); delete data.path }
}
export const repairPrefs: Repair = (data, invalid) => {
  for (const key of ["backgroundToasts", "skipDeleteConfirm"]) {
    if (key in data && typeof data[key] !== "boolean") { invalid(); Reflect.deleteProperty(data, key) }
  }
}

export const repairConfig: Repair = (data, invalid) => {
  filter(data, "values", (_, k) => !!k, invalid)
}
export const repairGlobal: Repair = (data, invalid) => {
  filter(data, "byExt", record, invalid)
}
export const repairSecrets: Repair = (data, invalid) => {
  repairGlobal(data, invalid)
  if (record(data.byExt)) for (const id of Object.keys(data.byExt)) filter(data.byExt, id, v => typeof v === "string", invalid)
}
export const repairFolders: Repair = (data, invalid) => {
  filter(data, "byFolder", record, invalid)
  if (record(data.byFolder)) for (const id of Object.keys(data.byFolder)) filter(data.byFolder, id, record, invalid)
}
export const repairPanels: Repair = (data, invalid) => {
  filter(data, "byFolder", Array.isArray, invalid)
  if (record(data.byFolder)) for (const id of Object.keys(data.byFolder)) {
    rows(data.byFolder, id, row => typeof row.viewType === "string" && typeof row.title === "string", invalid)
  }
}
