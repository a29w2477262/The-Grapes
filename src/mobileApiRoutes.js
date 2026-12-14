import express from 'express';
import crypto from 'node:crypto';
import {
  db,
  findUserById,
  findCourseById,
  getCreditRatePkr,
  persistCmsState,
  appendAuditLog,
  atomicAdjustUserCredits,
  atomicCreateEnrollment,
  checkReferralAntiFraud,
  flagRiskAnomaly,
  getAgentVestingBreakdown
} from './db.js';
import {
  hashPassword,
  sha256,
  randomToken,
  signSessionToken,
  verifySessionToken,
  parseCookies,
  sanitizeText,
  safePositiveInt,
  verifySameOriginMutation,
  rateLimit
} from './security.js';
import { validateRegistrationRequest } from './registrationValidator.js';
import { isDashboardFeatureEnabled, requireDashboardFeature } from './platformControlRoutes.js';
import { requireAdminPermission } from './rbacMiddleware.js';

const COOKIE_NAME = 'tgi_session';
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const router = express.Router();

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = [], extra = null) {
  return res.status(status).json({ success: false, message, data: extra, errors });
}

// Per-API-Key sliding window rate tracker
const apiKeyRateBuckets = new Map();

function logApiUsage({ keyId = null, method, endpoint, statusCode, durationMs, ip, deviceId = null, userId = null, errorCode = null }) {
  db.api_usage_logs.unshift({
    id: db.counters.apiLog++,
    key_id: keyId,
    method: String(method || 'GET'),
    endpoint: String(endpoint || '').slice(0, 200),
    status_code: Number(statusCode || 200),
    duration_ms: Math.max(0, Number(durationMs || 0)),
    ip_address: String(ip || 'unknown'),
    device_id: deviceId ? sanitizeText(deviceId, 120) : null,
    user_id: userId ? Number(userId) : null,
    error_code: errorCode ? String(errorCode) : null,
    created_at: new Date().toISOString()
  });
  if (db.api_usage_logs.length > 500) db.api_usage_logs.length = 500;
}

function authenticateMobileOrCookieUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[COOKIE_NAME];
  if (!token) {
    const auth = req.get('authorization') || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  }
  const payload = verifySessionToken(token);
  if (!payload || !payload.uid || payload.typ) return null;
  const user = findUserById(payload.uid);
  if (!user || user.status !== 'ACTIVE') return null;

  const deviceId = sanitizeText(req.get('x-device-id') || '', 120);
  if (deviceId) {
    const revokedDev = (db.user_devices || []).find((d) => d.user_id === user.id && d.device_id === deviceId && d.is_revoked);
    if (revokedDev) return null;
  }
  return user;
}

