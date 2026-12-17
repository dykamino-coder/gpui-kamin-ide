// What a simple shell command runs, for Claude Code `permissions.deny` rules.
// Claude Code matches a Bash rule after stripping control keywords, leading
// variable assignments and the wrappers `timeout`, `time`, `nice`, `nohup`,
// `stdbuf`, `command`, `builtin`, `noglob` and `xargs`. Here one table also
// covers every other program whose arguments are a command (`env`, `sudo`,
// `watch`, `busybox`, `find -exec`, ...) and every program whose argument is a
// script (`bash -c`, `eval`, `trap`, `cmd /c`, `pwsh -Command`,
// `Invoke-Expression`); the inner command is analysed like the outer one.
// A deny rule matches when any candidate of any part of the command matches.

import {
  expandBraces,
  extractShellSubcommands,
  shellWords,
  splitRedirections,
  type ShellDialect,
  type ShellWord,
} from '@kamin/bridge-host/main/mcp/user-deny-shell'

const MAX_DEPTH = 8
const BASH_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'coproc', 'function'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Program name without directory or `.exe`, lower-cased for lookups. */
export function programName(word: string): string {
  const base = word.replaceAll('\\', '/').split('/').pop() ?? word
  return base.replace(/\.exe$/i, '').toLowerCase()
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

export interface InlineScript {
  body: string
  dialect: ShellDialect
}

/** A program that runs its arguments: how many leading words to drop, or scripts it runs. */
type CommandArgument = { skip: number } | { scripts: InlineScript[] }

interface WrapperSpec {
  /** Options followed by a separate value word. */
  valued?: readonly string[]
  /** Positional words between the options and the command (duration, lock file, new root...). */
  positionals?: number
  /** An option whose value is a script (`flock -c`, `su -c`, `script -c`). */
  scriptFlag?: string
}

/** Programs whose remaining arguments are a command line. */
const WRAPPERS: Readonly<Record<string, WrapperSpec>> = {
  // Claude Code's documented set.
  timeout: { valued: ['-s', '-k', '--signal', '--kill-after'], positionals: 1 },
  time: {},
  nice: { valued: ['-n', '--adjustment'] },
  nohup: {},
  stdbuf: { valued: ['-i', '-o', '-e'] },
  command: {},
  builtin: {},
  noglob: {},
  xargs: { valued: ['-n', '-I', '-L', '-P', '-d', '-E', '-s', '-a', '--max-args', '--delimiter'] },
  // Stricter: other programs that run the command they are given.
  env: { valued: ['-u', '-C', '-S', '--unset', '--chdir'] },
  exec: { valued: ['-a'] },
  sudo: { valued: ['-u', '-g', '-C', '-h', '-p', '-U', '-r', '-t', '-D'] },
  doas: { valued: ['-u', '-C'] },
  pkexec: { valued: ['--user'] },
  busybox: {},
  toybox: {},
  watch: { valued: ['-n', '--interval', '-q', '--equexit'] },
  setsid: {},
  ionice: { valued: ['-c', '-n', '-p', '-P', '-u', '--class', '--classdata'] },
  taskset: { positionals: 1 },
  chrt: { positionals: 1 },
  chroot: { valued: ['--userspec', '--groups'], positionals: 1 },
  unshare: {},
  nsenter: { valued: ['-t', '--target'] },
  strace: { valued: ['-e', '-o', '-p', '-s', '-u', '-E'] },
  ltrace: { valued: ['-e', '-o', '-p', '-s', '-u'] },
  firejail: {},
  catchsegv: {},
  parallel: { valued: ['-j', '-S', '--jobs'] },
  flock: { valued: ['-w', '-E', '--timeout', '--conflict-exit-code'], positionals: 1, scriptFlag: '-c' },
  su: { valued: ['-s', '-g', '-G', '--shell'], scriptFlag: '-c' },
  runuser: { valued: ['-u', '-s', '-g', '-G'], scriptFlag: '-c' },
  script: { valued: ['-t', '-T', '-I', '-O', '-B'], scriptFlag: '-c' },
  wsl: { valued: ['-d', '-u', '--distribution', '--user', '--cd'] },
}

const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'busybox-sh'])
const POWERSHELLS = new Set(['pwsh', 'powershell'])
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])

