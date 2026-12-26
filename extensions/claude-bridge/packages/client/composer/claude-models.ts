/** Default model for a Claude chat without a selected model. */
export const DEFAULT_MODEL_ID = 'claude-opus-5-6'

/** Keep historical ids readable without offering superseded choices. */
export function previousClaudeFamily(value?: string): 'Opus' | 'Sonnet' | undefined {
  const family = value && /^(?:claude[- ])?(opus|sonnet)[- ]5[-.]5(?=$|[-[ (])/i.exec(value.trim())?.[1]
  return family ? (family.toLowerCase() === 'opus' ? 'Opus' : 'Sonnet') : undefined
}

export function isPreviousClaudeModel(id: string): boolean {
  return previousClaudeFamily(id) !== undefined
}

/** Claude selector fallback until the connected driver reports its catalog. */
export const CLAUDE_MODELS = Object.freeze(([
  ['claude-opus-5-6', 'Opus 5.6', 'fa-gem', 'Default for new sessions, 1M-token context'],
  ['claude-sonnet-5-6', 'Sonnet 5.6', 'fa-feather', 'Latest Sonnet, 1M-token context'],
  ['claude-haiku-5-5', 'Haiku 5.5', 'fa-bolt', 'Fastest, 1M-token context'],
  ['claude-fable-5-2', 'Fable 5.2', 'fa-book-open', 'Complex, long-running work, 1M-token context; access depends on account'],
] as const).map(([id, displayName, icon, description]) => ({
  id,
  model: id,
  displayName,
  description,
  icon,
  isDefault: id === DEFAULT_MODEL_ID,
  defaultReasoningEffort: id === 'claude-opus-5-6' || id === 'claude-sonnet-5-6' ? 'medium' : 'high',
  reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  capacity: {
    windowTokens: 1_000_000,
    reserveTokens: 20_000,
    requestInputLimitTokens: null,
    compact: 'command',
    automaticCompaction: 'unproven',
    source: 'catalog',
  } as const,
})))
