# Limits and usage for agents (MCP)

Coding agents connected through CLIProxyAPI can check how much of their limits is left, and look into their own token use
and costs. The console serves an MCP server for this at `http://<console-host>:8320/console/mcp` (Streamable HTTP). It is
read-only: it changes nothing and never sends requests to providers.

**Connect → Limits and usage for agents** in the console has the setup below with the address and a key filled in. Here,
replace `<console-host>` and `<client key>`; the **Client keys** page has the keys.

## Set it up

Claude Code (`--scope user` adds it for every project):

```sh
claude mcp add --scope user --transport http cpa-limits http://<console-host>:8320/console/mcp --header "Authorization: Bearer <client key>"
```

Codex, at the end of `~/.codex/config.toml`:

```toml
[mcp_servers.cpa-limits]
url = "http://<console-host>:8320/console/mcp"
http_headers = { Authorization = "Bearer <client key>" }
```

To keep the key out of the file, use `bearer_token_env_var = "CPA_CLIENT_KEY"` instead of `http_headers`, with the key in
that environment variable.

The Antigravity CLI:

```sh
agy mcp add --header "Authorization: Bearer <client key>" cpa-limits http://<console-host>:8320/console/mcp
```

The Antigravity app, in `mcp_config.json` (**MCP Servers → Manage MCP Servers → View raw config**):

```json
{
  "mcpServers": {
    "cpa-limits": {
      "serverUrl": "http://<console-host>:8320/console/mcp",
      "headers": { "Authorization": "Bearer <client key>" }
    }
  }
}
```

Other MCP clients connect the same way: the URL, with the key as a Bearer token or in an `X-Api-Key` header.

## Use the harness's own key

The server takes the client key your harness already sends to CLIProxyAPI, and finds the account from that key's requests
of the last 6 hours: the account that answered the newest one is the current one. When there were none, or other
sessions share the key, it says so and returns the pool.

So connect with the same key the harness uses, and give each harness a key of its own. Then `my_limits` and `mineOnly`
usage queries reflect its own traffic.

## Tools

| Tool | Answers |
| --- | --- |
| `my_limits` | How much is left on the account serving this client key (each limit's % left, reset time, age of the reading, and the reserve), plus its provider's pool. Can narrow to one model. |
| `pool_limits` | Every account's limits and availability across Claude, Codex and Antigravity. Can narrow to one provider. |
| `usage_summary` | Request counts, success rate, tokens (input, uncached, cached, cache write, output, reasoning), cache hit rate, average latency and time to first token, cost at API prices in USD, conversation stats, and the top models, providers, accounts and masked client keys. Optionally a time series. |
| `usage_sessions` | The top or most recent conversations: peak and average prompt size, tokens, cache hit rate, compactions, forks, cost at API prices, and a summary of prompt cache breaks and their causes. |
| `usage_requests` | Individual requests, by session, model, provider, account, status or caller key, sorted by recency, cost, tokens, input or output size, or latency. |

The three usage tools take a preset window (`1h`, `6h`, `24h`, `7d`, `30d`, `all`; `24h` when left out) or ISO `from` and
`to` timestamps. They filter by `mineOnly`, `provider`, `model` and `account` (by credential name), plus `status` or
`sessionId` where it applies.

## Who can read what

Anyone with a client key can read every account's name, limits and usage history this way. Client keys are always masked
in the answers. Wrong keys count towards the [console's lockout](../README.md#security).
