// Files a Bash/PowerShell command reads or changes, so `Read(...)` and
// `Edit(...)` deny rules also cover shell access. Claude Code applies them to
// redirection targets and to file commands it recognizes (`cat`, `head`,
// `tail`, `sed`, `tee`, ...); this table is the same idea with a wider set of
// common commands. Arbitrary programs opening files themselves stay outside
// what command text can show, exactly as in Claude Code.

import {
  canonicalPowerShellCommand,
  effectiveWords,
  extractShellSubcommands,
  inlineScript,
  programName,
  type ShellDialect,
  type ShellWord,
} from './user-deny-shell'

export type FileAccessKind = 'read' | 'edit'

export interface ShellFileAccess {
  path: string
  kind: FileAccessKind
}

export interface ShellFileUse {
  accesses: ShellFileAccess[]
  /** Targets of `cd`/`pushd`/`Set-Location`: later relative paths may resolve against them. */
  directories: string[]
}

const READERS = new Set([
  'cat',
  'tac',
  'head',
  'tail',
  'less',
  'more',
  'nl',
  'wc',
  'strings',
  'xxd',
  'od',
  'hexdump',
  'base64',
  'sort',
  'uniq',
  'cut',
  'paste',
  'diff',
  'cmp',
  'comm',
  'file',
  'source',
  '.',
  'bat',
  'jq',
  'yq',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'sha512sum',
  'iconv',
  'column',
  'fold',
  'rev',
  'tr',
  'get-content',
  'import-csv',
  'get-filehash',
  'format-hex',
  'import-clixml',
])
/** The first positional word is a pattern or script unless a flag supplied it. */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'gawk', 'select-string'])
const PATTERN_FLAGS = new Set(['-e', '-f', '--regexp', '--file', '--expression', '-pattern'])
const WRITERS = new Set([
  'tee',
  'touch',
  'rm',
  'rmdir',
  'unlink',
  'truncate',
  'shred',
  'mkdir',
  'ln',
  'set-content',
  'add-content',
  'out-file',
  'clear-content',
  'remove-item',
  'new-item',
  'tee-object',
  'rename-item',
  'export-csv',
  'export-clixml',
])
/** The first positional word is a mode/owner, the rest are changed files. */
const MODE_FIRST = new Set(['chmod', 'chown', 'chgrp'])
/** Sources are read, the last positional word is written. */
const COPIERS = new Set(['cp', 'install', 'rsync', 'scp', 'copy-item'])
/** Every positional word is both read and changed. */
const MOVERS = new Set(['mv', 'move-item'])
const DIRECTORY_CHANGERS = new Set(['cd', 'pushd', 'set-location', 'push-location'])
const MAX_INLINE_DEPTH = 8
const NULL_TARGETS = new Set(['/dev/null', 'nul', '$null'])
const REDIRECTION = /^(?:\d+|&|\*)?(>>|>\||>|<)(.*)$/

function commandName(word: string, dialect: ShellDialect): string {
  return dialect === 'powershell' ? canonicalPowerShellCommand(word).toLowerCase() : programName(word)
}

function isFlag(word: ShellWord): boolean {
  return word.raw.startsWith('-') && word.value.length > 1
}

/** Redirection targets of one simple command and its remaining argument words. */
function splitRedirections(words: readonly ShellWord[]): { args: ShellWord[]; accesses: ShellFileAccess[] } {
  const args: ShellWord[] = []
  const accesses: ShellFileAccess[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    const match = REDIRECTION.exec(word.raw)
    // `<<`/`<<<` are here-docs and `<(`/`>(` are process substitutions, not files.
    if (!match || word.raw.startsWith('<<') || match[2]!.startsWith('(') || match[2]!.startsWith('<')) {
      args.push(word)
      continue
    }
    // The operator itself is unquoted, so the unquoted value carries the same prefix.
    let target = match[2] ? (REDIRECTION.exec(word.value)?.[2] ?? '') : (words[++i]?.value ?? '')
    target = target.trim()
    if (!target || target.startsWith('&') || NULL_TARGETS.has(target.toLowerCase())) continue
    accesses.push({ path: target, kind: match[1] === '<' ? 'read' : 'edit' })
  }
  return { args, accesses }
}

function positionalWords(args: readonly ShellWord[], skipPattern: boolean): string[] {
  const out: string[] = []
  let patternGiven = false
  let flagsDone = false
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (!flagsDone && word.value === '--') {
      flagsDone = true
      continue
    }
    if (!flagsDone && isFlag(word)) {
      if (skipPattern && PATTERN_FLAGS.has(word.value.toLowerCase())) {
        patternGiven = true
        i++
      }
      continue
    }
    out.push(word.value)
  }
  return skipPattern && !patternGiven ? out.slice(1) : out
}

function commandAccesses(name: string, args: readonly ShellWord[]): ShellFileAccess[] {
  const read = (paths: string[]): ShellFileAccess[] => paths.map((path) => ({ path, kind: 'read' }))
  const edit = (paths: string[]): ShellFileAccess[] => paths.map((path) => ({ path, kind: 'edit' }))
  if (name === 'dd') {
    return args.flatMap((w): ShellFileAccess[] =>
      w.value.startsWith('if=') ? read([w.value.slice(3)]) : w.value.startsWith('of=') ? edit([w.value.slice(3)]) : [],
    )
  }
  if (PATTERN_FIRST.has(name)) {
    const paths = positionalWords(args, true)
    const inPlace = name === 'sed' && args.some((w) => /^(-i|--in-place)/.test(w.value))
    return inPlace ? [...read(paths), ...edit(paths)] : read(paths)
  }
  const paths = positionalWords(args, false)
  if (READERS.has(name)) return read(paths)
  if (WRITERS.has(name)) return edit(paths)
  if (MODE_FIRST.has(name)) return edit(paths.slice(1))
  if (COPIERS.has(name)) return [...read(paths.slice(0, -1)), ...edit(paths.slice(-1))]
  if (MOVERS.has(name)) return [...read(paths), ...edit(paths)]
  return []
}

/** Files named by a shell command, by access kind, across every part of a compound command. */
export function shellFileUse(command: string, dialect: ShellDialect, depth = 0): ShellFileUse {
  const accesses: ShellFileAccess[] = []
  const directories: string[] = []
  for (const segment of extractShellSubcommands(command, dialect)) {
    const words = effectiveWords(segment, dialect)
    if (words.length === 0) continue
    const script = depth < MAX_INLINE_DEPTH ? inlineScript(words) : null
    if (script) {
      const inner = shellFileUse(script.body, script.dialect, depth + 1)
      accesses.push(...inner.accesses)
      directories.push(...inner.directories)
    }
    const { args, accesses: redirected } = splitRedirections(words)
    accesses.push(...redirected)
    if (args.length === 0) continue
    const name = commandName(args[0]!.value, dialect)
    const rest = args.slice(1)
    if (DIRECTORY_CHANGERS.has(name)) directories.push(...positionalWords(rest, false).slice(0, 1))
    else accesses.push(...commandAccesses(name, rest))
  }
  return { accesses, directories }
}
