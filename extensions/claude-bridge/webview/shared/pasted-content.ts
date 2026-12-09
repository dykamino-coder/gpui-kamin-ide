// The Claude CLI can store pasted input inside a wrapper:
//   <pasted_content id="9459">\n…text…\n</pasted_content id="9459">
// The wrapper is the CLI's record of how the text arrived, not part of what the
// user wrote. The chat and the queue matcher compare and show the text alone.
// Shared by the webview and the browser workspace host; the server keeps its
// own copy for receipts (server/src/core/pty/transcript-prompts.ts).

const WRAPPED = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g

export function withoutPasteWrapper(text: string): string {
  if (!text.includes('<pasted_content')) return text
  const unwrapped = text.replace(WRAPPED, (_all, _id: string, inner: string) => inner)
  return unwrapped === text ? text : unwrapped.trim()
}
