import { hasUnsavedChoice } from '../browser/draft-choices'
import { hasHeldSend } from '../components/input-bar/use-held-send'
import { save as savePlace } from '../signals/scroll-memory'
import { activeWidgets } from '../signals/widgets'
import { draftOperations, draftSaveFailures } from './draft-owner'
import { hasUnfinishedText } from './early-draft'
import { hasAnswer } from './kept-answers'
import { hasUnansweredSend } from './unanswered-sends'
import { hasLocalRetry } from './undelivered'

// Only cache eviction asks, after leaving() has saved the pending draft.
// Work belongs to the document even before binding or after a tab change.
// A failed operation still owns its Retry until discarded or completed.
export function canSuspend(): boolean {
  if (draftOperations.peek().length || hasUnfinishedText() || hasUnsavedChoice()) return false
  for (const failure of draftSaveFailures.peek().values()) if (failure.kind === 'save') return false
  if (hasHeldSend() || hasUnansweredSend() || hasLocalRetry()) return false
  if (activeWidgets.peek().some(card => !card.closed && hasAnswer(card.data))) return false
  return savePlace()
}
