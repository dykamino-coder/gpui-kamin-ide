// Buffer.from tolerates malformed input. Check the alphabet, final padding and
// quantum length first. Repeating a four-character group over a large upload
// exhausts V8's regexp stack, whereas one character class scans in constant space.
export function isBase64(value: unknown, maxLength = Infinity): value is string {
  return typeof value === 'string' && value.length <= maxLength &&
    value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value)
}
