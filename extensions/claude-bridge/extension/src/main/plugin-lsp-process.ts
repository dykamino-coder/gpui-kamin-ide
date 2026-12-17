import { LspFrameDecoder, type JsonRpcMessage } from '@kamin/bridge-host/main/plugin-lsp-frames'
import { LspRequests } from '@kamin/bridge-host/main/plugin-lsp-requests'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { LspDocuments } from '@kamin/bridge-host/main/plugin-lsp-documents'
import { lspCommandExists } from '@kamin/bridge-host/main/plugin-lsp-command'
import { isInside, type PluginLspConfig } from './plugin-lsp-config'

export function fileUri(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href
}

export class LspProcess {
  private child: ChildProcessWithoutNullStreams | null = null
  readonly requests = new LspRequests(message => this.send(message), () => this.config.id)
  private frameDecoder = new LspFrameDecoder()
  readonly documents = new LspDocuments()
  private startPromise: Promise<void> | null = null
  private stopping = false
  private restartAttempts = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private stableTimer: ReturnType<typeof setTimeout> | null = null
  initialized = false
  error: string | undefined

  constructor(readonly config: PluginLspConfig, readonly projectRoot: string) {}

  private substitute(value: string): string {
    return value.replace(/\$\{CLAUDE_PROJECT_DIR\}/g, this.projectRoot)
  }

  private resetSession(): void {
    if (this.stableTimer) clearTimeout(this.stableTimer)
    this.stableTimer = null
    this.initialized = false
    this.documents.clear()
    this.frameDecoder.reset()
  }

  private cancelRetry(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
  }

