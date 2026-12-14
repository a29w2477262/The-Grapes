# Additive Database & State Migration Guide

All migrations in The Grapes Institute (`thegrapesofficial.com`) are strictly **additive** and **non-destructive**: existing users, enrollments, wallet balances, and audit history are never dropped or truncated.

## Migration Files

1. `database.sql` — Base schema (users, courses, packages, enrollments, wallets, transactions, CMS settings).
2. `migrations/002_realtime_billing_chat.sql` — Realtime notifications, weekly fee schedules, credit services, support chat threads.
3. `migrations/003_admin_control_api_otp_updates.sql` — Admin control center, announcements, promotions, popups, email/OTP settings, backup history.
4. `migrations/004_complete_platform_upgrade.sql` — Hero CMS slides/settings/versions, Private Media Library & ACL grants/logs, Media ratings/comments, Employers, Recruitment eligibility & interviews, Admin RBAC roles & UI preferences, soft archive/restore columns (`is_archived`), and immutable `audit_annotations`.

## Automatic JSON State Hydration (`src/db.js`)

On startup, `src/db.js` automatically backfills new arrays/maps (`hero_slides`, `hero_settings`, `hero_versions`, `media_access_grants`, `media_access_logs`, `media_ratings`, `media_comments`, `employers`, `job_interviews`, `admin_roles`, `admin_ui_preferences`, `audit_annotations`) onto existing `data/cms-state.json` files without erasing existing records.

## Safe Execution Steps

1. Take an automatic pre-update safety snapshot via **Admin Dashboard -> Backups & Updates** (`POST /api/v1/admin/backups`).
2. Inspect pending schema items (`GET /api/v1/admin/system/schema`) or run dry-run (`POST /api/v1/admin/system/migrations/run` with `{ "dry_run": true }`).
3. Apply MySQL migrations if `DB_HOST` is configured:
   ```bash
   mysql -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < migrations/004_complete_platform_upgrade.sql
   ```
4. Verify `/ready` returns HTTP `200` with `"ready": true`.
