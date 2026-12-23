# Gemini subscriptions

Gemini subscriptions sign in through CLIProxyAPI's Antigravity provider: **Credentials → Add → Antigravity**. All of their
traffic goes out through CLIProxyAPI as the Antigravity app. The console never sends a request to Google itself, and
offers no Gemini CLI or Gemini API key sign-in for subscriptions.

## Quota

CLIProxyAPI learns nothing about these accounts' quota. The console shows it when the official Antigravity CLI (`agy`) is
installed on its machine, on `PATH` or in `~/.local/bin`; [`CPA_CONSOLE_AGY`](running.md#options) names another place.

- Every 5 minutes the console runs `agy usage --json` for each account, the CLI's own command, and shows its 5-hour and
  weekly limits for Gemini models. When it fails for an account, the console waits longer before each new try, up to an
  hour.
- agy also reports limits for other model groups. They start hidden on the Overview; **Gauges** shows them, and the
  account's panel always lists them.
- This works on Linux only. On macOS and Windows agy keeps its sign-in in the keychain.

agy reports the account it is signed in to, so each account gets an agy home of its own in the console's data folder
(`agy/`), holding the account's current access token. It runs without the system keychain, so it never falls back to your
own agy login. agy is never given the refresh token, so it can't refresh or rotate CLIProxyAPI's sign-in: while the access
token has expired, the console waits for CLIProxyAPI to refresh it.

## Routing

There is no reserve for these accounts, and their limits aren't added up. When a model runs out, CLIProxyAPI cools it down
on that account and moves on, as long as cooldowns are on. That is the default: **Settings → Retries & cooldown → Disable
cooldowns** is off, and no provider or credential turns them off. With cooldowns off, it keeps sending to the used-up
account.

Signed-out accounts are taken out of rotation like Claude and Codex ones. [Smart account order](accounts.md#smart-account-order),
the run-out forecast and [API key fallback](accounts.md#api-key-fallback) cover Claude and Codex only.

## Usage and clients

Their traffic shows in Usage like any other account's, with Gemini and Claude models at their API prices. Clients reach
Gemini models at the usual addresses, and **Connect → Other clients** has a request in Gemini format too.

**Connect → Antigravity CLI** sets agy itself up to run through the proxy. agy's own model names don't reach the proxy, so
the model goes after `gemini-api://`; the page fills it in. Its built-in web search needs a model alias that new installs
already have, and the page offers to add it where it is missing. Claude models that allow fewer than 65,536 output tokens,
such as Haiku 4.5, don't work in agy.
