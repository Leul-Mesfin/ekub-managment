# Test Report: Web-Based Ekub Management System

Full test of the build in `full_build.zip` against the senior project documentation
(`Web_Based_Equb_Managment_System_Full_Senior_Project_2018_E_C_2026.pdf`), followed by fixes and a retest.
Date: 1 December 2026.

## Scope and method

- **Static checks:** every server and frontend file parses; every page's script exists; every frontend
  import resolves; no `innerHTML` or other HTML sinks in the frontend.
- **Unit tests:** `npm test` (11 original tests plus 5 regression tests added with the fixes).
- **End-to-end:** 109 checks through the REST API (`server/tests/e2e`), covering each functional
  requirement, the business rules, the use-case alternative flows and the measurable non-functional
  requirements. Time was simulated by moving group start and due dates backwards in the database.
- **Operations:** startup with missing settings or no database, graceful shutdown with a request in
  flight, database outage at runtime, backup, offsite copy, and the restore runbook in `ops/restore.md`.

Environment: Node.js 22, MariaDB 10.11 on Linux, Chapa in `sandbox-sim` mode, plus a fake live Chapa
server to test Transfer API retries.

## Results

| | Original build | After fixes |
|---|---|---|
| Unit tests | 11 / 11 pass | 16 / 16 pass |
| End-to-end checks | 99 pass, 14 defects | 109 pass, 0 fail |
| 50 concurrent users, 2,000 requests (NFR-PERF-01, target p95 < 500 ms) | p95 262 ms | p95 246 ms |
| Sandbox payment + webhook to recorded contribution (NFR-PERF-02, < 2 s) | 63-66 ms | 22-92 ms (now includes the Chapa verify call) |
| Lottery draw incl. persistence (NFR-PERF-05, < 2 s) | 11 ms | 23 ms |
| Report generation, PDF (NFR-PERF-04, < 5 s; 10-member group) | 14-33 ms | 17-41 ms |

Timings are from a development machine, not the 2 vCPU / 4 GB baseline server in Section 2.5.1.

## Defects found and fixed

| # | Defect | Requirement | Fix | Verified by |
|---|---|---|---|---|
| 1 | The Chapa sandbox simulator ran in production by default, exposing an unauthenticated endpoint that marks any pending checkout as paid. | NFR-SEC-05/06 | `config/env.js` refuses to start with `CHAPA_MODE=sandbox-sim` when `NODE_ENV=production`, and rejects unknown modes. | unit test; manual startup |
| 2 | The webhook accepted the legacy `Chapa-Signature` header, which is HMAC(secret, secret) and identical for every request. One observed value let anyone confirm any unpaid checkout. | NFR-SEC-06, BR-C-05 | Only `x-chapa-signature` (HMAC of the body) is accepted. Every signed webhook is then confirmed with Chapa's verify endpoint, and both amounts must match. If Chapa is unreachable the webhook gets 503 so Chapa redelivers. | unit test; e2e SEC-WH-STATIC, SEC-WH-VERIFY |
| 3 | `.env` (live secrets), an encrypted backup that the shipped key decrypts, receipts and signature images were inside the zip. | BR-A-04, NFR-SEC-07 | Packaging excludes them (the repository `.gitignore` already did). **Action required: rotate every secret in the old `.env`** and treat the old backup's member data as exposed. | packaging |
| 4 | Accounts locked after 4 failed logins instead of 5; the 4th reply even said "1 attempt remaining". MySQL applies the increment before the lock condition reads it. | FR-1.4 | `auth.repository.js` assigns the lock columns before incrementing `failed_attempts`. | e2e FR-1.4 |
| 5 | A blank signature passed the empty-pad check if sent as a greyscale PNG, because unrecognised PNG layouts were accepted unchecked. | UC-02 A3, FR-2.4 | `signature.js` inspects greyscale, greyscale+alpha, RGB and RGBA, and rejects layouts it cannot inspect (palette, 16-bit, interlaced). | unit test; e2e UC-02 A3b |
| 6 | A payout approved for Chapa whose transfer never completed (server crash between approval and transfer) could not be retried, cancelled or completed. | FR-7.3, Section 3.5.7 | Admin **Resume Chapa transfer** and a Scheduler job (every 15 min) resume approvals older than 5 minutes, reusing the same idempotency key so Chapa cannot pay twice. | e2e REL-STUCK |
| 7 | When a member left a started group before winning, one round was left with nobody eligible: it went CONTESTED, its pool was stranded and the group could never close. | FR-3.4, BR-M-04 | The last unopened round is removed when a non-winner exits (audit `ROUND_REMOVED`); if none is left unopened, the Admin is alerted. | e2e EDGE-EXIT |
| 8 | Part-payments stopped penalties accruing: half paid 2 days late was charged 5%, and the other half paid 23 days late was charged nothing. | BR-C-03 | Each payment is charged the penalty accrued so far minus what earlier partial payments of the same obligation already paid (`rules.penaltyDue`). | unit test; e2e BR-C-03 partial |
| 9 | A Transfer API call rejected once was recorded as 4 attempts. | NFR-REL-04 | `transfer()` records the number of calls actually made, and refuses an empty idempotency key. | unit test; e2e NFR-REL-04 count |
| 10 | Clearing a blacklisted member who had won set them to ACTIVE instead of AWARDED. | BR-B-03, member state chart | The state returns to AWARDED while the member holds a win in an open group. | e2e BR-B-03b |
| 11 | Signed contracts could be deleted, and their signed fields changed, by the application database account. | FR-2.4, NFR-AUDIT-02 | Migration `003_contract_immutability.sql` (delete and signed-field triggers); `DELETE` grant removed. | e2e NFR-AUDIT-01 |
| 12 | Backups stayed on the application host. | NFR-REL-02, Section 3.5.4.5 | Optional rclone copy to `BACKUP_OFFSITE_REMOTE` with 30-day retention. The dump is now also fully flushed before encryption and the plaintext temp file is owner-only. | e2e NFR-REL-02c |
| 13 | `/reports/chapa/transactions` refused Record Officers, while `/reports/chapa-transactions` (used by the officer portal) allowed them. | Table 3.12 (Record Officer: Reports R) | Both routes allow Admin, Record Officer and Auditor. | e2e RBAC-REP |
| 14 | An unknown Scheduler job name returned 500. | Section 3.5.6.4 | Returns 404. | e2e ERR-500 |
| 15 | Guarantors had no age check. | FR-6.2 | Guarantors must be at least 18. | e2e FR-6.2 age |

