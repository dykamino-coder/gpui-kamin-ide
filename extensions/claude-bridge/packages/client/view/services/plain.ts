//! Надпись служебной строки. Никогда не применять к репликам человека или ответу модели.
export function words(value: string): string {
  const label = value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_:-]+/g, ' ').trim()
  return /^[\p{L} ]{2,70}$/u.test(label)
    ? label[0]!.toUpperCase() + (label === label.toUpperCase() ? label.slice(1).toLowerCase() : label.slice(1)) : ''
}

export function tokenNotice(text: string): string | undefined {
  const count = /^(\d{1,15}) tokens? left\.?$/i.exec(text)?.[1]
  if (count) return Number(count).toLocaleString('en-US') + (Number(count) === 1 ? ' token left' : ' tokens left')
}

const fields = ['summary', 'message', 'description', 'detail', 'reason', 'text', 'content', 'error']

/** Не угадываем смысл произвольных полей, даже внутри строки JSON. */
export function plainNotice(value: unknown, fallback = 'System update', depth = 0): string {
  if (depth > 4 || !value) return fallback
  if (Array.isArray(value)) return plainNotice(value[0], fallback, depth + 1)
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of fields) {
      const text = plainNotice(obj[key], '', depth + 1)
      if (text) return text
    }
    return typeof obj.type === 'string' && words(obj.type) || fallback
  }
  if (typeof value !== 'string') return fallback
  const raw = value.slice(0, 8192).replace(/\x1b\[[0-9;]*m/g, '').trim()
  if (/^(?:\{|\[\s*["{[])/.test(raw)) {
    try { return plainNotice(JSON.parse(raw), fallback, depth + 1) } catch { return fallback }
  }
  const body = raw
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<(?:id|[\w:-]+[-_:]id|timestamp|priority|sender|usage|output-file)\b[^>]*>[^<]*<\/[^>]+>/gi, ' ')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/^\s*(?:\[[^\]\n]+\]\s*|[A-Z][A-Z_]+:\s*)+/g, '')
    .replace(/\b(?:content|message|text)\s*=\s*/gi, ' ')
    .replace(/\b[\w.-]{1,64}\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/g, ' ')
    .replace(/\b(?:(?:[\w-]+[-_])?id|timestamp|priority|sender|request[_-]id)[ :#]+[\w.:/-]+/gi, ' ')
    .replace(/\b(?:\d{4}-\d\d-\d\d[T ][\d:.+Z-]+|[a-f0-9-]{12,}|[\w-]*[a-f0-9]{16,}|MESSAGE_PRIORITY_\w+)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim()
  if (body !== raw && /^[{[]/.test(body)) return plainNotice(body, fallback, depth + 1)
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*[_-][a-z0-9_-]*\d[a-z0-9_-]{7,}$/i.test(body)) return fallback
  if (/[<>{}\[\]]|(?:^|\s)[\w.-]+=/u.test(body) || !/\p{L}/u.test(body)) return fallback
  if (/^[\w-]+$/.test(body) && /_/.test(body)) return words(body) || fallback
  return tokenNotice(body) ?? (body.length > 155 ? body.slice(0, 152).trimEnd() + '…' : body)
}
