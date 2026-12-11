import { useQuery } from '@tanstack/react-query'
import { queries } from '@/lib/queries'
import type { Isolation } from '@/lib/types'

/** Isolated iff CPA forces model prefixes and the account has one (server/prefixes.ts). */
export const isIsolated = (iso: Isolation | undefined, name: string) => !!iso?.forceModelPrefix && !!iso.prefixes[name]?.trim()

/** Each credential's model prefix, and which accounts it isolates from the shared pool. */
export function useIsolation(enabled = true) {
  const q = useQuery({ ...queries.isolation(), enabled })
  return {
    pending: enabled && q.isPending,
    prefixOf: (name: string) => q.data?.prefixes[name]?.trim() || undefined,
    isolated: (name: string) => isIsolated(q.data, name),
  }
}
