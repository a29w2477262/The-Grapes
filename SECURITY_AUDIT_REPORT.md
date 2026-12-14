# Security Audit & Hardening Report
**Project:** The Grapes Institute of IT & E-Commerce (`the-grapes-institute-final`)  
**Audit Date:** 2026-12-13  
**Dependency Vulnerability Scan (`npm audit --audit-level=high`):** **0 high/critical vulnerabilities** (`express`, `mysql2`, `socket.io`)

---

## 1. Authentication, Session & Transport Security
- **HMAC-Signed HttpOnly Sessions (`src/security.js`, `src/apiRoutes.js`)**: Session tokens (`tgi_session`) use `crypto.timingSafeEqual` verification, `HttpOnly`, `SameSite=Lax`, and automatic `Secure` flag behind HTTPS proxies (`app.set('trust proxy', 1)`).
- **CSRF / Origin Enforcement (`verifySameOriginMutation`)**: Applied across all mutating routers (`apiRoutes`, `packRoutes`, `teacherHealthRoutes`, `billingRoutes`, `chatSupportRoutes`). Cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE` requests require matching `Origin` host or explicit `X-Requested-With: TGI-Portal` / `XMLHttpRequest` header.
- **Hostinger Cron Auth (`POST /api/v1/cron/billing-run`)**: Uses constant-time comparison (`crypto.timingSafeEqual`) on `X-Cron-Secret` against `process.env.CRON_SECRET`, or requires an authenticated `ADMIN` session.
- **Unprivileged WebSocket / SSE Room ACL (`src/realtimeHub.js`)**: Socket.IO handshake verifies session JWT before allowing connection; `chat:join` and `chat:typing` enforce participant ownership (`conv.participant_user_id === user.id || user.role === 'ADMIN'`). Cross-user room eavesdropping is blocked.

## 2. Financial Integrity & Wallet Isolation
- **Strict Wallet Separation (`src/billingEngine.js`, `src/apiRoutes.js`)**:
  - `prepaid_fee_pkr` (Prepaid Course Wallet) is reserved exclusively for **Two-Week Advance Course Enrollment** and **Automated Weekly Course Tuition Billing**.
  - `service_credits` / `credit_balance` (Credit Balance) is reserved exclusively for **Credit-Based Services** (`DAILY`, `WEEKLY`, `MONTHLY`, `ONE_TIME`) and hourly academic resource usage.
  - Course deductions never pull from Credit Balance, and Service deductions never touch Course Prepaid Funds.
- **Concurrency & Duplicate-Transaction Protection**:
  - `inFlightFinancialLocks` guards student/agent withdrawals, hourly usage, credit transfers, and deposit approvals against race-condition double spends.
  - Duplicate `tx_reference` submissions on deposits return HTTP `409 Conflict`.
  - Automated billing uses deterministic idempotency keys (`ENR-<enrollmentId>-W<week>` and `SUB-<subscriptionId>-<periodKey>`), preventing duplicate charges across concurrent timers or manual/cron triggers.

## 3. File Upload Validation & Path Traversal Defense
- **Magic-Byte Inspection (`verifyFileMagicBytes` in `src/security.js`)**: All media uploads (`src/apiRoutes.js`, `src/teacherHealthRoutes.js`, `src/chatSupportRoutes.js`) verify binary file headers (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WEBP `RIFF...WEBP`, PDF `%PDF-`, MP4 `ftyp`), rejecting spoofed extensions with HTTP `400`.
- **Path Containment (`safeResolveInDir`)**: Upload writes and static reads (`GET /uploads/:filename`) resolve through canonical path checks, preventing `../` traversal, and emit `X-Content-Type-Options: nosniff` + restricted `UPLOAD_MIME_BY_EXT` allowlists.

## 4. Client-Side DOM XSS & Privacy Controls
- **Zero Unsafe DOM Sinks**: Static audit across `public/assets/js/*.js` confirms **0 occurrences** of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval()`, `window.open`, or `window.alert`. All dynamic UI (Live Chat, Support Widget, Wallet Ledger, Services Catalog, Teacher Health, Admin Live Ops) renders strictly via `document.createElement` and `textContent`.
- **Internal Note Privacy**: Admin internal chat notes (`is_internal_note: true`) are stored in `chat_messages` and filtered server-side out of non-Admin `GET /chat/conversations/:id/messages` payloads and omitted from student/agent/faculty WebSocket broadcasts.
- **Read-Only Chatbot Scope**: `POST /api/v1/support/chatbot` strictly queries `db.chatbot_faqs` read-only and never modifies balances, enrollments, services, or user accounts.
- **Security Response Headers**: `server.js` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and omits `X-Powered-By`.
