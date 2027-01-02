// `webview.outdated` (API 2.7.0): the page of a hidden view has missed something,
// so the picture the program still has of it is an old one. The program keeps
// that picture off the screen until the page has drawn what it is given.
// Each time has a number: the word of an earlier time ends nothing of a later one.
import { transportLog } from "./webview-transport-log.js"

const LONGEST_DELAY_MS = 1000

export class Outdated {
  private mark = 0
  private missed = false
  private pending = false
  private posting = false
  private timer?: ReturnType<typeof setTimeout>
  private delay = 50

  /** `tell`: the program. `post`: the page, behind everything posted before. */
  constructor(
    private readonly tell: (mark: number) => void,
    private readonly post: (msg: unknown) => Promise<boolean>,
    private readonly current: () => boolean = () => true,
  ) {}

  get(): boolean { return this.missed || this.pending }

  set(missed: boolean): void {
    if (missed !== this.missed) {
      this.missed = missed
      if (missed) ++this.mark
      this.pending = true
      this.posting = false
      this.delay = 50
    }
    this.retry()
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.pending = false
    ++this.mark
  }

  retry(): void {
    if (!this.pending || this.posting || !this.current()) return
    clearTimeout(this.timer)
    void this.deliver(this.mark)
  }

  // Повторяем только отметку. Данные страницы уже стоят перед ней в очереди.
  private async deliver(mark: number): Promise<void> {
    this.posting = true
    let accepted = false
    try {
      if (this.missed) {
        this.tell(mark)
        accepted = true
      } else accepted = await this.post({ __kaminCurrent: mark })
    } catch (error) { transportLog.error("[webview] outdated page not told", error) }
    if (mark !== this.mark) return
    this.posting = false
    this.pending = !accepted
    if (accepted) return
    this.timer = setTimeout(() => { this.retry() }, this.delay)
    this.timer.unref()
    this.delay = Math.min(LONGEST_DELAY_MS, this.delay * 2)
  }
}
