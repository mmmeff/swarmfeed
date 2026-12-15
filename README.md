# Swarmfeed

Run `bun install`, then `bun run dev`. Open http://127.0.0.1:3000. The page displays the project name from a live Convex query. Stop both processes with Ctrl+C.

Use the Bun version in `package.json`. Installation enables the repository pre-commit hook. For production builds, set `NEXT_PUBLIC_CONVEX_URL` to the target deployment URL before `bun run build`.

Read [AGENTS.md](AGENTS.md) for the change gate, [verticals](docs/verticals.md) for feature ownership and [architecture](docs/architecture.md) for runtime boundaries.
