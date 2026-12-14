# The Grapes Official / The Grapes Institute (`thegrapesofficial.com`)

Production-ready Node.js & Express full-stack web platform for **The Grapes Institute** (Admissions, Student/Agent/Faculty/Admin Portals, 20-Course Catalog, Wallet & Two-Week Advance Billing, Private Media/Lecture ACL Vault, Hero CMS, Recruitment & Interview Pipeline, Hostinger/Titan SMTP & Policy-Driven OTP, and Granular Admin RBAC).

## Architecture Overview

- **Runtime**: Node.js `>=20`, Express 4, Socket.IO 4, Nodemailer 10, MySQL2 3 (with automatic JSON fallback store at `data/cms-state.json` when MySQL is unconfigured).
- **Entry Point**: `server.js` (listens on `PORT`, default `3000`, `0.0.0.0`, `trust proxy = 1`).
- **Backend Modules (`src/`)**:
  - `security.js`: AES-256-GCM `enc:v2:` encryption with fallback decryption chain, scrypt password hashing, HMAC session tokens, CSRF origin guard, magic-byte file verification, and log redaction.
  - `emailOtpService.js`: SMTP providers (`HOSTINGER`, `TITAN`, `GMAIL`, `GOOGLE_WORKSPACE`, `CUSTOM_SMTP`), safe password retention/clear, structured error diagnostics, SPF/DKIM/DMARC DNS checklist, and policy-driven OTP challenges.
  - `rbacMiddleware.js`: Module/action RBAC enforcement (`requireAdminPermission`), privilege-escalation prevention, and RBAC denial audit logging.
  - `platformControlRoutes.js`: Campaigns, promotions (with `per_user_limit` and archive/restore), popups, SMTP/OTP control, backup/update orchestration, UI preferences, and RBAC admin APIs.
  - `heroMediaJobsRoutes.js`: Multi-slide Hero CMS with version snapshots, Private Media/Lecture ACL evaluator (`evaluateMediaPermissions`), authenticated HTTP Range streaming & gated download, ratings & comments, Partner Employers, Jobs & Eligibility Engine, Interview scheduling & scorecards, archive/restore lifecycles, and immutable audit annotations.
  - `apiRoutes.js`, `billingRoutes.js`, `packRoutes.js`, `teacherHealthRoutes.js`, `chatSupportRoutes.js`, `mobileApiRoutes.js`, `realtimeHub.js`, `seoRoutes.js`.
- **Frontend (`public/`)**:
  - Responsive Desktop & Mobile pages (`home/`, `home-mobile/`, `student-dashboard/`, `agent-dashboard/`, `admin-dashboard/`, `admissions-registration/`, etc.).
  - `assets/js/api-client.js`: Unified `window.TGIApi` wrapper with `AbortController` timeouts, safe idempotent `GET` retries, and diagnostic network errors.
  - `assets/js/tgi-admin-control-center.js`: 12 collapsible RBAC-filtered sidebar groups, search filter, Hostinger/Titan/Gmail SMTP & OTP center, Promotions/Campaigns, Backups, and RBAC UI.
  - `assets/js/tgi-recruitment-hero-media.js`: Home Hero carousel, Public/Student Job Board & eligibility apply flow, Authorized Media Vault with inline streaming/ratings/comments, plus Admin Hero CMS, Media ACL Hub, Recruitment Hub, and History & Audit Hubs.

## Quick Local & CI Verification

```bash
npm install
npm run lint
npm run build
npm test
npm start
```

## Documentation Index

- `README-HOSTINGER.md` — Hostinger Business Node.js deployment guide (`thegrapesofficial.com`)
- `MIGRATION_GUIDE.md` — Additive SQL & JSON schema migrations guide (`migrations/002`–`004`)
- `BACKUP_RECOVERY_GUIDE.md` — Automated backups, verification, restore, and rollback procedures
- `ROOT_CAUSE_REPORT.md` — Technical root-cause breakdown of all fixed production bugs
- `CHANGELOG.md` — Version `4.0.0` engineering changelog
- `TEST_REPORT.md` — Verification results across automated tests, lint, build, and live HTTP checks
- `DEPLOYMENT_CHECKLIST.md` — Pre-flight, DNS/SMTP, post-deploy smoke test, and rollback checklist
