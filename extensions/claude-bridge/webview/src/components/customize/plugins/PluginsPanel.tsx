import type { JSX } from 'preact'
import { useState, useEffect, useRef } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { isBrowserHost } from '../../../lib/webview-api'
import type { InstalledPluginInfo } from '@kamin/bridge-contracts/plugin-contents'
import type { MarketplaceInfo, MarketplacePlugin } from '@kamin/bridge-contracts/types'
import { PluginsTabs } from './PluginsTabs'
import { MarketplaceRow } from './MarketplaceRow'
import { MarketplaceCloneForm } from './MarketplaceCloneForm'
import { PluginFeedback } from './PluginFeedback'
import { PluginsGrid } from './PluginsGrid'
import { PluginCard } from './PluginCard'
import { OfficialCatalog } from './OfficialCatalog'
import { showToast } from '../../../signals/toasts'
import { Button } from '../../ui/Button'
import { readPluginsCache, writePluginsCache } from './plugins-cache'
import { installedInOrder, pluginMatchesSearch } from './plugin-search'
import light from '../../ui/WaitingLight.module.css'
import styles from './PluginsPanel.module.css'
import { QUIET_MS } from '../../../lib/wait-clock'
import { PanelError } from '../../ui/PanelError'
import { errorText, ownErrors } from '../../../lib/own-errors'

type Tab = 'installed' | 'anthropic' | 'personal'

