// Semantic tokens and what builds them. The encoding is the protocol's: five
// numbers a token, its line and character counted from the token before it.
import { Range } from "./classes-geometry.js"

const STRIDE = 5

export class SemanticTokensLegend {
  constructor(readonly tokenTypes: string[], readonly tokenModifiers: string[] = []) {}
}
export class SemanticTokens {
  constructor(readonly data: Uint32Array, readonly resultId?: string) {}
}
export class SemanticTokensEdit {
  constructor(readonly start: number, readonly deleteCount: number, readonly data?: Uint32Array) {}
}
export class SemanticTokensEdits {
  constructor(readonly edits: SemanticTokensEdit[], readonly resultId?: string) {}
}

function indexes(names: readonly string[]): ReadonlyMap<string, number> {
  return new Map(names.map((name, index) => [name, index]))
}

export class SemanticTokensBuilder {
  // Places as they were pushed; build() counts them from one another.
  private readonly tokens: number[] = []
  private sorted = true
  private readonly legend: { types: ReadonlyMap<string, number>; modifiers: ReadonlyMap<string, number> } | undefined

  constructor(legend?: SemanticTokensLegend) {
    this.legend = legend && { types: indexes(legend.tokenTypes), modifiers: indexes(legend.tokenModifiers) }
  }

  push(line: number, char: number, length: number, tokenType: number, tokenModifiers?: number): void
  push(range: Range, tokenType: string, tokenModifiers?: readonly string[]): void
  push(...args: unknown[]): void {
    const [place, second, third, fourth, fifth = 0] = args
    if (typeof place === "number" && typeof second === "number" && typeof third === "number" && typeof fourth === "number" && typeof fifth === "number") {
      this.add(place, second, third, fourth, fifth)
    } else if (Range.isRange(place) && typeof second === "string" && (third === undefined || isNames(third))) {
      this.addNamed(place, second, third ?? [])
    } else throw new Error("Illegal argument")
  }

  build(resultId?: string): SemanticTokens {
    const { tokens } = this
    const order = Array.from({ length: tokens.length / STRIDE }, (_, index) => index * STRIDE)
    const at = (index: number): number => tokens[index] ?? 0
    if (!this.sorted) order.sort((a, b) => at(a) - at(b) || at(a + 1) - at(b + 1))
    const data = new Uint32Array(tokens.length)
    let [line, char, to] = [0, 0, 0]
    for (const from of order) {
      const lines = at(from) - line
      data.set([lines, lines ? at(from + 1) : at(from + 1) - char, ...tokens.slice(from + 2, from + STRIDE)], to)
      line = at(from)
      char = at(from + 1)
      to += STRIDE
    }
    return new SemanticTokens(data, resultId)
  }

  private add(line: number, char: number, length: number, type: number, modifiers: number): void {
    const last = this.tokens.length - STRIDE
    const lastLine = this.tokens[last] ?? 0
    if (last >= 0 && (line < lastLine || (line === lastLine && char < (this.tokens[last + 1] ?? 0)))) this.sorted = false
    this.tokens.push(line, char, length, type, modifiers)
  }

  private addNamed({ start, end }: Range, type: string, modifiers: readonly string[]): void {
    if (!this.legend) throw new Error("Legend must be provided in constructor")
    if (start.line !== end.line) throw new Error("`range` cannot span multiple lines")
    const typeIndex = this.legend.types.get(type)
    if (typeIndex === undefined) throw new Error("`tokenType` is not in the provided legend")
    let bits = 0
    for (const modifier of modifiers) {
      const index = this.legend.modifiers.get(modifier)
      if (index === undefined) throw new Error("`tokenModifier` is not in the provided legend")
      bits = (bits | (1 << index)) >>> 0
    }
    this.add(start.line, start.character, end.character - start.character, typeIndex, bits)
  }
}

function isNames(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string")
}