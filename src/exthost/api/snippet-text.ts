// A snippet as plain text: every tab stop holds its default, and the first one
// is what gets selected. There is no jumping from stop to stop. What cannot be
// written as text (a transform, a variable without a value) is an error: text
// left out of a snippet would go unnoticed.
import { basename, dirname, extname } from "node:path"
import type { HostTextEdit } from "../host-services.js"

type Stop = [from: number, to: number]
type Variables = Readonly<Record<string, string>>
interface Point { line: number; character: number }

export class SnippetError extends Error {}

// The variables VS Code fills in. Any other name stands for itself.
const VARIABLE = /^(?:TM_|CURSOR_|CURRENT_|WORKSPACE_|RANDOM|BLOCK_COMMENT_|LINE_COMMENT|CLIPBOARD|UUID|RELATIVE_FILEPATH)/

export function plainSnippet(source: string, indent = "", variables: Variables = {}): { text: string; stop: Stop } {
  // A stop can be repeated ahead of the place that gives its default.
  const defaults = new Map<number, string>()
  render(source, indent, variables, defaults)
  return render(source, indent, variables, defaults)
}

function render(source: string, indent: string, variables: Variables, defaults: Map<number, string>): { text: string; stop: Stop } {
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
  const bare = (name: string): string => {
    if (/^\d/.test(name)) return defaults.get(Number(name)) ?? ""
    const value = variables[name]
    if (value !== undefined) return value
    if (VARIABLE.test(name)) throw new SnippetError(`the snippet variable ${name} is not supported`)
    return name
  }
  const placeholder = (): boolean => {
    const from = text.length
    const simple = take(/\$(?:\d+|[A-Za-z_]\w*)/y)
    if (simple) {
      text += bare(simple.slice(1))
      mark(simple.slice(1), from)
      return true
    }
    const open = take(/\$\{(?:\d+|[A-Za-z_]\w*)/y)
    if (!open) return false
    const name = open.slice(2)
    const choices = take(/\|(?:\\[^]|[^|\\])*\|/y)
    if (choices) text += (/^(?:\\[^]|[^,\\])*/.exec(choices.slice(1, -1))?.[0] ?? "").replace(/\\([\\,|$}])/g, "$1")
    else if (take(/:/y)) {
      read(true)
      const value = variables[name]
      if (value) text = text.slice(0, from) + value
    } else if (take(/\//y)) throw new SnippetError(`the transform of ${name} in a snippet is not supported`)
    else text += bare(name)
    take(/\}/y)
    mark(name, from)
    if (/^\d/.test(name) && text.length > from && !defaults.has(Number(name))) defaults.set(Number(name), text.slice(from))
    return true
  }
  read(false)
  const first = [...stops.keys()].sort((a, b) => (a || Infinity) - (b || Infinity))[0]
  return { text, stop: (first === undefined ? undefined : stops.get(first)) ?? [text.length, text.length] }
}

/** The snippet as it stands in place of `range`: with the indent of its line, unless
 *  that is to be left alone, and what the file itself tells its variables. */
export function snippetInPlace(
  source: string, file: { path: string; content: string }, range: HostTextEdit["range"], keepWhitespace = false,
): { text: string; stop: Stop } {
  const lines = file.content.split(/\r?\n/)
  const line = lines[range.startLine] ?? ""
  const selected = lines.slice(range.startLine, range.endLine + 1)
  const last = selected.length - 1
  if (last >= 0) {
    selected[last] = (selected[last] ?? "").slice(0, range.endChar)
    selected[0] = (selected[0] ?? "").slice(range.startChar)
  }
  const indent = /^[ \t]*/.exec(line)?.[0] ?? ""
  return plainSnippet(source, keepWhitespace ? "" : indent.slice(0, range.startChar), {
    TM_SELECTED_TEXT: selected.join("\n"),
    TM_CURRENT_LINE: line,
    TM_LINE_INDEX: String(range.startLine),
    TM_LINE_NUMBER: String(range.startLine + 1),
    TM_FILENAME: basename(file.path),
    TM_FILENAME_BASE: basename(file.path, extname(file.path)),
    TM_DIRECTORY: dirname(file.path),
    TM_DIRECTORY_BASE: basename(dirname(file.path)),
    TM_FILEPATH: file.path,
  })
}

/** Where a text that starts at `from` ends. */
export function after(from: Point, text: string): Point {
  const lines = text.split("\n")
  const last = lines[lines.length - 1] ?? ""
  return lines.length === 1
    ? { line: from.line, character: from.character + last.length }
    : { line: from.line + lines.length - 1, character: last.length }
}

/** The first stop as a selection, in the text the edits of one batch leave.
 *  `edits` are of the text before them, `index` is the snippet's. */
export function stopAfterEdits(edits: readonly HostTextEdit[], index: number, stop: Stop): { anchor: Point; active: Point } {
  const order = [...edits.keys()].sort((a, b) => compare(edits[a]?.range, edits[b]?.range))
  let was: Point = { line: 0, character: 0 }
  let now = was
  for (const at of order) {
    const edit = edits[at]
    if (!edit) continue
    const { startLine, startChar, endLine, endChar } = edit.range
    const start = { line: startLine + now.line - was.line, character: startLine === was.line ? startChar + now.character - was.character : startChar }
    if (at === index) return { anchor: after(start, edit.text.slice(0, stop[0])), active: after(start, edit.text.slice(0, stop[1])) }
    was = { line: endLine, character: endChar }
    now = after(start, edit.text)
  }
  return { anchor: now, active: now }
}

function compare(a: HostTextEdit["range"] | undefined, b: HostTextEdit["range"] | undefined): number {
  if (!a || !b) return 0
  return a.startLine - b.startLine || a.startChar - b.startChar || a.endLine - b.endLine || a.endChar - b.endChar
}