export function PluginsPanel(): JSX.Element {
  const bridge = useBridge()
  const [tab, setTab] = useState<Tab>('installed')
  const [search, setSearch] = useState('')
  const [marketplaces, setMarketplaces] = useState<MarketplaceInfo[]>([])
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(null)
  const [plugins, setPlugins] = useState<MarketplacePlugin[]>([])
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPluginInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  // Background revalidation in progress (cache already painted) — drives the
  // thin non-blocking progress bar instead of the full-surface spinner.
  const [bgRefreshing, setBgRefreshing] = useState(false)
  const [loadProgress, setLoadProgress] = useState<{ done: number; total: number; current: string | null } | null>(null)
  const [showCloneForm, setShowCloneForm] = useState(false)
  const loadGeneration = useRef(0)
  const disposed = useRef(false)
  const currentTab = useRef<Tab>(tab)
  const currentMarketplace = useRef<string | null>(selectedMarketplace)
  currentTab.current = tab
  currentMarketplace.current = selectedMarketplace
  const isCurrent = (generation: number): boolean => !disposed.current && loadGeneration.current === generation

  useEffect(() => {
    disposed.current = false
    return () => { disposed.current = true; loadGeneration.current++ }
  }, [bridge])

  // Installed hides marketplace chips, so it owns its completion subscription.
  // Coalesce a completion burst into one in-flight read and one trailing read.
  useEffect(() => {
    let cancelled = false
    let running = false
    let queued = false
    const off = bridge.onMarketplaceUpdated((payload) => {
      if (cancelled || disposed.current || currentTab.current !== 'installed') return
      if (payload.ok === false) showToast({ type: 'error', title: payload.name, message: payload.error || 'Update failed' })
      queued = true
      if (running) return
      running = true
      void (async () => {
        try {
          do {
            queued = false
            await loadInstalled(true) // Disk may have partial successes.
          } while (queued && !cancelled && !disposed.current && currentTab.current === 'installed')
        } finally { running = false }
      })().catch((error) => {
        if (!cancelled && !disposed.current) showToast({ type: 'error', title: 'Plugin list unavailable', message: errorText(error) })
      })
    })
    return () => { cancelled = true; off() }
  }, [bridge])

  // Subscribe once to the browse-progress stream of a long marketplace list.
  useEffect(() => {
    const off = bridge.onPluginsBrowseProgress((p) => {
      if (disposed.current || currentTab.current === 'installed') return
      if (p.done >= p.total) setLoadProgress(null)
      else setLoadProgress({ done: p.done, total: p.total, current: p.current })
    })
    return off
  }, [bridge])

  async function loadMarketplaces(activeTab: Tab, force = false): Promise<void> {
    const generation = ++loadGeneration.current
    setLoadError(null)
    if (activeTab === 'installed') {
      await loadInstalled(force, generation)
      return
    }
    try {
      const all = await ownErrors(bridge).listMarketplaces()
      if (!isCurrent(generation)) return
      const filtered = all.filter((m) =>
        activeTab === 'anthropic' ? m.isAnthropicOfficial : !m.isAnthropicOfficial
      )
      setMarketplaces(filtered)
      if (filtered.length > 0) {
        const first = currentMarketplace.current && filtered.find((m) => m.name === currentMarketplace.current)
          ? currentMarketplace.current
          : filtered[0].name
        currentMarketplace.current = first
        setSelectedMarketplace(first)
        await loadMarketplacePlugins(first, force, generation)
      } else {
        setPlugins([]); setLoading(false); setBgRefreshing(false); setLoadProgress(null)
      }
    } catch (err) {
      if (isCurrent(generation)) { setPlugins([]); setLoadError(errorText(err)); setLoading(false); setBgRefreshing(false); setLoadProgress(null) }
    }
  }

  async function loadInstalled(force = false, generation?: number): Promise<void> {
    if (disposed.current || currentTab.current !== 'installed') return
    generation ??= ++loadGeneration.current
    const cached = force ? null : readPluginsCache<InstalledPluginInfo[]>('installed')
    if (cached) {
      setInstalledPlugins(cached); setLoading(false); setBgRefreshing(true)
    } else {
      setLoading(true)
    }
    try {
      const result = await ownErrors(bridge).listInstalledPlugins()
      if (!isCurrent(generation) || currentTab.current !== 'installed') return
      setLoadError(null)
      setInstalledPlugins(result ?? [])
      writePluginsCache('installed', result ?? [])
    } catch (error) {
      if (!isCurrent(generation)) return
      setLoadError(errorText(error))
    }
    if (!isCurrent(generation)) return
    setLoading(false); setBgRefreshing(false); setLoadProgress(null)
  }

  // Cache-first: paint the last-known list INSTANTLY from persisted state, then
  // revalidate in the BACKGROUND (thin progress bar, panel stays interactive).
  // `force` (the refresh button) bypasses the cache for a full reload.
  async function loadMarketplacePlugins(name: string, force = false, generation?: number): Promise<void> {
    if (disposed.current || currentTab.current === 'installed' || (currentMarketplace.current && currentMarketplace.current !== name)) return
    generation ??= ++loadGeneration.current
    setLoadError(null)
    const cacheKey = `mkt.${name}`
    const cached = force ? null : readPluginsCache<MarketplacePlugin[]>(cacheKey)
    if (cached) {
      setPlugins(cached); setLoading(false); setBgRefreshing(true)
    } else {
      setLoading(true)
    }
    try {
      const result = await ownErrors(bridge).browseMarketplace(name)
      if (!isCurrent(generation)) return
      setPlugins(result ?? [])
      writePluginsCache(cacheKey, result ?? [])
    } catch (err) {
      if (!isCurrent(generation)) return
      if (cached) showToast({ type: 'error', title: `${name} was not refreshed`, message: errorText(err) })
      else { setPlugins([]); setLoadError(errorText(err)) }
    }
    if (!isCurrent(generation)) return
    setLoading(false); setBgRefreshing(false); setLoadProgress(null)
  }

  useEffect(() => {
    loadMarketplaces(tab)
  }, [tab, bridge])

  function handleTabChange(newTab: Tab): void {
    loadGeneration.current++
    currentTab.current = newTab
    currentMarketplace.current = null
    setTab(newTab)
    setSelectedMarketplace(null)
  }

  async function handleMarketplaceSelect(name: string): Promise<void> {
    currentMarketplace.current = name
    setSelectedMarketplace(name)
    await loadMarketplacePlugins(name)
  }

  async function handleRefresh(): Promise<void> {
    await loadMarketplaces(tab, true) // force: bypass cache for a full reload
  }

  /** Opens the tab that lists this marketplace: a new one can belong to the other. */
  async function openMarketplace(name: string): Promise<void> {
    setShowCloneForm(false)
    try {
      const target = (await ownErrors(bridge).listMarketplaces()).find((m) => m.name === name)
      if (!target) throw new Error('This marketplace is no longer added.')
      const nextTab: Tab = target.isAnthropicOfficial ? 'anthropic' : 'personal'
      if (nextTab !== tab) handleTabChange(nextTab)
      currentMarketplace.current = name
      setSelectedMarketplace(name)
      if (nextTab === tab) await loadMarketplaces(tab)
    } catch (error) { showToast({ type: 'error', title: `${name} was not opened`, message: errorText(error) }) }
  }

  async function handleLocalPlugin(): Promise<void> {
    try {
      const result = await ownErrors(bridge).installLocalPlugin()
      if (result) {
        if (!isBrowserHost()) return await handleRefresh()
        setSearch('')
        handleTabChange('installed')
      }
    } catch (err) {
      showToast({ type: 'error', title: 'Plugin install failed', message: errorText(err), duration: 5000 })
    }
  }

  const isInstalledTab = tab === 'installed'
  const showMarketplaceRow = !isInstalledTab

  let content: JSX.Element
  if (loading) {
    content = loadProgress ? (
      <div class={styles.loaderRow}>
        <div class={styles.loaderInner}>
          <i class="fas fa-spinner fa-spin" />
          <span class={styles.loaderLabel}>Loading</span>
          <span class={styles.loaderCounter}>{loadProgress.done + 1}/{loadProgress.total}</span>
          <span class={styles.loaderCurrent}>{loadProgress.current || ''}</span>
        </div>
      </div>
    ) : (
      <div class={styles.placeholder}>
        <i class="fas fa-spinner fa-spin" /> Loading...
      </div>
    )
  } else if (isInstalledTab) {
    const filtered = installedInOrder(installedPlugins, search)
    const failure = loadError && <PanelError message={loadError} onRetry={() => void handleRefresh()} kept={installedPlugins.length > 0} />
    if (failure && !installedPlugins.length) content = failure
    else if (filtered.length === 0) {
      content = <div class={styles.placeholder}>
        {search ? 'No installed plugins match your search.' : 'No plugins installed.'}
        {!search && isBrowserHost() && <>
          <p style="color:var(--text-secondary);line-height:1.5">Browse a marketplace, or import a plugin directory from the workspace container.</p>
          <Button onClick={() => handleTabChange('personal')}>Add a plugin</Button>
        </>}
      </div>
    } else {
      content = (
        <>
          {failure && <div style="grid-column:1/-1">{failure}</div>}
          {filtered.map((p) => (
            <PluginCard
              key={`${p.marketplace}/${p.name}`}
              name={p.name}
              version={p.version}
              description={p.description}
              marketplace={p.marketplace} marketplaceAddress={p.marketplaceAddress}
              isCached={p.isCached}
              isInstalled={true}
              enabled={p.enabled !== false}
              installPath={p.installPath}
              counts={p.counts}
              dependencies={p.dependencies}
              onRefresh={loadInstalled}
              onOpenAsMarketplace={openMarketplace}
            />
          ))}
        </>
      )
    }
  } else if (loadError) {
    content = <PanelError message={loadError} onRetry={() => void handleRefresh()} />
  } else {
    const filtered = plugins.filter((p) => pluginMatchesSearch(p, search))
    if (tab === 'anthropic' && marketplaces.length === 0) content = <OfficialCatalog onAdded={openMarketplace} />
    else if (filtered.length === 0) {
      content = <div class={styles.placeholder}>
        {search ? 'No plugins match your search.' : 'No plugins found.'}
        {!search && isBrowserHost() && <>
          <p style="color:var(--text-secondary);line-height:1.5">{tab === 'personal' && marketplaces.length === 0
            ? 'Use Add marketplace or plugin to add a Git URL or import a directory from the workspace container.'
            : 'Refresh this marketplace to load its available plugins.'}</p>
          {marketplaces.length > 0 && <Button onClick={() => void handleRefresh()}>Refresh marketplace</Button>}
        </>}
      </div>
    } else {
      content = (
        <>
          {filtered.map((p) => (
            <PluginCard
              key={`${p.marketplace}/${p.name}`}
              name={p.name}
              version={p.version}
              description={p.description}
              marketplace={p.marketplace} marketplaceAddress={marketplaces.find((m) => m.name === p.marketplace)?.address}
              author={p.author}
              isCached={p.isCached}
              isInstalled={p.isInstalled}
              installPath={p.installPath}
              pluginPath={p.pluginPath}
              counts={p.counts}
              isDownloaded={p.isDownloaded}
              cloneFailed={p.cloneFailed}
              cloneError={p.cloneError}
              declaredSourcePath={p.declaredSourcePath}
              onRefresh={() => loadMarketplacePlugins(selectedMarketplace!)}
            />
          ))}
        </>
      )
    }
  }

  return (
    <div class={styles.panel}>
      <div class={styles.topSection}>
        <h2 class={styles.title}>Browse plugins</h2>
        <PluginsTabs
          activeTab={tab}
          onTabChange={handleTabChange}
          searchValue={search}
          onSearchChange={setSearch}
        />
      </div>
      <PluginFeedback>
        {showMarketplaceRow && (
          <MarketplaceRow
            marketplaces={marketplaces}
            selectedName={selectedMarketplace}
            onSelect={handleMarketplaceSelect}
            onRefresh={handleRefresh}
            onAddGithubOrUrl={() => setShowCloneForm(true)}
            onAddLocal={handleLocalPlugin}
            allowAdd={tab === 'personal'}
          />
        )}

        {showCloneForm && (
          <MarketplaceCloneForm
            onDone={openMarketplace}
            onCancel={() => setShowCloneForm(false)}
          />
        )}

        <PluginsGrid>{content}</PluginsGrid>

        {bgRefreshing && (
          <div class={styles.bgBar} style={`--quiet:${QUIET_MS}ms`} role="status" aria-live="polite">
            <div
              class={loadProgress ? styles.bgBarFill : `${styles.bgBarWait} ${light.refresh}`}
              style={{ width: loadProgress && loadProgress.total > 0 ? `${Math.round((loadProgress.done / loadProgress.total) * 100)}%` : '100%' }}
            />
            <span class={styles.bgBarLabel}>
              <i class="fas fa-rotate fa-spin" /> Refreshing{loadProgress ? ` ${loadProgress.done + 1}/${loadProgress.total}` : '…'}
              {loadProgress?.current ? ` · ${loadProgress.current}` : ''}
            </span>
          </div>
        )}
      </PluginFeedback>
    </div>
  )
}