function apiKeyGuard(requiredScope = 'mobile:read', { optional = false } = {}) {
  return (req, res, next) => {
    const startMs = Date.now();
    const rawKey = sanitizeText(req.get('x-api-key') || '', 200);
    const deviceId = sanitizeText(req.get('x-device-id') || '', 120);

    if (!db.api_config?.global_enabled) {
      return sendErr(res, db.api_config?.maintenance_message || 'Mobile API temporarily disabled by administrator.', 503, ['API_DISABLED']);
    }

    if (!rawKey) {
      // Allow browser cookie sessions seamlessly if optional or same-origin portal
      if (optional || parseCookies(req.headers.cookie)[COOKIE_NAME] || req.get('x-requested-with') === 'TGI-Portal') {
        return next();
      }
      if (db.api_config?.require_api_key_for_mobile) {
        logApiUsage({ method: req.method, endpoint: req.originalUrl, statusCode: 401, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: 'API_KEY_REQUIRED' });
        return sendErr(res, 'Valid X-API-Key header is required.', 401, ['API_KEY_REQUIRED']);
      }
      return next();
    }

    const hash = sha256(rawKey);
    const keyRec = (db.api_keys || []).find((k) => k.key_hash === hash);
    if (!keyRec) {
      logApiUsage({ method: req.method, endpoint: req.originalUrl, statusCode: 401, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: 'INVALID_API_KEY' });
      return sendErr(res, 'Invalid API key.', 401, ['INVALID_API_KEY']);
    }
    if (keyRec.status !== 'ACTIVE') {
      logApiUsage({ keyId: keyRec.key_id, method: req.method, endpoint: req.originalUrl, statusCode: 403, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: `KEY_${keyRec.status}` });
      return sendErr(res, `API key is ${keyRec.status.toLowerCase()}.`, 403, [`KEY_${keyRec.status}`]);
    }
    if (keyRec.expires_at && Date.parse(keyRec.expires_at) < Date.now()) {
      logApiUsage({ keyId: keyRec.key_id, method: req.method, endpoint: req.originalUrl, statusCode: 403, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: 'KEY_EXPIRED' });
      return sendErr(res, 'API key has expired.', 403, ['KEY_EXPIRED']);
    }

    const scopes = Array.isArray(keyRec.scopes) ? keyRec.scopes : [];
    if (requiredScope && !scopes.includes('*') && !scopes.includes(requiredScope)) {
      logApiUsage({ keyId: keyRec.key_id, method: req.method, endpoint: req.originalUrl, statusCode: 403, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: 'INSUFFICIENT_SCOPE' });
      return sendErr(res, `API key lacks required scope: ${requiredScope}`, 403, ['INSUFFICIENT_SCOPE']);
    }

    const limit = Math.max(10, Number(keyRec.rate_limit_per_min || db.api_config?.default_rate_limit_per_min || 120));
    const now = Date.now();
    const bucket = (apiKeyRateBuckets.get(keyRec.key_id) || []).filter((ts) => now - ts < 60_000);
    if (bucket.length >= limit) {
      logApiUsage({ keyId: keyRec.key_id, method: req.method, endpoint: req.originalUrl, statusCode: 429, durationMs: Date.now() - startMs, ip: req.ip, deviceId, errorCode: 'API_KEY_RATE_LIMITED' });
      return sendErr(res, 'API key rate limit exceeded.', 429, ['API_KEY_RATE_LIMITED']);
    }
    bucket.push(now);
    apiKeyRateBuckets.set(keyRec.key_id, bucket);
    keyRec.last_used_at = new Date(now).toISOString();
    req.apiKey = keyRec;

    res.on('finish', () => {
      logApiUsage({
        keyId: keyRec.key_id,
        method: req.method,
        endpoint: req.originalUrl,
        statusCode: res.statusCode,
        durationMs: Date.now() - startMs,
        ip: req.ip,
        deviceId,
        userId: req.user?.id || null
      });
    });
    return next();
  };
}

function recordDeviceAndIssueTokens(req, user) {
  const deviceId = sanitizeText(req.get('x-device-id') || req.body?.device_id || `dev_${crypto.randomBytes(6).toString('hex')}`, 120);
  const deviceName = sanitizeText(req.get('x-device-name') || req.body?.device_name || 'Mobile / Web Client', 120);
  const rawPlatform = String(req.get('x-platform') || req.body?.platform || 'MOBILE_APP').toUpperCase();
  const platform = ['ANDROID', 'IOS', 'WEB', 'MOBILE_APP'].includes(rawPlatform) ? rawPlatform : 'MOBILE_APP';
  const appVersion = sanitizeText(req.get('x-app-version') || req.body?.app_version || '1.0.0', 32);
  const now = new Date().toISOString();

  let dev = (db.user_devices || []).find((d) => d.user_id === user.id && d.device_id === deviceId);
  if (!dev) {
    dev = {
      id: db.counters.userDevice++,
      user_id: user.id,
      device_id: deviceId,
      device_name: deviceName,
      platform,
      app_version: appVersion,
      ip_address: req.ip || 'unknown',
      is_revoked: 0,
      last_active_at: now,
      created_at: now
    };
    db.user_devices.unshift(dev);
  } else {
    dev.is_revoked = 0;
    dev.device_name = deviceName || dev.device_name;
    dev.app_version = appVersion || dev.app_version;
    dev.ip_address = req.ip || dev.ip_address;
    dev.last_active_at = now;
  }

  const accessToken = signSessionToken({ uid: user.id, role: user.role, static_id: user.static_id, device_id: deviceId });
  const rawRefresh = `tgi_rt_${randomToken(36)}`;
  const familyId = crypto.randomBytes(12).toString('hex');
  db.refresh_tokens.push({
    id: db.counters.refreshToken++,
    token_hash: sha256(rawRefresh),
    family_id: familyId,
    user_id: user.id,
    device_id: deviceId,
    expires_at: new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
    revoked_at: null,
    replaced_by_hash: null,
    created_at: now
  });
  persistCmsState();
  return { access_token: accessToken, refresh_token: rawRefresh, expires_in: 43200, device_id: deviceId };
}

