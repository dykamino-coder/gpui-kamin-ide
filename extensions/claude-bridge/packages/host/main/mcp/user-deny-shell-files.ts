// Files a Bash/PowerShell command may touch, for `Read(...)` and `Edit(...)`
// deny rules. No list of reading programs decides this: every word of every
// part of the command, every string literal inside a word and every
// `--option=value` value is a possible path, whatever the program. A Read
// rule denies the command when any of them names the protected file, so
// `tar`, `vim`, `node .env` or an unknown tool cannot read it unnoticed (and
// `echo .env` is denied too). For Edit rules the same mentions count as
// possible changes, except under programs known never to change the files
// they name (`cat`, `grep`, `ls`, ...), whose mentions are reads; a program
// missing from that list therefore errs towards denying, never towards a
// silent change. Redirections are read (`<`) or change (`>`) by their operator.

import {
  expandBraces,
  extractShellSubcommands,
  shellWords,
  splitRedirections,
  type ShellDialect,
  type ShellWord,
} from './user-deny-shell'
import { canonicalPowerShellCommand } from './user-deny-powershell'
import { programName, simpleCommand } from './user-deny-shell-commands'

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

/** Programs that never change a file they name; their path words are reads. */
const READ_ONLY = new Set([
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
  'cut',
  'paste',
  'diff',
  'cmp',
  'comm',
  'file',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'awk',
  'gawk',
  'ls',
  'dir',
  'stat',
  'du',
  'tree',
  'echo',
  'printf',
  'test',
  '[',
  'realpath',
  'readlink',
  'basename',
  'dirname',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'sha512sum',
  'jq',
  'yq',
  'column',
  'fold',
  'rev',
  'bat',
  'source',
  '.',
  'type',
  'which',
  'where',
  'whereis',
  'get-content',
  'select-string',
  'get-item',
  'get-childitem',
  'test-path',
  'get-filehash',
  'format-hex',
  'measure-object',
  'write-output',
  'write-host',
  'resolve-path',
  'split-path',
  'import-csv',
  'get-acl',
  'compare-object',
  'get-itemproperty',
])
/** Sources are read, the last path word is changed. */
const COPIERS = new Set(['cp', 'install', 'rsync', 'scp', 'copy-item'])
const DIRECTORY_CHANGERS = new Set(['cd', 'pushd', 'set-location', 'push-location'])
const URL = /^[a-z][a-z0-9+.-]*:\/\//i
const QUOTED = /'([^']*)'|"([^"]*)"/g
const MAX_INLINE_DEPTH = 8

function commandName(word: string, dialect: ShellDialect): string {
  return dialect === 'powershell' ? canonicalPowerShellCommand(word).toLowerCase() : programName(word)
}

/** Every string one word could name a file by: its value, `--opt=VALUE`, quoted literals inside it. */
function mentions(word: ShellWord, dialect: ShellDialect): string[] {
  const out = new Set<string>([word.value])
  for (const m of word.raw.matchAll(QUOTED)) out.add(m[1] ?? m[2] ?? '')
  // PowerShell arguments and method calls: `-Path a,b`, `[IO.File]::ReadAllText(.env)`.
  if (dialect === 'powershell') for (const part of word.value.split(/[(),]/)) out.add(part)
  const candidates = new Set<string>()
  for (const text of out) {
    if (URL.test(text)) continue
    for (const tail of gluedTails(text)) candidates.add(knownVariables(tail.trim(), dialect))
  }
  return [...candidates].filter((m) => m !== '' && !m.startsWith('-') && !URL.test(m))
}

/**
 * A path can be glued to a prefix inside one word: `f=@.env`, `@.env`,
 * `key=.env`, `file:.env`, PowerShell `-Path:.env`, a short option `-o.env`.
 * Every tail after `=`, `@` or `:` is a candidate (not the colon of a drive
 * letter), and so is the value of a one-letter option.
 */
