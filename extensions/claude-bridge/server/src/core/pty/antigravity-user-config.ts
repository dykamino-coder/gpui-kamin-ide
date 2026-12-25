import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { config as serverConfig } from '../config'
import {
  invalidateAntigravityHookPolicy,
  releaseAntigravityHookPolicy,
  failAntigravityHookPolicy,
} from '../hooks/antigravity-hooks'
import { projectSnapshotMissing } from '../sync/storage'
import type { PtySession, SessionConfig } from '../types/pty'
import { convertAgent } from './antigravity-convert'
import { markdown } from './antigravity-declarations'
import { availableAgentTools, prepareGeneration } from './antigravity-generation'
import { applyGeneration, nativeReloadPending, walk } from './antigravity-publication'
import { antigravitySubagents } from './antigravity-steps'
import { EngineConfigurationError } from './engine-driver'
import { sessionInstructions } from './session-instructions'
import { userConfigSnapshot, type UserConfigRoots } from './user-config-snapshot'

/** A failed upload is not permission to launch against old data; sync turned off means server defaults. */
export function assertAntigravitySnapshot(config: SessionConfig): void {
  if (config.hookSyncFailed)
    throw new EngineConfigurationError('Configuration snapshot synchronization failed; retry synchronization')
  if (
    config.bearerHash &&
    config.cwd &&
    config.codexHookProtocol === 1 &&
    projectSnapshotMissing(config.bearerHash, config.cwd, 'plugins.json')
  )
    throw new EngineConfigurationError(
      'Current project configuration snapshot is missing; synchronize this project before starting Antigravity',
    )
}

export function verifyAntigravityAttach(session: PtySession, config: SessionConfig): void {
  assertAntigravitySnapshot({ ...session.launchConfig, ...config, bearerHash: session.bearerHash, cwd: session.cwd })
  if (session.bearerHash) {
    const snapshot = userConfigSnapshot(session.bearerHash, session.cwd)
    validateAntigravityUserConfiguration(session.bearerHash, session.cwd, {
      user: snapshot.user,
      project: snapshot.project,
    })
  }
}

