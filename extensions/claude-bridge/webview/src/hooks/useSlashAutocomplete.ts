import { useState, useCallback, useEffect, useRef } from 'preact/hooks'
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

export interface SlashAutocompleteHandlers {
  onInput: (value: string) => void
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
      setState({ visible: false, query: '', matches: [], selectedIndex: -1 })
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
  const [state, setState] = useState<SlashAutocompleteState>({
    visible: false,
    query: '',
    matches: [],
    selectedIndex: -1,
  })

  const onInput = useCallback(
    (value: string) => {
      if (!value.startsWith('/') || value.includes('\n')) {
        setState({ visible: false, query: '', matches: [], selectedIndex: -1 })
        return
      }

      const query = value.toLowerCase()
      if (!state.query) refreshSkills()
      const all = chatCommands(info, skills?.tabId === tabId ? skills.commands : [])

      // Match against full name OR the short skill slug (trailing segment after
      // the last `:` for plugin-namespaced commands). Lets users type
      // `/env-setup` and still find `/plugin:mcp-pipes@ai-hub:env-setup`.
      const matches =
        value === '/'
          ? all
          : all.filter((c) => {
              const n = c.name.toLowerCase()
              if (n.startsWith(query)) return true
              const colonIdx = n.lastIndexOf(':')
              if (colonIdx > 0) {
                const shortSlug = '/' + n.slice(colonIdx + 1)
                if (shortSlug.startsWith(query)) return true
              }
              // Also match against the full name as substring (e.g. user types
              // `/test-generate` → matches `/plugin:unit-testing:test-generate`).
              if (n.includes(query.slice(1))) return true
              return false
            })

      if (matches.length === 0) {
        setState({ visible: false, query, matches: [], selectedIndex: -1 })
        return
      }

      setState({ visible: true, query, matches, selectedIndex: 0 })
    },
    [info, skills, tabId, state.query, refreshSkills],
  )

  useEffect(() => {
    if (state.query) onInput(state.query)
  }, [skills])

  const selectIndex = useCallback((index: number) => {
    setState((s) => ({ ...s, selectedIndex: index }))
  }, [])

  const applySelected = useCallback((): string | null => {
    const { matches, selectedIndex } = state
    if (selectedIndex < 0 || selectedIndex >= matches.length) return null
    const cmd = matches[selectedIndex].name
    return cmd === '/model' ? cmd + ' ' : cmd
  }, [state])

  const hide = useCallback(() => {
    setState({ visible: false, query: '', matches: [], selectedIndex: -1 })
  }, [])

  // Returns true if the key event was handled (should prevent default)
  const onKeyDown = useCallback(
    (e: KeyboardEvent): boolean => {
      if (!state.visible) return false

      if (e.key === 'ArrowDown') {
        setState((s) => ({
          ...s,
          selectedIndex: s.matches.length > 0 ? (s.selectedIndex + 1) % s.matches.length : -1,
        }))
        return true
      }
      if (e.key === 'ArrowUp') {
        setState((s) => ({
          ...s,
          selectedIndex:
            s.matches.length > 0 ? (s.selectedIndex <= 0 ? s.matches.length - 1 : s.selectedIndex - 1) : -1,
        }))
        return true
      }
      if (e.key === 'Tab') {
        return true
      }
      // Enter while the autocomplete list is open and a suggestion is highlighted
      // should COMPLETE the input, not send the half-typed message. The InputBar
      // key handler checks `handled` and runs `applySelected` when it sees
      // Enter/Tab here.
      if (e.key === 'Enter' && state.matches.length > 0 && state.selectedIndex >= 0) {
        return true
      }
      if (e.key === 'Escape') {
        hide()
        return true
      }
      return false
    },
    [state.visible, state.matches.length, state.selectedIndex, hide],
  )

  return [state, { onInput, onKeyDown, selectIndex, applySelected, hide }]
}
