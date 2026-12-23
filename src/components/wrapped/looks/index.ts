import type { WrappedLook } from './types'

// While the looks are being drawn on their own branches: whichever of them is here, in this order.
const modules = import.meta.glob<Record<string, WrappedLook>>(['./poster.tsx', './grid.tsx', './statement.tsx'], { eager: true })

export const LOOKS: WrappedLook[] = ['poster', 'grid', 'statement'].flatMap((id) => modules[`./${id}.tsx`]?.[id] ?? [])
