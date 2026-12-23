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

export interface LookData {
  s: ShareSummary
  w: Wrapped
  /** `name` is "November 2026" or "All time". */
  period: { name: string; soFar: boolean; allTime: boolean }
  /** The month before, for a finished month that has one with tokens. `prevName` is "October". */
  prev?: ShareSummary
  prevName?: string
  /** January 1 of `year` to the end of the period, or to today when `soFar`. Absent without a username. */
  github?: GitHubContributions & { year: number; soFar: boolean }
}

export interface WrappedLook {
  id: string
  name: string
  /** The images this look has something to say with, in order. render() is the whole image, edge to edge, at SIZES[size]. */
  slides(data: LookData): { id: SlideId; render(size: Size): React.ReactNode }[]
}
