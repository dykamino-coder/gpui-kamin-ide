//! Preparation and recovery actions for attachments and dictation in this draft.
import type { DraftOperation } from '../../lib/draft-owner'
import { Button } from '../ui/Button'

interface Props {
  operations: DraftOperation[]
  currentOperations: DraftOperation[]
}

export function DraftPreparation({ operations, currentOperations }: Props) {
  if (!operations.length) return null
  const preparationType =
    currentOperations.find((op) => op.type !== 'file' && op.type !== 'file-picker')?.type ??
    currentOperations[0]?.type ??
    'file'
  const preparationReason = currentOperations.some((op) => op.status === 'failed')
    ? 'Resolve the failed attachment or transcription before sending.'
    : {
        file: 'Attaching file…',
        'file-picker': 'Choosing file…',
        microphone: 'Requesting microphone access…',
        recording: 'Recording…',
        transcribing: 'Transcribing…',
      }[preparationType]

  return (
    <div role="status" class="draft-operations">
      <span>{preparationReason}</span>
      {operations.map((op) => (
        <div key={op.id}>
          <span>
            {op.label}
            {op.status === 'failed' ? `: ${op.error}` : ''}
          </span>
          {op.status === 'failed' && (
            <Button size="compact" onClick={op.retry}>
              Retry
            </Button>
          )}
          <Button size="compact" variant="danger" onClick={op.discard}>
            Discard
          </Button>
        </div>
      ))}
    </div>
  )
}
