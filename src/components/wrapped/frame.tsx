import { useLayoutEffect, useRef, useState } from 'react'
import { SIZES, type Size } from './looks/types'

/**
 * One image at its real size, scaled to the width of its place on the page. The scale sits on a
 * wrapper, so the captured element (and the image) stays full size.
 */
export function ImageFrame({ ref, size, children }: { ref: React.Ref<HTMLDivElement>; size: Size; children: React.ReactNode }) {
  const { w, h } = SIZES[size]
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = box.current!
    // Rounded up, so the image always reaches the edges of its place.
    const measure = () => setWidth(Math.ceil(el.getBoundingClientRect().width))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="overflow-hidden rounded-md border">
      <div ref={box} className="overflow-hidden" style={{ aspectRatio: `${w} / ${h}` }}>
        <div style={{ width: w, height: h, transform: `scale(${width / w})`, transformOrigin: 'top left' }}>
          <div ref={ref} style={{ width: w, height: h }}>
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}
