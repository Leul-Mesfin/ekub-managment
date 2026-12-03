# End-to-end test suite

109 checks that drive the running system through its REST API, the way the four portals and
the Scheduler do: registration with contracts and signatures, Chapa sandbox payments and
webhooks, cash recording, penalties, lottery draws, guarantors, payouts (Chapa and cash),
blacklisting, exits, group closure, reports, audit, backups and a 50-user load test.

**The suite is destructive.** It creates users and members, records money, and moves group
start and due dates backwards to simulate weeks passing. Run it only against a freshly set-up
scratch database, never against real data.

## Run

```
# 1. Empty scratch database (DB_NAME in .env must point at it)
npm run setup -- --admin-password "AdminPass123"

# 2. Start the server (sandbox-sim Chapa mode)
npm start

# 3. In another terminal
E2E_ALLOW_DESTRUCTIVE=1 npm run test:e2e
```

On Windows PowerShell use `$env:E2E_ALLOW_DESTRUCTIVE=1; npm run test:e2e`.

The runner refuses to start unless `E2E_ALLOW_DESTRUCTIVE=1` is set and the database has no members.

| Variable | Purpose |
|---|---|
| `E2E_ADMIN_PASSWORD` | Admin password given to `npm run setup` (default `AdminPass123`) |
| `E2E_BASE_URL` | Server address (default `http://127.0.0.1:$PORT`) |
| `E2E_SERVER_LOG` | Path of the server's stdout log, to check it for leaked secrets or PII (optional) |

The suite reads `.env` for the database settings and connects with `DB_MIGRATE_USER` to check
results and move dates. The backup restore rehearsal needs the `mysql` client on PATH and the
offsite check needs `BACKUP_OFFSITE_REMOTE` set on the server; both are skipped otherwise.

Exit code 0 means every check passed. Results are also written to `ekub-e2e-results1..3.json`
in the system temp directory.
