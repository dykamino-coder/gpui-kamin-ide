import { cleanupModPaths } from './cli-mod-cleanup'
// Per-process private UDS transport. Recovery keeps command IDs within one CLI instance.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConditionsPlugin } from './cli-mod-plugin'
import { probeCliVersion } from './cli-version-probe'
export { probeCliVersion, resetCliVersionProbes, CLI_VERSION_PROBE_TTL_MS } from './cli-version-probe'
import type { CliHandlerConditions } from '../hooks/cli-handler-conditions'
import { CLI_MOD_VERSION } from '../../cli-mod/hooks/version.js'
import { CLI_MOD_ROUTES, readModuleRequest } from '../../cli-mod/hooks/protocol.js'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.cli-mod-transport')
import { promptCommand, settleAcks, type Command, type Pending } from './cli-mod-command'
import { cliModNotLoaded } from './cli-mod-link'
export { CLI_MOD_PLUGIN } from './cli-mod-plugin'
export { CLI_MOD_VERSION }
/** An idle /poll is held for less than the 3 s lease: a module that stops polling expires on time. */
export const POLL_HOLD_MS = 2000
/** What the CLI's composer does now; `command`: a local command such as /compact runs without a turn;
 * `compacting`: the turn compacts its conversation first. */
const INPUT_STATES = ['turn', 'dialog', 'ready', 'command', 'compacting'] as const
export type InputState = (typeof INPUT_STATES)[number]
export class CliModTransport {
  readonly storesPrompts = true
  get holdsWhileBusy(): boolean {
    return !!this.terminalDelivery
  }
  terminalDelivery?: {
    needs(text: string): boolean
    /** `stopped`: the interrupted line is back in the composer. */
    send(text: string, done: (sent: boolean | 'waiting') => void, stopped?: boolean): void
  }
  promptWait?: (since: number) => string | undefined
  steerWait?: () => string | undefined
  onInputState: (state: InputState) => void = () => {}
  readonly directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-mod-'))
  readonly socketPath = path.join(this.directory, 'cli.sock')
  private server: http.Server
  private instance = ''
  private heartbeat = 0
  private sequence = 0
  private observationSequence = 0
  private pending = new Map<number, Pending>()
  private closed = false
  private turnId: string | null = null
  private held: { res: http.ServerResponse; timer: ReturnType<typeof setTimeout> } | undefined
  private timer?: ReturnType<typeof setTimeout>
  onTurn: (turnId: string | null) => void = () => {}
  onUnavailable: (since?: number) => void = () => {}
  onUncertain: (submissionId?: string) => void = () => {}
  hookConditions?: CliHandlerConditions
  constructor(readonly sessionId: string) {
    fs.chmodSync(this.directory, 0o700)
    this.server = http.createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        body += chunk
        if (Buffer.byteLength(body) > 1_048_576) req.destroy()
      })
      req.on('error', () => {})
      req.on('end', async () => {
        try {
          const data = readModuleRequest(body, this.sessionId)
          if (req.method !== 'POST' || !data) {
            res.writeHead(409).end()
            return
          }
          if (req.url === '/hello') {
            if (this.instance && this.instance !== data.instance) {
              if (this.heartbeat) this.expire()
              for (const item of this.pending.values()) {
                if (!item.claimed) item.fallback()
                else if (item.command.kind !== 'abort') this.onUncertain(item.command.submissionId)
              }
              this.pending.clear()
            }
            if (this.instance !== data.instance) this.observationSequence = 0
            this.instance = data.instance
          } else if (
            !CLI_MOD_ROUTES.includes(req.url ?? '') ||
            !this.instance ||
            !this.heartbeat ||
            this.instance !== data.instance
          ) {
            res.writeHead(409).end()
            return
          }
          this.heartbeat = Date.now()
          if (req.url?.startsWith('/hooks/')) {
            if (!this.hookConditions) {
              res.writeHead(409).end()
              return
            }
            let result: { generation?: string } = {}
            if (req.url === '/hooks/wait') await new Promise((resolve) => setTimeout(resolve, 50))
            else if (typeof data.generation !== 'string') {
              res.writeHead(400).end()
              return
            } else if (req.url === '/hooks/prepare') {
              const controller = new AbortController()
              res.once('close', () => {
                if (!res.writableEnded) controller.abort()
              })
              result = await this.hookConditions.prepare(data.event, data.payload, data.generation, controller.signal)
            } else if (req.url === '/hooks/restore') result = this.hookConditions.restore(data.generation)
            else this.hookConditions.release(data.generation)
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
            return
          }
          if (Array.isArray(data.turns)) {
            for (const turn of data.turns.slice(0, 256)) {
              if (turn.turnId === null || (typeof turn.turnId === 'string' && turn.turnId.length < 256)) {
                this.recordTurn(turn.turnId)
              }
            }
          }
          if (data.turnId === null || (typeof data.turnId === 'string' && data.turnId.length < 256)) {
            this.recordTurn(data.turnId)
          }
          for (const event of Array.isArray(data.inputEvents) ? data.inputEvents.slice(0, 128) : []) {
            const pending = this.pending.get(event.id)
            if (!pending?.claimed) continue
            if (event.state === 'waiting' || event.state === 'ready') {
              pending.waiting = event.state === 'waiting'
              pending.progressAt = Date.now()
              if (Number.isSafeInteger(event.sequence) && event.sequence >= this.observationSequence) {
                this.observationSequence = event.sequence
                this.onInputState(pending.waiting ? (event.reason ?? 'dialog') : 'ready')
              }
            }
          }
          for (const observation of Array.isArray(data.inputObservations) ? data.inputObservations.slice(0, 128) : []) {
            if (!Number.isSafeInteger(observation.sequence) || observation.sequence <= this.observationSequence)
              continue
            if (!INPUT_STATES.includes(observation.state)) continue
            this.observationSequence = observation.sequence
            this.onInputState(observation.state)
          }
          settleAcks(this.pending, data.acks, (id) => this.onUncertain(id))
          const commands = req.url === '/poll' ? this.takeCommands() : undefined // the module reads only /poll answers
          if (commands && !commands.length && data.wait === true && !this.held) {
            this.hold(res)
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ commands: commands ?? [] }))
        } catch {
          res.writeHead(400).end()
        } finally {
          this.armHealthDeadline()
        }
      })
    })
    this.server.requestTimeout = 2000
    this.server.headersTimeout = 2000
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.socketPath, () => {
        fs.chmodSync(this.socketPath, 0o600)
        resolve()
      })
    })
  }

  private created: string[] = []

  /** Plugin root for a session with hook handler conditions. The CLI dispatches
   * every tool call through each handler a module registers, so the default
   * root loads only the transport; this one, in the private directory, loads the
   * same plugin with the condition gates added. */
  conditionsPlugin(): string {
    return createConditionsPlugin(this.directory, this.created)
  }

  private takeCommands(): Command[] {
    const commands: Command[] = []
    for (const pending of this.pending.values()) {
      // Same-instance recovery repeats IDs, not deliveries: the module keeps
      // pending jobs and completed receipts. Arms can also repair a lost poll.
      if (!pending.claimed || pending.replay || pending.command.kind === 'arm') {
        pending.progressAt ??= Date.now()
        pending.claimed = true
        pending.replay = false
        commands.push(pending.command)
      }
    }
    return commands
  }

  /** Long poll: an idle module waits here instead of asking ten times a second.
   * The held request is the heartbeat; a new command answers it at once. */
  private hold(res: http.ServerResponse): void {
    const held = { res, timer: setTimeout(() => this.answerHeld(), POLL_HOLD_MS) }
    this.held = held
    res.once('close', () => {
      if (this.held !== held) return
      clearTimeout(held.timer)
      this.held = undefined
      if (!res.writableEnded) this.heartbeat = Date.now()
      this.armHealthDeadline()
    })
  }

  /** claim: false answers empty: teardown must not hand out commands it is about to fall back on. */
  private answerHeld(claim = true): void {
    const held = this.held
    if (!held) return
    this.held = undefined
    clearTimeout(held.timer)
    this.heartbeat = Date.now()
    const commands = claim && !this.closed ? this.takeCommands() : []
    held.res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ commands }))
    this.armHealthDeadline()
  }

  /** Requests move the lease deadline; retained commands have a finite
   * acknowledgement wait even while their module is unavailable. */
  private armHealthDeadline(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed) return
    let at = this.held || !this.heartbeat ? Infinity : this.heartbeat + 3001
    if (this.turnId === null)
      for (const item of this.pending.values()) {
        if (item.progressAt !== undefined) at = Math.min(at, item.progressAt + 30_001)
      }
    if (at === Infinity) return
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        this.healthy()
        this.armHealthDeadline()
      },
      Math.max(1, at - Date.now()),
    )
    this.timer.unref?.()
  }

  healthy(): boolean {
    for (const [id, pending] of this.pending) {
      if (pending.progressAt !== undefined && Date.now() - pending.progressAt > 30_000 && this.turnId === null) {
        this.pending.delete(id)
        if (!pending.claimed) pending.fallback()
        else if (pending.command.kind !== 'abort') this.onUncertain(pending.command.submissionId)
      }
    }
    if (this.closed || !this.heartbeat) return false
    if (this.held) return true
    if (Date.now() - this.heartbeat <= 3000) return true
    this.expire()
    return false
  }

  private expire(): void {
    this.answerHeld(false)
    const since = this.heartbeat
    this.heartbeat = 0
    clearTimeout(this.timer)
    this.turnId = null
    this.resetHookConditions()
    // A paused process still owns its input jobs and completed IDs. Only that
    // same instance may recover these commands; replacement retires them.
    for (const [id, item] of this.pending) {
      if (item.command.kind === 'abort') this.pending.delete(id)
      else {
        item.replay = true
        item.progressAt = Date.now()
      }
    }
    this.onUnavailable(since)
    this.armHealthDeadline()
  }

  private recordTurn(turnId: string | null): void {
    if (this.turnId !== null && turnId === null) this.resetHookConditions()
    this.turnId = turnId
    this.onTurn(turnId)
  }

  private resetHookConditions(): void {
    try {
      this.hookConditions?.reset()
    } catch {
      // Teardown can remove the conversation directory before the last poll.
    }
  }

  progressAt(submissionId: string): number | undefined {
    for (const pending of this.pending.values())
      if (pending.command.kind !== 'abort' && pending.command.submissionId === submissionId) return pending.progressAt
    return undefined
  }

  submit(
    text: string,
    fallback: () => void,
    submissionId?: string,
    accepted?: () => void,
    dropped?: () => void,
    userText = text,
    deferred?: () => void,
  ): boolean {
    if (!this.healthy() || this.pending.size >= 64 || Buffer.byteLength(text) > 131_072) return false
    const typed = (stopped = false) =>
      this.arm(
        submissionId!,
        () =>
          this.terminalDelivery!.send(
            text,
            (sent) => (sent === 'waiting' ? deferred?.() : sent ? accepted?.() : dropped?.()),
            stopped,
          ),
        fallback,
      )
    if (submissionId && this.terminalDelivery?.needs(userText)) return typed()
    const stopped = submissionId && this.terminalDelivery ? () => void (typed(true) || dropped?.()) : fallback
    return this.enqueuePrompt('submit', text, fallback, accepted, submissionId, stopped)
  }

  steer(text: string, accepted: () => void, dropped: () => void, submissionId?: string): boolean {
    return this.enqueuePrompt('steer', text, dropped, accepted, submissionId)
  }

  private enqueuePrompt(
    kind: 'submit' | 'steer',
    text: string,
    fallback: () => void,
    accepted?: () => void,
    submissionId?: string,
    stopped?: () => void,
  ): boolean {
    if (!this.healthy() || this.pending.size >= 64 || Buffer.byteLength(text) > 131_072) return false
    const pending = { ...promptCommand(++this.sequence, kind, text, fallback, accepted, submissionId), stopped }
    this.pending.set(pending.command.id, pending)
    this.answerHeld()
    return true
  }

  arm(submissionId: string, accepted: () => void, fallback: () => void): boolean {
    if (!this.healthy() || this.pending.size >= 64) return false
    const command: Command = { id: ++this.sequence, kind: 'arm', submissionId }
    this.pending.set(command.id, { command, claimed: false, fallback, accepted })
    this.answerHeld()
    return true
  }

  abort(turnId: string, fallback: () => void): boolean {
    if (!this.healthy() || this.pending.size >= 64) return false
    const command: Command = { id: ++this.sequence, kind: 'abort', turnId }
    this.pending.set(command.id, { command, claimed: false, fallback })
    this.answerHeld()
    return true
  }

  /** Withdraw only commands that provably have not delivered text. An arm
   * carries no text even when claimed; its callback has not run until ack. */
  withdrawSubmission(submissionId: string): boolean {
    for (const [id, pending] of this.pending) {
      const command = pending.command
      if (command.kind === 'abort' || command.submissionId !== submissionId) continue
      if (command.kind !== 'arm' && pending.claimed) return false
      this.pending.delete(id)
      return true
    }
    return false
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.answerHeld(false)
    this.pending.clear()
    try {
      this.hookConditions?.dispose()
    } catch {
      // The conversation directory can already have been removed by teardown.
    }
    this.server.close()
    this.server.closeAllConnections()
    cleanupModPaths(this.directory, this.socketPath, this.created)
  }
}

export async function createCliModTransport(
  sessionId: string,
  cli = { command: 'claude', prefix: [] as string[], env: process.env },
): Promise<CliModTransport | undefined> {
  if (process.env.BRIDGE_CLI_MOD === '0' || process.platform !== 'linux') return undefined
  // Do not load version-specific hooks into an unknown CLI. The handshake also
  // checks the version in case the executable changes between probe and spawn.
  let transport: CliModTransport | undefined
  try {
    const version = await probeCliVersion(cli)
    if (version !== `${CLI_MOD_VERSION} (Claude Code)`) return cliModNotLoaded(sessionId, version)
    transport = new CliModTransport(sessionId)
    await transport.listen()
    return transport
  } catch {
    transport?.dispose()
    return cliModNotLoaded(sessionId)
  }
}
