# CPA Console

CPA Console puts your Claude, Codex and Gemini subscriptions behind one API and shows what every account has left. It
downloads [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), keeps it running, and gives you a web page to
manage it.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/overview-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/screenshots/overview-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.webp">
  <img src="docs/screenshots/overview-light.webp" alt="The Overview: CLIProxyAPI running, accounts available, and the limits left on each account">
</picture>

## Install

```sh
curl -fsSL https://cliproxyui.weish.me | sh
cliproxyui
```

The first line installs a single binary for Linux or macOS (x64 and arm64) into `~/.local/bin`, without sudo, after
checking it against the release's `SHA256SUMS`. The second starts the console and prints a setup link. Open it, choose the
proxy's port, save the management key it generated, and click **Start CLIProxyAPI**. While you fill in the form, the
console downloads the latest CLIProxyAPI release for your platform and checks it against that release's checksums.

## See when each limit runs out

Every Claude and Codex account is charted through its 5-hour, weekly and Fable limits, on to the reset at the pace so far.
Gemini accounts show theirs [with Google's own CLI installed](docs/gemini.md#quota).

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/limits-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/screenshots/limits-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/limits-dark.webp">
  <img src="docs/screenshots/limits-light.webp" alt="Limits over time: each account through its current window, with its pace up to the reset">
</picture>

## Leave room for the person whose account it is

Before a limit runs out, the console takes the account out of rotation, and puts it back when the limit resets. The last 5%
stays free for whoever uses the account directly, or as much as you choose. [How accounts are chosen](docs/accounts.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/reserve-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/screenshots/reserve-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reserve-dark.webp">
  <img src="docs/screenshots/reserve-light.webp" alt="An account held back at its reserve, with when it comes back and what is left of each limit" width="576">
</picture>

## Know what the traffic is worth

CLIProxyAPI forgets each request within the hour. The console keeps them all, by model, account, client key and provider,
with what they would have cost at API prices. [How usage is collected](docs/usage.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/usage-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/screenshots/usage-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/usage-dark.webp">
  <img src="docs/screenshots/usage-light.webp" alt="Usage over 30 days: requests, tokens and value at API prices">
</picture>

## Find the conversations that lost their cache

A conversation that loses its prompt cache sends everything again at full price. Insights lists each one with the reason:
the account changed, say, or it sat idle too long.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/insights-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/screenshots/insights-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/insights-dark.webp">
  <img src="docs/screenshots/insights-light.webp" alt="Lost prompt caches: tokens sent again each day, the causes, and the latest conversations">
</picture>

## Post your month

Wrapped turns a month, or all time, into images in three looks and three sizes, or plays them full screen as a story.

<p align="center">
  <img src="docs/screenshots/wrapped-poster-tokens.webp" alt="Poster look: 2.09 billion tokens in a month" width="32%">
  <img src="docs/screenshots/wrapped-grid-hours.webp" alt="Grid look: requests by hour and weekday" width="32%">
  <img src="docs/screenshots/wrapped-statement-months.webp" alt="Statement look: the month against the one before" width="32%">
</p>
<p align="center">
  <img src="docs/screenshots/wrapped-poster-github.webp" alt="Poster look: a year of GitHub contributions" width="32%">
  <img src="docs/screenshots/wrapped-grid-value.webp" alt="Grid look: what the month was worth at API prices" width="32%">
  <img src="docs/screenshots/wrapped-statement-rhythm.webp" alt="Statement look: the busiest hour of the day" width="32%">
</p>

The screenshots are the real app with made-up accounts and traffic.

## Connect your clients

Clients talk to CLIProxyAPI directly, at `http://<server>:8317/v1`, with a key from the **Client keys** page.

**Connect** has ready-to-run setup for Claude Code, Codex, the Antigravity CLI and other clients, with your address and key
filled in, and checks from your browser that both work. For Codex it is one command that adds the proxy to
`~/.codex/config.toml` and keeps your other settings, so plain `codex` uses it. Remove the `model_provider` line to go back
to your ChatGPT account.

Agents can also check their own limits, tokens and costs, through a [read-only MCP server](docs/mcp.md).

## Keep it running

```sh
cliproxyui service install
```

On Linux this starts the console at boot, with systemd. On macOS it starts when you log in, with launchd. It restarts
CLIProxyAPI when that crashes or stops answering, and both update from the console in one click.

- [Running](docs/running.md): the service, health checks for uptime monitors, every option, settings and logs
- [Updating](docs/updating.md): updates, rolling back, and moving from the old npm package
- [Accounts](docs/accounts.md): limits, the reserve, account order, API key fallback
- [Gemini](docs/gemini.md): signing in, quota, and what works differently
- [Usage](docs/usage.md): prices, Wrapped, and what a possible usage gap means
- [MCP](docs/mcp.md): limits and usage for coding agents

## Security

- **Finish setup right away.** The setup link contains a one-time token. Until setup is done, anyone with the link can
  claim the console.
- **The console serves plain HTTP.** To reach it over the internet, put it behind a reverse proxy that handles TLS, such as
  Caddy or nginx, with `HOST=127.0.0.1` and `TRUST_PROXY=1`, or use an SSH tunnel.
- Five wrong keys from one address lock that address out for 15 minutes.
- The console checks the management key itself before it forwards anything to CLIProxyAPI. CLIProxyAPI's own remote
  management stays off, because the console reaches it over localhost.

## Development

```sh
pnpm install
CPA_CONSOLE_DATA=/tmp/cpa-dev pnpm dev
```

This runs the server on `:8320` in watch mode and Vite on `:5173`. Open the Vite address; the setup link the server prints
works there too, with its port changed to 5173.

The app is Vite, React 19, TanStack Router, Query and Table, shadcn/ui (Radix, Tailwind v4) and Recharts. The server is Hono
on Node, with `node:sqlite` for history. `pnpm test` runs the tests in `test/` with `node --test`; CI runs them on every
pull request, with the type check, lint and app build.

`pnpm build` puts the app and a binary for your machine in `release/`, and `node scripts/build.ts --all` builds every
platform from any of them. The binary is a Node single executable application: the server bundled into one file, with the
app beside it, injected into a pinned Node 24.

## License

[MIT](LICENSE)
