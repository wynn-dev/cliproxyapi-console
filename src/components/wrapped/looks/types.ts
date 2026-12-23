import type { GitHubContributions, ShareSummary } from '@/lib/types'
import type { Wrapped } from '@/lib/wrapped'

export type Size = 'wide' | 'portrait' | 'story'

/** Pixels of each size: X's feed, Instagram's feed, and stories. */
export const SIZES: Record<Size, { w: number; h: number }> = {
  wide: { w: 1200, h: 675 },
  portrait: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
}

export type SlideId = 'cover' | 'models' | 'github' | 'value' | 'rhythm' | 'versus' | 'conversations'

/** One of two months compared: `days` of it count. `name` is "October" or "Oct 1–23", and `when` "in October" or "on Oct 1–23". */
export interface Side {
  s: ShareSummary
  name: string
  when: string
  days: number
}

export interface LookData {
  s: ShareSummary
  w: Wrapped
  /** `name` is "November 2026" or "All time". */
  period: { name: string; soFar: boolean; allTime: boolean }
  /** A month and the one before it, both with tokens: the period's own, or for all time the latest pair. `title` is "November 2026". */
  versus?: { title: string; before: Side; now: Side }
  /** January 1 of `year` to the end of the period, or to today when `soFar`. Absent without a username. */
  github?: GitHubContributions & { year: number; soFar: boolean }
}

export interface WrappedLook {
  id: string
  name: string
  /** The images this look has something to say with, in order. render() is the whole image, edge to edge, at SIZES[size]. */
  slides(data: LookData): { id: SlideId; render(size: Size): React.ReactNode }[]
}
