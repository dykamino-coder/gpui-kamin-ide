// The shell draws the text editor and follows these `editor.*` settings of the
// project and of the user; the configuration layers live in this process.
import { getAllConfig, initialSettings, loadingSettings, onConfigChange } from "../services/config.js"

const PREFIX = "editor."
const KEYS = ["tabSize", "insertSpaces", "detectIndentation"]

/** Send the options now and after every change of one of them. */
export function shareEditorOptions(broadcast: (channel: string, payload: unknown) => void): () => void {
  let sent = false
  const send = () => {
    sent = true
    const config = getAllConfig()
    broadcast("kamin:editor:options", Object.fromEntries(KEYS.map((key) => [key, config[PREFIX + key]])))
  }
  if (loadingSettings()) void initialSettings().then(() => { if (!sent) send() })
  else send()
  const stop = onConfigChange((keys) => {
    if (keys.some((key) => KEYS.includes(key.slice(PREFIX.length)) && key.startsWith(PREFIX))) send()
  })
  return () => { sent = true; stop() }
}
