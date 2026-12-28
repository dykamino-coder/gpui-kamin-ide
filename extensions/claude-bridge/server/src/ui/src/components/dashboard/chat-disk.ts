import type { ChatDisk } from '@kamin/bridge-contracts/chat-disk'

export function formatDiskSize(n: number): string {
  if (n >= 1024 ** 4) return `${(n / 1024 ** 4).toFixed(2)} TiB`
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GiB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KiB`
  return `${n} B`
}

function usageSize(disk: ChatDisk, bytes: number) {
  return (disk.partial ? '≥ ' : disk.estimated ? '≈ ' : '') + formatDiskSize(bytes)
}

export function chatDiskItem(disk: ChatDisk | null | undefined, engine?: string) {
  const bytes = engine ? disk?.byEngine[engine] : disk?.totalBytes
  const label = 'Chats'
  if (!disk || typeof bytes !== 'number') return { label, value: disk === null ? 'Measuring…' : '—' }
  const hint = [
    'Chat history, subagents, session files and generated media on the server. Excludes DuckDB.',
    engine ? 'Shared storage is shown in the server total.' : 'Includes shared and unassigned files.',
    disk.partial ? 'Some files could not be measured.' : '',
    disk.estimated ? 'Logical size. Allocated blocks unavailable.' : '',
    new Date(disk.measuredAt).toLocaleString(),
  ]
    .filter(Boolean)
    .join(' ')
  return {
    label,
    value: usageSize(disk, bytes),
    color: disk.partial ? 'var(--accent-yellow)' : 'var(--text-primary)',
    hint,
  }
}

export function storageItems(disk?: ChatDisk | null) {
  const items: { label: string; value: string; color?: string; hint?: string }[] = [chatDiskItem(disk)]
  if (!disk) return items
  items.push({
    label: 'Shared',
    value: usageSize(disk, disk.sharedBytes),
    hint: 'Included in Chats. Multi-engine logs, files linked across engines and session data without a single owner.',
  })
  const volume = disk.volume
  if (volume && volume.totalBytes > 0) {
    const { availableBytes, totalBytes } = volume
    const ratio = availableBytes / totalBytes
    items.push({
      label: 'Disk free',
      value: `${formatDiskSize(availableBytes)} / ${formatDiskSize(totalBytes)}`,
      color: ratio < 0.05 ? 'var(--accent-red)' : ratio < 0.15 ? 'var(--accent-yellow)' : 'var(--text-primary)',
      hint: 'Available and total space on the server volume holding Bridge sessions.',
    })
  }
  return items
}
