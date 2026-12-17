import fs from 'fs'
import type { BrowserWindow } from '@kaminide/host-compat'
import { assertValidName, assertAbsolutePath } from '@kamin/bridge-host/main/validators'
import { redactUrlsInText } from '@kamin/bridge-host/main/marketplace/url-auth'
import { knownMarketplacesPath, readKnownMarketplaces, updateKnownMarketplaces } from '@kamin/bridge-host/main/marketplace/known-store'
import type { PluginPublication } from '../plugins/publish'
import { pullAllSubClones, syncPluginCacheFromSubClone } from '../plugins/sub-clone'
import { runGit } from '@kamin/bridge-host/main/lib/git-async'

export interface RefreshResult {
  ok: boolean
  lastUpdated?: string
  error?: string
  changed?: boolean
}

/** Исход одного маркетплейса в своде. Свод обязан доносить его наверх: обычный
 *  отказ `git pull` — это РАЗРЕШЁННОЕ обещание, а не исключение, поэтому внешний
 *  catch его не видел и вызывающий получал «всё хорошо» (INC-2026-0041). */
export interface MarketplaceOutcome {
  name: string
  ok: boolean
  changed?: boolean
  error?: string
}

/** Итог свода. `ok` — только когда ни один маркетплейс не отказал. */
export interface RefreshSweepResult {
  ok: boolean
  results: MarketplaceOutcome[]
}