function requireMobileAuth(req, res, next) {
  const user = authenticateMobileOrCookieUser(req);
  if (!user) return sendErr(res, 'Authentication required.', 401, ['UNAUTHORIZED']);
  req.user = user;
  next();
}

const requireAdmin = requireAdminPermission('mobile_api', 'manage');

// ── VERSIONED MOBILE AUTHENTICATION ─────────────────────────────────────────
router.post('/auth/register', apiKeyGuard('auth:write', { optional: true }), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'mob-reg' }), (req, res) => {
  if (!db.api_config?.allow_public_registration) {
    return sendErr(res, 'Public registration is currently closed by administration.', 403, ['REGISTRATION_CLOSED']);
  }
  const check = validateRegistrationRequest(req, req.body || {});
  if (!check.ok) {
    return sendErr(res, check.message, check.status, check.code ? [check.code] : ['VALIDATION_ERROR'], { field_errors: check.fieldErrors });
  }
  const d = check.cleanData;
  const now = new Date().toISOString();
  const duplicateFlag = d.docHash && db.identity_documents.some((doc) => doc.doc_number_hash === d.docHash) ? 1 : 0;

  const newUser = {
    id: db.counters.user++,
    static_id: null,
    role: d.role,
    full_name: d.fullName,
    father_name: d.fatherName,
    gender: d.gender,
    dob: d.dob,
    email: d.email,
    phone: d.phone,
    whatsapp: d.whatsapp,
    address: d.address,
    city: d.city,
    province: d.province,
    country: d.country,
    password_hash: hashPassword(d.password),
    status: 'PENDING_REVIEW',
    two_factor_enabled: d.enableTwoFactor,
    two_factor_channel: d.verifiedChannel || 'EMAIL',
    otp_verified_channels: {
      email: d.otpVerified && (d.verifiedChannel === 'EMAIL' || !d.verifiedChannel),
      phone: d.otpVerified && (d.verifiedChannel === 'PHONE' || !d.verifiedChannel),
      whatsapp: d.otpVerified && (d.verifiedChannel === 'WHATSAPP' || !d.verifiedChannel),
      selected_channel: d.verifiedChannel || null,
      skipped_on_local_host: d.otpSkippedLocal
    },
    credit_balance: 0,
    service_credits: 0,
    prepaid_fee_pkr: 0,
    guardian_name: d.guardianName || d.fatherName,
    guardian_phone: d.guardianPhone || '',
    is_minor: d.isMinor,
    hold_status: 'NONE',
    hold_reason: '',
    terms_accepted_at: now,
    referred_by_user_id: d.refCheck.referredByUserId,
    referred_by_code_id: d.refCheck.referredByCodeId,
    referred_by_partner_id: d.refCheck.matchedPartner ? d.refCheck.matchedPartner.id : null,
    promo_bonus_awarded: false,
    admission_bonus_awarded: false,
    fee_commission_awarded: false,
    created_at: now,
    updated_at: now
  };
  db.users.push(newUser);

  if (d.refCheck.referredByUserId) {
    const refUser = findUserById(d.refCheck.referredByUserId);
    const antiFraud = checkReferralAntiFraud({ referrerUser: refUser, applicantPhone: d.phone, applicantEmail: d.email, applicantDocHash: d.docHash });
    if (antiFraud.flagged) {
      flagRiskAnomaly({ userId: refUser.id, riskType: 'SELF_REFERRAL_ATTEMPT', severity: 'HIGH', reason: antiFraud.reasons.join(', '), evidence: `mob:${newUser.id}:${d.email}` });
    }
  }

  db.identity_documents.push({
    id: db.counters.doc++,
    user_id: newUser.id,
    doc_type: d.docType,
    doc_number_hash: d.docHash,
    photo_name: d.photoName,
    front_name: d.frontName,
    back_name: d.backName,
    duplicate_flag: duplicateFlag,
    verified_by: null,
    verified_at: null,
    created_at: now
  });

  if (d.role === 'STUDENT') {
    const cid = safePositiveInt(req.body?.course_id, 1, 999);
    const course = findCourseById(cid) || db.courses[0];
    const pkgId = safePositiveInt(req.body?.package_id, 0, 9999);
    const pkg = (pkgId && db.course_packages.find((p) => p.id === pkgId && p.course_id === course.id && p.is_active))
      || db.course_packages.find((p) => p.course_id === course.id && p.is_active)
      || db.course_packages[0];
    atomicCreateEnrollment({
      studentId: newUser.id,
      courseId: course.id,
      packageId: pkg.id,
      studyMode: req.body?.study_mode === 'PHYSICAL' ? 'PHYSICAL' : 'ONLINE',
      shiftSlot: ['DAY', 'NIGHT', 'EVENING'].includes(req.body?.shift_slot) ? req.body.shift_slot : 'DAY',
      status: 'PENDING_FEE'
    });
  } else {
    db.agent_profiles.push({
      user_id: newUser.id,
      outreach_focus: sanitizeText(req.body?.outreach_focus, 160) || `${d.city} Admissions`,
      bio: sanitizeText(req.body?.bio, 400) || null,
      bank_provider: sanitizeText(req.body?.bank_provider, 80) || null,
      account_title: d.fullName,
      iban_or_wallet: sanitizeText(req.body?.iban_or_wallet, 80) || null,
      branch_city: d.city,
      bank_verified: 0,
      updated_at: now
    });
  }

  if (d.refCheck.matchedPromo && d.refCheck.matchedPromo.bonus_credits > 0 && d.useSignupCredits) {
    d.refCheck.matchedPromo.used_count += 1;
    newUser.promo_bonus_awarded = true;
    atomicAdjustUserCredits({
      userId: newUser.id,
      delta: Number(d.refCheck.matchedPromo.bonus_credits),
      txType: 'ADMIN_ADJUSTMENT',
      amountPkr: Number(d.refCheck.matchedPromo.bonus_credits) * getCreditRatePkr(),
      txReference: `SIGNUP-BONUS-${d.refCheck.matchedPromo.code}`,
      status: 'VERIFIED'
    });
  }

  appendAuditLog({
    actorId: newUser.id,
    action: 'MOBILE_REGISTER_SUBMITTED',
    targetTable: 'users',
    targetId: newUser.id,
    details: { role: newUser.role, via_api_key: Boolean(req.apiKey) },
    ipAddress: req.ip
  });
  persistCmsState();

  return sendOk(res, 'Application registered successfully. Pending Admin identity approval before Static ID issuance.', {
    application_id: newUser.id,
    role: newUser.role,
    status: newUser.status
  }, 201);
});

