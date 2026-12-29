// What the variables of a snippet stand for: the file, the text the snippet
// replaces, the folder, the clock and chance. A name without a value here is
// left to the caller, which refuses the snippet.
import { randomUUID } from "node:crypto"
import { basename, dirname, extname, isAbsolute, relative } from "node:path"
import type { HostTextEdit } from "../host-services.js"

export type Variables = (name: string) => string | undefined
export interface SnippetFile { path: string; content: string; folder: string | null }
/** What differs from run to run; a test brings its own. */
export interface Outside { now: Date; random: () => number; uuid: () => string }

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

type Marks = [line: string | undefined, open?: string, close?: string]
// The shell names only a few languages, so the marks go by the file.
const MARKS: [files: string, marks: Marks][] = [
  ["c cc cpp cs cts cxx dart go gradle groovy h hh hpp hxx java js json jsonc jsx kt kts less m mjs mm mts cjs php proto rs scala scss swift ts tsx", ["//", "/*", "*/"]],
  ["css", [undefined, "/*", "*/"]],
  ["htm html md mdx svg vue xaml xml", [undefined, "<!--", "-->"]],
  ["bash cmake dockerfile gemfile makefile mk pl pm r sh toml yaml yml zsh", ["#"]],
  ["py pyi", ["#", '"""', '"""']],
  ["rb", ["#", "=begin", "=end"]],
  ["ps1 psm1", ["#", "<#", "#>"]],
  ["sql", ["--", "/*", "*/"]],
  ["lua", ["--", "--[[", "]]"]],
  ["hs", ["--", "{-", "-}"]],
  ["zig", ["//"]],
  ["sty tex", ["%"]],
]
const marksOf = new Map(MARKS.flatMap(([files, marks]) => files.split(" ").map((file) => [file, marks] as const)))

const HOUR = 60 // minutes
const SECOND = 1000 // milliseconds
const SHORT = 3 // letters of a short name
const CENTURY = 100
const HEX = 16
const RANDOM_DIGITS = 6

const digits = (value: number, length: number, base = 10): string => value.toString(base).padStart(length, "0")
const two = (value: number): string => digits(value, 2)
const drawn = (random: number, base = 10): string => digits(Math.floor(random * base ** RANDOM_DIGITS), RANDOM_DIGITS, base)

function zone(now: Date): string {
  const west = now.getTimezoneOffset()
  const minutes = Math.abs(west)
  return `${west > 0 ? "-" : "+"}${two(Math.trunc(minutes / HOUR))}:${two(minutes % HOUR)}`
}

function fromFolder(folder: string | null, path: string): string {
  if (folder === null) return path
  const inside = relative(folder, path)
  return !inside || /^\.\.(?:[\\/]|$)/.test(inside) || isAbsolute(inside) ? path : inside
}

function replaced(lines: readonly string[], range: HostTextEdit["range"]): string {
  const selected = lines.slice(range.startLine, range.endLine + 1)
  const last = selected.length - 1
  if (last >= 0) {
    selected[last] = (selected[last] ?? "").slice(0, range.endChar)
    selected[0] = (selected[0] ?? "").slice(range.startChar)
  }
  return selected.join("\n")
}

/** The variables of a snippet put in place of `range`. */
export function snippetVariables(file: SnippetFile, lines: readonly string[], range: HostTextEdit["range"], outside: Outside): Variables {
  const { path, folder } = file
  const { now } = outside
  const name = basename(path)
  const marks = marksOf.get((extname(path).slice(1) || name).toLowerCase()) ?? []
  const day = DAYS[now.getDay()] ?? ""
  const month = MONTHS[now.getMonth()] ?? ""
  const values = new Map<string, string | undefined | (() => string)>(Object.entries({
    TM_SELECTED_TEXT: () => replaced(lines, range),
    SELECTION: () => replaced(lines, range),
    TM_CURRENT_LINE: lines[range.startLine] ?? "",
    TM_LINE_INDEX: String(range.startLine),
    TM_LINE_NUMBER: String(range.startLine + 1),
    // An edit has one place, so there is one cursor.
    CURSOR_INDEX: "0",
    CURSOR_NUMBER: "1",
    TM_FILENAME: name,
    TM_FILENAME_BASE: basename(path, extname(path)),
    TM_DIRECTORY: dirname(path),
    TM_DIRECTORY_BASE: basename(dirname(path)),
    TM_FILEPATH: path,
    RELATIVE_FILEPATH: fromFolder(folder, path),
    WORKSPACE_NAME: folder === null ? undefined : basename(folder),
    WORKSPACE_FOLDER: folder ?? undefined,
    LINE_COMMENT: marks[0],
    BLOCK_COMMENT_START: marks[1],
    BLOCK_COMMENT_END: marks[2],
    CURRENT_YEAR: String(now.getFullYear()),
    CURRENT_YEAR_SHORT: two(now.getFullYear() % CENTURY),
    CURRENT_MONTH: two(now.getMonth() + 1),
    CURRENT_MONTH_NAME: month,
    CURRENT_MONTH_NAME_SHORT: month.slice(0, SHORT),
    CURRENT_DATE: two(now.getDate()),
    CURRENT_DAY_NAME: day,
    CURRENT_DAY_NAME_SHORT: day.slice(0, SHORT),
    CURRENT_HOUR: two(now.getHours()),
    CURRENT_MINUTE: two(now.getMinutes()),
    CURRENT_SECOND: two(now.getSeconds()),
    CURRENT_MILLISECOND: digits(now.getMilliseconds(), String(SECOND - 1).length),
    CURRENT_SECONDS_UNIX: String(Math.floor(now.getTime() / SECOND)),
    CURRENT_MILLISECONDS_UNIX: String(now.getTime()),
    CURRENT_TIMEZONE_OFFSET: zone(now),
    CURRENT_TIMEZONE_NAME: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    RANDOM: () => drawn(outside.random()),
    RANDOM_HEX: () => drawn(outside.random(), HEX),
    UUID: outside.uuid,
  }))
  return (variable) => {
    const value = values.get(variable)
    return typeof value === "function" ? value() : value
  }
}

export function realOutside(): Outside {
  return { now: new Date(), random: Math.random, uuid: randomUUID }
}