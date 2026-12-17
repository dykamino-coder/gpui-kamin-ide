import { AntigravityNavigation } from '../antigravity-navigation'
import { TerminalInputScreen } from '../terminal-input-screen'
import { antigravityInputGrammar } from '../antigravity-permission-mode'

/** Wait for the actual terminal parse queue, independently of host load. */
export class RenderedNavigation extends AntigravityNavigation {
  private readonly rendered: TerminalInputScreen
  private readonly owns: boolean

  constructor(...args: ConstructorParameters<typeof AntigravityNavigation>) {
    const screen = args[4] ?? new TerminalInputScreen(antigravityInputGrammar)
    super(args[0], args[1], args[2], args[3], screen)
    this.rendered = screen
    this.owns = !args[4]
  }

  override output(data: string): void {
    if (this.owns) this.rendered.output(data)
  }

  flush(): Promise<void> {
    return new Promise((resolve) => this.rendered.flush(resolve))
  }

  override dispose(): void {
    super.dispose()
    if (this.owns) this.rendered.dispose()
  }
}
