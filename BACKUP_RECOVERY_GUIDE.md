# Backup, Verification & Rollback Recovery Guide

## 1. Protected Data & Secret Persistence Rules

- **Never overwrite or delete** `data/` (`cms-state.json`, `uploads/`, `private_media/`), `storage/` (`backups/`), or `.env` during application upgrades.
- **Encryption Key Continuity**: Store `SETTINGS_ENCRYPTION_KEY` permanently in Hostinger Environment Variables. If rotating keys, place the previous key inside `LEGACY_SETTINGS_ENCRYPTION_KEYS` (comma-separated) so existing encrypted SMTP/API secrets decrypt cleanly and auto-upgrade to `enc:v2:` format.

## 2. Creating & Verifying Backups

- **Manual Admin Backup**: Open **Admin Dashboard -> Backups & Updates** (`POST /api/v1/admin/backups`) with scope `FULL`, `DATABASE`, or `SELECTED_TABLES`.
- **Integrity Check**: Run SHA-256 checksum verification (`POST /api/v1/admin/backups/:id/verify`) and download the ZIP archive offsite regularly.
- **Automated Schedule**: Configure `DAILY` / `WEEKLY` / `MONTHLY` retention rules via `PATCH /api/v1/admin/backups/schedule`.

## 3. Restoring From Backup

- Only **Principal / Super Administrators** (`*` permission) can restore backups (`POST /api/v1/admin/backups/:id/restore`).
- Before applying a restore, the backend automatically creates a fresh `PRE_RESTORE` safety snapshot so recovery is reversible.
- Modes:
  - `MERGE_ADDITIVE`: Restores missing records while preserving newer live records.
  - `EXACT_SNAPSHOT`: Replaces live state with the verified backup state.

## 4. Rollback After Code Update

1. If a newly uploaded build fails `/health` or `/ready`:
   - Restore the previous release files (keeping `data/`, `storage/`, and `.env` untouched).
   - Or trigger `POST /api/v1/admin/updates/rollback` (with `{ "confirm_rollback": true }`) to revert to the pre-update snapshot.
2. Run `npm ci --omit=dev` and restart the Hostinger Node.js application.
3. Confirm `GET /health` returns HTTP `200` and `GET /ready` returns `"ready": true`.
