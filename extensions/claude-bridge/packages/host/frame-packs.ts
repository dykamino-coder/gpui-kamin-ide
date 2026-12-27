// Small frames of a catch-up go to a page as one message: each message costs
// the host a copy, a serialization and a socket write of its own, and a page
// that connects was sent hundreds of them.
import { PACK_CHARS } from '@kamin/bridge-contracts/message-parts'

/** What is left of `budget` after the characters `value` takes serialized,
 *  about; negative when it takes more. Stops there, so a large frame is not
 *  measured whole. */
export function leftAfter(value: unknown, budget: number = PACK_CHARS): number {
  if (budget < 0) return budget
  if (typeof value === 'string') return budget - value.length - 2
  if (!value || typeof value !== 'object') return budget - 8
  let left = budget - 2
  if (Array.isArray(value)) {
    for (const item of value) if ((left = leftAfter(item, left - 1)) < 0) break
    return left
  }
  for (const key in value) if ((left = leftAfter((value as Record<string, unknown>)[key], left - key.length - 4)) < 0) break
  return left
}