/** Orchestration stays native; every child tool still passes the shared relay. */
export function configuredAntigravityAgentTool(settingsDir: string, call: unknown): boolean {
  const subagents = antigravitySubagents(call)
  if (!subagents || subagents.some((agent) => agent.typeName === 'image-generator')) return false
  const names = new Set<unknown>()
  const visit = (file: string) => {
    if (file.endsWith('.md')) names.add(markdown(fs.readFileSync(file, 'utf8'), file).meta.name)
  }
  walk(path.join(settingsDir, '.agents', 'agents'), visit)
  const plugins = path.join(settingsDir, '.bridge-agy-plugins')
  if (fs.existsSync(plugins))
    for (const entry of fs.readdirSync(plugins, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(plugins, entry.name, 'agents'), visit)
  return subagents.every((subagent) => names.has(subagent.typeName))
}

export function validateAntigravityUserConfiguration(tokenHash: string, cwd: string, roots: UserConfigRoots): void {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-config-validation-'))
  try {
    prepareGeneration({ settingsDir: temporary, bearerHash: tokenHash, cwd } as PtySession, roots)
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
}

/** GEMINI.md for a launch that has no published generation yet. Once a
 *  generation is published, GEMINI.md is its alias (a symlink into the
 *  immutable workspace): writing through it would change a published
 *  generation behind its fingerprint, so only prepare/apply replaces it. A wake
 *  or restart that reuses the directory gets its instructions (an edited Base
 *  Prompt included) from the next generation its launch publishes. */
export function writeLaunchInstructions(settingsDir: string, config: SessionConfig): void {
  const file = path.join(settingsDir, 'GEMINI.md')
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return
  } catch {
    // Absent: the first launch in this directory.
  }
  fs.writeFileSync(file, sessionInstructions(config, 'antigravity'), { mode: 0o600 })
}

/** Called at launch or at the idle maintenance boundary, never during a turn. */
export function refreshAntigravityUserConfiguration(session: PtySession): boolean {
  if (!session.bearerHash) return false
  const prepared = prepareAntigravityUserConfiguration(session)
  try {
    return prepared.apply()
  } finally {
    prepared.dispose()
  }
}

type Generation = { key?: string; fingerprint?: string }
const generations = new WeakMap<PtySession, Generation>()

// The user and project uploads can describe the same merged snapshot.
// Include session-specific inputs to the generated instructions and agents.
// Keep only a digest, never a second copy of the MCP credentials or prompt.
function generationKey(session: PtySession, revision: string, tools = availableAgentTools(session)) {
  const { bearerHash, cwd, settingsDir, launchConfig, mcpEndpoint } = session
  const instructions = launchConfig && sessionInstructions(launchConfig, 'antigravity')
  const inputs = [bearerHash, cwd, settingsDir, revision, instructions, tools, mcpEndpoint, serverConfig.port]
  return crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

export function prepareSyncedAntigravityConfiguration(session: PtySession, revision?: string) {
  if (!revision) return prepareAntigravityUserConfiguration(session)
  const key = generationKey(session, revision)
  const current = generations.get(session)
  if (current?.key === key) {
    if (!current.fingerprint) return // already queued, including its pending hook policy
    const marker = path.join(session.settingsDir, '.agents', '.bridge-config-revision')
    if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === current.fingerprint) return
  }
  return prepareAntigravityUserConfiguration(session, { revision, key })
}

/** Own the immutable generation until it is applied, replaced, or cancelled. */
export function prepareAntigravityUserConfiguration(session: PtySession, sync?: { revision: string; key: string }) {
  const prepared = prepareGeneration(session)
  const owner: Generation = { key: sync?.key }
  let active = false
  let disposed = false
  let applied = false
  let changed = false
  const publication = { fingerprint: undefined as string | undefined, cleanup: [] as string[] }
  return {
    activate() {
      if (disposed) throw new Error('Configuration generation was disposed')
      invalidateAntigravityHookPolicy(session, prepared.hooks)
      active = true
      generations.set(session, owner)
    },
    apply() {
      if (disposed) throw new Error('Configuration generation was disposed')
      if (!applied) {
        try {
          if (!active) generations.delete(session)
          delete owner.key
          // Sources belong to the accepted snapshot; inherited capabilities belong
          // to the publication boundary, after registrations received while busy.
          const tools = availableAgentTools(session)
          for (const agent of prepared.agents)
            convertAgent(agent.file, agent.relative, agent.source, tools, session.mcpEndpoint)
          // Resolve all mutable inputs before replacing the workspace pointer.
          const reusable = sync && sync.key === generationKey(session, sync.revision, tools)
          changed = applyGeneration(session, prepared, publication)
          applied = true
          if (reusable) {
            owner.key = sync.key
            owner.fingerprint = publication.fingerprint
          }
        } catch (error) {
          failAntigravityHookPolicy(session, error)
          throw error
        }
      }
      return changed || nativeReloadPending.has(session)
    },
    submitted() {
      nativeReloadPending.delete(session)
    },
    dispose() {
      if (disposed) return
      try {
        const pointer = path.join(session.settingsDir, '.agents')
        if (!fs.existsSync(pointer) || fs.realpathSync(pointer) !== prepared.workspace)
          fs.rmSync(prepared.stage, { recursive: true, force: true })
        disposed = true
        if (active && generations.get(session) === owner) {
          if (!applied || !owner.key || nativeReloadPending.has(session)) generations.delete(session)
          releaseAntigravityHookPolicy(session)
        }
      } catch (error) {
        generations.delete(session)
        failAntigravityHookPolicy(session, error)
        throw error
      }
    },
  }
}
