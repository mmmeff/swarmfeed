# Verticals (Single Source of Truth)

This document is the single source of truth for Swarmfeed's vertical slices, their domain ownership, owned file surfaces, and dependency ordering. All other docs (`AGENTS.md`, `README.md`, `docs/architecture.md`) reference this file instead of maintaining duplicate copies.

## What a vertical is

A vertical is an end-to-end, verifiable capability spanning the repository's runtime zones (`shared/` contracts -> `convex/` schema, functions, workflows, webhooks -> `web/` Next.js UI -> `verify/` integration suites). No vertical ships as an isolated backend layer or UI stub without its contract and verification surface.

## Vertical rules

Follow this order before planning or editing code:

1. **Reuse first:** Locate the vertical that already owns the concept or capability in the registry below and consume its exported contracts, Convex functions, UI components, or verification helpers.
2. **Extend second:** When new behavior belongs to an existing vertical's domain, extend that vertical in place across the affected zones (`shared/`, `convex/`, `web/`, `verify/`) rather than creating a parallel vertical or scattering logic across unrelated modules.
3. **Create a new vertical last:** Add a new vertical only when no existing vertical owns the capability and extending one would blur domain ownership or invert the dependency graph. Register the new vertical (ID, slug, owned surfaces, upstream dependencies, and status) in this file in the same change.
4. **Preserve dependency ordering:** A vertical may depend only on upstream verticals listed in its `Depends on` column (and their transitive ancestors), never on downstream verticals. If an upstream vertical needs to support future downstream behavior, expose a clean typed seam upstream and let the downstream vertical plug into it.
5. **Preserve runtime zone boundaries:** Every vertical still obeys `project/enforce-boundaries` (`shared/` everywhere, `convex/_generated/*` outside `convex/`, no `useEffect` or web timers in `web/`).

## Vertical registry

| ID  | Slug      | Owns                                                                                                                                    | Primary surfaces                                                                                                                                                                                | Depends on | Status      |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------- |
| 0.1 | app-shell | Document shell, public app identity, Convex connection and shared UI primitives                                                         | `shared/app.ts`, `convex/app.ts`, `web/app/`, `web/components/ui/`                                                                                                                              | None       | Implemented |
| 1.0 | swarm     | Project lifecycle, bot profiles, providers, harness defaults, skills, social feed, operator messages, background work and live activity | `shared/{swarm,settings,harness,providers,provider-commands,transcript,social,activity,algorithm,media}.ts`, `convex/`, `host/`, `web/{swarm,settings}/`, `web/app/settings/`, `verify/swarm.*` | 0.1        | Implemented |

## Shipping a vertical

1. Name the user outcome and the observable result that proves it. Trace the path from the entry point to the data owner. Register the smallest slice that delivers that outcome.
2. List direct upstream IDs. Follow their dependencies back to the roots. If the path returns to this slice, move the shared contract to its owner before writing code. Keep product behavior out of the shell.
3. Define the contract once. Add schema, indexes, permissions and functions together. Connect the real route and handle loading, empty, denied and failure states where applicable. Keep unrelated schema and route changes separate.
4. Exercise the public API against a real backend. Include a failing path and check the persisted result for writes. Name suites `verify/<slug>.integration.test.ts`.
5. In the same change, update the row when ownership, paths, dependencies or status change. Move from planned to in progress to implemented only as the work lands. Mark shipped after rollout. Include the checks and their results in the handoff.
