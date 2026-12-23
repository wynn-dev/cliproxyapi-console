# Accounts, limits and routing

How the console shows what each account has left, and how it decides which account takes the next request.
[Gemini subscriptions](gemini.md) work a little differently and have their own page.

## Limits

The Overview lists every Claude and Codex account with its own limits: 5-hour, weekly and, for Claude, Fable. Each line
says how much is left and when it resets. Above the accounts, each provider's weekly limit and Claude's Fable limit are
added up across its accounts.

**Gauges** on the Overview picks which limits it shows, for all browsers. It changes only what is shown there: account
panels still show every limit, and the reserve and the routing still use every one.

Select an account to open its panel: why it is held back if it is, its limits, its last 24 hours, and its settings.

**Limits over time**, further down the Overview, charts each account through its current window and on to the reset at
the pace so far. **Insights** has the forecast for the whole pool: when each one reaches its reserve if use goes on at
the pace of the last few days.

### Idle accounts

Limits are read from the provider's replies to requests, so an account that isn't used keeps showing the numbers from
its last one, and their age. **Settings → Routing → Check the limits of idle accounts** asks Anthropic or OpenAI
about every 10 minutes instead, for each Claude and Codex account that served nothing in that time. It is off by default:
the pages it reads are the ones Claude Code and Codex use themselves, but they are undocumented, and calling them like
this is a terms-of-service grey area.

### Limit resets

Claude lets some subscription accounts clear their 5-hour limit once a week, and hands out resets of the Fable limit. A
Claude account's panel says whether the weekly one is left and how many Fable resets the account has, and lets you use
them. A 5-hour reset leaves the weekly limit as it is; a Fable reset also gives back what Fable used of the weekly
limit that week.

## The reserve

The console turns an account off before a limit runs out, and back on when the limit resets, so people who use the
account directly keep some room. The reserve is 5% by default, set separately for the 5-hour, weekly and Fable limits in
**Settings → Routing**; `0` turns one off. Reaching the Fable reserve holds only Fable requests: the account keeps
serving every other model.

- **Paid extra usage.** With extra usage turned on, Anthropic keeps serving a Claude account that has run out and bills
  its owner. The console holds an account that starts doing this until the limit resets. This is on by default.
- **Signed-out accounts** are taken out of rotation until you sign them in again.
- **When every account is held back**, requests fail until one resets. You can turn on a reserved account by hand on the
  Credentials page, or let the console release the one with the most left (**Settings → Routing**, off by default).
  Accounts on paid extra usage and signed-out accounts are never released this way.

## Smart account order

With the fill-first strategy, the console orders accounts of the same priority so that the one whose weekly limit resets
soonest is used first, and its allowance doesn't expire unused. An account within 3% of its reserve stops taking new
conversations. The ones already on it stay, and keep their prompt cache, only while **Settings → Routing → Session
affinity** is on.

It works by setting account priorities. Priorities you set yourself still come first, and turning smart order off in
**Settings → Routing** puts them back. It is on by default and does nothing under the other routing strategies.

## API key fallback

Mark a Claude or Codex API key group as a fallback (**API providers**, in the group's editor) and it only takes traffic
while none of that provider's accounts can: all held back, cooling down or signed out. It leaves rotation a minute after
an account is back, so conversations move back to the account instead of staying on the billed key.

## Credentials

**Credentials** signs in Claude, Codex and Gemini (Antigravity) accounts and takes uploaded credential files. Each one
shows its traffic and cooldowns and can be enabled, disabled or edited, one at a time or in bulk.

**Mythos access**, in a Claude account's panel, is for accounts in Anthropic's Cyber Verification Program. It adds the
Claude Mythos models to CLIProxyAPI's model list and keeps Mythos requests on the accounts that have access.

## API providers and client keys

Upstream API keys and your own client keys have editors, so you don't write YAML. Each upstream key shows its spend at
API prices, its rate limits and, once you enter your balance, the credits it has left. It is flagged when the provider
says it is out of credits.
