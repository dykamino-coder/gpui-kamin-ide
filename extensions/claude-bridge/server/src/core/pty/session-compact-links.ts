import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { warnLog } from '../logging'

// ── Персист цепочки компактов: old conversationId → new ─────────────────
// Живёт дольше PTY: после смерти сессии холодный резюм по старому id обязан
// дойти до新ейшего файла цепочки.
const COMPACT_LINKS_PATH = path.join(os.homedir(), '.claude', 'open-claude-bridge', 'compact-links.json')
const COMPACT_LINKS_CAP = 500

export function recordCompactLink(oldId: string, newId: string): void {
  try {
    let links: Record<string, string> = {}
    try {
      links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    } catch {
      /* first write */
    }
    links[oldId] = newId
    const keys = Object.keys(links)
    if (keys.length > COMPACT_LINKS_CAP) {
      for (const k of keys.slice(0, keys.length - COMPACT_LINKS_CAP)) delete links[k]
    }
    fs.mkdirSync(path.dirname(COMPACT_LINKS_PATH), { recursive: true })
    // tmp+rename: рестарт приложения резюмит пачку вкладок разом, параллельные
    // read→modify→write затирали рёбра друг друга (потерянное ребро = резюм
    // устаревшего id = дыра в чате). rename атомарен в пределах каталога.
    const tmp = `${COMPACT_LINKS_PATH}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, JSON.stringify(links))
    fs.renameSync(tmp, COMPACT_LINKS_PATH)
  } catch (err) {
    warnLog('recordCompactLink failed', { err: String(err) })
  }
}

/** Пройти цепочку компактов до свежайшего id (≤10 прыжков, гард циклов). */
export function followCompactLinks(conversationId: string): string {
  try {
    const links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    let current = conversationId
    const seen = new Set<string>([current])
    for (let hop = 0; hop < 10; hop++) {
      const next = links[current]
      if (!next || seen.has(next)) break
      seen.add(next)
      current = next
    }
    return current
  } catch {
    return conversationId
  }
}
