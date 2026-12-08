// Shell analysis for Claude Code `permissions.deny` rules on Bridge's Bash and
// PowerShell tools. One parser serves both dialects:
// - a compound command is split on `&&`, `||`, `;`, `|`, `|&`, `&` and
//   newlines; every subshell, `$(...)`, backtick, `<(...)`/`>(...)`, PowerShell
//   `@(...)` and `{ script block }` body is analysed as its own command list;
// - each simple command is reduced to the words Claude Code matches after
//   stripping control keywords, leading variable assignments and process
//   wrappers (`timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`,
//   `builtin`, `noglob`, `xargs`, plus the stricter `env`, `exec`, `sudo`,
//   `doas`), and `bash -c '...'` / `pwsh -Command ...` bodies are re-parsed.
// A deny rule matches when any candidate of any part matches it.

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

/** Split one simple command into words, honouring the dialect's quotes and escape character. */
export function shellWords(segment: string, dialect: ShellDialect): ShellWord[] {
  const esc = escapeChar(dialect)
  const words: ShellWord[] = []
  let raw = ''
  let value = ''
  let quote: string | null = null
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
    if (/\s/.test(ch)) {
      push()
      continue
    }
    raw += ch
    value += ch
    started = true
  }
  push()
  return words
}

const BASH_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '('])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Wrapper programs and the number of option words each consumes before its command. */
function wrapperArgCount(name: string, words: readonly ShellWord[]): number | null {
  let i = 1
  const opt = (w: ShellWord | undefined) => w !== undefined && w.value.startsWith('-') && w.value !== '-'
  const skipOptions = (takesValue: ReadonlySet<string>) => {
    while (i < words.length && opt(words[i])) {
      const flag = words[i]!.value
      i++
      if (flag === '--') break
      if (takesValue.has(flag)) i++
    }
  }
  switch (name) {
    case 'nohup':
    case 'builtin':
    case 'noglob':
      return 1
    case 'command':
      return opt(words[1]) && /^-[vV]/.test(words[1]!.value) ? null : 1
    case 'time':
      skipOptions(new Set())
      return i
    case 'timeout':
      skipOptions(new Set(['-s', '-k', '--signal', '--kill-after']))
      return i + 1 // duration
    case 'nice':
      skipOptions(new Set(['-n', '--adjustment']))
      return i
    case 'stdbuf':
      skipOptions(new Set(['-i', '-o', '-e']))
      return i
    case 'xargs':
      skipOptions(new Set(['-n', '-I', '-L', '-P', '-d', '-E', '-s', '-a']))
      return i
    case 'exec':
      skipOptions(new Set(['-a']))
      return i
    case 'sudo':
    case 'doas':
      skipOptions(new Set(['-u', '-g', '-C', '-h', '-p', '-U', '-r', '-t']))
      return i
    case 'env':
      skipOptions(new Set(['-u', '-C', '-S']))
      while (i < words.length && ASSIGNMENT.test(words[i]!.value)) i++
      return i
    default:
      return null
  }
}

/** Program name without directory or `.exe`, lower-cased for lookups. */
export function programName(word: string): string {
  const base = word.replaceAll('\\', '/').split('/').pop() ?? word
  return base.replace(/\.exe$/i, '').toLowerCase()
}

/** Words of a simple command after keywords, assignments and wrappers are stripped. */
export function effectiveWords(segment: string, dialect: ShellDialect): ShellWord[] {
  let words = shellWords(segment, dialect)
  for (let guard = 0; guard < 32 && words.length > 0; guard++) {
    const first = words[0]!.value
    if (dialect === 'bash' && (BASH_KEYWORDS.has(first) || ASSIGNMENT.test(first))) {
      words = words.slice(1)
      continue
    }
    if (dialect === 'powershell' && (first === '&' || first === '.')) {
      words = words.slice(1)
      continue
    }
    const consumed = wrapperArgCount(programName(first), words)
    if (consumed === null || consumed <= 0) break
    words = words.slice(consumed)
  }
  // Trailing group/subshell closers are syntax, not arguments.
  while (words.length > 0 && /^[)}]+$/.test(words[words.length - 1]!.value)) words = words.slice(0, -1)
  return words
}

const POWERSHELL_ALIASES: Readonly<Record<string, string>> = {
  gci: 'Get-ChildItem',
  ls: 'Get-ChildItem',
  dir: 'Get-ChildItem',
  rm: 'Remove-Item',
  del: 'Remove-Item',
  erase: 'Remove-Item',
  ri: 'Remove-Item',
  rd: 'Remove-Item',
  rmdir: 'Remove-Item',
  cat: 'Get-Content',
  gc: 'Get-Content',
  type: 'Get-Content',
  cp: 'Copy-Item',
  copy: 'Copy-Item',
  cpi: 'Copy-Item',
  mv: 'Move-Item',
  move: 'Move-Item',
  mi: 'Move-Item',
  ren: 'Rename-Item',
  rni: 'Rename-Item',
  ni: 'New-Item',
  mkdir: 'New-Item',
  md: 'New-Item',
  sc: 'Set-Content',
  ac: 'Add-Content',
  clc: 'Clear-Content',
  tee: 'Tee-Object',
  gi: 'Get-Item',
  si: 'Set-Item',
  ii: 'Invoke-Item',
  gp: 'Get-ItemProperty',
  sp: 'Set-ItemProperty',
  iwr: 'Invoke-WebRequest',
  curl: 'Invoke-WebRequest',
  wget: 'Invoke-WebRequest',
  irm: 'Invoke-RestMethod',
  iex: 'Invoke-Expression',
  icm: 'Invoke-Command',
  saps: 'Start-Process',
  start: 'Start-Process',
  kill: 'Stop-Process',
  spps: 'Stop-Process',
  ps: 'Get-Process',
  gps: 'Get-Process',
  cd: 'Set-Location',
  chdir: 'Set-Location',
  sl: 'Set-Location',
  pwd: 'Get-Location',
  gl: 'Get-Location',
  echo: 'Write-Output',
  write: 'Write-Output',
  sls: 'Select-String',
  '%': 'ForEach-Object',
  foreach: 'ForEach-Object',
  '?': 'Where-Object',
  where: 'Where-Object',
}

