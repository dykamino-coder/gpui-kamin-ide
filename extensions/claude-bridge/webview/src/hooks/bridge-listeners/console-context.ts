// Old servers send already formatted scrollback, with CRLF and indentation.
// A log frame can end anywhere, even in the marker. Keep only a possible
// delimiter, never the hidden text. This is display filtering only.
const marker = '<!-- bridge-context hmac='
const open = '<bridge-context>'
const close = '</bridge-context>'

function tail(text: string, tag: string): string {
  for (let i = Math.min(text.length, tag.length - 1); i; i--)
    if (text.endsWith(tag.slice(0, i))) return tag.slice(0, i)
  return ''
}

export class ConsoleContext {
  private pending = ''
  private depth = 0

  read(chunk: string, log: boolean): string {
    let text = this.pending + chunk
    this.pending = ''
    let out = ''
    while (text) {
      if (this.depth) {
        const tag = /<\/?bridge-context>/.exec(text)
        if (!tag) {
          this.pending = tail(text, open) || tail(text, close)
          break
        }
        this.depth += tag[0] === open ? 1 : -1
        text = text.slice(tag.index + tag[0].length)
        continue
      }
      const at = text.indexOf(marker)
      if (at < 0) {
        // A live interactive prompt must echo even a single '<' immediately.
        this.pending = log ? tail(text, marker) : ''
        return out + text.slice(0, text.length - this.pending.length)
      }
      out += text.slice(0, at)
      text = text.slice(at)
      const header = /^<!-- bridge-context hmac=[a-f0-9]{64} length=\d+ -->\r?\n[ \t]*<bridge-context>/.exec(text)
      if (!header) {
        if (text.length < 160 && !text.includes(open) && !text.includes(close)) {
          this.pending = text
          break
        }
        out += marker
        text = text.slice(marker.length)
        continue
      }
      this.depth = 1
      text = text.slice(header[0].length)
    }
    return out
  }

  get incomplete() { return !!this.depth || !!this.pending }
}
