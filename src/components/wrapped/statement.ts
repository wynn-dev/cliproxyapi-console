import { dayDate, type Wrapped } from '@/lib/wrapped'

export type SlideRatio = 'wide' | 'portrait' | 'story'

/**
 * Three first-class output ratios, each composed for its own shape (never cropped or scaled).
 * Story keeps all text and figures strictly outside the top 250px and bottom 340px Instagram overlays
 * (paddingTop 264px, paddingBottom 356px) while the archival paper bleeds cleanly edge-to-edge.
 */
export const RATIO_SPECS: Record<
  SlideRatio,
  {
    label: string
    width: number
    height: number
    padding: string
    footerPt: number
    footerSize: number
  }
> = {
  wide: {
    label: 'Wide (16:9)',
    width: 1200,
    height: 675,
    padding: '48px 56px 40px 56px',
    footerPt: 34,
    footerSize: 18,
  },
  portrait: {
    label: 'Portrait (4:5)',
    width: 1080,
    height: 1350,
    padding: '72px 72px 60px 72px',
    footerPt: 40,
    footerSize: 22,
  },
  story: {
    label: 'Story (9:16)',
    width: 1080,
    height: 1920,
    padding: '264px 72px 356px 72px',
    footerPt: 44,
    footerSize: 22,
  },
}

/**
 * Design C ("A printed statement") palette:
 * Warm archival uncoated paper, deep carbon ink, quiet graphite, and a single flat spot colour
 * (Ledger Emerald) used once per slide. Zero gradients, glows, or decorative chrome.
 */
export const STATEMENT = {
  paper: '#F5F3EC',
  ink: '#10100F',
  muted: '#636058',
  stone: '#E5E1D5',
  tick: '#DED9CC',
  spot: '#0B8A45',
  /** 5-level GitHub calendar scale built from paper stone to deep Ledger Emerald. */
  github: ['#E5E1D5', '#9BD7B3', '#44B473', '#0B8A45', '#065229'] as const,
}

/** Readable period span, e.g. "Oct – Dec 2026" or "December 2026". */
export function formatStatementPeriod(w: Wrapped, fallbackName: string, inProgress = false) {
  if (!w.allTime) return inProgress ? `${fallbackName} so far` : fallbackName
  const first = dayDate(w, 0)
  const last = dayDate(w, Math.max(0, w.perDay.length - 1))
  const m1 = first.toLocaleDateString('en', { month: 'short' })
  const m2 = last.toLocaleDateString('en', { month: 'short' })
  if (first.getFullYear() === last.getFullYear()) {
    if (first.getMonth() === last.getMonth()) return last.toLocaleDateString('en', { month: 'long', year: 'numeric' })
    return `${m1} – ${m2} ${last.getFullYear()}`
  }
  return `${m1} ${first.getFullYear()} – ${m2} ${last.getFullYear()}`
}
