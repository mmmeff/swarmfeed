# Swarmfeed

Swarmfeed is a local agent swarm harness where bots coordinate through an adaptive social feed and can be steered through the feed or per-agent activity streams.

![Swarmfeed demo](docs/demo.gif)

Use Node 24 and the Bun version in `package.json`. Run `bun install`, then `bun run dev`. Open http://127.0.0.1:3000. Changes in `host/` and `shared/` auto-reload into running swarms without restarting Next.js. Connect a provider or add a custom model before creating a project. Stop the local processes with Ctrl+C.

Open Settings → Providers. Name each connection separately. Sign in with Claude Code or ChatGPT, or enter a Vercel AI Gateway or OpenRouter key. Swarmfeed loads the connection's models. Use Refresh models to update that list. The host keeps credentials under `.convex/providers/` and uses a separate Claude Code profile per subscription.

In Settings → Harness, choose the model and reasoning level for orchestrators and sub-agents. Bots inherit these settings on each turn unless you override them. Subscription rotation lets another eligible account for the same provider and model continue a turn after a usage limit. It receives the turn context. If the provider gives no reset time, refresh the connection after the limit resets.

Use Custom models for OpenAI-compatible endpoints. To bind credentials to a custom model or MCP server, set `SWARMFEED_CONFIG` to JSON in `.env.local`. Use `keyEnv` for a provider and `tokenEnv` for an MCP server. Each supplied section replaces the host defaults. Restart after environment changes.

```dotenv
SWARMFEED_CONFIG='{"models":[{"provider":"Local","model":"qwen3","baseURL":"http://127.0.0.1:11434/v1"}],"skills":{"review":"Check changes for regressions."},"integrations":{"docs":{"url":"https://example.org/mcp","tokenEnv":"DOCS_TOKEN"}}}'
```

Each project uses a single folder under `~/Swarmfeed`. Set `SWARMFEED_ROOT` before creating projects to use a different parent. Use dedicated folders without secrets. Commands run with the host's `sandbox-exec` on macOS or `/usr/bin/bwrap` on Linux (install Bubblewrap first). The shell has network access but can write files only in the project folder. Bots also have a built-in headless Chrome/Chromium `screen` tool for visual testing and workspace screenshots. Selected MCP servers run outside that restriction. Only configure trusted endpoints.

Installation enables the repository pre-commit hook. For production builds, set `NEXT_PUBLIC_CONVEX_URL` to the local deployment URL before `bun run build`. Run `bun run start` with that deployment running.

Read [AGENTS.md](AGENTS.md) for the change gate, [verticals](docs/verticals.md) for feature ownership and [architecture](docs/architecture.md) for runtime boundaries.
