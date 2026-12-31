import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { WaitingMark } from '../common/WaitingMark'
import styles from './ActivityIndicator.module.css'

interface ActivityIndicatorProps {
  visible: boolean
  waiting?: boolean
  text: string
  thinking?: string
  /** Spinner highlight colour — defaults to the global `--accent-primary`,
   *  pass the active tab's per-agent colour to make the indicator match
   *  the chat it belongs to. */
  color?: string
}

function truncateThinking(s: string): string {
  const oneLine = s.replace(/\s+/g, ' ').trim()
  return oneLine.length > 120 ? oneLine.slice(0, 120) + '…' : oneLine
}

/**
 * Replace the "(Ns · …)" seconds prefix with a client-side live counter.
 * The CLI prints the status line only every few seconds, so without this the
 * number looks frozen. We anchor on the last server-reported value and tick
 * locally once per second.
 */
function useLiveText(rawText: string, visible: boolean): string {
  const anchor = useRef<{ serverSec: number; receivedAt: number; rawText: string } | null>(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!visible) { anchor.current = null; return }
    // Extract leading "(Ns" — the first number before 's'
    const m = rawText.match(/\((\d+)s/)
    if (m) {
      anchor.current = { serverSec: parseInt(m[1]!, 10), receivedAt: Date.now(), rawText }
    } else {
      anchor.current = null
    }
  }, [rawText, visible])

  useEffect(() => {
    if (!visible || !anchor.current) return
    const id = setInterval(() => setTick(t => t + 1), 500)
    return () => clearInterval(id)
  }, [rawText, visible])

  if (!anchor.current || anchor.current.rawText !== rawText) return rawText
  const a = anchor.current
  const elapsed = a.serverSec + Math.floor((Date.now() - a.receivedAt) / 1000)
  return a.rawText.replace(/\(\d+s/, `(${elapsed}s`)
}

export function ActivityIndicator({ visible, text, thinking, color, waiting }: ActivityIndicatorProps): JSX.Element | null {
  const label = /^[\s.·…✢✳✶✻✽]*$/.test(text) ? '' : text.trim()
  const preview = thinking ? truncateThinking(thinking) : ''
  // Working can arrive before the first tool or between two status updates.
  const liveText = useLiveText(label || (preview ? '' : 'Working…'), visible)
  if (!visible) return null
  // CSS-module class still owns the spinner geometry/animation; we only
  // override the colour inline so the indicator picks up the
  // active tab's accent (red/pink/orange/etc.) instead of the always-
  // blue --accent-primary fallback.
  const spinnerStyle = color ? `color:${color}` : undefined
  return (
    <span class={styles.indicator} role="status">
      {waiting ? <WaitingMark /> : <span class={styles.spinner} style={spinnerStyle} aria-hidden="true">
        <i /><i /><i />
      </span>}
      {liveText && <span class={styles.text}>{liveText}</span>}
      {preview && <span class={styles.thinking} aria-hidden="true" data-tooltip={thinking}>{liveText && '· '}{preview}</span>}
    </span>
  )
}
