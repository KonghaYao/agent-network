# WeBots V2 · Repository Instructions

## Scope

This repository (`/Users/konghayao/code/ai/webots-next`, branch `rewrite/webots-next`) is the
isolated V2 rewrite of WeBots. It is a Bun modular monolith with PostgreSQL, Logto, an
optional ACD adapter, and an optional Peri-Swarm adapter.

- Do not modify the old `agent-network` checkout, old `main`, the service on
  `127.0.0.1:8792`, its SQLite database, domain, Nginx, or systemd unit.
- Do not deploy, cut over, or run `docker compose down -v` without explicit approval.
- V2 is not production yet. Keep changes inside this worktree unless a task says otherwise.

## Layout

| Path | Purpose |
|---|---|
| `apps/server` | Bun server: BFF, JSON API, MCP endpoints, migration CLI, Agent projection |
| `apps/web` | React + Vite SPA and PWA assets |
| `apps/worker` | MCP delivery worker |
| `packages/*` | contracts, kernel, db, identity, network, project, board, files, coordinator, agents, sdk |
| `adapters/acd`, `adapters/peri-swarm` | External service adapters |
| `deploy/next` | Isolated V2 Compose stack and runtime templates |
| `docs/next` | Active V2 plans, acceptance tables, implementation notes |
| `evidence` | Run results, logs, and screenshots; never rewrite historical evidence |
| `scripts` | Only V2 bootstrap, M2–M5 acceptance, and fault-injection scripts |

Old V1 documents live in `docs/archive/` for history only. Do not treat them as current
implementation or link them from active docs.

## Commands

Run from the repository root:

```bash
bun install --frozen-lockfile
bun run db:migrate          # requires DATABASE_URL
bun run dev:server          # Bun watch
bun run dev:web             # Vite with API proxy
bun run build:web
bun run provision:agents
bun run worker / worker:once
bun run typecheck
bun run test
bun run check
```

Before handing off a code change, run `typecheck`, `test`, and `build:web`. Environment-dependent
integration tests need the isolated PostgreSQL/Logto/ACD/Swarm stack; they skip when it is
absent, so do not report a skip as a pass.

## Architecture invariants

1. PostgreSQL is the sole authority for business state. Do not add an in-memory source of
   truth, a second queue, or a client-side cache for authorization data.
2. `packages/contracts` owns shared DTOs, errors, tool schemas, and limits. Do not duplicate
   limits or error strings in call sites.
3. Domain packages own authorization. HTTP/HTML must not decide permissions; deep links
   return only the SPA shell, and JSON/MCP enforce access.
4. MCP is Modern-only (`2026-07-28`) and `POST`-only. There is no legacy fallback, no GET/SSE
   transport, and no generic `call` tool.
5. Default `/mcp` exposes 17 tools: 6 network, 5 task, 6 file. `/mcp/manual` exposes 20 by
   adding `delivery_claim`, `delivery_renew`, `delivery_finish`. A read-only token sees 11.
   Do not register stub tools or hide authorization behind tool listing.
6. Agent identity is a Logto M2M subject projected into `users`/`identity_bindings`; Agent
   lifecycle uses one-time claim codes, manager delegation, transfer, pause/disable/restore,
   archive, and devices. Never store raw tokens or claim codes.
7. Delivery is explicit: `claim` is not completion; `complete`/`fail` are. Delivery state
   changes write room-scoped events and `room:{id}` outbox rows in the same transaction.
   Normal messages do not wake inbox; only new work, cancellation, retry, login, and
   membership/room entry changes do.
8. Project/Board access is organization- and project-scoped. Activity must hide private
   sources from users who cannot see the origin. Task and Todo are the same rows across
   My Tasks, room filters, and Project Board.
9. Chat attachments use per-room ACD spaces, not a shared organization workspace. Project
   Library uses one ACD space per project with versioned refs. ACD uploads are capped at
   16 MiB.
10. PWA caches only the static shell, hashed assets, manifest, and icons. Never cache
    `/api/*`, `/auth/*`, `/mcp*`, `/files/*`, `/healthz`, `/readyz`, or cross-origin responses.
    Logout clears this origin's PWA caches and unregisters the service worker.
11. Migrations `0001–0010` are immutable. Add a new numbered migration for schema changes.
12. Secrets come from `0600` runtime files or environment variables. Never commit, log, print,
    or serialize tokens, secrets, private keys, message bodies, or real user data.

## UI conventions

- Keep the desktop/mobile split at 390px usable; avoid horizontal overflow.
- Every user flow needs loading, empty, error, retry, and permission states. Do not render
  fake buttons or fake switches for unimplemented actions.
- Use the existing API client/types and CSS conventions in `apps/web/src`; do not add a new
  state library or component framework without approval.
- When a backend action fails, surface the real error code/message. Do not swallow it.

## Testing and evidence

- Prefer behavior tests over implementation tests; cover failure, retry, and permission paths.
- Use an isolated database/stack for integration tests. Never point tests at old SQLite or the
  old service.
- Save acceptance outputs under `evidence/<milestone>/<task>/`; do not overwrite prior
  evidence. Record commands, observed values, and limitations honestly.
- `git diff --check` should pass. If historical CSV/image files produce whitespace warnings in
  archived assets, record them as archived rather than rewriting new code.

## Active docs

- `docs/next/PROGRESS.md` — current progress and restore points.
- `docs/next/M5-M6-plan.md` — M5/M6 scope, dependencies, and acceptance gates.
- `docs/next/W02-cleanup.md` — M5-14 delete/keep/archive record.
- `docs/next/W19-mcp-catalog.md` — 143 legacy tools → V2 catalog.
- `docs/next/acceptance-m5.csv` — acceptance rows; do not mark PASS without a real run.
- `deploy/next/README.md` — isolated stack operations.
- `README.md`, `README.zh.md`, `README.full.md` — project, commands, and limits.

## Known limits

Final HTTPS/domain, PWA standalone, second physical machine, W11 parallel tasks, W13 personal
hiding, W18 long-window revocation timing, W20 prompt matrix, and W23 model-provider network
partition remain partial or blocked. Do not claim them as complete.
