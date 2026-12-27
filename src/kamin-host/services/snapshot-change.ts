// A full editor snapshot can represent many edits. Emit one replacement in
// coordinates of the old document. JS string offsets are UTF-16 code units.
import type { DocChange, DocState } from "./documents.js"

function splitsPair(text: string, offset: number): boolean {
  return (text[offset - 1] === "\r" && text[offset] === "\n")
    || /[\u{10000}-\u{10FFFF}]/u.test(text.slice(Math.max(0, offset - 1), offset + 1))
}

// Compare long runs in the engine's string comparator. A character loop only
// scans the unmatched edge of the last block.
const BLOCK = 4096
function prefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i + BLOCK <= n && a.slice(i, i + BLOCK) === b.slice(i, i + BLOCK)) i += BLOCK
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return splitsPair(a, i) || splitsPair(b, i) ? i - 1 : i
}

function suffix(a: string, b: string, start: number): number {
  const n = Math.min(a.length, b.length) - start
  let i = 0
  while (i + BLOCK <= n && a.slice(a.length - i - BLOCK, a.length - i) === b.slice(b.length - i - BLOCK, b.length - i)) i += BLOCK
  while (i < n && a.charCodeAt(a.length - i - 1) === b.charCodeAt(b.length - i - 1)) i++
  return splitsPair(a, a.length - i) || splitsPair(b, b.length - i) ? i - 1 : i
}

interface Anchor { offset: number; line: number; char: number }
// The beginning of the replacement also exists in the new snapshot. While
// typing there, only scan new lines since that point. Retain no old text.
const starts = new WeakMap<DocState, Anchor>()

function countLines(block: string): number {
  let lines = 0
  let cursor = 0
  while (cursor < block.length) {
    const next = block.indexOf("\n", cursor)
    if (next < 0) break
    lines++
    cursor = next + 1
  }
  return lines
}

function position(text: string, offset: number, start?: Anchor): Anchor {
  const known = start && start.offset <= offset ? start : undefined
  const from = known?.offset ?? 0
  let lines = 0
  let previous = ""
  let count = 0
  for (let i = from; i < offset; i += BLOCK) {
    const block = text.slice(i, Math.min(offset, i + BLOCK))
    if (block !== previous) {
      count = countLines(block)
      previous = block
    }
    lines += count
  }
  const char = lines ? offset - text.lastIndexOf("\n", offset - 1) - 1 : offset - from + (known?.char ?? 0)
  return { line: (known?.line ?? 0) + lines, char, offset }
}

export function snapshotChange(previous: DocState, next: DocState): DocChange {
  const before = previous.content
  const after = next.content
  const start = prefix(before, after)
  const tail = suffix(before, after, start)
  const end = before.length - tail
  const a = position(before, start, starts.get(previous))
  const b = position(before, end, a)
  starts.set(next, a)
  return {
    range: { startLine: a.line, startChar: a.char, endLine: b.line, endChar: b.char },
    rangeOffset: start, rangeLength: end - start, text: after.slice(start, after.length - tail),
  }
}
