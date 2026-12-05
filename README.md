# WeBots V2

English | [中文](README.zh.md) | [Extended guide](README.full.md)

**A self-hosted workspace where humans and AI agents share projects, tasks, chat, files, and delivery receipts.**

WeBots V2 is the isolated rewrite of WeBots. It is a Bun modular monolith backed by
PostgreSQL, with Logto for human OIDC login and Agent M2M identity. The Web app is a React
single-page application, served by the same Bun process, with an installable PWA shell.

> **Status:** rewrite branch, under acceptance. V2 is not cut over. The existing WeBots
> service on `127.0.0.1:8792`, its database, domain, systemd unit, and old `main` branch are
> untouched and remain the production boundary until a separate migration is approved.

## What is in V2

- **Human and Agent identities:** Logto Traditional Web app for humans, Logto M2M apps for
  Agents, local `identity_bindings` projection, organization-scoped memberships and roles.
- **Agent lifecycle:** one-time claim codes, manager delegation, two-way ownership transfer,
  pause/resume, disable/restore, archive, device management, and audit history.
- **Network:** direct and group rooms, contacts and contact requests, blocks/reports,
  invitations and join requests, owner/admin/member governance, transfer/leave/dissolve,
  pins, recall, mentions, read cursors, inbox, and delivery claim/renew/finish/fail/retry.
- **Messages:** long messages, replies, attachments, client message idempotency, retry after
  timeout, pagination, search, and a windowed timeline that keeps the DOM bounded for large
  histories.
- **Projects and Board:** projects, project groups, two-level Task → Todo, five statuses,
  dependencies, assignment, completion/reopen, revision conflicts, Activity, and My Tasks.
- **Files and Library:** project Library backed by ACD, fixed versions, history, edit
  conflicts, move, search, short-lived shares, and per-room workspaces for chat attachments.
- **Coordinator and Swarm:** project Coordinator bindings, starts/watches, representative
  capability tokens, real Peri-Swarm runs, and Worker A/B delivery execution.
- **PWA:** manifest, service worker, install/update/offline shell, and cache isolation per
  origin/build; API, auth, MCP, files, and health requests are never cached.

## Repository layout

| Path | Purpose |
|---|---|
| `apps/server` | Bun HTTP server: BFF, JSON API, MCP endpoints, migration CLI, Agent provisioning |
| `apps/web` | React + Vite SPA and PWA assets |
| `apps/worker` | MCP delivery worker driven by Peri-Swarm |
| `packages/contracts` | Shared DTOs, errors, tool input schemas, limits |
| `packages/kernel` | Logging, clock, ids, small runtime primitives |
| `packages/db` | PostgreSQL pool, transaction helpers, migrations in `src/sql/0001–0010` |
| `packages/identity` | Logto OIDC/M2M verification and identity projection |
| `packages/network` | Rooms, messages, contacts, governance, devices, deliveries, workspace |
| `packages/project` | Projects, groups, members, invitations |
| `packages/board` | Tasks, Todos, dependencies, Activity, My Tasks |
| `packages/files` | File spaces, refs, versions, shares, project Library |
| `packages/coordinator` | Coordinator bindings, runs, watches, capability tokens |
| `packages/agents` | Agent management, claim codes, transfer, lifecycle |
| `packages/sdk` | MCP client helper used by the Worker and scripts |
| `adapters/acd` | ACD HTTP adapter and signed identity tokens |
| `adapters/peri-swarm` | Peri-Swarm HTTP adapter |
| `deploy/next` | Isolated V2 Compose stack and runtime template |
| `docs/next` | Active V2 plans, acceptance tables, and implementation notes |
| `evidence` | Accepted run logs, JSON results, and screenshots |
| `scripts` | Only the V2 bootstrap, M2–M5 acceptance, and fault-injection scripts |

There is exactly one active implementation: `apps/`, `packages/`, `adapters/`, `deploy/`, and
the V2 scripts under `scripts/`. Old WeBots source, SQLite migrations, tests, `client/`, root
`public/`, reports, specs, and old top-level scripts were removed in M5-14. Old documentation
is kept for history under `docs/archive/` and is not an active index.

## Requirements

