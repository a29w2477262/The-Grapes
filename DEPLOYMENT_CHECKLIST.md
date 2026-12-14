# Hostinger Production Deployment Checklist

## Pre-Deployment
- [ ] Verify `npm run lint`, `npm run build`, and `npm test` all pass.
- [ ] Confirm `SETTINGS_ENCRYPTION_KEY` (32+ chars), `SESSION_SECRET` (32+ chars), `ADMIN_PASSCODE`, and `CRON_SECRET` are generated and set in Hostinger Environment Variables.
- [ ] Confirm `APP_URL=https://thegrapesofficial.com` and `ALLOWED_ORIGINS=https://thegrapesofficial.com,https://www.thegrapesofficial.com`.
- [ ] Confirm `data/` and `storage/` are backed up and preserved (not wiped by deploy archive extraction).

## Database & Runtime
- [ ] Run `npm ci --omit=dev`.
- [ ] Execute additive MySQL migrations (`database.sql`, `002`, `003`, `004`) if MySQL is enabled.
- [ ] Start app (`npm start`) and check `GET https://thegrapesofficial.com/health` (`200 ok`) and `GET /ready` (`200 ready: true`).

## Email, DNS & Security Smoke Checks
- [ ] Sign into `/admin-dashboard/AdminDashboard.html` with `ADMIN_PASSCODE` and set up Admin account security.
- [ ] Configure Hostinger (`smtp.hostinger.com`:465 TLS) or Titan (`smtp.titan.email`:587 STARTTLS) in **Email SMTP & OTP** for `noreply@thegrapesofficial.com`.
- [ ] Publish SPF, DKIM, and DMARC TXT records in Hostinger DNS Zone.
- [ ] Click **Verify SMTP Connection** and **Send Test Email** to confirm live mailbox delivery.
- [ ] Confirm `GET https://thegrapesofficial.com/uploads/prv_test.mp4` returns `403`.
- [ ] Confirm Hero Carousel and Public Job Board load on `/home/Home.html` and `/home-mobile/HomeMobile.html`.

## Rollback Plan
- [ ] If any issue occurs post-deploy, restore the previous code archive while preserving `data/`, `storage/`, and `.env`, run `npm ci --omit=dev`, restart Node.js, or trigger `POST /api/v1/admin/updates/rollback`.
