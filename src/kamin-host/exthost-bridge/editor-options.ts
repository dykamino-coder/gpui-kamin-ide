// The shell draws the text editor and follows these `editor.*` settings of the
// project and of the user; the configuration layers live in this process.
import { getAllConfig, onConfigChange } from "../services/config.js"

const PREFIX = "editor."
const KEYS = ["tabSize", "insertSpaces", "detectIndentation"]

/** Send the options now and after every change of one of them. */
export function shareEditorOptions(broadcast: (channel: string, payload: unknown) => void): () => void {
  const send = () => {
    const config = getAllConfig()
    broadcast("kamin:editor:options", Object.fromEntries(KEYS.map((key) => [key, config[PREFIX + key]])))
  }
  send()
  return onConfigChange((keys) => {
    if (keys.some((key) => KEYS.includes(key.slice(PREFIX.length)) && key.startsWith(PREFIX))) send()
  })
}
