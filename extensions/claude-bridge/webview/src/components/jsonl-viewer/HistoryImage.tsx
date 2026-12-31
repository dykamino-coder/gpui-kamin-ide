import { useEffect, useRef, useState } from 'preact/hooks'
import { VerifiedUpload } from '../common/VerifiedUpload'
import { observeThumbnail, type ThumbnailSize } from '../../lib/thumbnail-visibility'
import { ChatImage } from '../common/ChatImage'

type Source = { file: string; src?: never } | { src: string; file?: never }

// Only the mounted child owns a verified upload URI. An inline model image
// belongs to the transcript, but its decoded thumbnail can leave the DOM too.
export function HistoryImage({ file, src, alt }: Source & { alt: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const [open, setOpen] = useState(false)
  const [space, setSpace] = useState<ThumbnailSize>()
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    return observeThumbnail(ref.current!, (near, size) => {
      setSpace(size)
      setNear(near)
    })
  }, [])
  const releaseSpace = () => setSpace(undefined)
  return <span ref={ref} title={file && alt} class={file === undefined ? 'history-image inline-thumbnail' : 'history-image'} style={file === undefined ? undefined : space}
    onLoadCapture={releaseSpace} onErrorCapture={releaseSpace}>
    {near || open
      ? file !== undefined
        ? <VerifiedUpload key={file} file={file} alt={alt} onOpen={setOpen} reserved={!!space} unavailable={releaseSpace} />
        : <ChatImage src={src} alt={alt} onOpen={setOpen} />
      : space || file === undefined ? null : alt}
  </span>
}