function isOption(word: ShellWord | undefined): boolean {
  return word !== undefined && word.value.length > 1 && word.value.startsWith('-')
}

function joinValues(words: readonly ShellWord[]): string {
  return words.map((w) => w.value).join(' ')
}

function wrapperArgument(spec: WrapperSpec, words: readonly ShellWord[], name: string): CommandArgument | null {
  if (name === 'command' && /^-[vV]/.test(words[1]?.value ?? '')) return null
  if (spec.scriptFlag) {
    // `flock FILE -c CMD`, `su USER -c CMD`: the script option may follow positionals.
    const flag = words.findIndex((w, j) => j > 0 && (w.value === spec.scriptFlag || w.value === '--command'))
    if (flag !== -1 && words[flag + 1]) return { scripts: [{ body: words[flag + 1]!.value, dialect: 'bash' }] }
  }
  let i = 1
  while (i < words.length && isOption(words[i])) {
    const flag = words[i]!.value
    i++
    if (flag === '--') break
    if (spec.valued?.includes(flag)) i++
  }
  if (name === 'env') while (i < words.length && ASSIGNMENT.test(words[i]!.value)) i++
  if (name === 'su' || name === 'runuser') return null
  return { skip: i + (spec.positionals ?? 0) }
}

function decodePowerShell(encoded: string): string {
  try {
    return Buffer.from(encoded, 'base64').toString('utf16le')
  } catch {
    return encoded
  }
}

/** How the arguments of a simple command run as a command, if they do. */
function commandArgument(words: readonly ShellWord[], dialect: ShellDialect): CommandArgument | null {
  const first = words[0]!.value
  const name = programName(first)
  const rest = words.slice(1)
  if (POSIX_SHELLS.has(name)) {
    const flag = rest.findIndex((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w.value))
    return flag !== -1 && rest[flag + 1] ? { scripts: [{ body: rest[flag + 1]!.value, dialect: 'bash' }] } : null
  }
  if (POWERSHELLS.has(name)) {
    const flag = rest.findIndex((w) => /^-(c|command|encodedcommand|ec|e)$/i.test(w.value))
    if (flag === -1 || !rest[flag + 1]) return null
    const plain: InlineScript = { body: joinValues(rest.slice(flag + 1)), dialect: 'powershell' }
    if (!/^-(encodedcommand|ec|e)$/i.test(rest[flag]!.value)) return { scripts: [plain] }
    return { scripts: [plain, { body: decodePowerShell(rest[flag + 1]!.value), dialect: 'powershell' }] }
  }
  if (name === 'cmd') {
    // cmd.exe separators and case-insensitive builtins (`del`, `rd`, `copy`) read like PowerShell.
    const flag = rest.findIndex((w) => /^\/[ck]$/i.test(w.value))
    return flag !== -1 ? { scripts: [{ body: joinValues(rest.slice(flag + 1)), dialect: 'powershell' }] } : null
  }
  if (dialect === 'bash' && (name === 'eval' || name === 'trap')) {
    const args = rest.filter((w) => !isOption(w))
    const body = name === 'trap' ? (args[0]?.value ?? '') : joinValues(args)
    return body ? { scripts: [{ body, dialect: 'bash' }] } : null
  }
  if (dialect === 'powershell' && canonicalPowerShellCommand(first).toLowerCase() === 'invoke-expression') {
    const body = joinValues(rest.filter((w) => !/^-(command|c)$/i.test(w.value)))
    return body ? { scripts: [{ body, dialect: 'powershell' }] } : null
  }
  if (name === 'find') {
    const scripts: InlineScript[] = []
    for (let i = 0; i < rest.length; i++) {
      if (!FIND_EXEC.has(rest[i]!.value)) continue
      const end = rest.findIndex((w, j) => j > i && (w.value === ';' || w.value === '+'))
      const body = rest.slice(i + 1, end === -1 ? undefined : end)
      if (body.length > 0) scripts.push({ body: body.map((w) => w.raw).join(' '), dialect: 'bash' })
      if (end === -1) break
      i = end
    }
    return scripts.length > 0 ? { scripts } : null
  }
  const spec = WRAPPERS[name]
  return spec ? wrapperArgument(spec, words, name) : null
}

