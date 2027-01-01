import path from 'node:path'
import type { BrowserWindow } from '@kaminide/host-compat'
import { assertValidName, assertAbsolutePath } from '../validators'
import { redactUrlsInText } from './url-auth'
import { knownMarketplaces, updateOwnMarketplaces } from './known-store'
import type { PluginPublication } from '../plugins/publish'
import { updateInstalledSources, syncPluginCacheFromSubClone } from '../plugins/sub-clone'
import { runGit } from '../lib/git-async'
import { refreshCatalog } from './catalog-copy'
import { pullCheckout } from './pull'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { errorText } from '@kamin/bridge-contracts/error-text'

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
export async function refreshMarketplaceOnce(
  name: string, onPublish?: (publication: PluginPublication) => Promise<void>,
): Promise<RefreshResult> {
  assertValidName(name, 'marketplace name')
  const entry = knownMarketplaces()[name]
  if (!entry?.installLocation) return { ok: false, error: `Marketplace "${name}" not found` }
  const loc: string = entry.installLocation

  // The file is re-read when the result is recorded: the pull takes seconds and
  // the CLI or another window may add or remove marketplaces meanwhile.
  const stamp = async (): Promise<string> => {
    const lastUpdated = new Date().toISOString()
    await updateOwnMarketplaces(current => {
      const live = current[name]
      if (!live || live.installLocation !== loc) return false
      live.lastUpdated = lastUpdated
    })
    return lastUpdated
  }

  // Directory-backed marketplaces are live; skip.
  if (!entry.catalogOrigin && entry.source?.source === 'directory') {
    return { ok: true, lastUpdated: await stamp(), changed: false }
  }

  assertAbsolutePath(loc, 'installLocation')

  try {
    if (entry.catalogOrigin) {
      const changed = await refreshCatalog(entry)
      return { ok: true, changed, lastUpdated: await stamp() }
    }
    let changed = await pullCheckout(loc)
    const lastUpdated = await stamp()
    // Reconcile the installed plugins' sources with their cache even when
    // this pull is unchanged: the previous launch may have advanced source
    // but failed before publishing the cache. A recorded revision avoids
    // recopying an already reconciled cache on each launch. Keep progressing
    // other sources; report partial failure through the existing result contract.
    const sourceErrors: string[] = []
    try {
      const subResults = await updateInstalledSources(loc, name)
      for (const r of subResults) {
        if (!r.ok) {
          sourceErrors.push(`${r.pluginName}: source update failed: ${r.error ?? 'unknown error'}`)
          continue
        }
        if (!r.skipped) {
          const sync = await syncPluginCacheFromSubClone(r.pluginName, name, loc, r.revision, r.dir)
          if (sync.ok && sync.publication) await onPublish?.(sync.publication)
          changed = changed || sync.changed
          if (!sync.ok) {
            sourceErrors.push(`${r.pluginName}: cache sync failed: ${sync.error ?? 'unknown error'}`)
          }
        }
      }
    } catch (err) {
      sourceErrors.push(`Source/cache sweep failed: ${errorText(err)}`)
    }
    if (sourceErrors.length) return { ok: false, changed, lastUpdated, error: redactUrlsInText(sourceErrors.join('\n')).slice(0, 2000) }
    return { ok: true, lastUpdated, changed }
  } catch (err) {
    return { ok: false, error: pullFailure(err) }
  }
}

/** The marketplace as its remote has it now, as a copy in `place`; nothing here
 *  is brought to it. None for a folder of the person, which is always current. */
export async function marketplaceAhead(name: string, place: string): Promise<string | undefined> {
  const entry = knownMarketplaces()[name]
  const { source, installLocation: loc } = entry ?? {}
  if (!loc) throw new Error(`Marketplace "${name}" not found`)
  const copy = path.join(place, 'marketplace')
  if (entry?.catalogOrigin) {
    await refreshCatalog(entry, copy)
    return copy
  }
  if (source?.source === 'directory') return undefined
  const git = (cwd: string, ...args: string[]) => runGit(args, { cwd, timeoutMs: 60_000 })
  try {
    const origin = (await git(loc, 'remote', 'get-url', 'origin')).stdout.trim()
    await git(place, 'clone', '--quiet', loc, copy)
    await git(copy, 'remote', 'set-url', 'origin', origin)
    await pullCheckout(copy)
  } catch (error) {
    throw new Error(pullFailure(error))
  }
  return copy
}

/** Brings the checkout of a marketplace up to date and none of its installed plugins. */
export async function pullMarketplace(name: string): Promise<void> {
  const entry = knownMarketplaces()[name]
  if (entry?.catalogOrigin) {
    await refreshCatalog(entry)
    return
  }
  const loc = entry?.installLocation
  if (!loc) throw new Error(`Marketplace "${name}" not found`)
  try {
    await pullCheckout(loc)
  } catch (error) {
    throw new Error(pullFailure(error))
  }
}

function pullFailure(err: any): string {
  const stderrRaw = typeof err?.stderr === 'string' ? err.stderr : err?.stderr?.toString() || ''
  const stderr = redactUrlsInText(stderrRaw).slice(0, 2000)
  let hint = ''
  if (/authentication failed|could not read (Username|Password)|unable to access/i.test(stderrRaw)) {
    hint = 'Authentication required. The stored URL probably lost its token — re-add the marketplace with a Personal Access Token.'
  } else if (/fast-forward|diverg|unrelated histories|overwritten by|not uptodate/i.test(stderrRaw)) {
    hint = 'The copy of this marketplace on your computer has changes of its own, so it was not updated. To drop them, remove the marketplace and add it again.'
  } else if (/terminal prompts disabled/i.test(stderrRaw)) {
    hint = 'Git needs credentials but none are available. Re-add the marketplace with a token.'
  }
  // `runGit` собирает message из аргументов команды и куска stderr, а в URL
  // маркетплейса вшит токен: редактировать только отдельное поле stderr
  // недостаточно — итоговый текст уходит и в журнал, и в тост. Чистить надо
  // ТЕКСТОВЫМ редактором: `new URL` читает «fatal: … https://u:t@host» как
  // адрес со схемой `fatal:` без пароля и вернул бы токен нетронутым.
  return [
    `git pull failed: ${redactUrlsInText(String(err?.message ?? err ?? 'unknown error'))}`,
    hint && `Hint: ${hint}`,
    stderr && `--- git stderr ---\n${stderr}`,
  ].filter(Boolean).join('\n')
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
  const names = Object.entries(knownMarketplaces()).filter(([, entry]) => entry.autoUpdate !== false).map(([name]) => name)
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
      emitPageEvent(window.webContents, 'marketplaces:updated', {
        name,
        ok: outcome.ok,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      })
    }
    // А вот хук `MarketplaceUpdated` — событие УСПЕХА: обновления не было,
    // значит и сообщать о нём нечего.
    if (!outcome.ok) continue
    try {
      const { emitBridgeHookEvent } = await import('../hooks/emit-bridge-event')
      emitBridgeHookEvent('MarketplaceUpdated', { name })
    } catch { /* ignore */ }
  }
  if (published) await reloadPlugins?.()
  return { ok: results.every(r => r.ok), results }
}
