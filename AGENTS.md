# Swarmfeed

Single-package TypeScript repo (`bun`): Next.js (`web/`), Convex (`convex/`), pure contracts (`shared/`), integration/E2E verification (`verify/`). Read `docs/verticals.md` before adding or changing features, schemas, routes, or infra to locate the owning vertical and verify dependency order. Read `docs/architecture.md` when touching Convex runtime, HTTP ingress, local/self-hosted env config or deployment topology.

## Gate

Run before finishing any change:

```sh
bun fmt --check && bun run typegen && bun lint && bun run typecheck && bun run build
```

## Enforced rules

| Rule                         | Do this instead                                                                                                                                                         | Enforcer                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Runtime boundaries           | Import only allowed zones (`shared/` everywhere, `convex/_generated/api` outside `convex/`); cross runtimes over APIs.                                                  | `project/enforce-boundaries`, `import/no-cycle` |
| Consistent create actions    | Render every "New …" action with `CreateButton` (`web/components/ui/create-button.tsx`) instead of a `<Button>` wrapping a `Plus` icon.                                 | `project/use-create-button`                     |
| No React effects             | Derive during render, subscribe with Convex queries, run side effects in event handlers.                                                                                | `project/no-use-effect`                         |
| No web timers                | Model UI transitions explicitly or drive them from Convex reactive state.                                                                                               | `project/no-web-timers`                         |
| No unit tests                | Verify with integration and E2E suites in `verify/*.{integration,e2e}.test.*`.                                                                                          | `project/no-unit-tests`                         |
| No unsolicited Markdown      | Encode constraints in types, lint rules, or code. Keep Markdown to the paths in `allowedMarkdownRoots` in `lint/plugin.ts`, including Next's generated `web/AGENTS.md`. | `project/no-unsolicited-markdown`               |
| No prose comments            | Express intent in code and rationale in PRs (directives, `// WARNING:`, and public TSDoc only).                                                                         | `landmines/no-comments`                         |
| Honest checks & repo hygiene | Use real implementations, real signals, explicit exports, and standard `package.json` scripts; no mocks, sleeps, retries, silent catches, or `scripts/` dirs.           | `@interfere/landmines`                          |
| Strict types at boundaries   | Parse external inputs once at entry points; keep internal code free of `any`, unsafe casts, `!`, and unhandled promises.                                                | `tsconfig.json`, `.oxlintrc.json`               |
| Scoped env & logging         | Read `process.env` only in `**/env.ts`, configs, and `infra/`; use structured logging outside `evals/` and `verify/`.                                                   | `node/no-process-env`, `no-console`             |

## Judgment rules

1. Work by vertical (`docs/verticals.md`). Treat `docs/verticals.md` as the single source of truth for vertical ownership and dependency order. Reuse an existing vertical's contracts and APIs first, extend the owning vertical across `shared/`, `convex/`, `web/`, and `verify/` when new behavior belongs to its domain, and create a new vertical only when no existing vertical fits without blurring ownership or inverting dependencies (registering it in `docs/verticals.md` in the same change). Depend only on upstream verticals in the DAG, never downstream ones.
2. Climb the correction ladder. Fix recurring mistakes at the highest layer that holds: architecture/types -> a `lint/plugin.ts` rule whose message names the replacement -> verification -> `AGENTS.md` last. Delete a prose rule once structure enforces it.
3. Verify with integration tests first, then E2E in `verify/`. Prove every new lint rule or check fails on a real broken case before trusting it.

## Kokonut UI

This project installs UI components from Kokonut UI (`@kokonutui` in `components.json`).

- Before building an animated or interactive component from scratch, check `https://kokonutui.com/llms.txt` (any docs page is available as Markdown by appending `.md`, e.g. `https://kokonutui.com/docs/buttons/particle-button.md`).
- Install with the shadcn CLI, never by pasting code: `bunx shadcn add @kokonutui/<name> -p web/components/kokonutui` (writes into `web/components/kokonutui/` and installs dependencies; standard shadcn primitives install to `web/components/ui/` without `-p`).
- Installed components are project code: edit them in place rather than wrapping them, and refactor any `useEffect` or web timers they ship to satisfy `project/no-use-effect`, `project/no-web-timers`, and `landmines/no-comments`.
