/** Numeric bounds shared by MCP discovery, the gateway and both client hosts. */
export const READ_TEXT_BYTES = 256 * 1024
export const READ_MEDIA_BYTES = 256 * 1024
export const READ_LINE_LIMIT = 2000
export const READ_LINE_LENGTH = 2000
export const GLOB_LIST_LIMIT = 50_000
export const GLOB_DISPLAY_LIMIT = 100

const nonnegative = { type: 'integer', minimum: 0 } as const
export const READ_LINES = {
  offset: nonnegative,
  limit: { type: 'integer', minimum: 1 },
} as const
export const READ_MEDIA = {
  byte_offset: nonnegative,
  byte_limit: { type: 'integer', minimum: 1, maximum: READ_MEDIA_BYTES },
} as const
export const GREP_RANGES = {
  '-A': nonnegative,
  '-B': nonnegative,
  '-C': nonnegative,
  context: nonnegative,
  head_limit: nonnegative,
  offset: nonnegative,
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

export const MEDIA_URI = 'bridge-media://'
export const MESSAGE_FILE_URI = 'bridge-upload://'

/** These two Read targets take bytes. Only the upload reader additionally
 *  needs to keep UTF-8 characters whole. */
export function attachmentRange(input: Record<string, unknown>, uri: typeof MEDIA_URI | typeof MESSAGE_FILE_URI) {
  const invalid = rangeError(input, READ_MEDIA)
  if (invalid) throw new Error('Invalid ' + (uri === MEDIA_URI ? 'media' : 'upload') + ' byte range: ' + invalid)
  if (input.offset !== undefined || input.limit !== undefined)
    throw new Error('Use byte_offset and byte_limit for ' + uri + ' attachments')
  return {
    offset: (input.byte_offset as number | undefined) ?? 0,
    limit: (input.byte_limit as number | undefined) ?? READ_MEDIA_BYTES,
  }
}
