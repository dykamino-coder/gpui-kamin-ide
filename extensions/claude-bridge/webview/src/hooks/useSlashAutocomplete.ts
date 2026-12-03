import { useState, useCallback } from 'preact/hooks'
import type { SlashCommand } from '../components/chat-header/slash-commands'
import { installedSkills } from '../signals/ui'
import { engineInfo } from '../signals/agent'
import { activeTabId, tabs } from '../signals/tabs'

// Cache both snapshots: switching engines must replace the native catalog even
// when the installed skills have not changed.
let cachedBuiltInsRef: readonly SlashCommand[] | null = null
let cachedSkillsRef: SlashCommand[] | null = null
const EMPTY_COMMANDS: readonly SlashCommand[] = []
let cachedMerged: SlashCommand[] = []
function getMergedCommands(builtIns: readonly SlashCommand[], skills: SlashCommand[]): SlashCommand[] {
  if (cachedBuiltInsRef === builtIns && cachedSkillsRef === skills) return cachedMerged
  cachedBuiltInsRef = builtIns
  cachedSkillsRef = skills
  const builtInSet = new Set(builtIns.map((c) => c.name))
  const dedup = skills.filter((s) => !builtInSet.has(s.name))
  cachedMerged = [...builtIns, ...dedup]
  return cachedMerged
}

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
  const [state, setState] = useState<SlashAutocompleteState>({
    visible: false,
    query: '',
    matches: [],
    selectedIndex: -1,
  })

  const onInput = useCallback((value: string) => {
    if (!value.startsWith('/') || value.includes('\n')) {
      setState({ visible: false, query: '', matches: [], selectedIndex: -1 })
      return
    }

    const query = value.toLowerCase()
    const tab = tabs.value.find((tab) => tab.id === activeTabId.value)
    const builtIns = engineInfo(tab?.engine).slashCommands ?? EMPTY_COMMANDS
    const all = getMergedCommands(builtIns, installedSkills.value)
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
  }, [])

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
