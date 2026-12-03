# Restore runbook (Section 3.5.4.5)

Backups are produced nightly at 01:00 EAT by the Scheduler (`mysqldump --single-transaction`),
encrypted, written to `BACKUP_DIR`, and kept for 30 rolling days. RPO 24 hours, RTO 4 hours.
Rehearse this procedure quarterly against a scratch database (NFR-REL-03).

## 1. Pick the backup

If the host itself is lost, first fetch the files from the offsite remote
(`rclone copy <BACKUP_OFFSITE_REMOTE> backups/ --include "ekub-backup-*"`).

List `backups/` and choose the newest `ekub-backup-<timestamp>.sql.enc` (AES-256-GCM) or
`.sql.gpg` (GPG, when `BACKUP_GPG_RECIPIENT` is configured).

## 2. Decrypt

AES (key = `BACKUP_ENCRYPTION_KEY` in `.env`):

```
node server/src/modules/scheduler/backup.js decrypt backups/ekub-backup-<timestamp>.sql.enc restore.sql
```

GPG (private key held offline by the Equb Manager):

```
gpg -o restore.sql -d backups/ekub-backup-<timestamp>.sql.gpg
```

## 3. Restore into a scratch database first

```
mysql -uroot -e "CREATE DATABASE ekub_restore_test"
mysql -uroot ekub_restore_test < restore.sql
mysql -uroot ekub_restore_test -e "SELECT COUNT(*) FROM members; SELECT COUNT(*) FROM audit_log;"
```

## 4. Restore production (maintenance window, outside 07:00-22:00 EAT)

1. Stop the application (`Ctrl+C`, or `pm2 stop ekub` in production).
2. `mysql -uroot -e "DROP DATABASE ekub_db; CREATE DATABASE ekub_db CHARACTER SET utf8mb4"`
3. `mysql -uroot ekub_db < restore.sql`
4. `npm run migrate` (re-applies least-privilege grants for the application account).
5. Start the application and confirm `GET /api/v1/health` returns `{"status":"ok"}`.
6. Delete `restore.sql` securely; it contains unencrypted member data.

Signature images (`storage/signatures`) and receipt PDFs (`storage/receipts`) are files, not
database rows. Back them up together with the database dump. Receipt PDFs can be regenerated.