router.post('/auth/refresh', apiKeyGuard('auth:write', { optional: true }), rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'mob-ref' }), (req, res) => {
  const rawRefresh = sanitizeText(req.body?.refresh_token, 256);
  if (!rawRefresh) return sendErr(res, 'refresh_token is required.', 400);
  const hash = sha256(rawRefresh);
  const rec = (db.refresh_tokens || []).find((rt) => rt.token_hash === hash);
  if (!rec) return sendErr(res, 'Invalid refresh token.', 401, ['INVALID_REFRESH_TOKEN']);

  // Token reuse detection: revoke entire token family
  if (rec.revoked_at || rec.replaced_by_hash) {
    for (const t of db.refresh_tokens) {
      if (t.family_id === rec.family_id) t.revoked_at = new Date().toISOString();
    }
    persistCmsState();
    return sendErr(res, 'Refresh token reuse detected. Session family revoked for security.', 401, ['REFRESH_REUSE_DETECTED']);
  }
  if (Date.parse(rec.expires_at) < Date.now()) {
    return sendErr(res, 'Refresh token expired. Please sign in again.', 401, ['REFRESH_EXPIRED']);
  }

  const user = findUserById(rec.user_id);
  if (!user || user.status !== 'ACTIVE') {
    return sendErr(res, 'Account is suspended or inactive.', 403, ['ACCOUNT_INACTIVE']);
  }
  const dev = (db.user_devices || []).find((d) => d.user_id === user.id && d.device_id === rec.device_id);
  if (dev && dev.is_revoked) {
    return sendErr(res, 'This device session was revoked by administrator or user.', 401, ['DEVICE_REVOKED']);
  }

  const nextRaw = `tgi_rt_${randomToken(36)}`;
  const nextHash = sha256(nextRaw);
  const now = new Date().toISOString();
  rec.revoked_at = now;
  rec.replaced_by_hash = nextHash;

  db.refresh_tokens.push({
    id: db.counters.refreshToken++,
    token_hash: nextHash,
    family_id: rec.family_id,
    user_id: user.id,
    device_id: rec.device_id,
    expires_at: new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
    revoked_at: null,
    replaced_by_hash: null,
    created_at: now
  });
  if (dev) dev.last_active_at = now;
  persistCmsState();

  const accessToken = signSessionToken({ uid: user.id, role: user.role, static_id: user.static_id, device_id: rec.device_id });
  return sendOk(res, 'Token refreshed.', { access_token: accessToken, refresh_token: nextRaw, expires_in: 43200, device_id: rec.device_id });
});