## Not changed (open items)

- **Password reset does not end existing sessions.** Tokens issued before a reset stay valid until they expire (at most 30 minutes).
- **Login rate limit trusts `X-Forwarded-For` from loopback.** Correct behind Nginx as designed; spoofable if port 3000 is reachable directly, so firewall it.
- **Non-numeric ids in URLs return 500** (for example `/payouts/abc/approve`). No data is affected; the routes should validate path ids.
- **SMS console adapter prints message bodies,** which include member names. Development only; the production SMS adapter is not implemented.

## Where the build differs from the documentation

| Topic | Documentation | Build |
|---|---|---|
| Database (NFR-PORT-02) | MySQL 8 on Linux | Targets XAMPP MariaDB 10.4; tested here on MariaDB 10.11. Not tested on MySQL 8. |
| Unit tests (NFR-MAIN-02) | Every public service function unit-tested | 16 unit tests on pure rules and fixes; service functions are covered end-to-end, not by unit tests. |
| Sessions (NFR-SEC-05) | CSRF tokens and HTTP-only cookies | Bearer token in session storage, as Section 3.5.5.2 specifies. The documentation contradicts itself here. |
| Lottery (BR-L-03, FR-5.3) | `crypto.randomInt` | Winner derived from the stored `crypto.randomBytes(32)` seed by unbiased sampling, so Auditors can recompute it. Deliberate and stronger; the documentation should be updated. |
| Account verification (Section 3.5.5.4) | Chapa account lookup | Live mode checks the bank code against Chapa's bank list and the number format only (Chapa has no general lookup). |
| Payout cash path (UC-09) | Chapa-only in UC-08 | Both Chapa (UC-08) and cash (UC-09) are implemented. |
| Dev topology (Section 3.5.3.3) | MySQL in Docker, Chapa sandbox | XAMPP MariaDB and a local Chapa simulator. |

Everything else in Chapter 2 and 3 that the tests touch behaves as documented: the 14 modules, the
endpoints in Table 3.8, the RBAC matrix (Table 3.12), the round and member state machines, the
immutable audit log and lottery records, santim money, UTC storage with EAT display, and the boundary
conditions in Section 3.5.7.
