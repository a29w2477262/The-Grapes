# Security Summary

**Reviewed Files**: 26 (`server.js`, `src/db.js`, `src/security.js`, `src/apiRoutes.js`, `src/seoRoutes.js`, `public/assets/js/api-client.js`, `public/assets/js/seo-adsense.js`, and 23 HTML screens)
**Issues Resolved**: 9

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unauthenticated Portal Navigation | `public/login/Login.html` & `public/assets/js/api-client.js` | 266 / 95 | The original login screens redirected users to portals based only on ID text without server authentication. | High | Fixed | Wired `POST /api/v1/auth/login` with server-side salted `scrypt` verification, `HttpOnly` signed session cookies, and `GET /api/v1/auth/me` role guards across all desktop and mobile portals. |
| Missing First-Run Credential Protection | `src/db.js` & `src/apiRoutes.js` | 150 / 127 | Accounts lacked password hashes and risked unauthorized access or permanent lockout on boot. | High | Fixed | Added `ADMIN_PASSCODE` support paired with a one-time First-Run Account Claim flow (`/api/v1/auth/claim-account`) that locks once claimed. |
| Unsafe HTML Rendering | `public/home/Home.html`, `public/assets/js/api-client.js` | 876 / 316 | Course cards and verification results previously used string HTML interpolation. | Medium | Fixed | Built all dynamic public, student, agent, faculty, and admin views exclusively with `document.createElement` and `textContent`. |
| Unauthenticated Wallet Credit Deduction on Checkout | `src/apiRoutes.js` | 556 | Public fee checkout previously accepted `apply_credits: true` with only a Student ID or email lookup, allowing anyone to spend another student's referral credits. | High | Fixed | Restricted `apply_credits: true` strictly to an authenticated session belonging to that exact user (or an Admin), returning `401` otherwise. |
| Un-Enrolled Lecture Progress & Review Access | `src/apiRoutes.js` | 785 / 817 | Signed-in students could record progress or submit reviews for courses they were not enrolled in. | Medium | Fixed | Added explicit enrollment ownership checks (`403 NOT_ENROLLED`) on both `/student/lectures/:id/progress` and `/student/reviews`. |
| Password Recovery Code Guessing | `src/apiRoutes.js` | 296 | Reset codes lacked attempt limits and maximum password length validation. | Medium | Fixed | Enforced `6–128` character password bounds, added failed-attempt tracking that invalidates active codes after 5 wrong guesses, and logged recovery completions. |
| Duplicate Promo Code Redemption & Cookie Transport Mismatch | `src/apiRoutes.js` | 43 / 875 | Promo codes could be redeemed multiple times by the same student, and session cookies were marked `Secure` even on plain local HTTP. | Medium | Fixed | Blocked duplicate per-student promo redemptions (`409 Conflict`), validated active payment methods on top-ups, and applied `Secure; SameSite=None; Partitioned` only on HTTPS requests. |
| Cross-Origin Mutation & Private Indexing Exposure | `src/security.js` & `server.js` | 133 / 44 | State-changing routes lacked origin verification and private portals lacked search/ad exclusion headers. | Medium | Fixed | Enforced `verifySameOriginMutation`, sliding-window rate limits, and `noindex, nofollow` + `robots.txt` exclusions for login and dashboard routes. |
| Secret Leak Risk in Persistence | `src/db.js` | 27 | Persisting full in-memory tables would write user password hashes and identity document metadata to disk. | High | Fixed | Scoped `data/cms-state.json` strictly to non-secret CMS content, site integrations, public courses, packages, batches, and faculty entries. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Passwords & Session Signing | `src/security.js` | Passwords use per-user salted `scrypt` (`timingSafeEqual`); session cookies use HMAC-SHA256 signed tokens with `SESSION_SECRET`. |
| Path Confinement & Static Serving | `server.js`, `src/security.js` | Public HTML paths and CMS data files resolve inside confined directories verified with trailing path separators. |
| Relational & Financial Integrity | `src/db.js` | Foreign key checks verify linked users, courses, packages, and active payment methods; wallet withdrawals deduct escrow immediately and cannot go negative. |
| Public Certificate Privacy | `src/apiRoutes.js` | `/api/v1/certificates/verify` exposes only graduate name, Static ID, and course title—never phone numbers, emails, addresses, or identity document hashes. |

---

## PoC Verification

### Unauthenticated Portal Access, Role Escalation & Checkout Credit Protection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Access Control & Account/Wallet Protection |
| Impact | High |
| Affected File | `src/apiRoutes.js` |
| Test Scenario | Unauthenticated `GET /api/v1/admin/overview`, registration payload with `role: "ADMIN"`, and unauthenticated checkout with `apply_credits: true` |

#### How It Was Fixed
Protected `/api/v1/admin/*` endpoints require a signed session cookie (`requireAuth`) and `ADMIN` role (`requireRole('ADMIN')`), self-registration coerces roles strictly to `STUDENT` or `AGENT`, and `/api/v1/payments/checkout` refuses `apply_credits: true` unless an authenticated session matches the target user.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `GET /api/v1/admin/overview` hits `requireAuth` | `verifySessionToken` returns `null` -> returns `401 Unauthorized` |
| 2 | `POST /api/v1/admissions/register` receives `{"role": "ADMIN"}` | Role is coerced to `STUDENT` or `AGENT`; only pending status is created |
| 3 | Unauthenticated `POST /api/v1/payments/checkout` sends `apply_credits: true` | Handler checks `authed?.id === targetUser.id` -> returns `401 AUTH_REQUIRED_FOR_CREDITS` |
| 4 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Admin APIs reject unauthenticated callers, public registration cannot create privileged roles, and guest checkout cannot deduct another user's wallet credits.

### Cross-Site Scripting in Course, Certificate & Portal Rendering
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML Rendering |
| Impact | Medium |
| Affected File | `public/home/Home.html`, `public/assets/js/api-client.js` |
| Test Scenario | Course title, certificate result, review text, or admin announcement containing `<img src=x onerror=alert(1)>` |

#### How It Was Fixed
Removed all `innerHTML` usage across HTML scripts and `public/assets/js/api-client.js`, replacing it with `document.createElement` and `textContent`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Dynamic text containing markup tags reaches `renderCourses()`, certificate lookup, or dashboard tables | DOM elements are built via `document.createElement` |
| 2 | Text is assigned exclusively via `.textContent` | Browser treats angle brackets and event attributes as inert literal characters |
| 3 | Final result | **Handled Safely** |

#### Conclusion
**Fix Verified** - Zero `innerHTML` sinks exist anywhere in server or client scripts, preventing markup injection across all portals.