router.post('/auth/mobile-token', apiKeyGuard('auth:write', { optional: true }), (req, res) => {
  const user = authenticateMobileOrCookieUser(req);
  if (!user) return sendErr(res, 'Sign in first to exchange mobile access/refresh tokens.', 401);
  const tokens = recordDeviceAndIssueTokens(req, user);
  return sendOk(res, 'Mobile token pair issued.', tokens);
});

router.get('/auth/sessions', requireMobileAuth, (req, res) => {
  const devices = (db.user_devices || []).filter((d) => d.user_id === req.user.id);
  return sendOk(res, 'Active device sessions loaded.', { devices });
});

router.delete('/auth/sessions/:id', verifySameOriginMutation, requireMobileAuth, (req, res) => {
  const dev = (db.user_devices || []).find((d) => d.id === Number(req.params.id) && d.user_id === req.user.id);
  if (!dev) return sendErr(res, 'Device session not found.', 404);
  dev.is_revoked = 1;
  for (const rt of db.refresh_tokens) {
    if (rt.user_id === req.user.id && rt.device_id === dev.device_id) rt.revoked_at = new Date().toISOString();
  }
  persistCmsState();
  return sendOk(res, 'Device session revoked.');
});

// ── MOBILE STUDENT & AGENT NORMALIZED ENDPOINTS (WITH FEATURE ENFORCEMENT) ──
router.get('/student/wallet', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, (req, res) => {
  if (req.user.role !== 'STUDENT' && req.user.role !== 'ADMIN') return sendErr(res, 'Student access only.', 403);
  const ledger = (db.wallet_ledger || []).filter((l) => l.user_id === req.user.id).slice(0, 80);
  const txs = (db.transactions || []).filter((t) => t.user_id === req.user.id).slice(0, 80);
  return sendOk(res, 'Student wallet loaded.', {
    credit_balance: Number(req.user.credit_balance || 0),
    service_credits: Number(req.user.service_credits || 0),
    prepaid_fee_pkr: Number(req.user.prepaid_fee_pkr || 0),
    credit_rate_pkr: getCreditRatePkr(),
    hold_status: req.user.hold_status || 'NONE',
    ledger,
    transactions: txs
  });
});

router.get('/student/deposits', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, (req, res) => {
  const list = (db.transactions || []).filter((t) => t.user_id === req.user.id && ['CREDIT_TOPUP', 'COURSE_FEE'].includes(t.tx_type));
  return sendOk(res, 'Deposits loaded.', { deposits: list });
});

router.get('/student/withdrawals', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, (req, res) => {
  const list = (db.transactions || []).filter((t) => t.user_id === req.user.id && t.tx_type === 'WITHDRAWAL');
  return sendOk(res, 'Withdrawals loaded.', { withdrawals: list });
});

router.get('/student/notifications', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, (req, res) => {
  const list = (db.notifications || []).filter((n) => n.user_id === req.user.id).slice(0, 80);
  return sendOk(res, 'Notifications loaded.', { notifications: list, unread_count: list.filter((n) => !n.is_read).length });
});

