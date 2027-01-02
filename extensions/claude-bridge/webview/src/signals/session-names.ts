import { computed } from '@preact/signals'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { isBrowserHost } from '../lib/webview-api'
import { tabs, ghostPinnedTabs } from './tabs'

/** A chat has only its number until its first title: with its folder that tells
 *  the chats of one project apart and says which project it is. */
function nameOf(title: string | undefined, folder: string | undefined): string {
  if (!title) return folder || 'Session'
  return folder && /^#\d+$/.test(title) ? `${title} ${folder}` : title
}

// What the browser client calls each chat: in the strip, the list, the palette and
// the head of the chat. Keep the distinction at the start, before any of them
// truncates the title. A sleeping pin keeps its id when it wakes up.
export const sessionNames = computed(() => {
  const groups = new Map<string, string[]>()
  function add(name: string, id: string) {
    const group = groups.get(name)
    if (group) group.push(id)
    else groups.set(name, [id])
  }
  for (const tab of tabs.value) add(nameOf(tab.sessionTitle || tab.label, tab.folderName), tab.id)
  for (const pin of ghostPinnedTabs.value) add(nameOf(pin.title, pin.cwd.split('/').pop()), pin.id)
  const names = new Map<string, string>()
  for (const [name, ids] of groups) {
    ids.sort().forEach((id, i) => names.set(id, ids.length === 1 ? name : (i + 1) + ' · ' + name))
  }
  return names
})

/** The chat as its tab calls it: the program draws that tab, or this page does. */
export function chatName(tab: TabInfo): string {
  return (isBrowserHost() ? sessionNames.value.get(tab.id) : tab.name || tab.sessionTitle || tab.folderName) || tab.label
}
