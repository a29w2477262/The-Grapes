# Hostinger Node.js Deployment Guide (`thegrapesofficial.com`)

## 1. Hosting Prerequisites

- **Plan**: Hostinger Node.js Web App / VPS / Cloud plan supporting Node.js `>=20.0.0`.
- **Database**: Hostinger MySQL / MariaDB database (or local JSON fallback under `data/` if MySQL credentials are omitted).
- **Email**: Hostinger Business Email (`smtp.hostinger.com`, port `465`, `TLS`) or Titan Business Email (`smtp.titan.email`, port `587`, `STARTTLS`) mailbox such as `noreply@thegrapesofficial.com`.

## 2. Upload & Build Steps

1. Extract `the-grapes-official-complete.zip` into your Node.js application root directory (preserve `server.js`, `package.json`, `package-lock.json`, `src/`, `public/`, `migrations/`, `scripts/`).
2. Configure Environment Variables in **Hostinger hPanel -> Advanced -> Environment Variables** (never commit `.env` into Git):
   - `NODE_ENV=production`
   - `PORT=3000` (or the port assigned by Hostinger)
   - `APP_URL=https://thegrapesofficial.com`
   - `ALLOWED_ORIGINS=https://thegrapesofficial.com,https://www.thegrapesofficial.com`
   - `SESSION_SECRET=<32+ char cryptographically random string>`
   - `SETTINGS_ENCRYPTION_KEY=<32+ char cryptographically random string>` *(MUST remain constant across restarts)*
   - `ADMIN_PASSCODE=<strong initial admin passcode>`
   - `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
   - `SECURITY_MODE=strict`
   - `CRON_SECRET=<long random secret for scheduled billing cron>`
3. Run installation cleanly using the lockfile:
   ```bash
   npm ci --omit=dev
   ```
4. Apply additive database migrations (if using MySQL):
   ```bash
   mysql -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < database.sql
   mysql -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < migrations/002_realtime_billing_chat.sql
   mysql -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < migrations/003_admin_control_api_otp_updates.sql
   mysql -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < migrations/004_complete_platform_upgrade.sql
   ```
   *(Or sign into Admin Dashboard -> Backups & Updates -> Run Pending Migrations.)*
5. Start/Restart the Node.js application (`npm start` -> `node server.js`).

## 3. SMTP & DNS Setup (`noreply@thegrapesofficial.com`)

1. Sign into **Admin Dashboard -> Email SMTP & OTP** (`#admin-panel-email-otp`).
2. Select **Hostinger Email (`smtp.hostinger.com`:465 TLS)** or **Titan Email (`smtp.titan.email`:587 STARTTLS)**.
3. Enter your full mailbox (`noreply@thegrapesofficial.com`) as **SMTP Username** and **Sender Email**, enter your mailbox password, and click **Save Email & SMTP Settings**.
4. Click **Verify SMTP Connection** (`POST /api/v1/admin/email-settings/test-connection`) and **Send Test Email**.
5. Verify DNS records in Hostinger DNS Zone:
   - **SPF TXT (`@`)**: `v=spf1 include:_spf.mail.hostinger.com ~all` (or `include:spf.titan.email ~all` for Titan).
   - **DKIM TXT (`tgi._domainkey` / provider selector)**: Publish public key from Hostinger/Titan email panel.
   - **DMARC TXT (`_dmarc`)**: `v=DMARC1; p=quarantine; rua=mailto:postmaster@thegrapesofficial.com`

## 4. Hostinger Cron Setup (Optional Automated Billing)

Configure an hourly or daily Hostinger HTTP/Curl Cron Job hitting:
```bash
curl -sS -X POST "https://thegrapesofficial.com/api/v1/cron/billing-run" \
  -H "X-Cron-Secret: YOUR_CRON_SECRET" \
  -H "Content-Type: application/json"
```

## 5. Persistent Directories

Ensure `data/` (uploads, `private_media/`, `cms-state.json`) and `storage/` (backups & staged updates) are preserved outside deployment artifact replacements.