router.get('/student/tickets', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, requireDashboardFeature('STUDENT', 'tickets'), (req, res) => {
  const list = (db.support_tickets || []).filter((t) => t.user_id === req.user.id);
  return sendOk(res, 'Support tickets loaded.', { tickets: list });
});

router.get('/student/courses', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, requireDashboardFeature('STUDENT', 'learning'), (req, res) => {
  const enrollments = (db.enrollments || []).filter((e) => e.student_id === req.user.id).map((e) => ({
    ...e,
    course: findCourseById(e.course_id)
  }));
  return sendOk(res, 'Student courses loaded.', { enrollments, available_courses: (db.courses || []).filter((c) => c.is_active) });
});

router.get('/student/services', apiKeyGuard('student:read', { optional: true }), requireMobileAuth, requireDashboardFeature('STUDENT', 'services'), (req, res) => {
  const subs = (db.service_subscriptions || []).filter((s) => s.student_id === req.user.id);
  return sendOk(res, 'Student credit services loaded.', {
    catalog: (db.services_catalog || []).filter((s) => s.is_active),
    subscriptions: subs
  });
});

router.get('/agent/referrals', apiKeyGuard('agent:read', { optional: true }), requireMobileAuth, (req, res) => {
  if (req.user.role !== 'AGENT' && req.user.role !== 'ADMIN') return sendErr(res, 'Agent access only.', 403);
  const refs = (db.users || []).filter((u) => u.referred_by_user_id === req.user.id).map((u) => ({
    id: u.id,
    static_id: u.static_id,
    full_name: u.full_name,
    status: u.status,
    created_at: u.created_at
  }));
  return sendOk(res, 'Agent referrals loaded.', { referrals: refs, referral_code: req.user.static_id });
});

router.get('/agent/commissions', apiKeyGuard('agent:read', { optional: true }), requireMobileAuth, (req, res) => {
  if (req.user.role !== 'AGENT' && req.user.role !== 'ADMIN') return sendErr(res, 'Agent access only.', 403);
  return sendOk(res, 'Agent commissions loaded.', getAgentVestingBreakdown(req.user.id));
});

// ── INTERACTIVE MOBILE API DOCUMENTATION SPEC ───────────────────────────────
router.get('/mobile/docs', (_req, res) => {
  return sendOk(res, 'Mobile Application API v1 Documentation ready.', {
    version: db.api_config?.active_version || 'v1',
    base_path: '/api/v1',
    headers: {
      'X-API-Key': 'Required for external mobile apps (generate in Admin -> Mobile API Center).',
      Authorization: 'Bearer <access_token> obtained from /auth/login or /auth/mobile-token.',
      'X-Device-Id': 'Unique device identifier for session tracking and remote revocation.',
      'X-Platform': 'ANDROID | IOS'
    },
    endpoints: [
      { method: 'POST', path: '/api/v1/auth/register', scope: 'auth:write', auth: 'API Key', description: 'Register Student or Agent with strict validation & OTP enforcement.' },
      { method: 'POST', path: '/api/v1/auth/login', scope: 'public', auth: 'Credentials', description: 'Authenticate with Email or Static ID and obtain session.' },
      { method: 'POST', path: '/api/v1/auth/mobile-token', scope: 'auth:write', auth: 'Bearer / Cookie', description: 'Issue JWT access token + rotating refresh token & bind device.' },
      { method: 'POST', path: '/api/v1/auth/refresh', scope: 'auth:write', auth: 'Refresh Token', description: 'Rotate refresh token and renew short-lived access token.' },
      { method: 'GET', path: '/api/v1/student/dashboard', scope: 'student:read', auth: 'Bearer + API Key', description: 'Full student profile, enrollments, schedules, notifications.' },
      { method: 'GET', path: '/api/v1/student/wallet', scope: 'student:read', auth: 'Bearer + API Key', description: 'Prepaid PKR, Credits, Service Credits, and ledger.' },
      { method: 'GET', path: '/api/v1/student/deposits', scope: 'student:read', auth: 'Bearer + API Key', description: 'Deposit submissions & approval statuses.' },
      { method: 'GET', path: '/api/v1/student/withdrawals', scope: 'student:read', auth: 'Bearer + API Key', description: 'Withdrawal request history.' },
      { method: 'GET', path: '/api/v1/student/services', scope: 'student:read', auth: 'Bearer + API Key', description: 'Credit service catalog & active subscriptions.' },
      { method: 'GET', path: '/api/v1/agent/referrals', scope: 'agent:read', auth: 'Bearer + API Key', description: 'Referred admissions list & referral code.' },
      { method: 'GET', path: '/api/v1/agent/commissions', scope: 'agent:read', auth: 'Bearer + API Key', description: 'Commission vesting breakdown.' },
      { method: 'GET', path: '/api/v1/announcements/active', scope: 'public', auth: 'Public / API Key', description: 'Active scheduled announcement bars.' },
      { method: 'GET', path: '/api/v1/promotions/active', scope: 'public', auth: 'Public / API Key', description: 'Active promotions filtered for caller role.' },
      { method: 'POST', path: '/api/v1/promotions/evaluate', scope: 'public', auth: 'Optional', description: 'Server-side coupon discount verification.' },
      { method: 'GET', path: '/api/v1/popups/active', scope: 'public', auth: 'Public / API Key', description: 'Scheduled role/page popups.' },
      { method: 'GET', path: '/api/v1/chat/conversations', scope: 'chat:read', auth: 'Bearer + API Key', description: 'Real-time live chat threads.' }
    ]
  });
});

