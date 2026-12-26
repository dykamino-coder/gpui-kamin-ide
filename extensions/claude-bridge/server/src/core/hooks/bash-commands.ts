const OPERATORS = ['&&', '||', '|&', ';;', ';', '|', '&', '\n']
/** Active syntax this splitter does not model: substitutions and heredocs. */
const UNMODELLED = ['$(', '${', '`', '<(', '>(', '<<']
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/

/** Reads a shell command once and collects the argv of each simple command.
 *  Every reading method takes the index it starts at and returns the index to
 *  go on from, or null for a construct that is not modelled. */
class CommandSplitter {
  readonly commands: string[][] = []
  private words: string[] = []
  private word = ''
  private inWord = false
  /** The target word of a redirection is not an argument. */
  private skipNext = false

  constructor(
    private readonly text: string,
    private readonly home: string | undefined,
  ) {}

  split(): boolean {
    for (let at = 0; at < this.text.length;) {
      const next = this.read(at)
      if (next === null) return false
      at = next
    }
    this.endCommand()
    return true
  }

  private read(at: number): number | null {
    const { text } = this
    const ch = text[at]!
    if (ch === "'") return this.singleQuoted(at)
    if (ch === '"') return this.doubleQuoted(at)
    if (ch === '\\' && at + 1 < text.length) return this.escaped(at)
    // Only active shell syntax is complex. Single-quoted and escaped text
    // is literal: `printf '$(pwd)'` must not satisfy `git *`.
    if (UNMODELLED.some((syntax) => text.startsWith(syntax, at))) return null
    if (ch === '#' && !this.inWord) {
      const newline = text.indexOf('\n', at)
      return newline === -1 ? text.length : newline
    }
    const variable = ch === '$' && NAME.exec(text.slice(at + 1))
    if (variable) return this.variable(at, variable[0])
    if (ch === '>' || ch === '<' || (ch === '&' && text[at + 1] === '>')) return this.redirection(at)
    const operator = OPERATORS.find((op) => text.startsWith(op, at))
    if (operator) {
      this.endCommand()
      return at + operator.length
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      this.endWord()
      return at + 1
    }
    if ('(){}'.includes(ch)) return null
    this.append(ch)
    return at + 1
  }

  private singleQuoted(at: number): number | null {
    const close = this.text.indexOf("'", at + 1)
    if (close === -1) return null
    const literal = this.text.slice(at + 1, close)
    if (literal.includes('\\\n')) return null
    this.append(literal)
    return close + 1
  }

  private doubleQuoted(at: number): number | null {
    const { text } = this
    let literal = ''
    for (let i = at + 1; i < text.length; i++) {
      const ch = text[i]!
      if (ch === '"') {
        this.append(literal)
        return i + 1
      }
      if (ch === '`' || text.startsWith('$(', i) || text.startsWith('${', i)) return null
      const name = ch === '$' && NAME.exec(text.slice(i + 1))
      if (name) {
        if (name[0] !== 'HOME' || this.home === undefined) return null
        literal += this.home
        i += name[0].length
      } else if (ch === '\\' && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1]!)) {
        if (text[++i] === '\n') return null
        literal += text[i]
      } else literal += ch
    }
    return null
  }

  private escaped(at: number): number | null {
    // Native matching accepts an unsupported continuation inside a word;
    // one between words is discarded without creating an empty argument.
    if (this.text[at + 1] !== '\n') this.append(this.text[at + 1]!)
    else if (this.inWord) return null
    return at + 2
  }

  /** The native matcher knows HOME (os.homedir), rather than expanding every
   *  environment variable. An unknown variable makes the parse conservative,
   *  even when that variable exists in settings.env or the process environment. */
  private variable(at: number, name: string): number | null {
    if (name !== 'HOME' || !this.home || /[\s*?\[\]]/.test(this.home)) return null
    this.append(this.home)
    return at + 1 + name.length
  }

  private redirection(at: number): number {
    // `2>` names a stream; it is not a word.
    if (/^\d+$/.test(this.word)) this.dropWord()
    else this.endWord()
    let end = at + 1
    while (end < this.text.length && '<>&|'.includes(this.text[end]!)) end++
    this.skipNext = true
    return end
  }

  private append(text: string): void {
    this.word += text
    this.inWord = true
  }

  private dropWord(): void {
    this.word = ''
    this.inWord = false
  }

  private endWord(): void {
    if (this.inWord) {
      if (this.skipNext) this.skipNext = false
      else this.words.push(this.word)
    }
    this.dropWord()
  }

  private endCommand(): void {
    this.endWord()
    if (this.words.length) this.commands.push(this.words)
    this.words = []
  }
}

/** The simple commands of a shell command as argv strings, or null when the
 *  command uses a construct this splitter does not model (substitution,
 *  heredoc, subshell, compound keyword). The CLI's matcher then holds. */
export function simpleShellCommands(command: string, home?: string): string[] | null {
  const splitter = new CommandSplitter(command, home)
  if (!splitter.split()) return null
  const out: string[] = []
  for (const argv of splitter.commands) {
    // Leading `NAME=value` words are the environment of the command.
    const program = argv.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
    if (program === -1) continue
    const words = argv.slice(program)
    while (/^(?:if|then|else|elif|while|until|do)$/.test(words[0] ?? '')) words.shift()
    if (/^(?:fi|done)$/.test(words[0] ?? '')) continue
    if (/^(?:for|case|esac|function|select)$/.test(words[0] ?? '')) return null
    out.push(words.join(' '))
  }
  return out
}
