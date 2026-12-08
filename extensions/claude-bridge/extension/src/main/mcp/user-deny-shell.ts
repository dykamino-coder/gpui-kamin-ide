// Shell syntax for Claude Code `permissions.deny` rules on Bridge's Bash and
// PowerShell tools; one parser serves both dialects. A compound command is
// split on `&&`, `||`, `;`, `|`, `|&`, `&` and newlines, and every subshell,
// `$(...)`, backtick, `<(...)`/`>(...)`, PowerShell `@(...)` and `{ block }`
// body is a command list of its own. Words, redirections and bash brace
// expansion of one simple command are also read here; what a command word
// means (wrappers, inline scripts, aliases) is user-deny-shell-commands.ts.

export type ShellDialect = 'bash' | 'powershell'

export interface ShellWord {
  /** Text as written, quotes included. */
  raw: string
  /** Text with quotes and escapes removed. */
  value: string
}

const MAX_DEPTH = 8
const OPEN_TO_CLOSE: Readonly<Record<string, string>> = { '(': ')', '{': '}' }

function escapeChar(dialect: ShellDialect): string {
  return dialect === 'powershell' ? '`' : '\\'
}

/** Index of the bracket closing the one at `open`, honouring quotes and escapes; -1 if unbalanced. */
function findClose(text: string, open: number, dialect: ShellDialect): number {
  const openCh = text[open]!
  const closeCh = OPEN_TO_CLOSE[openCh]!
  const esc = escapeChar(dialect)
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!
    if (quote !== "'" && ch === esc) {
      i++
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === openCh) depth++
    else if (ch === closeCh && --depth === 0) return i
  }
  return -1
}

function findClosingBacktick(text: string, open: number): number {
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`') return i
  }
  return -1
}

/** True when `&` or `|` at `i` belongs to a redirection (`2>&1`, `<&3`, `&>f`, `>|f`) rather than a separator. */
function isRedirectionOperator(text: string, i: number): boolean {
  const prev = text[i - 1]
  if (text[i] === '&') return prev === '>' || prev === '<' || text[i + 1] === '>'
  return prev === '>'
}

/** Every simple-command segment of a (possibly compound) command, nested bodies included. */
export function extractShellSubcommands(command: string, dialect: ShellDialect = 'bash', depth = 0): string[] {
  if (depth > MAX_DEPTH) return [command.trim()].filter(Boolean)
  const esc = escapeChar(dialect)
  const out: string[] = []
  const nested: string[] = []
  let current = ''
  let quote: string | null = null
  const flush = () => {
    const trimmed = current.trim()
    current = ''
    if (trimmed) out.push(trimmed)
  }
  const recurse = (inner: string) => nested.push(...extractShellSubcommands(inner, dialect, depth + 1))

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote !== "'" && ch === esc && i + 1 < command.length) {
      current += ch + command[i + 1]!
      i++
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      current += ch
      continue
    }
    // Code inside double quotes still runs through `$(...)` (and bash backticks).
    const substitution = ch === '$' && command[i + 1] === '('
    const psArray = dialect === 'powershell' && ch === '@' && command[i + 1] === '(' && quote === null
    const procSubst = dialect === 'bash' && (ch === '<' || ch === '>') && command[i + 1] === '(' && quote === null
    if (substitution || psArray || procSubst) {
      const close = findClose(command, i + 1, dialect)
      if (close !== -1) {
        recurse(command.slice(i + 2, close))
        current += command.slice(i, close + 1)
        i = close
        continue
      }
    }
    if (dialect === 'bash' && ch === '`') {
      const close = findClosingBacktick(command, i)
      if (close !== -1) {
        recurse(command.slice(i + 1, close))
        current += command.slice(i, close + 1)
        i = close
        continue
      }
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(' || ch === '{') {
      // Subshells, groups and script blocks: the body is a command list of its own.
      const close = findClose(command, i, dialect)
      if (close !== -1) {
        recurse(command.slice(i + 1, close))
        current += command.slice(i, close + 1)
        i = close
        continue
      }
    }
    if ((ch === '&' || ch === '|') && !isRedirectionOperator(command, i)) {
      flush()
      if (command[i + 1] === ch || (ch === '|' && command[i + 1] === '&')) i++
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      flush()
      continue
    }
    current += ch
  }
  flush()
  return [...out, ...nested]
}

