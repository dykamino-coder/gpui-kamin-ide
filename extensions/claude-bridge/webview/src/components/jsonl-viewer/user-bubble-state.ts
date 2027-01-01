// The state outlives the virtualized row; the history does not hold the whole text.
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'
const expanded = new Map<string, boolean>()
export function userTextExpanded(key: string): boolean { return expanded.get(key) ?? false }
export function rememberUserText(key: string, value: boolean) { keepLatest(expanded, key, value, 1024) }
