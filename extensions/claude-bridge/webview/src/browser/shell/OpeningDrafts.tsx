//! Эти черновики ещё не принадлежат вкладке, поэтому видны и на пустой странице.
import { Button } from '../../components/ui/Button'
import { discardUnopened, unopened } from './typed-while-opening'

function retry(target: string): string {
  if (target === 'new') return 'Start another session without a folder to restore this draft.'
  if (target === 'folder') return 'Choose a folder again to restore this draft.'
  if (target.startsWith('folder:')) return 'Choose this folder again to restore your draft: ' + target.slice(7)
  return 'Reopen the same session to restore this draft.'
}

export function OpeningDrafts() {
  return <>{unopened.value.map(draft => <div role="status" class="ws-opening-draft">
    <strong>{retry(draft.target)}</strong>
    <p>{draft.text}</p>
    <Button size="icon" variant="ghost" aria-label="Discard draft" title="Discard draft" onClick={() => discardUnopened(draft)}>
      <i class="fas fa-xmark" />
    </Button>
  </div>)}</>
}
