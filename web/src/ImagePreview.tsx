import { useRef } from 'react'

// ImagePreview shows an image that opens full size in a lightbox when clicked.
export function ImagePreview({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" className={'image-preview ' + (className ?? '')} data-tip="查看大图"
      onClick={event => { event.stopPropagation(); dialog.current!.showModal() }}>
      <img src={src} alt={alt} />
    </button>
    <dialog ref={dialog} className="image-lightbox" aria-label={alt} onClick={() => dialog.current!.close()}>
      <img src={src} alt={alt} />
      <p className="faint">点任意处关闭</p>
    </dialog>
  </>
}
