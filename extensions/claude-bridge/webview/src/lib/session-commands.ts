import { SLASH_COMMANDS, type SlashCommand } from '../components/chat-header/slash-commands'
import type { AgentEngineInfo } from '../../shared/types'

interface SkillRow { name: string; source?: string; description?: string; displayName?: string; argumentHint?: string }

export function skillCommands(list: SkillRow[]): SlashCommand[] {
  interface Raw { name: string; source: string; description: string; displayName?: string; argumentHint?: string }
  const raws: Raw[] = list.map((s: SkillRow) => ({
    name: String(s.name),
    source: typeof s.source === 'string' ? s.source : 'user',
    description: s.description || '',
    displayName: typeof s.displayName === 'string' ? s.displayName : undefined,
    argumentHint: typeof s.argumentHint === 'string' ? s.argumentHint : undefined,
  }))

  function canonicalName(r: Raw): string | null {
    if (!r.source.startsWith('plugin:')) return null
    const pluginName = r.source.slice('plugin:'.length)
    const slug = r.name.replace(/\//g, ':')
    return `${pluginName}:${slug}`
  }
  function shortName(r: Raw): string | null {
    if (!r.source.startsWith('plugin:')) return r.displayName ?? r.name
    return r.displayName ?? null
  }

  // Tally displayName collisions among plugin rows so we can fall back to
  // the canonical form for the duplicates.
  const shortCount = new Map<string, number>()
  for (const r of raws) {
    const sh = shortName(r)
    if (sh) shortCount.set(sh, (shortCount.get(sh) ?? 0) + 1)
  }

  return raws.map(r => {
    const isPlugin = r.source.startsWith('plugin:')
    const pluginName = isPlugin ? r.source.slice('plugin:'.length) : ''
    const sh = shortName(r)
    const canon = canonicalName(r)
    let slashName: string
    if (isPlugin) {
      // Collision → use canonical `/<plugin>:<slug>` for unambiguous
      // routing. Otherwise prefer the short frontmatter name, falling
      // back to canonical if the plugin didn't supply one.
      slashName = sh && (shortCount.get(sh) ?? 0) > 1
        ? `/${canon}`
        : `/${sh ?? canon}`
    } else {
      slashName = `/${sh}`
    }
    let description = isPlugin
      ? `(${pluginName}) ${r.description || 'Plugin skill'}`
      : (r.description || 'User skill')
    if (r.argumentHint) description += ` (${r.argumentHint})`
    return { name: slashName, description }
  })
}

/** This is also the conversation menu's allowlist; server administration stays out. */
export function chatCommands(info: AgentEngineInfo, skills: SlashCommand[] = []): SlashCommand[] {
  const allowed = new Set(info.chatCommands ?? [])
  const builtIns = new Set(SLASH_COMMANDS.map(command => command.name))
  return [
    ...SLASH_COMMANDS.filter(command => allowed.has(command.name)),
    ...(info.supportsUserCommands ? skills.filter(command => !builtIns.has(command.name)) : []),
  ]
}
