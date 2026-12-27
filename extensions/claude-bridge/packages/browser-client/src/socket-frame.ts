// One UTF-16 code unit costs 1..3 UTF-8 bytes (a surrogate pair costs 4).
// Only encode when the bounds straddle the actual byte budget.
export function fits(text: string, limit: number): boolean {
  return text.length <= limit && (text.length * 3 <= limit || new TextEncoder().encode(text).length <= limit)
}
export function hostFrame(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const f = value as Record<string, unknown>
  if (f.kind === 'invoke-human-wait') return Number.isSafeInteger(f.id) && (f.id as number) > 0
    && typeof f.generation === 'string' && !!f.generation && f.generation.length <= 128
    && typeof f.waiting === 'boolean'
  if (f.kind === 'invoke-reply') return Number.isSafeInteger(f.id) && (f.id as number) > 0
    && typeof f.ok === 'boolean' && (f.generation === undefined || typeof f.generation === 'string')
  return f.kind === 'event' && typeof f.channel === 'string' && f.channel.length <= 256
    && (f.args === undefined || Array.isArray(f.args))
}
