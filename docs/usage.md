# Usage history

CLIProxyAPI keeps per-request usage only briefly. The console collects it continuously into SQLite (`usage.db` in the
data directory), so **Usage** has history by model, credential, client key and provider: requests, tokens, latency,
failures, and requests turned away before they reached an account.

History is kept forever unless you set [`USAGE_RETENTION_DAYS`](running.md#options).

## Value at API prices

The value shown is what the traffic would have cost at the providers' public API list prices. It is not a bill. Claude,
OpenAI and Gemini models are priced, including Claude models served through Antigravity. A model or service tier that
isn't in the [price list](../server/api-prices.ts) gets no price rather than a guess. When a provider announces a price
change, each request is valued at the price in force when it was made.

## Lost prompt caches

**Insights** lists the conversations that lost their prompt cache, how many tokens they sent again uncached, and why: for
example, the conversation moved to another account, or sat idle longer than the cache lasts. It also has a plain summary
of the last 7 days.

## Wrapped

**Wrapped** turns a month, or all time, into images to post: tokens, models, value at API prices, daily and weekly
rhythm, the month before, conversations and your GitHub contributions. There are three looks (Poster, Grid and
Statement) and three sizes (wide for X, portrait for feeds, and story). **Play** shows them full screen as a story.

**Copy link** stores an image on the console and gives it a public address that needs no key. Anyone with the link can
open it.

## Possible usage gap

**Possible usage gap** on Usage, or `usage.gap: true` on the [health endpoint](running.md#health-checks), means that at
least three successful generation requests within one minute of the last hour still have no matching usage after a
minute's grace. This needs CLIProxyAPI's file logging.

The console compares short request IDs, endpoints and times against all attempts, including retries. Records that arrive
late can clear the warning. Access logs alone can't confirm token counts or reconstruct costs.

## How usage is collected

CLIProxyAPI removes each batch of records before sending it, so a lost batch can't be asked for again. The console
therefore:

1. streams each reply, without a short timeout, to a private file in `usage-spool/` in the data directory;
2. parses it and commits the records to `usage.db`;
3. only then removes the file.

Leftover files are retried on startup and before each poll. Records are deduplicated by execution ID, or by a hash of the
record for older CLIProxyAPI versions.

- **Treat the spool like the database.** Raw replies can include client keys and headers.
- Clearing usage history also removes pending batches.
- A normal stop waits for the active poll.
- If a write to the spool fails, the console holds that batch in memory and pauses new fetches until it can write it. A
  graceful shutdown retries the write before exiting.
- A broken connection can still lose bytes CLIProxyAPI never delivered. The console keeps incomplete replies and recovers
  the complete records before the cut.
- The `usage_polls` table keeps a day of poll and replay attempts: times, counts fetched and newly committed, and errors
  by stage, without response bodies.