  async start(): Promise<void> {
    if (this.initialized) return
    if (this.startPromise) return this.startPromise
    if (this.restartAttempts > this.config.maxRestarts) throw new Error(`LSP ${this.config.id} exceeded its restart limit`)
    // A direct request supersedes any scheduled retry for this process.
    this.cancelRetry()
    this.startPromise = this.startInner()
    try {
      await this.startPromise
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err)
      const child = this.child
      this.child = null
      this.stopping = true
      this.resetSession()
      try { child?.kill('SIGTERM') } catch {}
      throw err
    } finally {
      this.startPromise = null
    }
  }

  private async startInner(): Promise<void> {
    this.stopping = false
    if (this.config.transport === 'socket') {
      throw new Error(`LSP ${this.config.id} uses socket transport, which requires an external socket adapter and is not supported by the Kamin bridge host`)
    }
    if (this.child) {
      try { this.child.kill('SIGTERM') } catch {}
      this.child = null
    }
    const dataDir = path.join(os.homedir(), '.claude', 'plugins', 'data', this.config.pluginId.replace(/[^a-zA-Z0-9\-_]/g, '-'))
    fs.mkdirSync(dataDir, { recursive: true })
    let cwd = this.projectRoot
    if (this.config.workspaceFolder) {
      const requested = path.resolve(this.projectRoot, this.substitute(this.config.workspaceFolder))
      if (isInside(this.projectRoot, requested)) cwd = requested
    }
    const pluginBin = path.join(this.config.pluginRoot, 'bin')
    const env = {
      ...process.env,
      ...Object.fromEntries(Object.entries(this.config.env).map(([k, v]) => [k, this.substitute(v)])),
      CLAUDE_PLUGIN_ROOT: this.config.pluginRoot,
      CLAUDE_PLUGIN_DATA: dataDir,
      CLAUDE_PROJECT_DIR: this.projectRoot,
      PATH: [fs.existsSync(pluginBin) ? pluginBin : '', process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
    }
    this.error = undefined
    const command = this.substitute(this.config.command)
    if (!lspCommandExists(command, env, cwd))
      throw new Error(`LSP ${this.config.id}: language server command "${command}" is not installed on this machine (not found on PATH)`)
    this.child = spawn(command, this.config.args.map(arg => this.substitute(arg)), {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    const child = this.child
    child.stdout.on('data', (chunk: Buffer) => { if (child === this.child) this.onData(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { if (child === this.child) this.error = `${this.error ?? ''}${chunk.toString()}`.slice(-1000) })
    const fail = (err: Error) => {
      if (child !== this.child) return
      this.error = err.message
      this.requests.failAll(err)
    }
    child.on('error', fail)
    child.stdin.on('error', fail)
    // close follows drained stderr, including shell launch failures on Windows.
    child.on('close', (code, signal) => {
      if (child !== this.child) return
      this.child = null
      this.resetSession()
      this.requests.failAll(new Error(`LSP ${this.config.id} (${this.config.command}) exited (code=${code}, signal=${signal})${this.error?.trim() ? `: ${this.error.trim()}` : ''}`))
      if (!this.stopping && this.config.restartOnCrash && this.restartAttempts < this.config.maxRestarts) {
        this.restartAttempts++
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null
          void this.start().catch(() => { /* surfaced through list()/next request */ })
        }, Math.min(1000 * 2 ** (this.restartAttempts - 1), 10_000))
      }
    })

    const rootUri = fileUri(this.projectRoot)
    await this.requests.send('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.projectRoot) }],
      capabilities: {
        workspace: { workspaceFolders: true, configuration: true },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: { linkSupport: true },
          references: {},
          publishDiagnostics: { relatedInformation: true, versionSupport: true },
        },
      },
      initializationOptions: this.config.initializationOptions,
    }, this.config.startupTimeout)
    this.notify('initialized', {})
    if (this.config.settings !== undefined) this.notify('workspace/didChangeConfiguration', { settings: this.config.settings })
    this.initialized = true
    this.error = undefined
    this.stableTimer = setTimeout(() => { this.restartAttempts = 0; this.stableTimer = null }, 30_000)
  }

  private send(message: JsonRpcMessage): void {
    if (!this.child) throw new Error(`LSP ${this.config.id} is not running`)
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf-8')
    this.child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
  }

  notify(method: string, params: unknown): void { this.send({ method, params }) }

  private onData(chunk: Buffer): void {
    try {
      for (const message of this.frameDecoder.push(chunk)) this.onMessage(message)
    } catch (err) {
      const protocolError = new Error(`LSP ${this.config.id} protocol error: ${err instanceof Error ? err.message : String(err)}`)
      this.error = protocolError.message
      this.stopping = true
      this.resetSession()
      const child = this.child
      this.child = null
      this.requests.failAll(protocolError)
      try { child?.kill('SIGTERM') } catch {}
    }
  }

  private onMessage(message: JsonRpcMessage): void {
    if (message.id !== undefined && !message.method) {
      this.requests.reply(message.id, message.result, message.error)
      return
    }
    if (message.method === 'textDocument/publishDiagnostics') {
      const uri = String(message.params?.uri ?? '')
      if (uri) this.documents.setDiagnostics(uri, Array.isArray(message.params?.diagnostics) ? message.params.diagnostics : [],
        typeof message.params?.version === 'number' ? message.params.version : undefined)
      return
    }
    if (message.id !== undefined && message.method) {
      let result: unknown = null
      if (message.method === 'workspace/configuration') {
        const items = Array.isArray(message.params?.items) ? message.params.items : []
        result = items.map(() => this.config.settings ?? null)
      } else if (message.method === 'workspace/workspaceFolders') {
        const uri = fileUri(this.projectRoot)
        result = [{ uri, name: path.basename(this.projectRoot) }]
      } else if (message.method === 'workspace/applyEdit') {
        result = { applied: false, failureReason: 'Plugin LSP edits are not applied automatically by the bridge' }
      }
      try { this.send({ id: message.id, result }) } catch { /* process closed */ }
    }
  }

  async syncDocument(file: string, languageId: string, signal?: AbortSignal): Promise<string> {
    const uri = fileUri(file)
    const updates = await this.documents.syncFile(file, uri, languageId, signal)
    for (const { method, params } of updates) this.notify(method, params)
    return uri
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.cancelRetry()
    const initialized = this.initialized
    this.resetSession()
    const child = this.child
    if (!child) return
    try { if (initialized) await this.requests.send('shutdown', null, this.config.shutdownTimeout) } catch { /* force below */ }
    try { this.notify('exit', null) } catch {}
    this.child = null
    try { child.kill('SIGTERM') } catch {}
    this.requests.failAll(new Error(`LSP ${this.config.id} stopped`))
  }
}
