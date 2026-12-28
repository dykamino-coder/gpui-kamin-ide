export interface ChangedLine {
  kind: 'kept' | 'removed' | 'added'
  /** 1-based: in the old text for a removed line, in the new text otherwise. */
  number: number
  text: string
}

/** Above this many pairs of lines the middle of an edit is shown whole. */
const PAIRS = 250_000

/** The lines of an edit in reading order: what both texts share appears once,
 *  as context, and only what really left or came is marked. */
export function changedLines(before: string, after: string): ChangedLine[] {
  const old = before === '' ? [] : before.split('\n')
  const now = after === '' ? [] : after.split('\n')
  const shorter = Math.min(old.length, now.length)
  let head = 0
  while (head < shorter && old[head] === now[head]) head++
  let tail = 0
  while (tail < shorter - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++

  const lines: ChangedLine[] = now.slice(0, head).map((text, i) => ({ kind: 'kept', number: i + 1, text }))
  const left = old.slice(head, old.length - tail)
  const came = now.slice(head, now.length - tail)
  const shared = sharedLengths(left, came)
  const width = came.length + 1
  const at = (i: number, j: number) => shared?.[i * width + j] ?? 0
  let i = 0
  let j = 0
  while (i < left.length || j < came.length) {
    if (shared && i < left.length && j < came.length && left[i] === came[j]) {
      lines.push({ kind: 'kept', number: head + j + 1, text: came[j++]! })
      i++
    } else if (i < left.length && (j >= came.length || at(i + 1, j) >= at(i, j + 1))) {
      lines.push({ kind: 'removed', number: head + i + 1, text: left[i++]! })
    } else {
      lines.push({ kind: 'added', number: head + j + 1, text: came[j++]! })
    }
  }
  for (let k = now.length - tail; k < now.length; k++) lines.push({ kind: 'kept', number: k + 1, text: now[k]! })
  return lines
}

/** The longest common sequence of lines from every pair of places on. */
function sharedLengths(left: string[], came: string[]): Uint32Array | undefined {
  if (left.length * came.length > PAIRS) return undefined
  const width = came.length + 1
  const lengths = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = came.length - 1; j >= 0; j--) {
      lengths[i * width + j] = left[i] === came[j]
        ? lengths[(i + 1) * width + j + 1]! + 1
        : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
    }
  }
  return lengths
}
