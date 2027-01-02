//! Индекс боковой панели. Статус и название вкладки не меняют состав папок.
import { computed } from '@preact/signals'
import type { SavedSession, TabInfo } from '@kamin/bridge-contracts/types'
import { tabs } from '../../signals/tabs'
import { shellState } from './state'

function append<T>(groups: Map<string, T[]>, cwd: string, item: T) {
  const group = groups.get(cwd)
  if (group) group.push(item)
  else groups.set(cwd, [item])
}

function same<T>(a: T[], b: T[], equal: (x: T, y: T) => boolean) {
  return a.length === b.length && a.every((item, i) => equal(item, b[i]))
}

function expandedFolders() {
  let previous = new Set<string>()
  return computed(() => {
    const folders = shellState.value.expandedProjects
    if (folders.length !== previous.size || folders.some(cwd => !previous.has(cwd))) previous = new Set(folders)
    return previous
  })
}
export const sidebarExpanded = expandedFolders()

function samePlace(a: TabInfo, b: TabInfo) {
  return a.id === b.id && a.cwd === b.cwd && a.conversationId === b.conversationId
}

function sameMark(a: TabInfo, b: TabInfo) {
  return a.conversationId === b.conversationId && a.createdAt === b.createdAt && a.label === b.label &&
    a.sessionTitle === b.sessionTitle && a.color === b.color && a.engine === b.engine && a.asks === b.asks &&
    a.dormant === b.dormant && a.status === b.status && a.error === b.error
}

// Хост может прислать новые объекты даже для прежних строк.
function liveRows() {
  let previous = new Map<string, TabInfo>()
  return computed(() => {
    const next = new Map<string, TabInfo>()
    for (const tab of tabs.value) {
      const old = previous.get(tab.id)
      next.set(tab.id, old && sameMark(old, tab) ? old : tab)
    }
    previous = next
    return next
  })
}
export const sidebarRows = liveRows()

function membership() {
  let previous: TabInfo[] = []
  return computed(() => {
    if (!same(previous, tabs.value, samePlace)) previous = tabs.value
    return previous
  })
}
export const sidebarMembership = membership()

export function sameSaved(a: SavedSession, b: SavedSession) {
  return a.conversationId === b.conversationId && a.label === b.label &&
    a.engine === b.engine && a.lastActivity === b.lastActivity
}

const noHistory: SavedSession[] = []
const noTabs: string[] = []

export type SidebarProject = { cwd: string; ids: string[]; hidden: string[]; history: SavedSession[] }

export function createProjectIndex() {
  let snapshot: SavedSession[] | undefined
  let history = new Map<string, SavedSession[]>()
  const location = new Map<string, string>()
  let previous = new Map<string, { ids: string[]; hidden: string[] }>()
  return (live: TabInfo[], saved: SavedSession[]): SidebarProject[] => {
    if (snapshot !== saved) {
      snapshot = saved
      const groups = new Map<string, SavedSession[]>()
      location.clear()
      for (const chat of saved) {
        if (location.has(chat.conversationId)) continue
        const cwd = chat.cwd || ''
        append(groups, cwd, chat)
        location.set(chat.conversationId, cwd)
      }
      for (const [cwd, chats] of groups) {
        const old = history.get(cwd)
        if (old && same(old, chats, sameSaved)) groups.set(cwd, old)
      }
      history = groups
    }
    const opened = new Map<string, string[]>()
    const hidden = new Map<string, string[]>()
    const seen = new Set<string>()
    for (const tab of live) {
      append(opened, tab.cwd || '', tab.id)
      // Сохранённый чат может открыться в другой папке.
      const id = tab.conversationId
      if (!id || seen.has(id)) continue
      seen.add(id)
      const cwd = location.get(id)
      if (cwd !== undefined) append(hidden, cwd, id)
    }
    const folders = [...new Set([...opened.keys(), ...history.keys()])]
      .filter(cwd => opened.has(cwd) || history.get(cwd)!.length > (hidden.get(cwd)?.length ?? 0))
      .sort((a, b) => !a ? -1 : !b ? 1 : Number(opened.has(b)) - Number(opened.has(a)) || a.localeCompare(b))
    const next = new Map<string, { ids: string[]; hidden: string[] }>()
    const projects = folders.map(cwd => {
      const old = previous.get(cwd)
      const ids = opened.get(cwd) ?? noTabs
      const excluded = hidden.get(cwd) ?? noTabs
      const group = {
        ids: old && same(old.ids, ids, Object.is) ? old.ids : ids,
        hidden: old && same(old.hidden, excluded, Object.is) ? old.hidden : excluded,
      }
      next.set(cwd, group)
      return { cwd, ...group, history: history.get(cwd) ?? noHistory }
    })
    previous = next
    return projects
  }
}
