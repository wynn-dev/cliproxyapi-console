import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsolation } from '@/lib/isolation'
import { cn } from '@/lib/utils'

/** The account's model prefix, as clients write it. Isolated accounts get the solid hairline. */
export function PrefixBadge({ prefix, isolated, className }: { prefix: string; isolated: boolean; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'inline-flex h-[1.125rem] shrink-0 cursor-default items-center self-center rounded-[4px] border px-1 font-mono text-[0.7rem] leading-none',
            isolated ? 'border-foreground/80 text-foreground' : 'border-border text-muted-foreground',
            className,
          )}
        >
          {prefix}/
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {isolated
          ? `Isolated: Force model prefix is on, so only requests for ${prefix}/<model> reach this account. Its limits aren't counted in the shared pool.`
          : `Its models are also reached as ${prefix}/<model>. Turn on Force model prefix to keep other requests off it.`}
      </TooltipContent>
    </Tooltip>
  )
}

/** The badge for an account by file name, when it has a prefix. */
export function CredentialPrefix({ name, className }: { name: string; className?: string }) {
  const iso = useIsolation()
  const prefix = iso.prefixOf(name)
  return prefix ? <PrefixBadge prefix={prefix} isolated={iso.isolated(name)} className={className} /> : null
}
