//! Номер публикации независим от activeRevision: переименование тоже меняет список.
import type { KaminProject, KaminSession, SessionsSnapshot } from "../../api/types.js"

interface Change { id: string; index: number; row?: KaminSession; project?: KaminProject }
export interface SessionDelta {
  sequence: number
  activeSessionId: string | null
  activeRevision: number
  delta: Change | null
}
export type SessionFrame = SessionsSnapshot | SessionDelta
export type Listener = (snapshot: SessionsSnapshot, frame: SessionFrame) => void

export function frameFor(snap: SessionsSnapshot, ids?: readonly string[]): SessionFrame {
  if (!ids || ids.length > 1 || snap.sequence === undefined) return snap
  const { sequence, activeSessionId, activeRevision = 0 } = snap
  const id = ids[0]
  let delta: Change | null = null
  if (id !== undefined) {
    const index = snap.sessions.findIndex(s => s.id === id)
    const row = snap.sessions[index]
    delta = { id, index }
    if (row) {
      delta.row = row
      // Проекты неизменны. При добавлении первой сессии он может быть новым.
      const project = snap.projects.find(p => p.id === row.projectId)
      if (project) delta.project = project
    }
  }
  return { sequence, activeSessionId, activeRevision, delta }
}

/** Предыдущий массив мог остаться у слушателя. Не правим его на месте. */
export function applyFrame(previous: SessionsSnapshot | null, frame: SessionFrame): SessionsSnapshot | null {
  if (!("delta" in frame)) return frame
  const { sequence, activeSessionId, activeRevision, delta } = frame
  if (previous?.sequence === undefined || sequence !== previous.sequence + 1) return null
  let { sessions, projects } = previous
  if (delta) {
    const { id, index, row, project } = delta
    if (row ? row.id !== id || index < 0 || !Number.isInteger(index) : index !== -1) return null
    sessions = sessions.slice()
    if (row && sessions[index]?.id === id) sessions[index] = row
    else {
      const from = sessions.findIndex(s => s.id === id)
      if (from >= 0) sessions.splice(from, 1)
      if (index > sessions.length) return null
      if (row) sessions.splice(index, 0, row)
    }
    if (row && project && !projects.some(p => p.id === project.id)) projects = [...projects, project]
  }
  return { sequence, activeSessionId, activeRevision, sessions, projects }
}
