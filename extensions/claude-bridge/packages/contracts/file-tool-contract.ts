/** Numeric bounds shared by MCP discovery, the gateway and both client hosts. */
export const READ_TEXT_BYTES = 256 * 1024
export const READ_MEDIA_BYTES = 256 * 1024
export const READ_LINE_LIMIT = 2000
export const READ_LINE_LENGTH = 2000
export const GLOB_LIST_LIMIT = 50_000
export const GLOB_DISPLAY_LIMIT = 100

const nonnegative = { type: 'integer', minimum: 0 } as const
export const READ_LINES = {
  offset: { ...nonnegative, description: 'First line, starting at 1. Zero also starts at the first line.' },
  limit: { type: 'integer', minimum: 1, description: 'Number of text lines to return.' },
} as const
export const READ_MEDIA = {
  byte_offset: { ...nonnegative, description: 'First byte of a bridge-media:// or bridge-upload:// attachment, starting at 0.' },
  byte_limit: {
    type: 'integer',
    minimum: 1,
    maximum: READ_MEDIA_BYTES,
    description: 'Maximum attachment bytes: bridge-media:// returns base64; bridge-upload:// returns UTF-8 text.',
  },
} as const
export const GREP_RANGES = {
  '-A': { ...nonnegative, description: 'Lines after each match in content mode.' },
  '-B': { ...nonnegative, description: 'Lines before each match in content mode.' },
  '-C': { ...nonnegative, description: 'Alias for context. Takes precedence over context.' },
  context: { ...nonnegative, description: 'Lines before and after matches in content mode. Overrides -A and -B.' },
  head_limit: { ...nonnegative, description: 'Page size in lines or entries. Zero disables pagination.' },
  offset: { ...nonnegative, description: 'Number of lines or entries to skip before applying head_limit.' },
} as const

type Bounds = Record<string, { minimum: number; maximum?: number }>
export function rangeError(input: Record<string, unknown>, fields: Bounds): string | undefined {
  for (const key in fields) {
    const value = input[key]
    if (value === undefined) continue
    const { minimum, maximum } = fields[key]!
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < minimum ||
      (maximum !== undefined && value > maximum)
    ) {
      if (maximum !== undefined) return key + ' must be an integer from ' + minimum + ' to ' + maximum
      return key + (minimum ? ' must be a positive integer' : ' must be a non-negative integer')
    }
  }
}
