import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { PluginContents } from '@kamin/bridge-contracts/types'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import type { PluginContentItem } from '@kamin/bridge-contracts/plugin-contents'
import { CatalogIcon } from '../shared/CatalogIcon'
import styles from './PluginContentsPreview.module.css'
import { ownErrors } from '../../../lib/own-errors'

/** The parent keys this lazy preview by directory so late responses stay with their original card.
 *  With no directory the plugin's files are downloaded first. */
export function PluginContentsPreview({ dir, name, marketplace, onIcon }: {
  dir: string; name: string; marketplace: string; onIcon: (key: string) => void
}): JSX.Element | null {
  const bridge = useBridge()
  const [open, setOpen] = useState(false)
  const [contents, setContents] = useState<PluginContents | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const folder = useRef(dir)
  const [icons, setIcons] = useState<Map<string, string | undefined>>()
  useEffect(() => {
    if (!open) return
    return bridge.onMcpServersChanged?.(servers => {
      const keys = new Map<string, string | undefined>()
      for (const server of servers) {
        if (server.pluginName === name && server.marketplace === marketplace && server.pluginServerName) {
          keys.set(server.pluginServerName, server.iconKey)
        }
      }
      setIcons(keys)
    })
  }, [bridge, open, name, marketplace])

  async function toggle() {
    setOpen(!open)
    if (open || loading) return
    setIcons(undefined)
    setContents(null)
    setLoading(true)
    setError(null)
    try {
      let source: string | null = folder.current
      if (!source) {
        const download = await ownErrors(bridge).retryPluginSource(name, marketplace)
        if (!download.ok) throw new Error(download.error)
        source = await ownErrors(bridge).getPluginSourcePath(name, marketplace)
      }
      if (source) folder.current = source
      const result = source ? await ownErrors(bridge).getPluginContents(source) : null
      if (result) {
        setContents(result)
        if (!dir && result.iconKey) onIcon(result.iconKey)
      } else setError('The contents could not be read.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load contents')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div class={styles.wrap} data-preview-open={open || undefined}>
      <Button variant="ghost" aria-expanded={open}
        size="compact" class={styles.toggle}
        onClick={toggle}
        title={open ? 'Hide contents' : dir ? 'Show contents' : 'Download to preview contents'}
      >
        <i class={`fas fa-chevron-${open ? 'down' : 'right'}`} />
        {open ? 'Hide' : 'Preview'} contents
      </Button>
      {open && (
        <div class={styles.body} aria-busy={loading} tabIndex={0} role="region" aria-label="Plugin contents">
          {loading && <div class={styles.muted}><i class="fas fa-spinner fa-spin" /> {dir ? 'Loading…' : 'Downloading…'}</div>}
          {error && <div class={styles.error}>{error}</div>}
          {contents && (
            <>
              <Section
                icon="fa-graduation-cap"
                label="Skills"
                items={contents.skills}
              />
              <Section
                icon="fa-robot"
                label="Agents"
                items={contents.agents}
              />
              <Section
                icon="fa-terminal"
                label="Commands"
                prefix="/"
                items={contents.commands}
              />
              {contents.mcpServers.length > 0 && (
                <div class={styles.section}>
                  <div class={styles.sectionHeader}>
                    <i class="fas fa-plug" />
                    MCP servers ({contents.mcpServers.length})
                  </div>
                  <div class={styles.mcpList}>
                    {contents.mcpServers.map((server, index) => (
                      <span key={server} class={styles.mcpBadge}>
                        {server}
                        <CatalogIcon small ownOnly name={server} iconKey={icons ? icons.get(server) : contents.serverIcons?.[index] ?? undefined} />
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {contents.hooks.length > 0 && (
                <div class={styles.section}>
                  <div class={styles.sectionHeader}>
                    <i class="fas fa-anchor" />
                    Hooks ({contents.hooks.length})
                  </div>
                  <ul class={styles.itemList}>
                    {contents.hooks.map((h, i) => (
                      <li key={`${h.event}-${i}`} class={styles.item}>
                        <span class={styles.itemName} style="font-family:var(--font-mono);font-size:var(--fs-xs)">
                          <strong>{h.event}</strong>
                          {h.matcher && <> · <code style="color:var(--text-secondary)">{h.matcher}</code></>}
                          <span style="color:var(--text-muted);margin-left:6px">[{h.type}]</span>
                        </span>
                        {h.summary && <span class={styles.itemDesc}>{h.summary}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {contents.skills.length === 0
                && contents.agents.length === 0
                && contents.commands.length === 0
                && contents.mcpServers.length === 0
                && contents.hooks.length === 0 && (
                <div class={styles.muted}>No content found in this plugin directory.</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Section({
  icon, label, items, prefix,
}: {
  icon: string; label: string
  items: PluginContentItem[]
  prefix?: string
}): JSX.Element | null {
  if (!items.length) return null
  return (
    <div class={styles.section}>
      <div class={styles.sectionHeader}>
        <i class={`fas ${icon}`} />
        {label} ({items.length})
      </div>
      <ul class={styles.itemList}>
        {items.map(it => (
          <li key={it.name} class={styles.item}>
            <span class={styles.itemName}>
              {prefix || ''}{it.name}
              {it.iconKey && <CatalogIcon small ownOnly name={it.name} iconKey={it.iconKey} />}
            </span>
            {it.description && (
              <span class={styles.itemDesc}>{it.description}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