function gluedTails(text: string): string[] {
  const tails = [text]
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch !== '=' && ch !== '@' && ch !== ':') continue
    if (ch === ':' && i === 1 && /^[A-Za-z]$/.test(text[0]!)) continue
    tails.push(text.slice(i + 1))
  }
  const shortOption = /^-[A-Za-z](.+)$/.exec(text)
  if (shortOption && !text.startsWith('--')) tails.push(shortOption[1]!)
  return tails
}

const PWD_PREFIX = /^(?:\$\{PWD\}|\$PWD)(?=[\\/]|$)/
const HOME_PREFIX = /^(?:\$\{HOME\}|\$HOME)(?=[\\/]|$)/
const POWERSHELL_HOME_PREFIX = /^(?:\$HOME|\$env:USERPROFILE|\$env:HOME)(?=[\\/]|$)/i
const POWERSHELL_PWD_PREFIX = /^\$PWD(?=[\\/]|$)/i

/**
 * Variables whose value is known without running anything: the working
 * directory (relative paths resolve against it and every `cd` target) and the
 * home directory (`~`). Any other variable stays unresolved.
 */
function knownVariables(text: string, dialect: ShellDialect): string {
  const pwd = dialect === 'powershell' ? POWERSHELL_PWD_PREFIX : PWD_PREFIX
  const home = dialect === 'powershell' ? POWERSHELL_HOME_PREFIX : HOME_PREFIX
  if (pwd.test(text)) return `.${text.replace(pwd, '')}`
  if (home.test(text)) return `~${text.replace(home, '')}`
  return text
}

/** How the command treats the files its words name: read only, or possibly changed. */
function argumentKinds(name: string, words: readonly ShellWord[]): (value: string) => FileAccessKind {
  const flags = words.map((w) => w.value)
  if (name === 'sed') return () => (flags.some((f) => /^(-i|--in-place)/.test(f)) ? 'edit' : 'read')
  if (name === 'find') return () => (flags.some((f) => /^-(delete|fprint|fprintf|fls)/.test(f)) ? 'edit' : 'read')
  if (name === 'sort') return () => (flags.some((f) => /^(-o|--output)/.test(f)) ? 'edit' : 'read')
  if (COPIERS.has(name)) {
    const operands = words.slice(1).filter((w) => !w.value.startsWith('-'))
    const destination = operands[operands.length - 1]?.value
    return (value) => (value === destination ? 'edit' : 'read')
  }
  return READ_ONLY.has(name) ? () => 'read' : () => 'edit'
}

/** Files named by a shell command, by access kind, across every part of a compound command. */
export function shellFileUse(command: string, dialect: ShellDialect, depth = 0): ShellFileUse {
  const accesses: ShellFileAccess[] = []
  const directories: string[] = []
  for (const segment of extractShellSubcommands(command, dialect)) {
    // Redirections count wherever they stand, even before the command word.
    const { words: argumentWords, redirections } = splitRedirections(shellWords(segment, dialect))
    for (const { op, target } of redirections) accesses.push({ path: target, kind: op === '<' ? 'read' : 'edit' })
    const { words, scripts } = simpleCommand(segment, dialect)
    if (depth < MAX_INLINE_DEPTH) {
      for (const script of scripts) {
        const inner = shellFileUse(script.body, script.dialect, depth + 1)
        accesses.push(...inner.accesses)
        directories.push(...inner.directories)
      }
    }
    const name = words.length > 0 ? commandName(words[0]!.value, dialect) : ''
    if (DIRECTORY_CHANGERS.has(name)) {
      const target = words.slice(1).find((w) => !w.value.startsWith('-'))
      if (target) directories.push(target.value)
    }
    const kindOf = argumentKinds(name, words)
    const expanded = dialect === 'bash' ? argumentWords.flatMap(expandBraces) : argumentWords
    for (const word of expanded) {
      // The program word itself is executed (read); every other word may name a file.
      const kind = word.value === words[0]?.value ? 'read' : kindOf(word.value)
      for (const path of mentions(word, dialect)) accesses.push({ path, kind })
    }
  }
  return { accesses, directories }
}
