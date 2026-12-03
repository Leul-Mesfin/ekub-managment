# Web-Based Ekub Management System

Addis Digital Ekub Association, Merkato, Addis Ababa. Senior project implementation built from the
approved documentation (`Web_Based_Equb_Managment_System_Full_Senior_Project_2018_E_C_2026.pdf`).

**Stack (Section 1.6.2):** HTML, CSS and vanilla JavaScript (Fetch API) on the front end; Node.js with
Express on the back end; MySQL (MariaDB in XAMPP) for storage; the Chapa payment gateway; node-cron for the Scheduler.

## Quick start (Windows + XAMPP)

1. Start **MySQL** in the XAMPP Control Panel.
2. In this folder:
   ```
   npm install
   npm run setup -- --admin-password "YourStrongPass1"
   npm start
   ```
   `setup` generates `.env` with random secrets and creates the `ekub_db` database. It also creates
   the least-privilege `ekub_app` database account, applies the migrations and creates the first
   Admin account.
3. Open http://localhost:3000 and sign in as `admin`.

| Command | Purpose |
|---|---|
| `npm start` | Start the server (applies pending migrations, registers Scheduler jobs) |
| `npm run dev` | Start with auto-reload |
| `npm test` | Unit tests for the business rules and regression tests |
| `npm run test:e2e` | End-to-end suite against a running server. **Destructive: scratch database only** (see `server/tests/e2e/README.md`) |
| `npm run migrate` | Apply forward-only migrations and refresh grants |
| `npm run backup` | Run an encrypted backup immediately |

## Using the system

1. **Admin:** go to Manage Users and create Record Officer and Auditor accounts. You do not choose their password:
   each new staff member gets an email link (valid 72 hours) to set their own.
2. **Admin:** in Ekub Groups, create a group (amount, weekly or monthly cycle, maximum members, start date).
3. **Members join in one of two ways:**
   - **Self-registration:** an Admin or Record Officer opens **Self-Registration** and creates a one-time link
     (with a QR code), optionally tied to a group. The person opens it on their phone, enters their details,
     verifies their Chapa payout account, uploads a photo of themselves and of their ID card, chooses a
     password, reads and signs the agreement. Staff then review the photos and **approve** (the member is
     created and joins the group) or **reject** (the applicant is emailed the reason). Each link works once.
   - **At the desk:** a Record Officer uses Register Member (photos optional) and gives the member the
     temporary password shown.

   Members sign in with their **email address** as the username.
4. The group starts on its start date (Scheduler), or immediately when the Admin clicks **Start group now**.
   Starting freezes the parameters and creates one round per member.
5. **Members** sign in with their member ID (for example `M-00002`) and pay through Chapa. **Record Officers**
   record cash payments under Record Contribution.
6. Once every member is paid, or classified OVERDUE after the grace period, the round becomes READY FOR DRAW.
   The Scheduler draws at the configured time (Settings), or the Admin runs the draw from Lottery Draws.
7. **Group votes:** if a member faces an emergency, the Admin opens a vote under **Group Votes** nominating that
   member for the group's next round. The other members vote YES/NO in their portal. When the group's approval
   threshold is reached, that round is awarded to the nominee instead of a draw (recorded as `triggered_by = VOTE`
   and still verifiable by the Auditor). Otherwise the normal lottery runs.
8. The **Admin** approves the payout in the Payout Queue, either via the Chapa Transfer API or for cash.
   Early winners (first 30% of rounds) must have a guarantor co-sign first.
9. **Auditors** have read-only access to all records. They can verify any draw's hash, view Chapa
   references and filter the audit log.

## Business rules per group

In **Settings > Business rules** each rule has a default for all groups. Group rules (grace period, late penalty
as a percentage **or a fixed ETB amount**, early-winner threshold, vote approval threshold and vote duration) can be
set for selected groups only. The group page shows which rules apply and whether each is the group's own value.

## Email (Gmail)

Members are emailed about payment reminders (before and on the due date), overdue contributions and penalties,
confirmed contributions, lottery results, payouts, votes and their registration. Staff get password links.

1. Turn on 2-Step Verification for the Gmail account, then create an **App Password**
   (Google Account > Security > App passwords).
2. In `.env` set `SMTP_USER=youraccount@gmail.com` and `SMTP_PASS=<the 16-character app password>`, then restart.
3. Use **Settings > Email delivery > Send test email**.

Without these settings, emails are printed in the server console instead of being sent.

## Chapa

