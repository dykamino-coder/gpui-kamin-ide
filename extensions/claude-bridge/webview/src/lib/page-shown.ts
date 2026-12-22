/** The host drops events for a hidden page: chat and Customize hide each other
 *  in KaminIDE. A view of host state reads it again each time its page is shown. */
export function onPageShown(read: () => void): () => void {
  const shown = () => { if (!document.hidden) read() }
  document.addEventListener('visibilitychange', shown)
  return () => document.removeEventListener('visibilitychange', shown)
}
