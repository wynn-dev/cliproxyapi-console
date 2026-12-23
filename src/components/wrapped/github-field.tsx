import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { ApiError, consoleApi } from '@/lib/api'
import type { GitHubUsername } from '@/lib/types'
import { editedUsername } from '@/lib/wrapped'

/** Where the console keeps whose GitHub graph Wrapped shows. */
export const GITHUB_USERNAME_KEY = ['console', 'share', 'github-username']

/**
 * Whose graph the GitHub image shows, saved on the console. Empty clears it. `error` is what kept the
 * graph from loading, with onRetry to ask again.
 */
export function GitHubField({ username, loading, error, onRetry, onChange }: { username: string | null; loading: boolean; error: Error | null; onRetry: () => void; onChange: () => void }) {
  const qc = useQueryClient()
  // What is being typed, else nothing: the field then shows what is saved, also when a save ends after it was drawn afresh.
  const [draft, setDraft] = useState<string>()
  const save = useMutation({
    mutationFn: (githubUsername: string | null) => consoleApi<GitHubUsername>('/share/github-username', { method: 'PUT', body: { githubUsername } }),
    onSuccess: (saved, sent) => {
      qc.setQueryData(GITHUB_USERNAME_KEY, saved)
      setDraft((d) => (d === (sent ?? '') ? undefined : d))
      onChange()
    },
  })
  const commit = () => {
    const value = editedUsername(draft, username)
    setDraft(value)
    if (value !== undefined) save.mutate(value || null)
    else if (draft !== undefined) save.reset()
  }
  const retry = () => (save.error ? save.mutate(save.variables) : onRetry())

  const invalid = save.error instanceof ApiError && save.error.status === 400
  const missing = error instanceof ApiError && error.status === 404
  const failure = invalid ? 'That is not a GitHub username.' : save.error ? 'Could not save it.' : missing ? `GitHub has no user ${username}.` : error && 'Could not get your graph from GitHub.'
  const busy = save.isPending || loading

  return (
    <div className="space-y-1.5">
      <Label htmlFor="wrapped-github">GitHub username</Label>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <InputGroup className="w-52">
          <InputGroupInput
            id="wrapped-github"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!failure && !busy}
            aria-describedby="wrapped-github-note"
            value={draft ?? username ?? ''}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
          />
          {busy && (
            <InputGroupAddon align="inline-end">
              <InputGroupText>
                <Spinner />
              </InputGroupText>
            </InputGroupAddon>
          )}
        </InputGroup>
        <p id="wrapped-github-note" aria-live="polite" className="text-sm text-muted-foreground">
          {busy ? null : failure ? (
            <>
              {failure}{' '}
              {!invalid && (
                <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={retry}>
                  Try again
                </button>
              )}
            </>
          ) : (
            !username && 'Adds your contribution graph.'
          )}
        </p>
      </div>
    </div>
  )
}
