// Only a local answer returns the keyboard. Passive receipts and replayed
// cards use the signals directly and have no reason to move the cursor.
import { returnToMessage } from '../../lib/chat-focus'
import { submitQuestion } from '../../signals/widgets'

export function answerCard(...args: Parameters<typeof submitQuestion>): void {
  submitQuestion(...args)
  returnToMessage(args[0])
}
