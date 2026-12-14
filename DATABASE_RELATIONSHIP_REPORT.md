# Database Schema & Relationship Report
**The Grapes Institute of IT & E-Commerce (MySQL 8.0 / MariaDB 10.6 + JSON Dual Persistence)**

---

## 1. Core Identity, Academics & Ledger Relationships
- `users (id PK, static_id UNIQUE, role, admin_role_key, status, credit_balance, service_credits, prepaid_fee_pkr, referred_by_user_id FK->users.id)`
  - 1-to-Many `identity_documents (user_id FK->users.id)` — CNIC/B-Form verification & duplicate prevention (`doc_number_hash`).
  - 1-to-Many `enrollments (student_id FK->users.id, course_id FK->courses.id, package_id FK->course_packages.id)` — Weekly tuition schedules (`weekly_fee_schedules.enrollment_id`).
  - 1-to-Many `wallet_ledger (user_id FK->users.id, reference_id)` — Immutable credit/wallet movement audit trail with idempotent references.
  - 1-to-Many `transactions (user_id FK->users.id)` — Deposits, course fees, withdrawals, and commission settlements.
- `courses (id PK)` -> 1-to-Many `course_packages (course_id)`, `course_modules_assignments (course_id)`, `upcoming_batches (course_id)`, `jobs (course_id)`.
- `services_catalog (id PK)` -> 1-to-Many `service_subscriptions (service_id, student_id)` -> `service_billing_transactions (subscription_id, period_key UNIQUE)`.

---

## 2. Live Support, Teacher Performance & Health
- `conversations (id PK, customer_user_id)` -> 1-to-Many `chat_messages (conversation_id, sender_user_id)`.
- `teacher_performance_metrics (teacher_id FK->users.id)`, `teacher_health_history`, `teacher_warnings`, `teacher_appeals`, `lecture_feedback (teacher_id, student_id)`.

---

## 3. Admin Control, Mobile API, Email/OTP & Growth Schema (`migrations/003_admin_control_api_otp_updates.sql`)
- `schema_migrations (version PK, checksum, applied_at)` — Idempotent additive migration ledger.
- `backup_history (id PK, backup_code UNIQUE, scope, format, file_path, checksum_sha256, status)` & `backup_schedule`.
- `system_update_logs` & `maintenance_mode`.
- `api_keys (id PK, key_id UNIQUE, key_hash UNIQUE, scopes_json, rate_limit_per_min, status, expires_at)` -> 1-to-Many `api_usage_logs (key_id)`.
- `refresh_tokens (id PK, token_hash UNIQUE, family_id, user_id, device_id, revoked_at)` & `user_devices (user_id, device_id)`.
- `email_settings (smtp_pass_enc AES-256-GCM)` & `email_logs`.
- `otp_settings (flows_json, channels_json, otp_length, expiry_seconds, cooldown, daily_cap, lockout_minutes)`.
- `announcement_bars`, `promotions` (with `eligible_role` & `promo_type` isolating `AGENT_BONUS` from students), `popup_messages`.
- `admin_roles (role_key PK, permissions_json)` & `dashboard_configs (role_key PK, tabs_json, widgets_json)`.
