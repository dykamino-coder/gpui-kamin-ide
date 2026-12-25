import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { requestUploadImage } from '../../lib/upload-images'
import { ChatImage } from './ChatImage'

export function VerifiedUpload({ file, alt, onOpen, reserved, unavailable }: {
  file: string; alt: string; reserved?: boolean; onOpen?: (open: boolean) => void; unavailable?: () => void
}) {
  const bridge = useBridge()
  const [src, setSrc] = useState<string | null>()
  useEffect(() => {
    if (!bridge?.readUploadImage) return
    return requestUploadImage(bridge, file, value => {
      if (!value) unavailable?.()
      setSrc(value)
    })
  }, [bridge, file])
  if (reserved && src === undefined) return null
  return src ? <ChatImage src={src} alt={alt} onOpen={onOpen} /> : <>{alt}</>
}
