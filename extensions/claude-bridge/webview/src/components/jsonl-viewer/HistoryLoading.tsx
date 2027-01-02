import type { JSX } from 'preact'
import { useLoading } from '../../lib/chat-stands'
import { WaitingCue } from '../common/WaitingCue'

/** Mounted only while the conversation is empty. */
export function HistoryLoading(): JSX.Element {
  useLoading()
  return <WaitingCue chat title="Loading conversation…" />
}