/** PowerShell alias -> cmdlet (Claude Code canonicalizes common aliases before matching). */
export function canonicalPowerShellCommand(word: string): string {
  return POWERSHELL_ALIASES[word.toLowerCase()] ?? word
}

const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const POWERSHELLS = new Set(['pwsh', 'powershell'])

/** Body of `bash -c '...'` or `pwsh -Command ...`, re-parsed in its own dialect. */
export function inlineScript(words: readonly ShellWord[]): { body: string; dialect: ShellDialect } | null {
  const name = programName(words[0]?.value ?? '')
  if (POSIX_SHELLS.has(name)) {
    const flag = words.findIndex((w, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.value))
    if (flag !== -1 && words[flag + 1]) return { body: words[flag + 1]!.value, dialect: 'bash' }
  }
  if (POWERSHELLS.has(name)) {
    const flag = words.findIndex((w, i) => i > 0 && /^-(c|command|encodedcommand|ec)$/i.test(w.value))
    if (flag !== -1 && words[flag + 1]) {
      return {
        body: words
          .slice(flag + 1)
          .map((w) => w.value)
          .join(' '),
        dialect: 'powershell',
      }
    }
  }
  return null
}

/** All texts a shell rule is tested against: each part as written and as Claude Code normalizes it. */
export function shellCommandCandidates(command: string, dialect: ShellDialect, depth = 0): string[] {
  const out = new Set<string>()
  const add = (text: string) => {
    const trimmed = text.trim()
    if (trimmed) out.add(trimmed)
  }
  add(command)
  for (const segment of extractShellSubcommands(command, dialect)) {
    add(segment)
    const words = effectiveWords(segment, dialect)
    if (words.length === 0) continue
    const rest = words.slice(1).map((w) => w.raw)
    const first = words[0]!.value
    add([first, ...rest].join(' '))
    // Stricter than Claude Code: `/bin/rm` and `rm.exe` are the program `rm`.
    add([programName(first), ...rest].join(' '))
    if (dialect === 'powershell') add([canonicalPowerShellCommand(first), ...rest].join(' '))
    const script = depth < MAX_DEPTH ? inlineScript(words) : null
    if (script) for (const inner of shellCommandCandidates(script.body, script.dialect, depth + 1)) add(inner)
  }
  return [...out]
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

/** Claude Code Bash rule pattern: `*` is any text; a lone trailing ` *` (or `:*`) also matches the bare command. */
function shellRuleRegex(rule: string, ignoreCase: boolean): RegExp {
  const pattern = rule.endsWith(':*') ? `${rule.slice(0, -2)} *` : rule
  let out = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\' && i + 1 < pattern.length) out += escapeRegex(pattern[++i]!)
    else if (ch === '*') out += '[\\s\\S]*'
    else out += escapeRegex(ch)
  }
  const stars = (pattern.match(/(?<!\\)\*/g) ?? []).length
  if (stars === 1 && out.endsWith(' [\\s\\S]*')) out = `${out.slice(0, -' [\\s\\S]*'.length)}(?:\\s[\\s\\S]*)?`
  return new RegExp(`${out}$`, ignoreCase ? 'i' : '')
}

/** Match a Bash/PowerShell deny specifier against every part of a possibly compound command. */
export function shellCommandMatchesRule(specifier: string, command: string, dialect: ShellDialect = 'bash'): boolean {
  const rule = specifier.trim()
  if (!rule || !command.trim()) return false
  const ignoreCase = dialect === 'powershell'
  const patterns = [shellRuleRegex(rule, ignoreCase)]
  if (dialect === 'powershell') {
    // A rule written with an alias or the cmdlet name covers both spellings.
    const [head = '', ...tail] = rule.split(' ')
    const canonical = canonicalPowerShellCommand(head.replace(/:\*$/, ''))
    if (canonical.toLowerCase() !== head.replace(/:\*$/, '').toLowerCase()) {
      const rebuilt = head.endsWith(':*') ? `${canonical}:*` : [canonical, ...tail].join(' ')
      patterns.push(shellRuleRegex(rebuilt, true))
    }
  }
  return shellCommandCandidates(command, dialect).some((candidate) => patterns.some((p) => p.test(candidate)))
}