// ── ADMIN: MOBILE API & DEVICES MANAGEMENT ──────────────────────────────────
router.get('/admin/api/overview', requireAdmin, (_req, res) => {
  const safeKeys = (db.api_keys || []).map((k) => ({
    id: k.id,
    key_id: k.key_id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    rate_limit_per_min: k.rate_limit_per_min,
    status: k.status,
    expires_at: k.expires_at,
    last_used_at: k.last_used_at,
    created_at: k.created_at
  }));
  return sendOk(res, 'Mobile API center loaded.', {
    api_config: db.api_config,
    keys: safeKeys,
    recent_logs: (db.api_usage_logs || []).slice(0, 100),
    devices: (db.user_devices || []).slice(0, 100).map((d) => {
      const u = findUserById(d.user_id);
      return { ...d, user_name: u?.full_name || 'Unknown', user_role: u?.role || '' };
    })
  });
});

router.post('/admin/api/keys', verifySameOriginMutation, requireAdmin, (req, res) => {
  const name = sanitizeText(req.body?.name, 120);
  if (!name) return sendErr(res, 'API Key label/name is required.', 400);
  const scopes = Array.isArray(req.body?.scopes) && req.body.scopes.length
    ? req.body.scopes.map((s) => sanitizeText(s, 40)).filter(Boolean)
    : ['student:read', 'agent:read', 'auth:write', 'chat:read'];
  const rateLimitPerMin = Math.max(10, Math.min(5000, safePositiveInt(req.body?.rate_limit_per_min, 120, 5000)));
  const expiresDays = safePositiveInt(req.body?.expires_days, 0, 3650);

  const keyNum = db.counters.apiKey++;
  const keyId = `KEY-${1000 + keyNum}`;
  const plaintextKey = `tgi_live_${crypto.randomBytes(24).toString('base64url')}`;
  const prefix = plaintextKey.slice(0, 16);
  const now = new Date().toISOString();

  const rec = {
    id: keyNum,
    key_id: keyId,
    name,
    prefix,
    key_hash: sha256(plaintextKey),
    scopes,
    rate_limit_per_min: rateLimitPerMin,
    status: 'ACTIVE',
    expires_at: expiresDays > 0 ? new Date(Date.now() + expiresDays * 86400_000).toISOString() : null,
    last_used_at: null,
    created_by: req.user.id,
    created_at: now,
    rotated_at: null
  };
  db.api_keys.unshift(rec);
  appendAuditLog({
    actorId: req.user.id,
    action: 'API_KEY_CREATED',
    targetTable: 'api_keys',
    targetId: keyId,
    details: { name, scopes },
    ipAddress: req.ip
  });
  persistCmsState();

  return sendOk(res, 'API key generated. Copy the secret key now — it will never be shown again.', {
    key: {
      id: rec.id,
      key_id: rec.key_id,
      name: rec.name,
      prefix: rec.prefix,
      scopes: rec.scopes,
      rate_limit_per_min: rec.rate_limit_per_min,
      status: rec.status,
      expires_at: rec.expires_at,
      created_at: rec.created_at
    },
    plaintext_secret: plaintextKey
  }, 201);
});