`CHAPA_MODE=sandbox-sim` (the default) runs a local stand-in for the Chapa sandbox, so the whole flow
works without keys or internet. The member is redirected to `/chapa-sandbox/checkout.html`. Paying there
sends a **signed `charge.success` webhook** to `/api/v1/webhooks/chapa`, verified with HMAC-SHA256 exactly
as in live mode. Only the `x-chapa-signature` header (HMAC of the request body) is accepted. Chapa's legacy
`Chapa-Signature` header is the same for every request, so it is ignored. After the signature check, every
webhook is confirmed with Chapa's verify endpoint before a contribution is recorded, and the amount must match.

The simulator's pay endpoint has no login, so the server refuses to start with `CHAPA_MODE=sandbox-sim`
when `NODE_ENV=production`. The simulator has two test hooks:

- account numbers starting `0000` fail account verification (UC-02 A4);
- payout accounts ending `9999` make the transfer fail (DISBURSEMENT_FAILED path).

To use the real gateway, set `CHAPA_MODE=live` with your Chapa test or live keys in `.env`
(`CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET`, `CHAPA_TRANSFER_KEY`) and a publicly reachable
`PUBLIC_BASE_URL` for the webhook callback. In live mode, account verification checks the bank code
against Chapa's bank list and validates the account number format. Chapa does not publish an
account-holder lookup for every bank.

## Architecture

Three tiers (Section 2.3.1). The application tier follows **routes -> controllers -> services -> repositories**
(NFR-MAIN-01) and is split into the 14 modules of Table 3.4:

```
server/src/
  config/env.js            configuration loader (fatal if a variable is missing)
  core/                    db pool + transactions, logger, errors, receipts, notifier, settings, i18n
  middleware/              JWT auth + RBAC, request IDs, central error handler
  db/migrations/           forward-only schema (Figure 3.5) and integrity triggers
  modules/
    auth members contracts groups rounds contributions chapa
    lottery payouts penalty blacklist reports audit scheduler
public/                    four portals: /admin /officer /member /auditor
locales/en.json            user-visible server strings
ops/restore.md             backup restore runbook
docs/traceability.csv      requirement -> implementation matrix
```

Key design points from the documentation:

- **Money:** stored as BIGINT santim.
- **Time:** timestamps stored in UTC and displayed in EAT.
- **Transactions:** every financial unit of work runs in one ACID transaction, with an audit row written in the same transaction.
- **Immutability:** `audit_log` and `lottery_results` are insert-only for the application database account. Financial tables cannot be deleted from; this is enforced by grants and by triggers.
- **Lottery:** the seed comes from `crypto.randomBytes(32)`. The winner index is derived from the seed by unbiased sampling, so an Auditor can recompute the SHA-256 hash and the selected winner.
- **Contracts:** each contract stores the signature PNG, the SHA-256 of the exact contract text, the IP address, the user agent and a server timestamp.
- **Security:** bcrypt cost 12, 5-attempt lockout for 15 minutes, a jti denylist on logout, 30-minute inactivity timeout, CSP `script-src 'self'`, rate-limited login, parameterized SQL only, and `textContent` only in the UI.

## Notes on environment-specific choices

- **Local services:** the documentation's development topology uses MySQL in Docker. This installation uses XAMPP's MariaDB 10.4, and the schema is compatible with both. SMS and email go to a console adapter through `notifications_outbox`, as Section 3.5.3.3 describes for development.
- **TLS:** handled by Nginx in production (Section 3.3.2.3). Locally the app serves plain HTTP on port 3000, and HSTS is enabled only when `NODE_ENV=production`.
- **Backups:** encrypted with GPG when `BACKUP_GPG_RECIPIENT` is set, otherwise with AES-256-GCM using `BACKUP_ENCRYPTION_KEY`.
  Set `BACKUP_OFFSITE_REMOTE` to an [rclone](https://rclone.org) remote (SFTP, S3, ...) to copy each backup offsite
  with the same 30-day retention (NFR-REL-02); a failed upload fails the Scheduler job and is audit-logged.
- **Interrupted payouts:** an approved Chapa payout whose transfer never completed (for example, the server restarted)
  is resumed by the Scheduler every 15 minutes, or by the Admin with **Resume Chapa transfer**. The original
  idempotency key is reused as the Chapa reference, so a transfer that did reach Chapa is never paid twice.
- **Packaging:** never ship `.env`, `backups/` or `storage/` contents. They hold secrets, member data and signatures.
