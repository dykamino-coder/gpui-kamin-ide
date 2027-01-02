import { useState, useCallback, useEffect, useMemo, useRef } from 'preact/hooks'
import { commandList, enterInCommands, moveInCommands, type CommandList } from '@kamin/bridge-client/composer'
import { type SlashCommand } from '../components/chat-header/slash-commands'
import { activeTabId, tabs } from '../signals/tabs'
import { engineInfo } from '../signals/agent'
import { chatCommands, skillCommands } from '../lib/session-commands'
import { useBridge } from './useBridge'

export interface SlashAutocompleteState {
  visible: boolean
  query: string
  matches: SlashCommand[]
  selectedIndex: number
}

const CLOSED: CommandList<SlashCommand> = { typed: '', matches: [], selected: -1, chosen: false }

export interface SlashAutocompleteHandlers {
  onInput: (value: string) => void
  /** True when the list took the key; Enter on a name typed in full is not its key. */
  onKeyDown: (e: KeyboardEvent) => boolean
  selectIndex: (index: number) => void
  applySelected: () => string | null
  hide: () => void
}

export function useSlashAutocomplete(): [SlashAutocompleteState, SlashAutocompleteHandlers] {
  const bridge = useBridge()
  const tabId = activeTabId.value
  const engine = tabs.value.find((tab) => tab.id === tabId)?.engine
  const info = engineInfo(engine)
  const [skills, setSkills] = useState<{
    tabId: string
    commands: SlashCommand[]
  } | null>(null)
  const request = useRef(0)
  const pending = useRef(false)
  const refreshSkills = useCallback(() => {
    if (pending.current) return
    const seq = ++request.current
    if (!tabId || !info.supportsUserCommands) {
      setSkills(null)
      return
    }
    pending.current = true
    bridge
      .listSkills(tabId)
      .then((rows) => {
        if (seq === request.current) setSkills({ tabId, commands: skillCommands(rows) })
      })
      .catch(() => {
        if (seq === request.current) setSkills(null)
      })
      .finally(() => {
        if (seq === request.current) pending.current = false
      })
  }, [bridge, tabId, info.supportsUserCommands])
  useEffect(() => {
    const reload = () => {
      request.current++
      pending.current = false
      setSkills(null)
      setList(CLOSED)
      refreshSkills()
    }
    reload()
    const unsubscribe = bridge.onWorkspaceFolderChanged?.(reload)
    return () => {
      unsubscribe?.()
      request.current++
      pending.current = false
    }
  }, [tabId, engine, info.supportsUserCommands])
  const [list, setList] = useState(CLOSED)

  const all = useMemo(() => chatCommands(info, skills?.tabId === tabId ? skills.commands : []), [info, skills, tabId])

  const onInput = useCallback(
    (value: string) => {
      if (value.startsWith('/') && !value.includes('\n') && !list.typed) refreshSkills()
      setList((open) => commandList(value, all, open) ?? CLOSED)
    },
    [all, list.typed, refreshSkills],
  )

  // The list as it is now: a key may have closed it since the commands came.
  useEffect(() => {
    setList((open) => (open.typed && commandList(open.typed, all, open)) || CLOSED)
  }, [skills])

  const selectIndex = useCallback((selected: number) => {
    setList((open) => ({ ...open, selected }))
  }, [])

  const applySelected = useCallback((): string | null => {
    const name = list.matches[list.selected]?.name
    if (!name) return null
    return name === '/model' ? name + ' ' : name
  }, [list])

  const hide = useCallback(() => {
    setList(CLOSED)
  }, [])

  const visible = list.matches.length > 0
  // Returns true if the key event was handled (should prevent default)
  const onKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      if (!visible) return false
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const step = e.key === 'ArrowDown' ? 1 : -1
        setList((open) => moveInCommands(open, step))
        return true
      }
      if (e.key === 'Tab') return true
      // The InputBar key handler puts `applySelected` into the field for an
      // Enter handled here, and sends the field for one that is not.
      if (e.key === 'Enter') return enterInCommands(list)?.act === 'complete'
      if (e.key === 'Escape') {
        hide()
        return true
      }
      return false
    },
    [list, visible, hide],
  )

  const state = { visible, query: list.typed, matches: list.matches, selectedIndex: list.selected }
  return [state, { onInput, onKeyDown, selectIndex, applySelected, hide }]
}
