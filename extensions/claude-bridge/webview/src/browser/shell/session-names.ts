import { computed } from '@preact/signals'
import { tabs, ghostPinnedTabs } from '../../signals/tabs'

// Keep the distinction at the start, before either the sidebar or a tab
// truncates the title. A sleeping pin keeps its id when it wakes up.
export const sessionNames = computed(() => {
  const groups = new Map<string, string[]>()
  function add(name: string, id: string) {
    const group = groups.get(name)
    if (group) group.push(id)
    else groups.set(name, [id])
  }
  for (const tab of tabs.value) add(tab.sessionTitle || tab.label || tab.folderName || 'Session', tab.id)
  for (const pin of ghostPinnedTabs.value) add(pin.title || pin.cwd.split('/').pop() || 'Session', pin.id)
  const names = new Map<string, string>()
  for (const [name, ids] of groups) {
    ids.sort().forEach((id, i) => names.set(id, ids.length === 1 ? name : (i + 1) + ' · ' + name))
  }
  return names
})
