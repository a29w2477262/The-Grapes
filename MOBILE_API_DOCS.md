# Mobile Application API v1 Reference
**Base URL:** `/api/v1`

---

## 1. Authentication & Security Headers
External mobile applications (Android, iOS, React Native, Flutter) authenticate using:
- `X-API-Key`: `<plaintext_key>` (generated once in **WP-Admin → Mobile API & Devices**; stored server-side as a SHA-256 hash)
- `Authorization`: `Bearer <access_token>` (returned from `POST /api/v1/auth/login` or `POST /api/v1/auth/mobile-token`)
- `X-Device-Id`: Unique installation ID for per-device tracking and remote revocation
- `X-Platform`: `ANDROID` or `IOS`
- `X-App-Version`: Client version string (e.g., `1.0.0`)

Live interactive specification endpoint: `GET /api/v1/mobile/docs`

---

## 2. Core Mobile Endpoints

### Authentication & Token Lifecycle
- `POST /api/v1/auth/register` *(Scope: `auth:write`)*
  Strict registration for `STUDENT` or `AGENT` enforcing full field validation, password confirmation, referral validation, and admin-configured OTP policy.
- `POST /api/v1/auth/login`
  Authenticates email/static ID + password; enforces 2FA/OTP if enabled by admin OTP policy or user account.
- `POST /api/v1/auth/mobile-token` *(Scope: `auth:write`)*
  Issues `{ access_token, refresh_token, expires_in, device_id }` and binds the device record in `user_devices`.
- `POST /api/v1/auth/refresh` *(Scope: `auth:write`)*
  Rotates refresh tokens inside a token family. Reuse of an already-rotated token automatically revokes the entire token family for security.

### Student Mobile Endpoints *(Scope: `student:read`)*
- `GET /api/v1/student/dashboard`
- `GET /api/v1/student/wallet`
- `GET /api/v1/student/deposits`
- `GET /api/v1/student/withdrawals`
- `GET /api/v1/student/notifications`
- `GET /api/v1/student/tickets` *(enforces Student Dashboard `tickets` feature gate)*
- `GET /api/v1/student/courses` *(enforces Student Dashboard `learning` feature gate)*
- `GET /api/v1/student/services` *(enforces Student Dashboard `services` feature gate)*

### Agent Mobile Endpoints *(Scope: `agent:read`)*
- `GET /api/v1/agent/referrals`
- `GET /api/v1/agent/commissions`

### Campaigns & Public Content
- `GET /api/v1/public/campaigns?page=...`
- `GET /api/v1/announcements/active`
- `GET /api/v1/promotions/active`
- `POST /api/v1/promotions/evaluate`
- `GET /api/v1/popups/active`

---

## 3. Standard JSON Response Envelope
```json
{
  "success": true,
  "message": "Human-readable status message",
  "data": {},
  "errors": []
}
```
On validation errors (`400`/`409`), `data.field_errors` provides per-field messages (`{ "phone": "...", "referral_code": "..." }`).
On admin-disabled features (`dash_config`), endpoints return HTTP `403` with `errors: ["FEATURE_DISABLED_BY_ADMIN"]`.
