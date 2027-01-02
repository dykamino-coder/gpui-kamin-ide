/** Reads a shell command once, collecting the words of each simple command.
 *  Every reading method takes the index it starts at and returns the index to
 *  go on from, or null for syntax that is not modelled. */
export abstract class ShellReader {
  protected words: string[] = []
  protected word = ''
  protected inWord = false
  /** The target word of a redirection is not an argument. */
  protected skipNext = false

  constructor(protected readonly text: string) {}

  /** Reads what starts at `at`. */
  protected abstract read(at: number): number | null

  /** Takes the words of a command that has ended. */
  protected abstract collect(words: string[]): void

  /** False: the command has syntax that is not modelled. */
  readAll(): boolean {
    for (let at = 0; at < this.text.length;) {
      const next = this.read(at)
      if (next === null) return false
      at = next
    }
    this.endCommand()
    return true
  }

  protected append(text: string): void {
    this.word += text
    this.inWord = true
  }

  protected dropWord(): void {
    this.word = ''
    this.inWord = false
  }

  protected endWord(): void {
    if (this.inWord) {
      if (this.skipNext) this.skipNext = false
      else this.words.push(this.word)
    }
    this.dropWord()
  }

  protected endCommand(): void {
    this.endWord()
    if (this.words.length) this.collect(this.words)
    this.words = []
    this.skipNext = false
  }
}