router.patch('/admin/api/keys/:id', verifySameOriginMutation, requireAdmin, (req, res) => {
  const rec = (db.api_keys || []).find((k) => k.id === Number(req.params.id) || k.key_id === req.params.id);
  if (!rec) return sendErr(res, 'API key not found.', 404);
  if (['ACTIVE', 'SUSPENDED', 'REVOKED'].includes(String(req.body?.status || '').toUpperCase())) {
    rec.status = String(req.body.status).toUpperCase();
  }
  if (req.body?.rate_limit_per_min !== undefined) {
    rec.rate_limit_per_min = Math.max(10, Math.min(5000, safePositiveInt(req.body.rate_limit_per_min, rec.rate_limit_per_min, 5000)));
  }
  if (Array.isArray(req.body?.scopes)) {
    rec.scopes = req.body.scopes.map((s) => sanitizeText(s, 40)).filter(Boolean);
  }
  persistCmsState();
  return sendOk(res, `API key ${rec.key_id} updated (${rec.status}).`, { key_id: rec.key_id, status: rec.status });
});

router.post('/admin/api/keys/:id/rotate', verifySameOriginMutation, requireAdmin, (req, res) => {
  const rec = (db.api_keys || []).find((k) => k.id === Number(req.params.id) || k.key_id === req.params.id);
  if (!rec) return sendErr(res, 'API key not found.', 404);
  const nextPlaintext = `tgi_live_${crypto.randomBytes(24).toString('base64url')}`;
  rec.prefix = nextPlaintext.slice(0, 16);
  rec.key_hash = sha256(nextPlaintext);
  rec.status = 'ACTIVE';
  rec.rotated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `API key ${rec.key_id} rotated. Save the new key now.`, { key_id: rec.key_id, prefix: rec.prefix, plaintext_secret: nextPlaintext });
});

router.delete('/admin/api/keys/:id', verifySameOriginMutation, requireAdmin, (req, res) => {
  const rec = (db.api_keys || []).find((k) => k.id === Number(req.params.id) || k.key_id === req.params.id);
  if (!rec) return sendErr(res, 'API key not found.', 404);
  rec.status = 'REVOKED';
  persistCmsState();
  return sendOk(res, `API key ${rec.key_id} revoked.`);
});

router.patch('/admin/api/config', verifySameOriginMutation, requireAdmin, (req, res) => {
  const cfg = db.api_config;
  if (req.body?.global_enabled !== undefined) cfg.global_enabled = Boolean(req.body.global_enabled);
  if (req.body?.allow_public_registration !== undefined) cfg.allow_public_registration = Boolean(req.body.allow_public_registration);
  if (req.body?.require_api_key_for_mobile !== undefined) cfg.require_api_key_for_mobile = Boolean(req.body.require_api_key_for_mobile);
  if (req.body?.default_rate_limit_per_min !== undefined) {
    cfg.default_rate_limit_per_min = Math.max(10, Math.min(5000, safePositiveInt(req.body.default_rate_limit_per_min, 120, 5000)));
  }
  if (typeof req.body?.maintenance_message === 'string') cfg.maintenance_message = sanitizeText(req.body.maintenance_message, 300);
  persistCmsState();
  return sendOk(res, 'Global API configuration updated.', { api_config: cfg });
});

router.post('/admin/api/devices/:id/revoke', verifySameOriginMutation, requireAdmin, (req, res) => {
  const dev = (db.user_devices || []).find((d) => d.id === Number(req.params.id));
  if (!dev) return sendErr(res, 'Device not found.', 404);
  dev.is_revoked = 1;
  for (const rt of db.refresh_tokens) {
    if (rt.user_id === dev.user_id && rt.device_id === dev.device_id) rt.revoked_at = new Date().toISOString();
  }
  persistCmsState();
  return sendOk(res, 'Mobile device access revoked.');
});

export default router;