// Pull an existing marketplace checkout. Blocks stdin prompts and captures
// git stderr so the UI can surface auth failures (common on private
// Git hosts). `source: directory` marketplaces need no update — the user
// edits files in place — so we no-op. Returns the refreshed metadata so
// the caller can update its lastUpdated display without re-listing all
// marketplaces.
export async function refreshMarketplaceOnce(name: string, onPublish?: (publication: PluginPublication) => Promise<void>): Promise<RefreshResult> {
  if (!fs.existsSync(knownMarketplacesPath())) return { ok: false, error: 'known_marketplaces.json not found' }
  assertValidName(name, 'marketplace name')
  const known = readKnownMarketplaces()
  const entry = known[name] as any
  if (!entry?.installLocation) return { ok: false, error: `Marketplace "${name}" not found` }

  // The file is re-read when the result is recorded: the pull takes seconds and
  // the CLI or another window may add or remove marketplaces meanwhile.
  const stamp = (): string => {
    const lastUpdated = new Date().toISOString()
    updateKnownMarketplaces(current => {
      const live = current[name] as any
      if (!live || live.installLocation !== entry.installLocation) return false
      live.lastUpdated = lastUpdated
    })
    return lastUpdated
  }

  // Directory-backed marketplaces are live; skip.
  if (entry.source?.source === 'directory') {
    return { ok: true, lastUpdated: stamp(), changed: false }
  }

  const loc: string = entry.installLocation
  assertAbsolutePath(loc, 'installLocation')

  try {
    const { stdout: out } = await runGit(['pull', '--ff-only'], { cwd: loc, timeoutMs: 60_000 })
    let changed = !/Already up to date\.?/i.test(out)
    entry.lastUpdated = stamp()
    // Reconcile supported Git sources with their installed cache even when
    // this pull is unchanged: the previous launch may have advanced source
    // but failed before publishing the cache. A recorded revision avoids
    // recopying an already reconciled cache on each launch. Keep progressing
    // other sources; report partial failure through the existing result contract.
    const sourceErrors: string[] = []
    try {
      const subResults = await pullAllSubClones(loc)
      for (const r of subResults) {
        if (!r.ok) {
          sourceErrors.push(`${r.pluginName}: source update failed: ${r.error ?? 'unknown error'}`)
          continue
        }
        if (!r.skipped) {
          const sync = await syncPluginCacheFromSubClone(r.pluginName, name, loc, r.revision)
          if (sync.ok && sync.publication) await onPublish?.(sync.publication)
          changed = changed || !!r.changed || !!sync.changed
          if (!sync.ok) {
            sourceErrors.push(`${r.pluginName}: cache sync failed: ${sync.error ?? 'unknown error'}`)
          }
        }
      }
    } catch (err) {
      sourceErrors.push(`Source/cache sweep failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (sourceErrors.length) return { ok: false, changed, lastUpdated: entry.lastUpdated, error: redactUrlsInText(sourceErrors.join('\n')).slice(0, 2000) }
    return { ok: true, lastUpdated: entry.lastUpdated, changed }
  } catch (err: any) {
    const stderrRaw = typeof err?.stderr === 'string' ? err.stderr : err?.stderr?.toString() || ''
    const stderr = redactUrlsInText(stderrRaw).slice(0, 2000)
    let hint = ''
    if (/authentication failed|could not read (Username|Password)|unable to access/i.test(stderrRaw)) {
      hint = 'Authentication required. The stored URL probably lost its token — re-add the marketplace with a Personal Access Token.'
    } else if (/non-fast-forward|diverged/i.test(stderrRaw)) {
      hint = 'Local marketplace checkout diverged from remote. Remove and re-add the marketplace, or manually reset with git.'
    } else if (/terminal prompts disabled/i.test(stderrRaw)) {
      hint = 'Git needs credentials but none are available. Re-add the marketplace with a token.'
    }
    // `runGit` собирает message из аргументов команды и куска stderr, а в URL
    // маркетплейса вшит токен: редактировать только отдельное поле stderr
    // недостаточно — итоговый текст уходит и в журнал, и в тост. Чистить надо
    // ТЕКСТОВЫМ редактором: `new URL` читает «fatal: … https://u:t@host» как
    // адрес со схемой `fatal:` без пароля и вернул бы токен нетронутым.
    const message = [
      `git pull failed: ${redactUrlsInText(String(err?.message ?? err ?? 'unknown error'))}`,
      hint && `Hint: ${hint}`,
      stderr && `--- git stderr ---\n${stderr}`,
    ].filter(Boolean).join('\n')
    return { ok: false, error: message }
  }
}

// Refresh every marketplace whose `autoUpdate` flag is not explicitly
// false. Runs sequentially so we don't hammer the remote, but fire-and-
// forget from the caller's perspective — results are pushed to the UI via
// an `mcp-servers-changed`-style broadcast (`marketplaces:updated`) so
// the marketplace bar refreshes its chips when pulls finish. Один отказавший
// маркетплейс не останавливает остальные, но и не выдаётся за успех.
export async function refreshAllMarketplaces(
  window?: BrowserWindow, reloadPlugins?: () => Promise<void>, review?: (publication: PluginPublication) => Promise<void>,
): Promise<RefreshSweepResult> {
  if (!fs.existsSync(knownMarketplacesPath())) return { ok: true, results: [] }
  const known = readKnownMarketplaces() as any
  const names = Object.keys(known).filter(n => known[n]?.autoUpdate !== false)
  const results: MarketplaceOutcome[] = []
  let published = false
  for (const name of names) {
    let outcome: MarketplaceOutcome
    try {
      const result = await refreshMarketplaceOnce(name, async publication => {
        published = true
        await review?.(publication)
      })
      outcome = result.ok
        ? { name, ok: true, changed: result.changed }
        : { name, ok: false, error: result.error ?? 'Update failed' }
    } catch (err: any) {
      // Неожиданный бросок (повреждённый known-store, отказ записи) прежде
      // проглатывался пустым catch. Он такой же отказ, как и возвращённый.
      outcome = { name, ok: false, error: redactUrlsInText(String(err?.message ?? err)) }
    }
    if (!outcome.ok) console.warn(`[marketplaces] ${name}: refresh failed — ${outcome.error ?? ''}`)
    results.push(outcome)
    // Событие остаётся событием ЗАВЕРШЕНИЯ: `name` на месте ради прежних
    // слушателей, исход добавлен рядом. Без него чип гасил спиннер и молча
    // перечитывал список, как будто обновление прошло.
    if (window && !window.isDestroyed()) {
      window.webContents.send('marketplaces:updated', {
        name,
        ok: outcome.ok,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      })
    }
    // А вот хук `MarketplaceUpdated` — событие УСПЕХА: обновления не было,
    // значит и сообщать о нём нечего.
    if (!outcome.ok) continue
    try {
      const { emitBridgeHookEvent } = await import('@kamin/bridge-host/main/hooks/emit-bridge-event')
      emitBridgeHookEvent('MarketplaceUpdated', { name })
    } catch { /* ignore */ }
  }
  if (published) await reloadPlugins?.()
  return { ok: results.every(r => r.ok), results }
}
