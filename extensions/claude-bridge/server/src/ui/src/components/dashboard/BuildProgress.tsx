/** Progress of the one-time statistics build (after an upgrade). */
export function BuildProgress({ pct }: { pct: number }) {
  return (
    <div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 13 }} role="status">
      <div style={{ marginBottom: 8 }}>Preparing statistics… {pct}%</div>
      <div style={{ height: 4, borderRadius: 2, background: 'var(--bg-hover)', overflow: 'hidden' }}>
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background: 'var(--accent-blue)',
            transition: 'width var(--transition-slow)',
          }}
        />
      </div>
    </div>
  )
}
