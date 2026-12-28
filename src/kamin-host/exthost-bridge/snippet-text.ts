// A snippet as plain text: every tab stop holds its default, and the first one
// is what gets selected. There is no jumping from stop to stop.

type Stop = [from: number, to: number]

export function plainSnippet(source: string, indent = ""): { text: string; stop: Stop } {
  const stops = new Map<number, Stop>()
  let text = ""
  let at = 0
  const take = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at
    const found = pattern.exec(source)?.[0]
    if (found !== undefined) at += found.length
    return found
  }
  const mark = (name: string, from: number): void => {
    const index = Number(name)
    if (Number.isInteger(index) && !stops.has(index)) stops.set(index, [from, text.length])
  }
  const read = (nested: boolean): void => {
    while (at < source.length) {
      const char = source.charAt(at)
      if (nested && char === "}") return
      if (char === "\\" && /[\\$}]/.test(source.charAt(at + 1))) {
        text += source.charAt(at + 1)
        at += 2
      } else if (char !== "$" || !placeholder()) {
        text += char === "\n" ? `\n${indent}` : char
        at++
      }
    }
  }
  const placeholder = (): boolean => {
    const from = text.length
    const simple = take(/\$\w+/y)
    if (simple) {
      mark(simple.slice(1), from)
      return true
    }
    const open = take(/\$\{\w+/y)
    if (!open) return false
    const choices = take(/\|[^|]*\|/y)
    if (choices) text += choices.slice(1, -1).split(",")[0] ?? ""
    else if (take(/:/y)) read(true)
    else take(/[^}]*/y) // a transform has no plain value
    take(/\}/y)
    mark(open.slice(2), from)
    return true
  }
  read(false)
  const first = [...stops.keys()].sort((a, b) => (a || Infinity) - (b || Infinity))[0]
  return { text, stop: (first === undefined ? undefined : stops.get(first)) ?? [text.length, text.length] }
}
