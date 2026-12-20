// What makes a composer submission sendable: typed text, or one or more
// attachments (an image, a document, a folder) with no text at all. A message
// that can go with text can go without it; nothing is added in the user's name.
// Every client asks this one rule (button, Enter, queue, cut-in).
export function hasSubmissionContent(text: string, attachments: number): boolean {
  return text.trim() !== '' || attachments > 0
}