/** Split one simple command into words, honouring the dialect's quotes and escape character.
 *  Bracketed text (`$(...)`, `(...)`, `{...}`) stays one word; an unquoted `<`/`>` starts a
 *  new word, so `x>out` is the word `x` and the redirection `>out`. */
export function shellWords(segment: string, dialect: ShellDialect): ShellWord[] {
  const esc = escapeChar(dialect)
  const words: ShellWord[] = []
  let raw = ''
  let value = ''
  let quote: string | null = null
  let depth = 0
  let started = false
  const push = () => {
    if (started) words.push({ raw, value })
    raw = ''
    value = ''
    started = false
  }
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!
    if (quote !== "'" && ch === esc && i + 1 < segment.length) {
      const next = segment[i + 1]!
      // Inside bash double quotes `\` only escapes `$`, backtick, `"`, `\` and newline.
      const literal = dialect === 'bash' && quote === '"' && !'$`"\\\n'.includes(next)
      raw += ch + next
      value += literal ? ch + next : next
      started = true
      i++
      continue
    }
    if (quote) {
      raw += ch
      if (ch === quote) quote = null
      else value += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      raw += ch
      started = true
      continue
    }
    if (ch === '(' || ch === '{') depth++
    else if ((ch === ')' || ch === '}') && depth > 0) depth--
    if (depth === 0 && /\s/.test(ch)) {
      push()
      continue
    }
    // A redirection operator ends the word before it, except an fd prefix (`2>`, `&>`).
    if (depth === 0 && (ch === '<' || ch === '>') && started && !/^(?:\d+|&|\*)$/.test(raw) && !/[<>]$/.test(raw)) {
      push()
    }
    raw += ch
    value += ch
    started = true
  }
  push()
  return words
}

export interface Redirection {
  /** `<` reads; `>`, `>>`, `>|` write. */
  op: '<' | '>' | '>>' | '>|'
  target: string
}

const REDIRECTION = /^(?:\d+|&|\*)?(>>|>\||>|<)(.*)$/
const NULL_TARGETS = new Set(['/dev/null', 'nul', '$null'])

/** Separate redirections (and their targets) from a command's argument words. */
export function splitRedirections(words: readonly ShellWord[]): { words: ShellWord[]; redirections: Redirection[] } {
  const kept: ShellWord[] = []
  const redirections: Redirection[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    const match = REDIRECTION.exec(word.raw)
    // `<(`/`>(` are process substitutions: arguments, not redirections.
    if (!match || match[2]!.startsWith('(')) {
      kept.push(word)
      continue
    }
    const hereDoc = match[1] === '<' && match[2]!.startsWith('<')
    // The operator is unquoted, so the unquoted value carries the same prefix.
    let target = match[2] ? (REDIRECTION.exec(word.value)?.[2] ?? '') : (words[++i]?.value ?? '')
    if (hereDoc) continue
    target = target.trim()
    if (!target || target.startsWith('&') || NULL_TARGETS.has(target.toLowerCase())) continue
    redirections.push({ op: match[1] as Redirection['op'], target })
  }
  return { words: kept, redirections }
}

const MAX_BRACE_WORDS = 64

/** Bash brace expansion of one unquoted word: `.{env,x}` -> `.env`, `.x`. */
export function expandBraces(word: ShellWord): ShellWord[] {
  if (/['"]/.test(word.raw) || word.value.includes('${')) return [word]
  const out: string[] = []
  const expand = (text: string) => {
    if (out.length >= MAX_BRACE_WORDS) return
    const match = /\{([^{}]*,[^{}]*)\}/.exec(text)
    if (!match) {
      out.push(text)
      return
    }
    const head = text.slice(0, match.index)
    const tail = text.slice(match.index + match[0].length)
    for (const option of match[1]!.split(',')) expand(head + option + tail)
  }
  expand(word.value)
  return out.length <= 1 ? [word] : out.filter(Boolean).map((value) => ({ raw: value, value }))
}
