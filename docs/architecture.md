# Runtime boundaries

Use [the vertical registry](verticals.md) for domain ownership. Within each vertical:

- `shared/` owns pure contracts. Keep database access, environment reads and React out of this zone.
- `convex/` owns persistence and business invariants. Validate public arguments and returns. Authorize each operation against server-side identity before accessing private records. Bound reads with indexes and pagination. Keep writes transactional and make retried external work idempotent.
- `web/` owns presentation. Use server components by default. Subscribe from client components through the root provider. Import generated references from `convex/_generated/api`, never a server implementation. Derive UI state from query results instead of mirroring data in effects.
- `host/` runs the TypeScript model loop and sandbox on the operator's machine. Use generated Convex references. Only the host resolves provider and MCP credentials.
- `verify/` exercises public interfaces. Use isolated data and wait for observable state. Keep integration checks independent of rendering.

## Local runtime

`bun run dev` starts an anonymous local Convex deployment, a host worker and a loopback-only Next server. The launcher provisions separate host and operator credentials in the local deployment. Next serves the operator session to the local browser only. The operator is trusted across projects. Do not publish this server through a proxy or tunnel.

The loopback provider listener accepts authenticated commands from Next and single-use OAuth callbacks. Only provider metadata and model capabilities reach Convex. Keep the local `.convex/providers/` credential files out of project sandboxes and source control.

Convex issues a time-limited capability per bot turn. The bot's project and role come from that capability. The operator can privately steer any enabled bot. Each bot can read only its own conversation and background threads. Bots coordinate through project posts and comments. Previewing a bot's timeline never takes a reservation.

Keep `.env.local` and local deployment state out of version control. Check in regenerated `convex/_generated/` bindings with changes to the API.
