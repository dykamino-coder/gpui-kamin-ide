// What every part of one Antigravity chat knows: its session, the conversation
// agy runs, whether a turn runs and whether agy itself still does.
import path from 'node:path'
import { autoCompactThreshold } from '@kamin/bridge-contracts/auto-compact'
import type { PtySession } from '../types/pty'
import { appendAntigravityDiagnostic } from './antigravity-diagnostic'
import type { AntigravityTranscript } from './antigravity-transcript'
import type { EngineLaunch } from './engine-driver'
import type { SessionCliControl } from './session-cli-control'
import { killPtyAndWait } from './session-stop'

/** The Bridge gateway's name in mcp_config.json; agy names its tools after it. */
export const AGY_MCP_SERVER = 'bridge'

/** The title source and projection destination change as one generation. */
export interface AntigravityOwner {
  readonly nativeId: string
  readonly transcript: AntigravityTranscript
}

export class AntigravityChat {
  session: PtySession | undefined
  control: SessionCliControl | undefined
  conversation: AntigravityOwner | undefined
  inTurn = false
  /** Bridge refused the chat: agy is being stopped and gets nothing more. */
  refused = false
  /** Only a registered session is finalized (SessionEnd, then session:closed). */
  registered = false
  /** The token count this agy compacts at (set at launch from its model's window). */
  compactAt = autoCompactThreshold(null)
  /** agy's on-demand tool schemas of every chat of this server (antigravity-schema-files.ts). */
  readonly schemaRoot: string
  private readonly life = new AbortController()

  constructor(
    readonly launch: EngineLaunch,
    readonly appDir: string,
  ) {
    this.schemaRoot = path.join(appDir, 'mcp', AGY_MCP_SERVER)
  }

  /** Aborts when agy exits. */
  get ended(): AbortSignal {
    return this.life.signal
  }

  get exited(): boolean {
    return this.life.signal.aborted
  }

  end(): void {
    this.life.abort()
  }

  // Only the category (and the text of the CLI's own question): not the person's
  // text, the tools' arguments or the sign-in URL.
  diagnostic(reason: string, detail: Record<string, string> = {}): void {
    appendAntigravityDiagnostic(this.launch.settingsDir, reason, detail)
  }

  stopCli(): void {
    if (this.session && !this.exited) void killPtyAndWait(this.session)
  }
}
