import crypto from 'node:crypto'

/** A command's or flat skill's name in agy, which takes lowercase Latin letters,
 *  digits and single hyphens only (agy 1.6.1). A name in another script keeps
 *  what it can and a mark of its own: two of them must not become one. */
export function antigravityName(relative: string): string {
  const source = relative.replace(/(?:\/SKILL|\/agent)?\.md$/i, '').toLowerCase()
  const plain = source.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (plain && !/[^\p{ASCII}]/u.test(source)) return plain
  const mark = crypto.createHash('sha256').update(source.normalize('NFC')).digest('hex').slice(0, 6)
  return `${plain || 'command'}-${mark}`
}
