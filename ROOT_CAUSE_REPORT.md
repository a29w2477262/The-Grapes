# Root Cause Report — Production Bugs Resolved (v4.0.0)

## 1. Repeated `"Failed to fetch"` Errors on Hostinger Production

- **Root Cause**: `public/assets/js/api-client.js` performed raw `fetch()` calls without timeouts, retry handling for transient proxy/network resets, or readable diagnostics on dropped connections, while static `.html` responses lacked `no-store` headers and unhashed `<script src="/assets/js/...">` references allowed Hostinger/browser CDN caches to serve mismatched older JS bundles against newer backend routes.
- **File Evidence**: `public/assets/js/api-client.js`, `server.js` (lines 48–62, 344–356).
- **Resolution**: Added `AbortController` 20-second request timeouts, 2 safe exponential-backoff retries strictly for idempotent `GET` requests, clear contextual error messages, deterministic 8-char SHA-256 `?v=` query hashes on all `/assets/js/*.js` script tags, and strict `Cache-Control: no-store` on HTML documents.

## 2. `window.TGIApi.adminCreatePromotion is not a function`

- **Root Cause**: The Admin Control Center invoked `window.TGIApi.adminCreatePromotion`, which was missing from the exported `window.TGIApi` object in `public/assets/js/api-client.js`.
- **File Evidence**: `public/assets/js/api-client.js`, `public/assets/js/tgi-admin-control-center.js`.
- **Resolution**: Implemented and exported `adminListPromotions`, `adminCreatePromotion`, `adminUpdatePromotion`, `adminArchivePromotion`, `adminRestorePromotion`, and `adminDeletePromotion`, verified automatically via `scripts/check-lint.mjs` and `tests/static-and-routes.test.mjs`.

## 3. `window.TGIApi.adminUpdateApiConfig is not a function`

- **Root Cause**: `public/assets/js/tgi-admin-control-center.js` called `window.TGIApi.adminUpdateApiConfig(...)` for API key/gateway configuration, but the method was omitted from `public/assets/js/api-client.js`.
- **File Evidence**: `public/assets/js/api-client.js` (line 333).
- **Resolution**: Added `adminUpdateApiConfig` (mapped to `PATCH /api/v1/admin/api/config`) and verified zero missing `TGIApi.*` references across `public/`.

## 4. `window.TGIApi.adminVerifySmtp is not a function`

- **Root Cause**: The Email & SMTP Admin tab called `window.TGIApi.adminVerifySmtp()`, which was missing from `window.TGIApi`.
- **File Evidence**: `public/assets/js/api-client.js` (line 341).
- **Resolution**: Exported `adminVerifySmtp`, `adminGetEmailDiagnostics`, `adminGetEmailSettings`, `adminUpdateEmailSettings`, `adminSendTestEmail`, and `adminGetEmailLogs`.

## 5. SMTP `"Not Configured — Last Error: SMTP credentials are incomplete..."` After Setting `SETTINGS_ENCRYPTION_KEY`

- **Root Cause**:
  1. When credentials were saved before `SETTINGS_ENCRYPTION_KEY` existed (or under an ephemeral process key / rotated secret), AES-GCM decryption silently returned `''` (`decryptSecret()`), making `is_configured` appear incomplete (`"SMTP credentials are incomplete"`).
  2. Subsequent non-password saves with empty password fields did not distinguish between *keep saved password*, *clear saved password*, and *decryption key mismatch*.
  3. Provider presets lacked direct presets for Hostinger (`smtp.hostinger.com`:465 TLS) and Titan (`smtp.titan.email`:587 STARTTLS) using `noreply@thegrapesofficial.com`.
- **File Evidence**: `src/security.js` (`enc:v2:`, `decryptSecretDetailed`, `getEncryptionKeyStatus`), `src/emailOtpService.js` (`PROVIDER_PRESETS`, `inspectStoredSmtpPassword`, `classifySmtpError`, auto-reencrypt), `src/platformControlRoutes.js` (`/admin/email-settings/diagnostics`).
- **Resolution**: Added key fallback chain (`SETTINGS_ENCRYPTION_KEY` -> `CREDENTIAL_SECRET` -> `SESSION_SECRET` -> `LEGACY_SETTINGS_ENCRYPTION_KEYS`), automatic `enc:v2:` upgrade upon decryption, explicit `UPDATED`/`RETAINED`/`CLEARED` password state, structured error classification (`MISSING_ENCRYPTION_KEY`, `DECRYPTION_FAILED`, `AUTH_FAILED`, `TLS_ERROR`, `DNS_FAILED`, `CONNECTION_TIMEOUT`), and Hostinger/Titan one-click presets.