export interface SimpleCommand {
  /** Words of the command that actually runs, wrappers and syntax removed. */
  words: ShellWord[]
  /** Scripts this command runs (`bash -c`, `eval`, `find -exec`, ...). */
  scripts: InlineScript[]
}

/** Strip keywords, assignments, case patterns, redirections and wrappers from one simple command. */
export function simpleCommand(segment: string, dialect: ShellDialect): SimpleCommand {
  let words = splitRedirections(shellWords(segment, dialect)).words
  if (dialect === 'bash') words = words.flatMap(expandBraces)
  const scripts: InlineScript[] = []
  for (let guard = 0; guard < 32 && words.length > 0; guard++) {
    const first = words[0]!
    if (dialect === 'bash') {
      if (BASH_KEYWORDS.has(first.value) || ASSIGNMENT.test(first.value)) {
        words = words.slice(1)
        continue
      }
      if (first.value === 'case') {
        // `case WORD in`: the clause body starts after `in`.
        const inIndex = words.findIndex((w, i) => i > 0 && w.value === 'in')
        words = inIndex === -1 ? [] : words.slice(inIndex + 1)
        continue
      }
      // A word ending in an unquoted `)` before the command is a case pattern (`a)`, `(a|b)`, `*)`).
      if (first.raw.endsWith(')') && words.length > 1) {
        words = words.slice(1)
        continue
      }
    }
    if (dialect === 'powershell' && (first.value === '&' || first.value === '.')) {
      words = words.slice(1)
      continue
    }
    const argument = commandArgument(words, dialect)
    if (!argument) break
    if ('scripts' in argument) {
      scripts.push(...argument.scripts)
      break
    }
    if (argument.skip <= 0) break
    words = words.slice(argument.skip)
  }
  // Trailing group/subshell closers are syntax, not arguments.
  while (words.length > 0 && /^[)}]+$/.test(words[words.length - 1]!.value)) words = words.slice(0, -1)
  return { words, scripts }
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
    const { words, scripts } = simpleCommand(segment, dialect)
    if (words.length > 0) {
      const rest = words.slice(1).map((w) => w.raw)
      const first = words[0]!.value
      add([first, ...rest].join(' '))
      // Stricter than Claude Code: `/bin/rm` and `rm.exe` are the program `rm`.
      add([programName(first), ...rest].join(' '))
      if (dialect === 'powershell') add([canonicalPowerShellCommand(first), ...rest].join(' '))
    }
    if (depth >= MAX_DEPTH) continue
    for (const script of scripts)
      for (const inner of shellCommandCandidates(script.body, script.dialect, depth + 1)) add(inner)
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
  const patterns = [shellRuleRegex(rule, dialect === 'powershell')]
  // A rule written with a PowerShell alias or cmdlet name covers both spellings.
  const [head = '', ...tail] = rule.split(' ')
  const bareHead = head.replace(/:\*$/, '')
  const canonical = canonicalPowerShellCommand(bareHead)
  if (canonical.toLowerCase() !== bareHead.toLowerCase()) {
    const rebuilt = head.endsWith(':*') ? `${canonical}:*` : [canonical, ...tail].join(' ')
    patterns.push(shellRuleRegex(rebuilt, true))
  }
  return shellCommandCandidates(command, dialect).some((candidate) => patterns.some((p) => p.test(candidate)))
}
