import { powershellAssignment, powershellVariableTarget, type PowershellTarget } from './powershell-assignment'
import { powershellHashtableCommands } from './powershell-hashtable'
import {
  POWERSHELL_ASSIGNED_VALUE,
  POWERSHELL_SCALARS,
  powershellCommentEnd,
  powershellGroupEnd,
} from './powershell-text'
import { ShellReader } from './shell-reader'

/** Collects the CommandAst candidates of a PowerShell command. */
class PowershellReader extends ShellReader {
  readonly commands: string[] = []

  protected collect(words: string[]): void {
    this.commands.push(words.join(' '))
  }

  protected read(at: number): number | null {
    const { text } = this
    const ch = text[at]!
    const target = this.target(at)
    if (target !== undefined) return target
    if (ch === "'" || ch === '"') return this.quoted(at, ch)
    if (ch === '`' && at + 1 < text.length) return this.escaped(at)
    if (!this.inWord) {
      if (text.startsWith('<#', at)) return powershellCommentEnd(text, at)
      if (text.startsWith('--%', at) && this.words.length && /\s|^$/.test(text[at + 3] ?? ''))
        return this.literalRest(at)
      if (ch === '#') {
        this.endCommand()
        return this.lineEnd(at) + 1
      }
      // Invocation operators are outside CommandElements in the native AST.
      if (this.atStart() && ((ch === '&' && text[at + 1] !== '&') || (ch === '.' && /\s/.test(text[at + 1] ?? ''))))
        return at + 1
    }
    const braced = ch === '$' && this.variableInBraces(at)
    if (braced) {
      // Braces keep the variable and an adjacent literal in one argument.
      this.append(braced)
      return at + braced.length
    }
    if (ch === '>') return this.redirection(at)
    if (ch === '(' || ch === '{') return this.group(at, at)
    if (text.startsWith('$(', at) || text.startsWith('@(', at) || text.startsWith('@{', at))
      return this.group(at, at + 1)
    if (ch === '}' || ch === ')') return null
    if (';|\n'.includes(ch) || text.startsWith('&&', at)) {
      this.endCommand()
      return at + (text[at + 1] === ch ? 2 : 1)
    }
    if (/\s/.test(ch)) this.endWord()
    else this.append(ch)
    return at + 1
  }

  /** An assignment, or an unquoted variable or member followed by `=`. It is
   *  recognized before a word is read so quotes and escapes stay literal.
   *  Undefined when neither starts here. */
  private target(at: number): number | null | undefined {
    const { text } = this
    const ch = text[at]!
    if (this.inWord || this.skipNext || (ch !== '$' && ch !== '[')) return undefined
    if (!this.words.length) {
      const assignment = powershellAssignment(text, at)
      if (!assignment) return undefined
      if (!this.expressions(assignment)) return null
      // Scalar RHS expressions have no CommandAst of their own.
      const scalar = POWERSHELL_ASSIGNED_VALUE.exec(text.slice(assignment.end))
      return assignment.end + (scalar?.[0].length ?? 0)
    }
    const variable = ch === '$' && text[at + 1] !== '{' ? powershellVariableTarget(text, at) : null
    if (!variable || text[variable.end] !== '=') return undefined
    if (!this.expressions(variable)) return null
    // The variable is a separate AST element.
    this.words.push(text.slice(at, variable.end))
    return variable.end
  }

  private quoted(at: number, quote: string): number | null {
    const { text } = this
    for (let i = at + 1; i < text.length; i++) {
      const ch = text[i]!
      if (ch === quote) {
        if (text[i + 1] !== quote) {
          this.inWord = true
          return i + 1
        }
        this.word += quote
        i++
      } else if (quote === '"' && ch === '`' && i + 1 < text.length) this.word += text[++i]
      else if (quote === '"' && text.startsWith('$(', i)) {
        const close = powershellGroupEnd(text, i + 1)
        if (close === null || !this.nested(text.slice(i + 2, close))) return null
        // ExpandableStringExpressionAst.Value keeps the subexpression's
        // source, while its CommandAst children are matched independently.
        this.word += text.slice(i, close + 1)
        i = close
      } else this.word += ch
    }
    return null
  }

  private escaped(at: number): number {
    const newline = /^\r?\n/.exec(this.text.slice(at + 1, at + 3))?.[0]
    if (!newline) {
      this.append(this.text[at + 1]!)
      return at + 2
    }
    // In an unquoted word the AST keeps the escaped newline in its value.
    if (this.inWord) this.word += newline
    return at + 1 + newline.length
  }

  /** Stop-parsing leaves the rest of the line as one literal value, including
   *  quotes and apparent subexpressions or redirections. */
  private literalRest(at: number): number {
    const end = this.lineEnd(at)
    const literal = this.text.slice(at + 3, end).replace(/^[ \t]+/, '')
    this.words.push('--%', ...(literal ? [literal] : []))
    this.endCommand()
    return end + 1
  }

  private redirection(at: number): number {
    // A stream number adjacent to `>` belongs to the redirection, not argv.
    if (this.inWord && /^[1-6*]$/.test(this.word)) this.dropWord()
    this.endWord()
    this.skipNext = true
    let end = at + 1
    while (this.text[end] === '>') end++
    return end
  }

  /** A group from `at` whose bracket is at `open`: its commands are candidates. */
  private group(at: number, open: number): number | null {
    const { text } = this
    if (this.inWord) return null
    const close = powershellGroupEnd(text, open)
    if (close === null) return null
    const body = text.slice(open + 1, close).trim()
    if (text.startsWith('@{', at)) {
      const values = powershellHashtableCommands(body, powershellCommands)
      if (!values) return null
      this.commands.push(...values)
    } else if (!this.expression(body)) return null
    // Non-string AST arguments retain their original source text.
    if (!this.atStart()) this.append(text.slice(at, close + 1))
    return close + 1 < text.length && !/[\s;|&>]/.test(text[close + 1]!) ? null : close + 1
  }

  private variableInBraces(at: number): string | undefined {
    if (this.words.length === 0 && !this.skipNext) return undefined
    return /^\$\{[A-Za-z_]\w*(?::[A-Za-z_]\w*)?\}/.exec(this.text.slice(at))?.[0]
  }

  private expressions(target: PowershellTarget): boolean {
    return target.expressions.every((text) => this.expression(text.trim()))
  }

  private expression(text: string): boolean {
    return !text || POWERSHELL_SCALARS.test(text) || this.nested(text)
  }

  private nested(text: string): boolean {
    const commands = powershellCommands(text)
    if (commands) this.commands.push(...commands)
    return commands !== null
  }

  /** Whether the next word would be the name of a command. */
  private atStart(): boolean {
    return this.words.length === 0 && !this.skipNext
  }

  private lineEnd(at: number): number {
    const newline = this.text.indexOf('\n', at)
    return newline === -1 ? this.text.length : newline
  }
}

/** Sampled CommandAst candidates, including commands inside grouped pipelines
 *  and subexpressions. null keeps the fallback for unsupported syntax. */
export function powershellCommands(command: string): string[] | null {
  const reader = new PowershellReader(command)
  return reader.readAll() ? reader.commands : null
}
