import { useEffect, useState } from 'preact/hooks'

/** Restart the expiry even for identical consecutive confirmations. */
export function useTemporaryStatus(ms = 4000): [string, (text: string) => void] {
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), ms)
    return () => clearTimeout(timer)
  }, [notice, ms])
  return [notice?.text ?? '', text => setNotice(text ? { text } : null)]
}
