// The person's agreement to start what a project's .mcp.json names. The question
// shows the whole command or address; what is allowed is kept by the text of the
// entry, so a changed entry is asked about again.
import path from 'node:path'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { closeOwnedNotices, showOwnedNotice } from '../notifications/toast-window'
import { SavedKeys } from './saved-keys'

const ALLOW = 'Allow'
const REFUSE = "Don't allow"
/** A longer text would hide a part of a command, and what is hidden is not agreed to. */
const MAX_QUESTION = 700

export const awaitsConsent = (config: ExternalMcpServerConfig): boolean => config.consent?.given === false

const ownerOf = (folder: string) => `mcp-consent:${folder}`
const startsWhat = (config: ExternalMcpServerConfig): string =>
  config.url ?? [config.command, ...(config.args ?? [])].join(' ')

export class ProjectConsent {
  private readonly allowed = new SavedKeys('mcp-project-allowed.json')
  /** The question last shown for a folder: a closed one is not shown again. */
  private readonly asked = new Map<string, { key: string }>()

  /** The connector as found, with the agreement given earlier in Bridge. */
  resolve(config: ExternalMcpServerConfig): ExternalMcpServerConfig {
    if (!config.consent || config.consent.given) return config
    return { ...config, consent: { ...config.consent, given: this.allowed.has(config.consent.key) } }
  }

  async allow(config: ExternalMcpServerConfig): Promise<void> {
    if (!config.consent || config.consent.given) return
    const key = config.consent.key
    await this.allowed.set([key, true])
    if (config.consent.key !== key) throw new Error('The connector changed while saving consent')
    config.consent = { ...config.consent, given: true }
  }

  /** Asks about the waiting connectors, once for each folder that declares them. */
  ask(waiting: ExternalMcpServerConfig[], decide: (id: string, allow: boolean) => void): void {
    const byFolder = new Map<string, ExternalMcpServerConfig[]>()
    for (const config of waiting) {
      const folder = config.projectRoot ?? ''
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), config])
    }
    for (const folder of [...this.asked.keys()]) if (!byFolder.has(folder)) this.forget(folder)
    for (const [folder, configs] of byFolder) {
      const question = configs.map(config => config.consent?.key).sort().join()
      if (this.asked.get(folder)?.key === question) continue
      if (this.asked.has(folder)) this.forget(folder)
      const pending = { key: question }
      this.asked.set(folder, pending)
      const list = configs.map(config => `${config.name} (${startsWhat(config)})`).join('; ')
      const project = `The project ${path.basename(folder) || folder}`
      const text = `${project} wants to start ${configs.length === 1 ? 'an MCP server' : `${configs.length} MCP servers`}: ${list}`
      const whole = text.length <= MAX_QUESTION
      const shown = showOwnedNotice(ownerOf(folder), 'warning',
        whole ? text : `${project} wants to start ${configs.length} MCP servers. Review them in Customize → MCP Servers.`,
        whole ? [ALLOW, REFUSE] : [])
      void shown.then(choice => {
        // A rescan can keep the server id but replace the command behind the question.
        if (this.asked.get(folder) !== pending) return
        if (choice !== ALLOW && choice !== REFUSE) return
        for (const config of configs) decide(config.id, choice === ALLOW)
      }, () => { /* the notice was closed */ })
    }
  }

  private forget(folder: string): void {
    this.asked.delete(folder)
    closeOwnedNotices(ownerOf(folder))
  }
}