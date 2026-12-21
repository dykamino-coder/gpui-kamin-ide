import { createContext, type ComponentChildren, type JSX } from 'preact'
import { useContext } from 'preact/hooks'
import { useTemporaryStatus } from '../shared/useTemporaryStatus'

const Confirm = createContext<(text: string) => void>(() => {})
export const usePluginFeedback = (): ((text: string) => void) => useContext(Confirm)

/** Keep feedback in the panel when refreshing the grid unmounts a card or dialog. */
export function PluginFeedback({ children }: { children: ComponentChildren }): JSX.Element {
  const [text, confirm] = useTemporaryStatus()
  return (
    <Confirm.Provider value={confirm}>
      <span role="status" style="padding-inline:24px;overflow-wrap:anywhere;font-size:var(--fs-sm);color:var(--accent-green)">{text}</span>
      {children}
    </Confirm.Provider>
  )
}
