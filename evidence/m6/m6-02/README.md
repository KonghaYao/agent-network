# M6-02 evidence index

Status: **PASS (core) / W27 PARTIAL (public 18443/18444 blocked by cloud security group)**.

No password, client secret, claim code, bearer token, message body or chat history is stored here. The seed facts and worker logs contain IDs, model names, tool names and statuses only. Runtime credentials remain in `/opt/webots-next-m6/*.env` (0600 root).

| Path | Contents |
|---|---|
| `logto/bootstrap.log` | Idempotent Logto bootstrap steps (admin, M2M app, resource/scopes, orgs/roles, humans, agents, web app). |
| `logto/facts.redacted.json` | Bootstrap facts (IDs, usernames, password **env names** only). |
| `logto/management.json` | Management API snapshot: orgs, apps, users, roles, resources. |
| `logto/accounts.json`, `tenant-users.txt`, `roles-assignments.txt`, `stack-env.txt` | Account claim paths, non-secret IDs, tenant users, role bindings, non-secret stack env values. |
| `migrate/run-1.json`, `run-2.json` | 0001–0010 applied once; second run no-op. |
| `migrate/run-host-1.json`, `run-host-2.json` | Exact `bun run db:migrate` twice from the repo root; both no-op. |
| `migrate/checksums.txt`, `tables.txt` | Stored migration checksums and `webots` tables. |
| `seed/facts.redacted.json` | Projects, rooms, tasks, deliveries, agents, devices, MCP lists, Coordinator facts. |
| `seed/setup.log`, `coordinator.log`, `workers.log`, `workers-rerun.log`, `a2.log`, `verify.log` | Seed stage output. |
| `seed/worker-a.log`, `worker-b.log`, `worker-a2.log` | Real Worker Swarm sessions, claims, verification, files/receipts. |
| `seed/coordinator.json`, `db-verify.json`, `devices.txt`, `agent-managements.txt`, `ids.json` | Coordinator run, DB verification, device/connection and owner rows, ID index. |
| `health/healthz.json`, `readyz.json`, `discovery.json`, `tls.txt`, `model-settings.txt` | Health/readiness, Logto discovery, certificate, real model profile. |
| `health/docker-ps.txt`, `ports.txt` | Isolated wbnext-m6 containers and listeners; old 8792 still owned by PID 235233. |
| `login/browser-login.json`, `browser-login.png` | Real Chromium login through the SSH tunnel (甲). |
| `login/programmatic-logins.json`, `access-checks.json` | Real Logto authorization-code logins for 甲/乙/viewer/丙 and permission checks. |
| `mcp/catalog.json` | 17 default / 20 manual / 11 read-only tools. |
| `old-after/checks*.txt` | Old agent-network service, old SQLite, old Nginx, old repo and 8792 comparison. |
| `git/typecheck.txt`, `test.txt`, `diff-check.txt`, `status.txt`, `diff-stat.txt` | Local static checks. |
| `verify/stack.json` | One-shot stack snapshot used to derive the files above. |

Key limitations are documented in `docs/next/M6-02-seed.md`:
- Public TLS ports remain blocked; browser login used SSH forwarding.
- Logto claim semantics allow one active Agent device; Worker A2 is a second connection on the same device.
- The BFF login requests all six API scopes, so the viewer human uses org Member + local project viewer; the Viewer org role exists with three read scopes.
- The second project room link uses one controlled `project_rooms` insert because the product HTTP API has no link-room endpoint.
- The initial Coordinator run failed because the M6 Swarm settings had empty providers; the real deepseek provider/settings were added and a fresh run succeeded.
