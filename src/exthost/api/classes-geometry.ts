// Real geometry (B5). Position/Range/Selection match the d.ts maths so
// formatters, linters and selection-aware extensions compute correctly.
export interface PositionLike { readonly line: number; readonly character: number }

export class Position {
  /** Type guard for position-LIKE values — providers often return plain
   *  `{ line, character }` literals rather than Position instances. */
  static isPosition(o: unknown): o is Position {
    if (!o || typeof o !== "object") return false
    const p = o as { line?: unknown; character?: unknown }
    return typeof p.line === "number" && typeof p.character === "number"
  }
  /** Normalize a Position or position-like into a real Position. */
  static of(o: PositionLike): Position {
    return o instanceof Position ? o : new Position(o.line, o.character)
  }
  constructor(public readonly line: number, public readonly character: number) {
    // VS Code contract: coordinates are non-negative; a silently-negative
    // Position corrupts Monaco coords far from the cause.
    if (line < 0) throw new Error("Position.line must be non-negative")
    if (character < 0) throw new Error("Position.character must be non-negative")
  }
  isBefore(o: Position): boolean { return this.line < o.line || (this.line === o.line && this.character < o.character) }
  isBeforeOrEqual(o: Position): boolean { return this.isBefore(o) || this.isEqual(o) }
  isAfter(o: Position): boolean { return !this.isBeforeOrEqual(o) }
  isAfterOrEqual(o: Position): boolean { return !this.isBefore(o) }
  isEqual(o: Position): boolean { return this.line === o.line && this.character === o.character }
  compareTo(o: Position): number { return this.isBefore(o) ? -1 : this.isAfter(o) ? 1 : 0 }
  translate(lineDelta?: number | { lineDelta?: number; characterDelta?: number }, characterDelta?: number): Position {
    if (typeof lineDelta === "object") {
      return new Position(this.line + (lineDelta.lineDelta ?? 0), this.character + (lineDelta.characterDelta ?? 0))
    }
    return new Position(this.line + (lineDelta ?? 0), this.character + (characterDelta ?? 0))
  }
  with(line?: number | { line?: number; character?: number }, character?: number): Position {
    if (typeof line === "object") {
      return new Position(line.line ?? this.line, line.character ?? this.character)
    }
    return new Position(line ?? this.line, character ?? this.character)
  }
}

/** The two forms of a range: two positions, or line and character of both.
 *  Providers often pass `{ line, character }` literals for a position. */
function twoPositions(a: unknown, b: unknown, line?: unknown, character?: unknown): [Position, Position] {
  if (typeof a === "number" && typeof b === "number" && typeof line === "number" && typeof character === "number") {
    return [new Position(a, b), new Position(line, character)]
  }
  if (Position.isPosition(a) && Position.isPosition(b)) return [Position.of(a), Position.of(b)]
  throw new Error("Invalid arguments")
}

export class Range {
  static isRange(o: unknown): o is Range {
    if (o instanceof Range) return true
    if (!o || typeof o !== "object") return false
    const r = o as { start?: unknown; end?: unknown }
    return Position.isPosition(r.start) && Position.isPosition(r.end)
  }
  static of(o: Range | { start: Position; end: Position }): Range {
    return o instanceof Range ? o : new Range(Position.of(o.start), Position.of(o.end))
  }
  /** The empty range at a position, which VS Code makes of a bare position. */
  static at(o: PositionLike): Range { return new Range(Position.of(o), Position.of(o)) }
  readonly start: Position
  readonly end: Position
  constructor(start: Position | number, startCharacter: Position | number, endLine?: number, endCharacter?: number) {
    const [a, b] = twoPositions(start, startCharacter, endLine, endCharacter)
    // VS Code normalizes so `start` is the earlier position.
    if (a.isBeforeOrEqual(b)) { this.start = a; this.end = b } else { this.start = b; this.end = a }
  }
  get isEmpty(): boolean { return this.start.isEqual(this.end) }
  get isSingleLine(): boolean { return this.start.line === this.end.line }
  contains(posOrRange: Position | Range): boolean {
    if (Range.isRange(posOrRange)) return this.contains(posOrRange.start) && this.contains(posOrRange.end)
    if (!Position.isPosition(posOrRange)) return false
    const at = Position.of(posOrRange)
    return at.isAfterOrEqual(this.start) && at.isBeforeOrEqual(this.end)
  }
  isEqual(o: Range): boolean { return this.start.isEqual(o.start) && this.end.isEqual(o.end) }
  intersection(o: Range): Range | undefined {
    const start = this.start.isAfter(o.start) ? this.start : o.start
    const end = this.end.isBefore(o.end) ? this.end : o.end
    return start.isAfter(end) ? undefined : new Range(start, end)
  }
  union(o: Range): Range {
    const start = this.start.isBefore(o.start) ? this.start : o.start
    const end = this.end.isAfter(o.end) ? this.end : o.end
    return new Range(start, end)
  }
  with(start?: Position | { start?: Position; end?: Position }, end?: Position): Range {
    if (start === null || end === null) throw new Error("Illegal argument")
    const next = start === undefined || Position.isPosition(start)
      ? new Range(start ?? this.start, end ?? this.end)
      : new Range(start.start ?? this.start, start.end ?? this.end)
    return next.isEqual(this) ? this : next
  }
}

export class Selection extends Range {
  readonly anchor: Position
  readonly active: Position
  constructor(anchor: Position | number, active: Position | number, activeLine?: number, activeCharacter?: number) {
    const [a, b] = twoPositions(anchor, active, activeLine, activeCharacter)
    super(a, b)
    this.anchor = a
    this.active = b
  }
  get isReversed(): boolean { return this.active.isBefore(this.anchor) }
}

export class Location {
  range: Range | undefined
  /** A position becomes the empty range at that place. */
  constructor(public uri: unknown, rangeOrPosition?: Range | Position) {
    if (!rangeOrPosition) this.range = undefined
    else if (Range.isRange(rangeOrPosition)) this.range = Range.of(rangeOrPosition)
    else if (Position.isPosition(rangeOrPosition)) this.range = Range.at(rangeOrPosition)
    else throw new Error("Illegal argument")
  }
}
