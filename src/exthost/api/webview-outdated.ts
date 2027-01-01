// `webview.outdated` (API 2.7.0): the page of a hidden view has missed something,
// so the picture the program still has of it is an old one. The program keeps
// that picture off the screen until the page has drawn what it is given.
// Each time has a number: the word of an earlier time ends nothing of a later one.
import { transportLog } from "./webview-transport-log.js"

export class Outdated {
  private mark = 0
  private missed = false

  /** `tell`: the program. `post`: the page, behind everything posted before. */
  constructor(private readonly tell: (mark: number) => void, private readonly post: (msg: unknown) => Promise<boolean>) {}

  get(): boolean { return this.missed }

  set(missed: boolean): void {
    if (missed === this.missed) return
    this.missed = missed
    // Only how the page comes back depends on it: no event of the extension may fail.
    try {
      if (missed) this.tell(++this.mark)
      else void this.post({ __kaminCurrent: this.mark })
    } catch (error) { transportLog.error("[webview] outdated page not told", error) }
  }
}