// Node's UTF-8 conversion replaces lone surrogate halves with U+FFFD.
// Reject them before a path can resolve to a different file or text is lost.
export function invalidUnicode(value: string): boolean {
  return /[\uD800-\uDFFF]/u.test(value)
}

export function pathError(value: unknown, key: 'file_path' | 'path'): string | undefined {
  if (key === 'path' && (value === undefined || value === '')) return
  if (key === 'file_path' && !value) return 'file_path is required'
  if (typeof value !== 'string') return key + ' must be a string'
  if (invalidUnicode(value)) return key + ' contains invalid Unicode'
  if (value.includes('\0')) return key + ' contains a NUL character'
}
