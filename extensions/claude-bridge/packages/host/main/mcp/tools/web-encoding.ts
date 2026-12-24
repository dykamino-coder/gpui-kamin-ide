// The text of a fetched page. A page names its encoding in a byte order mark,
// in Content-Type or in its own first bytes; reading every page as UTF-8 turned
// windows-1251, Shift_JIS or GB pages into replacement characters.
// https://html.spec.whatwg.org/multipage/parsing.html#determining-the-character-encoding

/** HTML names its encoding within its first 1024 bytes. */
const HEAD_BYTES = 1024

function declared(head: Buffer, contentType: string): string | undefined {
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le'
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be'
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return 'utf-8'
  const header = /charset\s*=\s*["']?([^\s"';,]+)/i.exec(contentType)?.[1]
  if (header) return header
  const start = head.toString('latin1', 0, HEAD_BYTES)
  const own = /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)/i.exec(start)?.[1]
    ?? (contentType.includes('html') ? /<meta[^>]*\scharset\s*=\s*["']?\s*([^\s"'>;/]+)/i.exec(start)?.[1]
      ?? /<meta[^>]*content\s*=\s*["'][^"'>]*charset=([^\s"'>;]+)/i.exec(start)?.[1] : undefined)
  // Read as ASCII, so it is not UTF-16 whatever it says.
  return own && /^utf-?16/i.test(own) ? 'utf-8' : own
}

export class PageDecoder {
  private decoder: InstanceType<typeof TextDecoder> | undefined
  private head: Uint8Array[] = []
  private size = 0

  constructor(private readonly contentType = '') {}

  write(part: Uint8Array): string {
    if (this.decoder) return this.decoder.decode(part, { stream: true })
    this.head.push(part)
    this.size += part.byteLength
    return this.size < HEAD_BYTES ? '' : this.start()
  }

  /** The rest of the text. `cut`: more was to come, so an unfinished last character is dropped. */
  end(cut = false): string {
    const text = this.decoder ? '' : this.start()
    return cut ? text : text + this.decoder!.decode()
  }

  private start(): string {
    const bytes = Buffer.concat(this.head)
    this.head = []
    try {
      this.decoder = new TextDecoder(declared(bytes, this.contentType) ?? 'utf-8')
    } catch {
      this.decoder = new TextDecoder() // a name no browser knows
    }
    return this.decoder.decode(bytes, { stream: true })
  }
}
