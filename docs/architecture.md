# Runtime boundaries

Use [the vertical registry](verticals.md) for domain ownership. Within each vertical:

- `shared/` owns pure contracts. Keep database access, environment reads and React out of this zone.
- `convex/` owns persistence and business invariants. Validate public arguments and returns. Authorize each operation against server-side identity before accessing private records. Bound reads with indexes and pagination. Keep writes transactional and make retried external work idempotent.
- `web/` owns presentation. Use server components by default. Subscribe from client components through the root provider. Import generated references from `convex/_generated/api`, never a server implementation. Derive UI state from query results instead of mirroring data in effects.
- `verify/` exercises public interfaces. Use isolated data and wait for observable state. Keep integration checks independent of rendering. Use Playwright for browser behavior.

## Local runtime

`bun run dev` starts Convex and launches Next. On first use, Convex configures an anonymous local deployment and writes the connection settings to the root `.env.local`. Bun loads that file for the web command. Only expose the public deployment URL to the browser. Keep local deployment state and environment files out of version control. Check in regenerated `convex/_generated/` bindings with changes to the API.

The public app query returns only the project name. Add authorization before exposing private data. No deployment provider or identity system is configured.