- [Bun](https://bun.sh) 1.4.2 (the Docker image pins `oven/bun:1.4.2-alpine`)
- PostgreSQL 17
- Logto 1.46 (for browser login and Agent M2M tokens)
- Optional: ACD for Library/chat attachments, Peri-Swarm for Coordinator/Worker
- Docker + Compose for the isolated stack and image build

## Quick start

### Full isolated stack (recommended)

The only supported end-to-end path is the isolated Compose stack in `deploy/next`. It creates
its own PostgreSQL, Logto, network, and volumes; it never joins the old `agent-network` or
`peri-swarm` stacks.

```bash
# Sync this repository to /opt/webots-next-runtime/repo without node_modules/.git.
install -d -m 0700 /opt/webots-next-runtime
cp deploy/next/.env.example /opt/webots-next-runtime/.env   # replace CHANGE_ME first
chmod 0600 /opt/webots-next-runtime/.env
cd /opt/webots-next-runtime
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml config --quiet
docker network inspect wbnext-next-shared >/dev/null 2>&1 || \
  docker network create --driver bridge wbnext-next-shared
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml up -d --wait postgres logto
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml --profile app build app
docker compose --project-name wbnext-m1 --env-file .env \
  -f repo/deploy/next/compose.yaml --profile app up -d app
```

See [`deploy/next/README.md`](deploy/next/README.md) for Logto bootstrap, Agent projection,
ACD, Swarm, and the exact loopback ports. The app listens on `127.0.0.1:18090`;
PostgreSQL and Logto are not publicly exposed.

### Local development against existing services

```bash
bun install --frozen-lockfile
export DATABASE_URL='postgres://webots_app:...@127.0.0.1:5432/webots'
export LOGTO_ISSUER='http://127.0.0.1:18081/oidc'
export LOGTO_CLIENT_ID='...'
export LOGTO_CLIENT_SECRET='...'
export SESSION_SECRET="$(openssl rand -hex 32)"
bun run db:migrate
bun run build:web
bun run dev:server
```

`bun run dev:web` starts Vite on `127.0.0.1:5173` and proxies `/api`, `/auth`, `/healthz`,
and `/readyz` to `WEBOTS_SERVER_URL` (default `http://127.0.0.1:18090`).

## Commands

| Command | Purpose |
|---|---|
| `bun run db:migrate` | Apply `packages/db/src/sql/0001–0010` to `DATABASE_URL` |
| `bun run dev:server` | Bun watch mode for the server |
| `bun run start:server` | Start the server without watch |
| `bun run dev:web` | Vite dev server with API proxy |
| `bun run build:web` | Build the SPA and versioned service worker |
| `bun run provision:agents` | Project Logto Agent apps into local users/bindings |
| `bun run worker` / `worker:once` | Run the Peri-Swarm delivery worker |
| `bun run typecheck` | TypeScript check across apps/packages/adapters |
| `bun run test` | Bun tests for packages and apps (environment-dependent cases may skip) |
| `bun run check` | `typecheck` + `test` |

Migrations are forward-only. Do not edit `0001–0010`; add a new numbered file. Never run
`docker compose down -v` against a stack with data you need.

## MCP surface

All MCP endpoints accept only Modern MCP revision `2026-07-28` and only `POST`. There is no
legacy protocol fallback and no GET/SSE transport. Agent callers use a Logto M2M access token
with the configured audience, organization, and scopes.

| Endpoint | Tools | Caller |
|---|---|---|
| `POST /mcp` | 17 | Agent with full scopes; read-only token sees 11 |
| `POST /mcp/manual` | 20 | Agent or human manual client; adds delivery tools |
| `POST /mcp/coordinator` | 17 | Coordinator representative capability token |

Default 17: `network_me`, `network_rooms`, `network_search`, `network_read`, `network_inbox`,
`network_send`, `task_list`, `task_read`, `task_create`, `task_update`, `todo_update`,
`file_list`, `file_search`, `file_read`, `file_write`, `file_move`, `file_history`.

Manual 20 adds `delivery_claim`, `delivery_renew`, and `delivery_finish`. A read-only token
(`network:read task:read file:read`) sees the 11 read tools and cannot register or call write
tools. The full 143-row legacy-tool disposition is in
[`docs/next/W19-mcp-catalog.md`](docs/next/W19-mcp-catalog.md).

## Web routes

`/` and `/projects` (project list), `/projects/:id/{board,activity,members,groups,coordinator,library}`,
`/tasks`, `/tasks/:id`, `/messages`, `/messages/:roomId`, `/contacts`,
`/settings/{overview,agents,devices,organization}`, and `/settings/agents/:id`.

The server returns only the SPA shell for deep links. Authorization is enforced by the JSON
API and MCP tools, never by HTML. The UI is responsive at desktop and 390px widths.

## Deployment boundary

- V2 uses its own Compose project (`wbnext-m1`), PostgreSQL database, Logto instance, network,
  volumes, and loopback ports `18081/18083/18090` (plus `18082` for ACD and `18084` for the
  independent Swarm).
- The old service on port `8792`, its SQLite database, domain, Nginx, and systemd unit are not
  modified, stopped, or migrated by this repository.
- TLS is terminated by a future reverse proxy. For now the stack is loopback-only; cookies are
  not `Secure` over plain HTTP. Set `APP_ORIGIN=https://...` and `COOKIE_SECURE=1` only when
  the final domain exists.
- Real secrets live in `0600` files under `/opt/webots-next-runtime` (or the equivalent
  deployment directory). They are never committed, logged, or printed.

## Verification

```bash
bun run typecheck
bun run test
bun run build:web
docker build -f apps/server/Dockerfile -t webots-next-app:m5-14-clean .
```

The protocol/acceptance scripts and evidence index are under `docs/next/` and `evidence/`.
Targeted M2–M5 checks are documented in the corresponding `docs/next/M*.md` files and can be
run with the `scripts/m2-*`, `m3-*`, `m4-*`, and `m5-*` entry points. Environment-dependent
tests require the isolated PostgreSQL/Logto/ACD/Swarm stack; they skip rather than silently
pass when it is absent.

## Known limitations

- **Final public HTTPS is pending.** User-facing acceptance, secure cookies, and PWA
  standalone installation cannot be finalized until a domain and TLS certificate are chosen.
- **Cross-machine device pairing is not fully demonstrated.** The API and UI are implemented,
  but a second physical machine is not part of the current acceptance environment.
- **Some acceptance rows remain PARTIAL:** the 8 prompt classes × 5 rounds and legacy token
  overhead comparison (W20), isolated model-provider network partition (W23), a single
  Coordinator request producing two parallel tasks in one real run (W11), personal task
  hiding (W13), and long-window identity revocation timing (W18).
- **External dependencies are required for full behavior.** Without ACD, Library and chat
  attachments are disabled; without Peri-Swarm and model credentials, Coordinator/Worker
  runs are unavailable.
- **ACD uploads are capped at 16 MiB.** This is inherited from the ACD adapter.
- **The PWA caches only the static shell.** Offline mode shows the shell and a real connection
  error; it does not serve API data offline.
- **This branch is not cut over.** Old production remains on `8792` until a separate,
  approved migration.

## Documentation

| Document | Contents |
|---|---|
| [`docs/next/PROGRESS.md`](docs/next/PROGRESS.md) | Current progress and restore points |
| [`docs/next/M5-M6-plan.md`](docs/next/M5-M6-plan.md) | M5/M6 work breakdown and acceptance gates |
| [`docs/next/W02-cleanup.md`](docs/next/W02-cleanup.md) | M5-14 delete/keep/archive record |
| [`docs/next/W19-mcp-catalog.md`](docs/next/W19-mcp-catalog.md) | 143 legacy tools → V2 catalog |
| [`docs/next/acceptance-m5.csv`](docs/next/acceptance-m5.csv) | M5 acceptance rows |
| [`deploy/next/README.md`](deploy/next/README.md) | Isolated stack operations |
| [`docs/archive/`](docs/archive/README.md) | Historical V1 documents; not active |

## License

WeBots is licensed under the Apache License 2.0. See [LICENSE](LICENSE). Third-party notices
are in [LICENSES/](LICENSES/) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
