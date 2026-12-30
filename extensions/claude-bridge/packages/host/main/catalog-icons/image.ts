// Only bounded still images leave the host. The page uses an img, never SVG markup.
export const iconLimit = 2 * 1024 * 1024
const side = 2048

function fits(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= side && height <= side
}

function jpegFits(bytes: Buffer): boolean {
  let pos = 2
  while (pos + 9 < bytes.length && bytes[pos] === 255) {
    const marker = bytes[pos + 1]
    if (marker === 255) { pos++; continue }
    const length = bytes.readUInt16BE(pos + 2)
    if (length < 2 || pos + 2 + length > bytes.length) return false
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return length >= 8 && fits(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 7))
    }
    pos += 2 + length
  }
  return false
}

function staticSvg(bytes: Buffer): boolean {
  if (bytes.length > 256 * 1024) return false
  const text = bytes.toString('utf8').trim().replace(/^<\?xml\s[^?]*\?>\s*/i, '')
  if (!/^<svg[\s>]/.test(text) || !/<\/svg>$|\/>$/.test(text)) return false
  // Exclude active content, external references and expensive effects. Internal
  // gradients and clip paths can use url(#id). No style sheets or entity expansion.
  if (/<[!?]|<\s*[\w-]+:|<\s*\/?(?:script|foreignObject|image|use|a|style|animate\w*|set|filter|fe\w*)\b/i.test(text)) return false
  if (/[\s:](?:on[\w-]+|href|src|style)\s*=|javascript:|url\s*\(\s*[^#]|&#/i.test(text)) return false
  for (const [, value] of text.slice(0, text.indexOf('>')).matchAll(/\s(?:width|height)\s*=\s*["']([^"']+)["']/gi)) {
    if (!/^\d+(?:\.\d+)?(?:px|%)?$/.test(value) || parseFloat(value) > side) return false
  }
  return true
}

export function imageUrl(bytes: Buffer, declared?: string): string | null {
  if (!bytes.length || bytes.length > iconLimit) return null
  let type: string
  if (bytes.length >= 33 && bytes.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    if (bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.includes('acTL')
      || !fits(bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return null
    type = 'image/png'
  } else if (bytes[0] === 255 && bytes[1] === 216 && jpegFits(bytes)) type = 'image/jpeg'
  else if (staticSvg(bytes)) type = 'image/svg+xml'
  else return null
  if (declared && declared !== 'application/octet-stream' && declared.toLowerCase().replace('image/jpg', 'image/jpeg') !== type) return null
  return 'data:' + type + ';base64,' + bytes.toString('base64')
}
