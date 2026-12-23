import { REPO } from '@/lib/wrapped'
import { RATIO_SPECS, STATEMENT, type SlideRatio } from './statement'

/**
 * A printed-statement folio at its exact pixel dimensions for the chosen ratio.
 * Everything inside this element is captured into the 2× PNG.
 */
export function SlideCanvas({
  ref,
  ratio = 'wide',
  footnote,
  children,
}: {
  ref?: React.Ref<HTMLDivElement>
  ratio?: SlideRatio
  /** Unused by Design C (each slide places the single spot colour intentionally); kept for StoryPlayer compatibility. */
  accent?: string
  /** Period label shown in the left gutter / masthead by each slide; kept in props for compatibility. */
  month?: string
  /** Optional factual right-aligned colophon note. */
  footnote?: string
  children: React.ReactNode
}) {
  const spec = RATIO_SPECS[ratio]
  return (
    <div
      ref={ref}
      className="flex flex-col select-none"
      style={{
        width: spec.width,
        height: spec.height,
        backgroundColor: STATEMENT.paper,
        color: STATEMENT.ink,
        padding: spec.padding,
        fontFamily: "'Geist Variable', sans-serif",
      }}
    >
      <div className="min-h-0 flex-1">{children}</div>
      <div
        className="flex items-baseline justify-between leading-none"
        style={{
          paddingTop: spec.footerPt,
          fontSize: spec.footerSize,
          color: STATEMENT.muted,
        }}
      >
        <span>{REPO}</span>
        {footnote && <span className="tabular">{footnote}</span>}
      </div>
    </div>
  )
}
