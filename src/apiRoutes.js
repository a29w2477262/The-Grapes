import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Country, State, City } from 'country-state-city';
import {
  db,
  findUserById,
  findUserByEmailOrStaticId,
  findCourseById,
  findPackageById,
  getCreditRatePkr,
  nextStaticIdForRole,
  appendAuditLog,
  atomicAdjustUserCredits,
  atomicCreateEnrollment,
  unlinkBatchReferences,
  deleteJobCascade,
  deleteModuleCascade,
  recalculateCourseRating,
  claimAccountPassword,
  persistCmsState,
  recomputeWeeklyFeeSchedule,
  flagRiskAnomaly,
  checkReferralAntiFraud,
  pushUnifiedNotification,
  recordWalletLedger,
  recordSystemActivity
} from './db.js';
import { broadcastToUser, broadcastToRole, emitWalletRefresh, broadcastCampaignUpdate } from './realtimeHub.js';
import { settleOutstandingObligationsForUser } from './billingEngine.js';
import { isTeacherSuspended } from './teacherHealthEngine.js';
import { validateRegistrationRequest } from './registrationValidator.js';
import { isOtpRequiredForFlow, issueOtpChallengeWithPolicy, sendTransactionalEmail } from './emailOtpService.js';
import { requireDashboardFeature } from './platformControlRoutes.js';
import {
  hashPassword,
  verifyPassword,
  sha256,
  signSessionToken,
  verifySessionToken,
  parseCookies,
  sanitizeText,
  sanitizeCss,
  safeHttpOrUploadUrl,
  safeResolveInDir,
  UPLOAD_MIME_BY_EXT,
  isValidEmail,
  isValidPhone,
  safePositiveInt,
  escapeXml,
  rateLimit,
  verifySameOriginMutation,
  getHostSecurityProfile,
  verifyMagicBytesForExt as securityVerifyMagicBytes
} from './security.js';
import { requireAdminPermission } from './rbacMiddleware.js';

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const OTP_TTL_MS = 10 * 60 * 1000;

const router = express.Router();

const COOKIE_NAME = 'tgi_session';

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, data: null, errors });
}

function isStrictOtpGateway() {
  return process.env.OTP_GATEWAY_STRICT === 'true';
}

function dispatchOtpWebhook(payload) {
  const hookUrl = (process.env.OTP_WEBHOOK_URL || '').trim();
  if (!hookUrl || !/^https?:\/\//i.test(hookUrl)) return;
  fetch(hookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

function maskTarget(channel, raw) {
  const val = String(raw || '').trim();
  if (!val) return '***';
  if (channel === 'EMAIL') {
    const [local, domain] = val.split('@');
    if (!domain) return '***';
    return `${local.slice(0, 2)}***@${domain}`;
  }
  return `***${val.slice(-4)}`;
}

function pruneExpiredOtpChallenges() {
  const nowMs = Date.now();
  db.otp_challenges = (db.otp_challenges || []).filter(
    (c) => new Date(c.expires_at).getTime() > nowMs
  );
}

function setSessionCookie(res, req, token) {
  const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=43200'
  ];
  if (isSecure) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, req) {
  const isSecure = Boolean(req && (req.secure || req.get('x-forwarded-proto') === 'https'));
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isSecure) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function sanitizeUserPublic(u) {
  if (!u) return null;
  return {
    id: u.id,
    static_id: u.static_id,
    role: u.role,
    full_name: u.full_name,
    father_name: u.father_name,
    gender: u.gender,
    dob: u.dob,
    email: u.email,
    phone: u.phone,
    whatsapp: u.whatsapp || u.phone || '',
    address: u.address,
    city: u.city,
    province: u.province,
    country: u.country,
    dp_url: u.dp_url || '',
    short_bio: u.short_bio || '',
    status: u.status,
    two_factor_enabled: Boolean(u.two_factor_enabled),
    two_factor_channel: u.two_factor_channel || 'EMAIL',
    otp_verified_channels: u.otp_verified_channels || { email: false, phone: false, whatsapp: false },
    credit_balance: u.credit_balance,
    service_credits: Number(u.service_credits || 0),
    prepaid_fee_pkr: Number(u.prepaid_fee_pkr || 0),
    guardian_name: u.guardian_name || '',
    guardian_phone: u.guardian_phone || '',
    is_minor: Boolean(u.is_minor),
    hold_status: u.hold_status || 'NONE',
    hold_reason: u.hold_reason || '',
    teacher_account_status: u.teacher_account_status || 'ACTIVE',
    assigned_course_ids: Array.isArray(u.assigned_course_ids) ? u.assigned_course_ids : [],
    created_at: u.created_at
  };
}

function getAuthenticatedUser(req) {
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
  return user;
}

function requireAuth(req, res, next) {
  const user = getAuthenticatedUser(req);
  if (!user) return sendErr(res, 'Authentication required. Please sign in.', 401, ['UNAUTHORIZED']);
  req.user = user;
  next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return sendErr(res, 'Authentication required.', 401, ['UNAUTHORIZED']);
    if (!allowedRoles.includes(req.user.role)) {
      return sendErr(res, 'You do not have permission to access this resource.', 403, ['FORBIDDEN']);
    }
    next();
  };
}

function redirectRouteForRole(role) {
  if (role === 'ADMIN') return '../admin-dashboard/AdminDashboard.html';
  if (role === 'AGENT') return '../agent-dashboard/AgentDashboard.html';
  if (role === 'FACULTY') return '../certificate-verification/CertificateVerification.html';
  return '../student-dashboard/StudentDashboard.html';
}

const inFlightFinancialLocks = new Set();

function verifyMagicBytesForExt(ext, buffer) {
  if (!buffer || buffer.length < 4) return false;
  if (ext === '.pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (ext === '.jpg' || ext === '.jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === '.png') return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  if (ext === '.webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (ext === '.mp4') return buffer.subarray(0, 64).includes(Buffer.from('ftyp'));
  if (ext === '.webm') return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  if (ext === '.zip' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx') {
    return buffer[0] === 0x50 && buffer[1] === 0x4b;
  }
  return true;
}

function pushNotification({ userId, notifType = 'ANNOUNCEMENT', title, message, requiresAction = false, createdBy = 1 }) {
  return pushUnifiedNotification({
    userId,
    notifType: sanitizeText(notifType, 40) || 'ANNOUNCEMENT',
    title: sanitizeText(title, 180),
    message: sanitizeText(message, 800),
    requiresAction: Boolean(requiresAction),
    createdBy: createdBy || 1
  });
}

function activateEnrollmentOnFeeVerified({ userId, courseId = null, packageId = null, enrollmentId = null, studyMode = 'ONLINE', shiftSlot = 'DAY', txCode = '', actorId = 1 }) {
  const uid = Number(userId);
  let targetEnr = null;
  if (enrollmentId) {
    targetEnr = db.enrollments.find((e) => e.id === Number(enrollmentId) && e.student_id === uid) || null;
  }
  if (!targetEnr && courseId) {
    targetEnr = db.enrollments.find(
      (e) => e.student_id === uid && e.course_id === Number(courseId) && (e.status === 'PENDING_FEE' || e.status === 'ADVANCE_BOOKED')
    ) || null;
  }
  if (!targetEnr) {
    targetEnr = db.enrollments.find((e) => e.student_id === uid && e.status === 'PENDING_FEE') || null;
  }

  if (targetEnr) {
    targetEnr.status = 'ACTIVE';
    if (packageId) {
      const p = findPackageById(packageId);
      if (p && p.course_id === targetEnr.course_id) targetEnr.package_id = p.id;
    }
    if (studyMode === 'ONLINE' || studyMode === 'PHYSICAL') targetEnr.study_mode = studyMode;
    if (['DAY', 'NIGHT', 'EVENING'].includes(shiftSlot)) targetEnr.shift_slot = shiftSlot;
  } else if (courseId) {
    const course = findCourseById(courseId);
    const pkg = (packageId && findPackageById(packageId)) || db.course_packages.find((p) => p.course_id === course?.id && p.is_active);
    if (course && pkg) {
      targetEnr = atomicCreateEnrollment({
        studentId: uid,
        courseId: course.id,
        packageId: pkg.id,
        studyMode,
        shiftSlot,
        status: 'ACTIVE'
      });
    }
  }

  if (targetEnr) {
    const c = findCourseById(targetEnr.course_id);
    pushNotification({
      userId: uid,
      notifType: 'ANNOUNCEMENT',
      title: `Course Activated: ${c?.title || 'Institute Program'}`,
      message: `Your fee payment${txCode ? ` (${txCode})` : ''} is verified and your ${targetEnr.study_mode} (${targetEnr.shift_slot}) enrollment is now ACTIVE.`,
      requiresAction: false,
      createdBy: actorId || 1
    });
  }
  return targetEnr;
}

function computeAgentCommissionTerms(agentUser) {
  if (!agentUser || agentUser.role !== 'AGENT') return null;
  const creditRate = getCreditRatePkr();
  const sub = db.agent_target_subscriptions.find((s) => s.agent_id === agentUser.id && s.status === 'ACTIVE') || null;
  const agentProf = db.agent_profiles.find((p) => p.user_id === agentUser.id) || null;
  const subPkg = sub ? db.target_packages.find((tp) => tp.id === sub.package_id) : null;
  const globalFirstMonthPct = Number.parseFloat(
    db.system_settings.get('agent_first_month_fee_pct') || db.system_settings.get('default_commission_pct') || '10'
  );
  const resolvedPct = agentProf?.custom_commission_pct != null
    ? Number(agentProf.custom_commission_pct)
    : (subPkg ? Number(subPkg.commission_pct) : (Number.isFinite(globalFirstMonthPct) ? globalFirstMonthPct : 10));
  const perAdmCredits = safePositiveInt(db.system_settings.get('agent_per_admission_credits') || '50', 0, 50000);
  return {
    credit_rate_pkr: creditRate,
    commission_pct: Number.isFinite(resolvedPct) ? resolvedPct : 10,
    per_admission_credits: perAdmCredits,
    per_admission_pkr: perAdmCredits * creditRate,
    target_plan_name: subPkg?.name || 'Standard Agent Plan',
    is_custom: Boolean(agentProf?.custom_commission_pct != null),
    agent_static_id: agentUser.static_id || ''
  };
}

function buildPackageAgentCommission(feePkr, terms) {
  if (!terms) return null;
  const fee = Math.max(0, Number(feePkr || 0));
  const rate = Math.max(1, Number(terms.credit_rate_pkr || 10));
  const pct = Math.max(0, Number(terms.commission_pct || 0));
  const rawCommPkr = fee * (pct / 100);
  const feeCommissionCredits = Math.round(rawCommPkr / rate);
  const feeCommissionPkr = Math.round(rawCommPkr);
  const admissionBonusCredits = Math.max(0, Number(terms.per_admission_credits || 0));
  const admissionBonusPkr = admissionBonusCredits * rate;
  return {
    commission_pct: pct,
    fee_commission_credits: feeCommissionCredits,
    fee_commission_pkr: feeCommissionPkr,
    admission_bonus_credits: admissionBonusCredits,
    admission_bonus_pkr: admissionBonusPkr,
    total_est_credits: admissionBonusCredits + feeCommissionCredits,
    total_est_pkr: admissionBonusPkr + feeCommissionPkr
  };
}

function awardReferralCommissionsOnApproval(studentUser, { feePkrOverride = null, actorId = 1 } = {}) {
  if (!studentUser || studentUser.role !== 'STUDENT' || studentUser.status !== 'ACTIVE') return null;
  if (!studentUser.referred_by_user_id) return null;
  const referrer = findUserById(studentUser.referred_by_user_id);
  if (!referrer || referrer.status !== 'ACTIVE') return null;
  if (referrer.role !== 'AGENT' && referrer.role !== 'STUDENT') return null;

  const hasOpenSelfReferralRisk = (db.risk_flags || []).some(
    (rf) => rf.status === 'OPEN' && rf.risk_type === 'SELF_REFERRAL_ATTEMPT' && (rf.user_id === studentUser.id || rf.evidence.includes(`stu:${studentUser.id}`))
  );
  if (hasOpenSelfReferralRisk || referrer.hold_status === 'RISK_HOLD') {
    const heldAmount = safePositiveInt(db.system_settings.get('agent_per_admission_credits') || '50', 0, 50000);
    if (heldAmount > 0 && !studentUser.admission_bonus_awarded) {
      db.commission_vesting_entries.unshift({
        id: db.counters.commissionVesting++,
        agent_id: referrer.id,
        student_id: studentUser.id,
        amount_credits: heldAmount,
        amount_pkr: heldAmount * getCreditRatePkr(),
        status: 'ON_HOLD',
        release_date: new Date().toISOString().slice(0, 10),
        reason: 'Placed on automatic anti-fraud hold pending Admin review.',
        created_at: new Date().toISOString()
      });
      studentUser.admission_bonus_awarded = true;
    }
    return { admission_bonus_credits: 0, fee_commission_credits: 0, referrer_id: referrer.id, held: true };
  }

  const creditRate = getCreditRatePkr();
  const stuEnr = db.enrollments.find((e) => e.student_id === studentUser.id && e.status !== 'DROPPED');
  const stuPkg = stuEnr ? findPackageById(stuEnr.package_id) : null;
  const awarded = { admission_bonus_credits: 0, fee_commission_credits: 0, referrer_id: referrer.id };

  // 1) Per-admission fixed credit bonus
  if (!studentUser.admission_bonus_awarded) {
    if (referrer.role === 'AGENT') {
      const sub = db.agent_target_subscriptions.find((s) => s.agent_id === referrer.id && s.status === 'ACTIVE');
      const agentProf = db.agent_profiles.find((p) => p.user_id === referrer.id);
      const subPkg = sub ? db.target_packages.find((tp) => tp.id === sub.package_id) : null;
      const defaultMinTarget = safePositiveInt(db.system_settings.get('default_monthly_target') || '4', 4, 500);
      if (sub) {
        sub.valid_admissions_count += 1;
        const targetMin = agentProf?.custom_monthly_target != null
          ? Number(agentProf.custom_monthly_target)
          : (subPkg ? Number(subPkg.min_admissions) : defaultMinTarget);
        if (sub.valid_admissions_count >= targetMin) {
          sub.status = 'TARGET_MET';
          pushNotification({
            userId: referrer.id,
            notifType: 'PERFORMANCE',
            title: `Monthly Target Met! (${sub.valid_admissions_count}/${targetMin} Admissions)`,
            message: `Congratulations! You met your ${subPkg?.name || 'Monthly Target'} threshold (${targetMin} verified admissions). Admin can now process your monthly base salary payout.`,
            requiresAction: false,
            createdBy: actorId
          });
        }
      }
      const perAdmCredits = safePositiveInt(db.system_settings.get('agent_per_admission_credits') || '50', 0, 50000);
      if (perAdmCredits > 0) {
        atomicAdjustUserCredits({
          userId: referrer.id,
          delta: perAdmCredits,
          txType: 'ADMISSION_BONUS',
          amountPkr: perAdmCredits * creditRate,
          courseId: stuEnr?.course_id ?? null,
          packageId: stuEnr?.package_id ?? null,
          txReference: `ADM-BONUS-${studentUser.static_id}`,
          status: 'VERIFIED',
          reviewedBy: actorId
        });
        awarded.admission_bonus_credits = perAdmCredits;
        pushNotification({
          userId: referrer.id,
          notifType: 'PERFORMANCE',
          title: `Per-Admission Bonus Credited (+${perAdmCredits} Cr)`,
          message: `${studentUser.full_name} (${studentUser.static_id}) was approved! You earned +${perAdmCredits} per-admission credits.`,
          requiresAction: false,
          createdBy: actorId
        });
      }
    } else if (referrer.role === 'STUDENT') {
      const perRefCredits = safePositiveInt(db.system_settings.get('student_per_referral_credits') || '25', 0, 50000);
      if (perRefCredits > 0) {
        atomicAdjustUserCredits({
          userId: referrer.id,
          delta: perRefCredits,
          txType: 'ADMISSION_BONUS',
          amountPkr: perRefCredits * creditRate,
          courseId: stuEnr?.course_id ?? null,
          packageId: stuEnr?.package_id ?? null,
          txReference: `STU-REF-${studentUser.static_id}`,
          status: 'VERIFIED',
          reviewedBy: actorId
        });
        awarded.admission_bonus_credits = perRefCredits;
        pushNotification({
          userId: referrer.id,
          notifType: 'PERFORMANCE',
          title: `Student Referral Bonus Credited (+${perRefCredits} Cr)`,
          message: `Your referred student ${studentUser.full_name} (${studentUser.static_id}) was approved. +${perRefCredits} credits added to your wallet!`,
          requiresAction: false,
          createdBy: actorId
        });
      }
    }
    studentUser.admission_bonus_awarded = true;
  }

  // 2) First-month fee % converted into credits at live credit_rate_pkr
  if (!studentUser.fee_commission_awarded) {
    const feeBasisPkr = feePkrOverride != null && Number(feePkrOverride) > 0
      ? Number(feePkrOverride)
      : (stuPkg?.fee_pkr ? Number(stuPkg.fee_pkr) : 12000);
    let pct = 0;
    if (referrer.role === 'AGENT') {
      const agtTerms = computeAgentCommissionTerms(referrer);
      pct = agtTerms ? agtTerms.commission_pct : 10;
    } else if (referrer.role === 'STUDENT') {
      const stuPct = Number.parseFloat(db.system_settings.get('student_first_month_fee_pct') || '5');
      pct = Number.isFinite(stuPct) ? stuPct : 5;
    }

    const commissionCredits = Math.round((feeBasisPkr * (pct / 100)) / creditRate);
    if (commissionCredits > 0) {
      atomicAdjustUserCredits({
        userId: referrer.id,
        delta: commissionCredits,
        txType: 'REFERRAL_COMMISSION',
        amountPkr: commissionCredits * creditRate,
        courseId: stuEnr?.course_id ?? null,
        packageId: stuEnr?.package_id ?? null,
        txReference: `COMM-${studentUser.static_id}`,
        status: 'VERIFIED',
        reviewedBy: actorId
      });
      awarded.fee_commission_credits = commissionCredits;
      pushNotification({
        userId: referrer.id,
        notifType: 'PERFORMANCE',
        title: `First-Month Fee Commission (+${commissionCredits} Cr)`,
        message: `${pct}% of ${studentUser.full_name}'s first-month fee (Rs. ${feeBasisPkr.toLocaleString()}) converted to +${commissionCredits} Cr at Rs. ${creditRate}/Cr.`,
        requiresAction: false,
        createdBy: actorId
      });
    }
    studentUser.fee_commission_awarded = true;
  }
  return awarded;
}

router.use(verifySameOriginMutation);

// ─── AUTH & FIRST-RUN ACCOUNT CLAIM ─────────────────────────────────────────

router.get('/auth/bootstrap-status', (req, res) => {
  const envAdminPass = (process.env.ADMIN_PASSCODE || '').trim();
  const adminUser = db.users.find((u) => u.role === 'ADMIN');
  const adminClaimed = Boolean(envAdminPass || adminUser?.password_hash);
  const unclaimedPreviewAccounts = db.users
    .filter((u) => u.status === 'ACTIVE' && !u.password_hash && !(u.role === 'ADMIN' && envAdminPass))
    .map((u) => ({
      static_id: u.static_id,
      email: u.email,
      role: u.role,
      full_name: u.full_name
    }));

  return sendOk(res, 'Bootstrap status loaded', {
    env_admin_configured: Boolean(envAdminPass),
    admin_claimed: adminClaimed,
    admin_account: adminUser && !adminClaimed ? {
      static_id: adminUser.static_id,
      email: adminUser.email,
      full_name: adminUser.full_name
    } : null,
    claimable_accounts: unclaimedPreviewAccounts,
    security: getHostSecurityProfile(req)
  });
});

router.post('/auth/claim-account', rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'claim' }), (req, res) => {
  let identifier = sanitizeText(req.body?.identifier, 160);
  if (identifier.toUpperCase() === 'ADMIN') {
    const adminUser = db.users.find((u) => u.role === 'ADMIN');
    if (adminUser) identifier = adminUser.static_id || adminUser.email;
  }
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!identifier || password.length < 6 || password.length > 128) {
    return sendErr(res, 'Provide a valid Static ID or email and a password of 6–128 characters.', 400);
  }
  const target = findUserByEmailOrStaticId(identifier);
  if (!target || target.status !== 'ACTIVE') {
    return sendErr(res, 'Account is not eligible for first-run setup.', 404);
  }
  if (target.role === 'ADMIN' && (process.env.ADMIN_PASSCODE || '').trim()) {
    return sendErr(res, 'Admin password is already managed by server configuration.', 403);
  }
  if (target.password_hash) {
    return sendErr(res, 'This account has already been claimed. Please sign in normally.', 409);
  }
  const result = claimAccountPassword(identifier, password);
  if (!result.ok) return sendErr(res, result.error, 400);

  const token = signSessionToken({ uid: target.id, role: target.role, sid: target.static_id });
  setSessionCookie(res, req, token);
  appendAuditLog({
    actorId: target.id,
    action: 'FIRST_RUN_ACCOUNT_CLAIM',
    targetTable: 'users',
    targetId: target.id,
    details: { role: target.role, static_id: target.static_id },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Account password claimed and signed in.', {
    user: sanitizeUserPublic(target),
    redirect_to: redirectRouteForRole(target.role)
  });
});

router.post('/auth/login', rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'login' }), (req, res) => {
  const identifier = sanitizeText(req.body?.identifier, 160);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!identifier || !password) {
    return sendErr(res, 'Please enter your Static ID / Email and password.', 400);
  }

  const user = findUserByEmailOrStaticId(identifier);
  if (!user) {
    return sendErr(res, 'Invalid Static ID, email, or password.', 401);
  }
  if (user.status === 'PENDING_REVIEW') {
    return sendErr(res, 'Your application is still pending Admin verification. Your Static ID will be issued upon approval.', 403);
  }
  if (user.status === 'SUSPENDED' || user.status === 'REJECTED') {
    return sendErr(res, 'This account is suspended or inactive. Contact institute administration.', 403);
  }

  const envAdminPass = (process.env.ADMIN_PASSCODE || '').trim();
  let passwordValid = false;
  if (user.role === 'ADMIN' && envAdminPass) {
    const a = Buffer.from(password, 'utf8');
    const b = Buffer.from(envAdminPass, 'utf8');
    passwordValid = a.length === b.length && crypto.timingSafeEqual(a, b);
  } else if (user.password_hash) {
    passwordValid = verifyPassword(password, user.password_hash);
  } else {
    return sendErr(res, 'Account not yet activated with a password. Use the First-Run Password Claim panel below.', 403, ['UNCLAIMED_ACCOUNT']);
  }

  if (!passwordValid) {
    return sendErr(res, 'Invalid Static ID, email, or password.', 401);
  }

  const secProfile = getHostSecurityProfile(req);
  const loginOtpByPolicy = isOtpRequiredForFlow(req, 'login');
  if (loginOtpByPolicy || (user.two_factor_enabled && secProfile.two_factor_enforced)) {
    pruneExpiredOtpChallenges();
    const channel = ['EMAIL', 'PHONE', 'WHATSAPP'].includes(user.two_factor_channel) ? user.two_factor_channel : 'EMAIL';
    const rawTarget = channel === 'WHATSAPP' ? (user.whatsapp || user.phone) : channel === 'PHONE' ? user.phone : user.email;
    const otpLen = Math.max(4, Math.min(8, Number(db.otp_settings?.otp_length || 6)));
    const ttlMs = Math.max(60, Number(db.otp_settings?.expiry_seconds || 600)) * 1000;
    const code = String(crypto.randomInt(10 ** (otpLen - 1), 10 ** otpLen));
    const challenge = {
      id: crypto.randomUUID(),
      type: 'LOGIN_2FA',
      user_id: user.id,
      channel,
      code_hash: sha256(code),
      failed_attempts: 0,
      max_attempts: Number(db.otp_settings?.max_verify_attempts || 5),
      expires_at: new Date(Date.now() + ttlMs).toISOString()
    };
    db.otp_challenges.push(challenge);
    if (channel === 'EMAIL' && db.email_settings?.is_configured) {
      sendTransactionalEmail({
        to: rawTarget,
        subject: 'The Grapes Institute — Sign-In Verification Code',
        text: `Your ${otpLen}-digit sign-in OTP is ${code}. Expires in ${Math.round(ttlMs / 60000)} minutes.`,
        templateType: 'OTP',
        flow: 'login'
      }).catch(() => {});
    }
    dispatchOtpWebhook({ kind: 'LOGIN_2FA', channel, recipient: rawTarget, code, static_id: user.static_id });
    const strict = isStrictOtpGateway();
    return sendOk(res, `Two-step verification code sent to your ${channel.toLowerCase()} (${maskTarget(channel, rawTarget)}).`, {
      requires_2fa: true,
      challenge_id: challenge.id,
      channel,
      otp_length: otpLen,
      masked_target: maskTarget(channel, rawTarget),
      ...(strict ? {} : { sandbox_code: code })
    });
  }

  const token = signSessionToken({ uid: user.id, role: user.role, sid: user.static_id });
  setSessionCookie(res, req, token);
  appendAuditLog({
    actorId: user.id,
    action: 'LOGIN_SUCCESS',
    targetTable: 'users',
    targetId: user.id,
    details: { role: user.role, security_mode: secProfile.security_mode },
    ipAddress: req.ip
  });

  return sendOk(res, 'Signed in successfully.', {
    user: sanitizeUserPublic(user),
    redirect_to: redirectRouteForRole(user.role),
    security: secProfile
  });
});

router.post('/auth/verify-2fa', rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'v2fa' }), (req, res) => {
  pruneExpiredOtpChallenges();
  const challengeId = sanitizeText(req.body?.challenge_id, 80);
  const code = sanitizeText(req.body?.code, 12);
  if (!challengeId || !/^[0-9]{4,8}$/.test(code)) {
    return sendErr(res, 'Enter the two-step verification code sent to your account.', 400);
  }
  const idx = db.otp_challenges.findIndex((c) => c.id === challengeId && c.type === 'LOGIN_2FA');
  if (idx === -1) return sendErr(res, 'Verification session expired or invalid. Please sign in again.', 400);
  const ch = db.otp_challenges[idx];
  if (ch.code_hash !== sha256(code)) {
    ch.failed_attempts += 1;
    if (ch.failed_attempts >= (ch.max_attempts || 5)) db.otp_challenges.splice(idx, 1);
    return sendErr(res, 'Incorrect 2FA verification code.', 401);
  }
  db.otp_challenges.splice(idx, 1);
  const user = findUserById(ch.user_id);
  if (!user || user.status !== 'ACTIVE') return sendErr(res, 'Account is not active.', 403);

  const token = signSessionToken({ uid: user.id, role: user.role, sid: user.static_id });
  setSessionCookie(res, req, token);
  appendAuditLog({
    actorId: user.id,
    action: 'LOGIN_2FA_SUCCESS',
    targetTable: 'users',
    targetId: user.id,
    details: { channel: ch.channel },
    ipAddress: req.ip
  });
  return sendOk(res, 'Two-step verification completed.', {
    user: sanitizeUserPublic(user),
    redirect_to: redirectRouteForRole(user.role)
  });
});

router.post('/auth/signup-otp/send', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'sotp_send' }), async (req, res) => {
  try {
    pruneExpiredOtpChallenges();
    const channel = ['EMAIL', 'PHONE', 'WHATSAPP'].includes(String(req.body?.channel || '').toUpperCase())
      ? String(req.body.channel).toUpperCase()
      : 'EMAIL';
    const email = sanitizeText(req.body?.email, 160).toLowerCase();
    const phone = sanitizeText(req.body?.phone, 32).replace(/\s+/g, '');
    const whatsapp = sanitizeText(req.body?.whatsapp, 32).replace(/\s+/g, '');
    const roleHint = String(req.body?.role || 'STUDENT').toUpperCase() === 'AGENT' ? 'agent_registration' : 'student_registration';
    const lang = req.body?.lang === 'ur' ? 'ur' : 'en';

    const target = channel === 'EMAIL' ? email : channel === 'PHONE' ? phone : whatsapp;
    const targetValid = channel === 'EMAIL' ? isValidEmail(target) : isValidPhone(target);
    if (!targetValid) {
      const label = channel === 'EMAIL' ? 'Email Address' : channel === 'PHONE' ? 'Phone Number' : 'WhatsApp Number';
      return sendErr(res, `Enter a valid ${label} before requesting your verification OTP.`, 400);
    }

    db.otp_challenges = db.otp_challenges.filter(
      (c) => !((c.type === 'SIGNUP_OTP' || c.flow === roleHint) && c.channel === channel && c.target === target)
    );

    const issued = await issueOtpChallengeWithPolicy({
      req,
      channel,
      target,
      flow: roleHint,
      lang
    });
    const channelLabel = channel === 'EMAIL' ? 'Email' : channel === 'PHONE' ? 'Phone (SMS)' : 'WhatsApp';
    const ttlSeconds = Math.max(60, Number(db.otp_settings?.expiry_seconds || 600));
    const strict = isStrictOtpGateway();
    const sandbox = !strict && issued.sandbox_code ? issued.sandbox_code : undefined;
    return sendOk(
      res,
      `Verification OTP issued for ${channelLabel} (${issued.target_masked}).`,
      {
        challenge_id: issued.challenge_id,
        channel,
        otp_length: issued.otp_length,
        target_masked: issued.target_masked,
        delivery_status: issued.delivery_status,
        delivery_error: issued.delivery_error || '',
        expires_in_seconds: ttlSeconds,
        ...(sandbox ? { sandbox_code: sandbox, sandbox_codes: { [channel.toLowerCase()]: sandbox } } : {})
      }
    );
  } catch (err) {
    return sendErr(res, err.message || 'Unable to dispatch verification OTP right now.', 429, ['OTP_RATE_LIMITED']);
  }
});

router.post('/auth/signup-otp/verify', rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'sotp_ver' }), (req, res) => {
  pruneExpiredOtpChallenges();
  const channel = ['EMAIL', 'PHONE', 'WHATSAPP'].includes(String(req.body?.channel || '').toUpperCase())
    ? String(req.body.channel).toUpperCase()
    : 'EMAIL';
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const phone = sanitizeText(req.body?.phone, 32).replace(/\s+/g, '');
  const whatsapp = sanitizeText(req.body?.whatsapp, 32).replace(/\s+/g, '');
  const code = sanitizeText(
    req.body?.code || (channel === 'EMAIL' ? req.body?.email_code : channel === 'PHONE' ? req.body?.phone_code : req.body?.whatsapp_code),
    12
  );
  const target = channel === 'EMAIL' ? email : channel === 'PHONE' ? phone : whatsapp;

  if (!code) {
    return sendErr(res, `Enter the OTP sent to your selected ${channel} channel.`, 400);
  }
  const idx = db.otp_challenges.findIndex(
    (c) => (c.type === 'SIGNUP_OTP' || String(c.flow || '').includes('registration')) && c.channel === channel && c.target === target
  );
  if (idx === -1) {
    return sendErr(res, 'OTP challenge expired or selected contact changed. Please request a fresh OTP.', 400);
  }
  const ch = db.otp_challenges[idx];
  const maxAttempts = Number(ch.max_attempts || db.otp_settings?.max_verify_attempts || 5);
  if (ch.code_hash !== sha256(code)) {
    ch.failed_attempts = Number(ch.failed_attempts || ch.attempts || 0) + 1;
    ch.attempts = ch.failed_attempts;
    if (ch.failed_attempts >= maxAttempts) db.otp_challenges.splice(idx, 1);
    return sendErr(res, `Invalid ${channel} OTP code. Please check and retry.`, 400);
  }

  db.otp_challenges.splice(idx, 1);
  const proofToken = signSessionToken({ typ: 'SIGNUP_OTP_PROOF', channel, target, email, phone, whatsapp });
  const channelLabel = channel === 'EMAIL' ? 'Email' : channel === 'PHONE' ? 'Phone (SMS)' : 'WhatsApp';
  return sendOk(res, `${channelLabel} verified! You may now submit your application.`, {
    otp_proof_token: proofToken,
    verified_channel: channel,
    verified_channels: {
      email: channel === 'EMAIL',
      phone: channel === 'PHONE',
      whatsapp: channel === 'WHATSAPP'
    }
  });
});

router.patch('/auth/two-factor', requireAuth, (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const channel = ['EMAIL', 'PHONE', 'WHATSAPP'].includes(req.body?.channel)
    ? req.body.channel
    : (req.user.two_factor_channel || 'EMAIL');
  req.user.two_factor_enabled = enabled;
  req.user.two_factor_channel = channel;
  req.user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: enabled ? 'USER_2FA_ENABLED' : 'USER_2FA_DISABLED',
    targetTable: 'users',
    targetId: req.user.id,
    details: { channel },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Two-step verification ${enabled ? 'enabled' : 'disabled'} (${channel}).`, {
    user: sanitizeUserPublic(req.user)
  });
});

router.post('/auth/logout', (req, res) => {
  clearSessionCookie(res, req);
  return sendOk(res, 'Signed out successfully.');
});

router.get('/auth/me', requireAuth, (req, res) => {
  return sendOk(res, 'Session active.', {
    user: sanitizeUserPublic(req.user),
    credit_rate_pkr: getCreditRatePkr()
  });
});

router.post('/auth/forgot-password', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'forgot' }), (req, res) => {
  const identifier = sanitizeText(req.body?.identifier, 160);
  const user = findUserByEmailOrStaticId(identifier);
  if (user && user.status === 'ACTIVE') {
    const otpLen = Math.max(4, Math.min(8, Number(db.otp_settings?.otp_length || 6)));
    const rawCode = String(crypto.randomInt(10 ** (otpLen - 1), 10 ** otpLen));
    const ttlMs = Math.max(60, Number(db.otp_settings?.expiry_seconds || 900)) * 1000;
    db.password_resets.push({
      id: db.counters.reset++,
      user_id: user.id,
      token_hash: sha256(rawCode),
      failed_attempts: 0,
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
      used_at: null
    });
    if (user.email && db.email_settings?.is_configured && isOtpRequiredForFlow(req, 'password_reset')) {
      sendTransactionalEmail({
        to: user.email,
        subject: 'The Grapes Institute — Password Recovery Code',
        text: `Your password reset verification code is ${rawCode}. It expires in ${Math.round(ttlMs / 60000)} minutes.`,
        templateType: 'PASSWORD_RESET',
        flow: 'password_reset'
      }).catch(() => {});
    }
    appendAuditLog({
      actorId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      targetTable: 'password_resets',
      targetId: user.id,
      details: { via: 'portal' },
      ipAddress: req.ip
    });
    persistCmsState();
  }
  // Never disclose account existence or leak OTPs in unauthenticated responses
  return sendOk(res, 'If an active matching account exists, a recovery code has been sent via configured Email SMTP or queued for Admin verification.');
});

router.post('/auth/reset-password', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'reset' }), (req, res) => {
  const identifier = sanitizeText(req.body?.identifier, 160);
  const code = sanitizeText(req.body?.code, 32);
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';
  if (!identifier || !code || newPassword.length < 6 || newPassword.length > 128) {
    return sendErr(res, 'Provide a valid account ID, 6-digit code, and password (6–128 characters).', 400);
  }
  const user = findUserByEmailOrStaticId(identifier);
  if (!user || user.status !== 'ACTIVE') return sendErr(res, 'Invalid or expired reset code.', 400);

  const activeResets = db.password_resets.filter(
    (r) => r.user_id === user.id && !r.used_at && new Date(r.expires_at).getTime() > Date.now()
  );
  if (!activeResets.length) {
    return sendErr(res, 'Invalid or expired reset code.', 400);
  }

  const hash = sha256(code);
  const rec = activeResets.find((r) => r.token_hash === hash);
  if (!rec) {
    for (const r of activeResets) {
      r.failed_attempts = (r.failed_attempts || 0) + 1;
      if (r.failed_attempts >= 5) {
        r.used_at = new Date().toISOString();
      }
    }
    return sendErr(res, 'Invalid or expired reset code.', 400);
  }

  rec.used_at = new Date().toISOString();
  user.password_hash = hashPassword(newPassword);
  user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: user.id,
    action: 'PASSWORD_RESET_COMPLETED',
    targetTable: 'users',
    targetId: user.id,
    details: { via: 'recovery_code' },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Password updated successfully. You may now sign in.');
});

// ─── PUBLIC CATALOGUE, REFERRAL VALIDATION & ADMISSIONS ──────────────────────

router.get('/courses', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Vary', 'Cookie, Authorization');

  const authUser = getAuthenticatedUser(req);
  const agentTerms = authUser && authUser.role === 'AGENT' ? computeAgentCommissionTerms(authUser) : null;

  const courses = db.courses
    .filter((c) => c.is_active)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((course) => ({
      ...course,
      benefits: Array.isArray(course.benefits) ? course.benefits : [],
      benefits_ur: Array.isArray(course.benefits_ur) ? course.benefits_ur : [],
      target_audience: course.target_audience || '',
      target_audience_ur: course.target_audience_ur || '',
      title_ur: course.title_ur || '',
      description_ur: course.description_ur || '',
      seo_title: course.seo_title || '',
      seo_description: course.seo_description || '',
      seo_keywords: course.seo_keywords || '',
      feature_video_url: course.feature_video_url || '',
      policy_video_url: course.policy_video_url || '',
      packages: db.course_packages
        .filter((p) => p.course_id === course.id && p.is_active)
        .map((p) => {
          const pkgObj = {
            ...p,
            features: Array.isArray(p.features) ? p.features : [],
            features_ur: Array.isArray(p.features_ur) ? p.features_ur : [],
            tier_name_ur: p.tier_name_ur || ''
          };
          if (agentTerms) {
            pkgObj.agent_commission = buildPackageAgentCommission(p.fee_pkr, agentTerms);
          }
          return pkgObj;
        }),
      reviews: db.course_reviews
        .filter((r) => r.course_id === course.id && r.is_published)
        .map((r) => {
          const stu = findUserById(r.student_id);
          return {
            id: r.id,
            rating: r.rating,
            review_text: r.review_text,
            student_name: stu ? stu.full_name : 'Verified Student',
            created_at: r.created_at
          };
        })
    }));

  const upcoming_batches = db.upcoming_batches
    .filter((b) => b.is_active)
    .map((b) => ({
      ...b,
      course_title: findCourseById(b.course_id)?.title || 'Program'
    }));

  const payload = {
    viewer_role: authUser ? authUser.role : 'PUBLIC',
    courses,
    upcoming_batches,
    faculty: db.faculty_directory.filter((f) => f.is_active),
    announcements: db.announcements_policies.filter((a) => a.is_active && a.audience === 'ALL')
  };
  if (agentTerms) {
    payload.agent_commission_summary = agentTerms;
  }

  return sendOk(res, 'Course catalogue loaded.', payload);
});

router.post('/referrals/validate', rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'refval' }), (req, res) => {
  const rawCode = sanitizeText(req.body?.code, 40).toUpperCase();
  const roleHint = sanitizeText(req.body?.role, 20).toUpperCase() || 'STUDENT';
  if (!rawCode) return sendErr(res, 'Enter a referral or free-signup code.', 400);

  const promo = db.referral_codes.find((c) => c.code.toUpperCase() === rawCode && c.is_active);
  if (promo) {
    if (promo.used_count >= promo.max_uses) {
      return sendErr(res, 'This promo code has reached its maximum usage limit.', 400);
    }
    if (promo.expires_at && new Date(promo.expires_at).getTime() < Date.now()) {
      return sendErr(res, 'This promo code has expired.', 400);
    }
    if (promo.eligible_role !== 'BOTH' && promo.eligible_role !== roleHint) {
      return sendErr(res, `Code ${promo.code} is only valid for ${promo.eligible_role} applications.`, 400);
    }
    return sendOk(res, `Code ${promo.code} verified — Free Signup applied (${promo.bonus_credits} bonus credits upon approval).`, {
      kind: 'PROMO_CODE',
      code: promo.code,
      waives_signup_fee: Boolean(promo.waives_signup_fee),
      bonus_credits: promo.bonus_credits
    });
  }

  const agentOrStudent = db.users.find(
    (u) => u.static_id && u.static_id.toUpperCase() === rawCode && (u.role === 'AGENT' || u.role === 'STUDENT') && u.status === 'ACTIVE'
  );
  if (agentOrStudent) {
    return sendOk(res, `Verified ${agentOrStudent.role === 'AGENT' ? 'Agent' : 'Student'} Referral ID ${agentOrStudent.static_id} (${agentOrStudent.full_name}) linked.`, {
      kind: agentOrStudent.role === 'AGENT' ? 'AGENT_REFERRAL' : 'STUDENT_REFERRAL',
      code: agentOrStudent.static_id,
      agent_name: agentOrStudent.full_name
    });
  }

  return sendErr(res, 'Code not found or inactive. Please check with institute administration.', 404);
});

// ─── WORLDWIDE COUNTRY / STATE / CITY LOOKUP (ALL COUNTRIES) ────────────────
function resolveCountryRecord(raw) {
  const q = String(raw || '').trim();
  if (!q) return null;
  const all = Country.getAllCountries();
  const qLower = q.toLowerCase();
  return (
    all.find((c) => c.isoCode.toLowerCase() === qLower) ||
    all.find((c) => c.name.toLowerCase() === qLower) ||
    null
  );
}

router.get('/geo/countries', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const countries = Country.getAllCountries().map((c) => ({
    isoCode: c.isoCode,
    name: c.name,
    phonecode: c.phonecode,
    flag: c.flag
  }));
  return sendOk(res, 'Worldwide countries loaded.', { countries });
});

router.get('/geo/states', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const country = resolveCountryRecord(req.query?.country);
  if (!country) {
    return sendOk(res, 'No country selected.', { country: null, states: [] });
  }
  const states = State.getStatesOfCountry(country.isoCode).map((s) => ({
    isoCode: s.isoCode,
    name: s.name,
    countryCode: s.countryCode
  }));
  return sendOk(res, 'States loaded.', {
    country: { isoCode: country.isoCode, name: country.name },
    states
  });
});

router.get('/geo/cities', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const country = resolveCountryRecord(req.query?.country);
  if (!country) {
    return sendOk(res, 'No country selected.', { cities: [] });
  }
  const stateParam = String(req.query?.state || '').trim();
  let list = [];
  if (stateParam) {
    const states = State.getStatesOfCountry(country.isoCode);
    const sLower = stateParam.toLowerCase();
    const matchedState = states.find(
      (s) => s.isoCode.toLowerCase() === sLower || s.name.toLowerCase() === sLower
    );
    if (matchedState) {
      list = City.getCitiesOfState(country.isoCode, matchedState.isoCode);
    }
  }
  if (!list.length && !stateParam) {
    list = City.getCitiesOfCountry(country.isoCode);
  }
  const seen = new Set();
  const cities = [];
  for (const city of list) {
    const nm = String(city.name || '').trim();
    if (!nm) continue;
    const key = nm.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cities.push({
      name: nm,
      stateCode: city.stateCode || '',
      countryCode: city.countryCode || country.isoCode
    });
  }
  return sendOk(res, 'Cities loaded.', { cities });
});

router.post('/admissions/register', rateLimit({ windowMs: 60_000, max: 12, keyPrefix: 'register' }), (req, res) => {
  const check = validateRegistrationRequest(req, req.body || {});
  if (!check.ok) {
    return res.status(check.status).json({
      success: false,
      message: check.message,
      data: { field_errors: check.fieldErrors },
      errors: check.code ? [check.code] : ['VALIDATION_ERROR'],
      field_errors: check.fieldErrors
    });
  }

  const d = check.cleanData;
  const {
    role, fullName, fatherName, gender, dob, email, phone, whatsapp,
    address, city, province, country, password, docType, docNumber, docHash,
    photoName, frontName, backName, refCheck, otpVerified, verifiedChannel,
    enableTwoFactor, useSignupCredits, guardianName, guardianPhone, isMinor, otpSkippedLocal
  } = d;

  const referredByUserId = refCheck.referredByUserId || null;
  const referredByCodeId = refCheck.referredByCodeId || null;
  const matchedPromo = refCheck.matchedPromo || null;
  const matchedPartner = refCheck.matchedPartner || null;
  if (matchedPartner) {
    matchedPartner.admissions_count = Number(matchedPartner.admissions_count || 0) + 1;
  }

  const duplicateFlag = docHash && db.identity_documents.some((doc) => doc.doc_number_hash === docHash) ? 1 : 0;
  const now = new Date().toISOString();
  const newUser = {
    id: db.counters.user++,
    static_id: null, // Issued strictly upon Admin approval
    role,
    full_name: fullName,
    father_name: fatherName || null,
    gender,
    dob,
    email,
    phone,
    whatsapp,
    address,
    city,
    province,
    country,
    password_hash: hashPassword(password),
    status: 'PENDING_REVIEW',
    two_factor_enabled: enableTwoFactor,
    two_factor_channel: verifiedChannel || 'EMAIL',
    otp_verified_channels: {
      email: otpVerified && (verifiedChannel === 'EMAIL' || !verifiedChannel),
      phone: otpVerified && (verifiedChannel === 'PHONE' || !verifiedChannel),
      whatsapp: otpVerified && (verifiedChannel === 'WHATSAPP' || !verifiedChannel),
      selected_channel: verifiedChannel || null,
      skipped_on_local_host: otpSkippedLocal
    },
    credit_balance: 0,
    service_credits: 0,
    prepaid_fee_pkr: 0,
    guardian_name: guardianName || fatherName || '',
    guardian_phone: guardianPhone || '',
    is_minor: isMinor,
    hold_status: 'NONE',
    hold_reason: '',
    is_gov_teacher: false,
    gov_permission_confirmed: false,
    referred_by_user_id: referredByUserId,
    referred_by_code_id: referredByCodeId,
    referred_by_partner_id: matchedPartner ? matchedPartner.id : null,
    promo_bonus_awarded: false,
    admission_bonus_awarded: false,
    fee_commission_awarded: false,
    created_at: now,
    updated_at: now
  };
  db.users.push(newUser);

  if (referredByUserId) {
    const referrerUser = findUserById(referredByUserId);
    const antiFraud = checkReferralAntiFraud({
      referrerUser,
      applicantPhone: phone,
      applicantEmail: email,
      applicantDocHash: docHash
    });
    if (antiFraud.flagged) {
      flagRiskAnomaly({
        userId: referrerUser.id,
        riskType: 'SELF_REFERRAL_ATTEMPT',
        severity: 'HIGH',
        reason: `Suspicious self-referral match (${antiFraud.reasons.join(', ')})`,
        evidence: `stu:${newUser.id}:${email}`
      });
    }
  }

  const idDoc = {
    id: db.counters.doc++,
    user_id: newUser.id,
    doc_type: docType,
    doc_number_hash: docHash,
    photo_name: photoName,
    front_name: frontName,
    back_name: backName,
    duplicate_flag: duplicateFlag,
    verified_by: null,
    verified_at: null,
    created_at: now
  };
  db.identity_documents.push(idDoc);

  let selectedCourse = null;
  let selectedPkg = null;
  let selectedEnr = null;
  if (role === 'STUDENT') {
    const courseId = safePositiveInt(req.body?.course_id, 1, 999);
    selectedCourse = findCourseById(courseId) || db.courses[0];
    const reqPkgId = safePositiveInt(req.body?.package_id, 0, 9999);
    selectedPkg =
      (reqPkgId && db.course_packages.find((p) => p.id === reqPkgId && p.course_id === selectedCourse.id && p.is_active)) ||
      db.course_packages.find((p) => p.course_id === selectedCourse.id && p.is_featured && p.is_active) ||
      db.course_packages.find((p) => p.course_id === selectedCourse.id && p.is_active) ||
      db.course_packages[0];
    const studyMode = req.body?.study_mode === 'PHYSICAL' ? 'PHYSICAL' : 'ONLINE';
    const shiftSlot = ['DAY', 'NIGHT', 'EVENING'].includes(req.body?.shift_slot) ? req.body.shift_slot : 'DAY';

    selectedEnr = atomicCreateEnrollment({
      studentId: newUser.id,
      courseId: selectedCourse.id,
      packageId: selectedPkg.id,
      studyMode,
      shiftSlot,
      status: 'PENDING_FEE'
    });
  } else {
    const prefTargetId = safePositiveInt(req.body?.target_package_id, 0, 9999);
    const validTargetPkg = prefTargetId && db.target_packages.some((tp) => tp.id === prefTargetId && tp.is_active) ? prefTargetId : null;
    db.agent_profiles.push({
      user_id: newUser.id,
      outreach_focus: sanitizeText(req.body?.outreach_focus, 160) || `${city} Admissions`,
      bio: sanitizeText(req.body?.bio, 400) || null,
      bank_provider: sanitizeText(req.body?.bank_provider, 80) || null,
      account_title: fullName,
      iban_or_wallet: sanitizeText(req.body?.iban_or_wallet, 80) || null,
      branch_city: city,
      bank_verified: 0,
      preferred_target_package_id: validTargetPkg,
      custom_commission_pct: null,
      custom_monthly_target: null,
      custom_base_salary_pkr: null,
      updated_at: now
    });
  }

  // Handle Signup Credits Allocation & Automatic Deduction for Selected Course / Service
  const creditRate = getCreditRatePkr();
  const serviceFeePkr = role === 'STUDENT'
    ? Number(selectedPkg?.fee_pkr || 12000)
    : safePositiveInt(db.system_settings.get('agent_signup_fee_pkr') || '0', 0, 500000);

  let bonusGranted = 0;
  let creditsDeducted = 0;
  const authedPayer = getAuthenticatedUser(req);
  const useSponsorWallet = Boolean(req.body?.use_sponsor_wallet && authedPayer && authedPayer.credit_balance > 0);

  if (matchedPromo && matchedPromo.bonus_credits > 0 && useSignupCredits) {
    matchedPromo.used_count += 1;
    bonusGranted = Number(matchedPromo.bonus_credits);
    newUser.promo_bonus_awarded = true;
    atomicAdjustUserCredits({
      userId: newUser.id,
      delta: bonusGranted,
      txType: 'ADMIN_ADJUSTMENT',
      amountPkr: bonusGranted * creditRate,
      txReference: `SIGNUP-BONUS-${matchedPromo.code}`,
      status: 'VERIFIED'
    });
  }

  if (useSignupCredits && serviceFeePkr > 0) {
    const maxNeededCredits = Math.floor(serviceFeePkr / creditRate);
    if (newUser.credit_balance > 0 && maxNeededCredits > 0) {
      const fromNewUser = Math.min(newUser.credit_balance, maxNeededCredits);
      if (fromNewUser > 0) {
        atomicAdjustUserCredits({
          userId: newUser.id,
          delta: -fromNewUser,
          txType: 'COURSE_FEE',
          amountPkr: fromNewUser * creditRate,
          courseId: selectedCourse?.id ?? null,
          packageId: selectedPkg?.id ?? null,
          enrollmentId: selectedEnr?.id ?? null,
          txReference: `SIGNUP-CREDIT-${selectedCourse?.slug?.toUpperCase() || role}`,
          status: 'VERIFIED'
        });
        creditsDeducted += fromNewUser;
      }
    }
    const stillNeeded = Math.max(0, maxNeededCredits - creditsDeducted);
    if (useSponsorWallet && stillNeeded > 0 && authedPayer.credit_balance > 0) {
      const fromSponsor = Math.min(authedPayer.credit_balance, stillNeeded);
      if (fromSponsor > 0) {
        atomicAdjustUserCredits({
          userId: authedPayer.id,
          delta: -fromSponsor,
          txType: 'COURSE_FEE',
          amountPkr: fromSponsor * creditRate,
          courseId: selectedCourse?.id ?? null,
          packageId: selectedPkg?.id ?? null,
          enrollmentId: selectedEnr?.id ?? null,
          txReference: `SPONSOR-SIGNUP-${newUser.email}`,
          status: 'VERIFIED',
          reviewedBy: authedPayer.id
        });
        creditsDeducted += fromSponsor;
      }
    }
  }

  const netPayablePkr = Math.max(0, serviceFeePkr - creditsDeducted * creditRate);

  appendAuditLog({
    actorId: newUser.id,
    action: 'ADMISSION_SUBMITTED',
    targetTable: 'users',
    targetId: newUser.id,
    details: { role, doc_type: docType, duplicate_flag: duplicateFlag, credits_deducted: creditsDeducted, otp_verified: true },
    ipAddress: req.ip
  });
  persistCmsState();

  return sendOk(
    res,
    creditsDeducted > 0
      ? `Application submitted with ${creditsDeducted} credits deducted (Remaining: ${newUser.credit_balance} Cr). Pending Admin verification.`
      : 'Application submitted for Admin CNIC/Bay-Form verification. Your Static ID will be issued upon approval.',
    {
      application_id: newUser.id,
      role: newUser.role,
      status: newUser.status,
      duplicate_flag: Boolean(duplicateFlag),
      credit_summary: {
        service_fee_pkr: serviceFeePkr,
        credit_rate_pkr: creditRate,
        bonus_credits_granted: bonusGranted,
        credits_deducted: creditsDeducted,
        remaining_credit_balance: newUser.credit_balance,
        net_payable_pkr: netPayablePkr
      }
    },
    201
  );
});

// ─── PAYMENTS & CERTIFICATES ─────────────────────────────────────────────────

router.get('/payments/methods', (_req, res) => {
  const sorted = db.payment_methods
    .filter((pm) => pm.is_active)
    .sort((a, b) => (Number(a.sort_order || 99) - Number(b.sort_order || 99)) || (a.id - b.id));
  return sendOk(res, 'Active payment methods loaded.', {
    payment_methods: sorted,
    credit_rate_pkr: getCreditRatePkr()
  });
});

router.post('/payments/checkout', rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'checkout' }), (req, res) => {
  const authed = getAuthenticatedUser(req);
  const identifier = sanitizeText(req.body?.student_identifier, 160);
  const targetUser = authed || findUserByEmailOrStaticId(identifier);
  if (!targetUser) {
    return sendErr(res, 'Please sign in or provide a valid registered Static ID / Email.', 400);
  }

  const applyCredits = Boolean(req.body?.apply_credits);
  if (applyCredits && (!authed || (authed.id !== targetUser.id && authed.role !== 'ADMIN'))) {
    return sendErr(res, 'Please sign in to your account before applying wallet referral credits.', 401, ['AUTH_REQUIRED_FOR_CREDITS']);
  }

  const paymentMethodId = safePositiveInt(req.body?.payment_method_id, 1, 999);
  const pm = db.payment_methods.find((m) => m.id === paymentMethodId && m.is_active);
  if (!pm) return sendErr(res, 'Selected payment method is invalid or inactive.', 400);

  const courseIdRaw = safePositiveInt(req.body?.course_id, 0, 999);
  const pkgIdRaw = safePositiveInt(req.body?.package_id, 0, 9999);
  const enrollmentIdRaw = safePositiveInt(req.body?.enrollment_id, 0, 999999);
  const studyMode = req.body?.study_mode === 'PHYSICAL' ? 'PHYSICAL' : 'ONLINE';
  const shiftSlot = ['DAY', 'NIGHT', 'EVENING'].includes(req.body?.shift_slot) ? req.body.shift_slot : 'DAY';

  const pkg = pkgIdRaw ? findPackageById(pkgIdRaw) : null;
  if (pkgIdRaw && (!pkg || !pkg.is_active)) {
    return sendErr(res, 'Selected course package tier is invalid or inactive.', 400);
  }
  if (pkg && courseIdRaw && pkg.course_id !== courseIdRaw) {
    return sendErr(res, 'Selected pricing tier does not belong to the chosen course.', 400);
  }
  const resolvedCourseId = pkg ? pkg.course_id : (courseIdRaw && findCourseById(courseIdRaw) ? courseIdRaw : null);
  const baseAmountPkr = pkg ? Number(pkg.fee_pkr) : safePositiveInt(req.body?.amount_pkr, 0, 500000);
  const txReference = sanitizeText(req.body?.tx_reference, 100);
  if (baseAmountPkr <= 0) {
    return sendErr(res, 'Valid course or package fee amount is required.', 400);
  }

  let appliedPromo = null;
  let discountPkr = 0;
  const promoCode = sanitizeText(req.body?.promo_code, 40).toUpperCase();
  if (promoCode) {
    const p = (db.promotions || []).find((x) => (x.promo_code || x.code || '').toUpperCase() === promoCode && x.is_active && !x.is_archived);
    if (!p) {
      return sendErr(res, `Promotion code "${promoCode}" was not found or is inactive.`, 400);
    }
    const nowMs = Date.now();
    if ((p.starts_at && Date.parse(p.starts_at) > nowMs) || (p.ends_at && Date.parse(p.ends_at) < nowMs)) {
      return sendErr(res, `Promotion code "${promoCode}" is outside its active schedule.`, 400);
    }
    if (p.usage_limit && Number(p.used_count || 0) >= Number(p.usage_limit)) {
      return sendErr(res, `Promotion code "${promoCode}" has reached its usage limit.`, 400);
    }
    if (p.per_user_limit && Number(p.per_user_limit) > 0 && targetUser?.id) {
      const usedByUser = (db.transactions || []).filter((t) =>
        t.user_id === targetUser.id &&
        String(t.promo_code || '').toUpperCase() === promoCode &&
        t.status !== 'REJECTED'
      ).length;
      if (usedByUser >= Number(p.per_user_limit)) {
        return sendErr(res, `You have already reached the per-user redemption limit (${p.per_user_limit}) for "${promoCode}".`, 400);
      }
    }
    // Strictly block agent-only promotions from being used on student checkouts
    const targetAudience = String(p.eligible_role || p.audience || 'ALL').toUpperCase();
    if (p.promo_type === 'AGENT_BONUS' || (targetAudience === 'AGENT' && targetUser.role !== 'AGENT')) {
      return sendErr(res, `Promotion code "${promoCode}" is restricted to authorized Agents only.`, 403);
    }
    if (targetAudience === 'STUDENT' && targetUser.role !== 'STUDENT' && authed?.role !== 'ADMIN') {
      return sendErr(res, `Promotion code "${promoCode}" is restricted to Students.`, 403);
    }
    if (Number(p.min_spend_pkr || 0) > baseAmountPkr) {
      return sendErr(res, `Minimum spend of Rs. ${Number(p.min_spend_pkr).toLocaleString()} required for "${promoCode}".`, 400);
    }
    if (Array.isArray(p.applicable_course_ids) && p.applicable_course_ids.length > 0 && resolvedCourseId && !p.applicable_course_ids.includes(resolvedCourseId)) {
      return sendErr(res, `Promotion code "${promoCode}" does not apply to the selected course.`, 400);
    }
    const kind = p.discount_kind || p.discount_type || 'PERCENT';
    if (kind === 'FIXED_PKR') {
      discountPkr = Math.min(baseAmountPkr, Math.max(0, Number(p.discount_value || 0)));
    } else {
      const pct = Math.min(100, Math.max(0, Number(p.discount_value || 0)));
      discountPkr = Math.round((baseAmountPkr * pct) / 100);
      if (p.max_discount_pkr) discountPkr = Math.min(discountPkr, Number(p.max_discount_pkr));
      discountPkr = Math.min(baseAmountPkr, discountPkr);
    }
    appliedPromo = p;
  }

  const amountPkr = Math.max(0, baseAmountPkr - discountPkr);
  let creditsUsed = 0;
  const creditRate = getCreditRatePkr();
  if (applyCredits && targetUser.credit_balance > 0) {
    const maxCreditsNeeded = Math.floor(amountPkr / creditRate);
    creditsUsed = Math.min(targetUser.credit_balance, maxCreditsNeeded);
  }

  const netAmount = Math.max(0, amountPkr - creditsUsed * creditRate);
  if (netAmount > 0 && !txReference) {
    return sendErr(res, 'Transaction Reference / TID is required for remaining bank/wallet payment.', 400);
  }

  const finalRef = txReference || `CREDITS-${Date.now()}`;
  if (creditsUsed > 0) {
    atomicAdjustUserCredits({
      userId: targetUser.id,
      delta: -creditsUsed,
      txType: 'ADMIN_ADJUSTMENT',
      amountPkr: creditsUsed * creditRate,
      courseId: resolvedCourseId,
      packageId: pkg ? pkg.id : null,
      enrollmentId: enrollmentIdRaw || null,
      txReference: `CREDIT-OFFSET-${finalRef}`,
      status: 'VERIFIED',
      reviewedBy: authed.id
    });
  }

  const { tx } = atomicAdjustUserCredits({
    userId: targetUser.id,
    delta: 0,
    txType: 'COURSE_FEE',
    amountPkr: netAmount,
    paymentMethodId: pm.id,
    courseId: resolvedCourseId,
    packageId: pkg ? pkg.id : null,
    enrollmentId: enrollmentIdRaw || null,
    txReference: finalRef,
    receiptPath: sanitizeText(req.body?.receipt_name, 120) || (netAmount === 0 ? 'credit_offset_settled' : 'receipt_upload.jpg'),
    status: netAmount === 0 ? 'VERIFIED' : 'PENDING'
  });
  tx.study_mode = studyMode;
  tx.shift_slot = shiftSlot;
  if (appliedPromo) {
    appliedPromo.used_count = Number(appliedPromo.used_count || 0) + 1;
    tx.promo_code = appliedPromo.promo_code || appliedPromo.code;
    tx.discount_pkr = discountPkr;
    tx.original_amount_pkr = baseAmountPkr;
  }

  let activatedEnrollment = null;
  if (netAmount === 0) {
    activatedEnrollment = activateEnrollmentOnFeeVerified({
      userId: targetUser.id,
      courseId: resolvedCourseId,
      packageId: pkg ? pkg.id : null,
      enrollmentId: enrollmentIdRaw || null,
      studyMode,
      shiftSlot,
      txCode: tx.tx_code,
      actorId: authed?.id || 1
    });
  }
  persistCmsState();

  return sendOk(res, netAmount === 0 ? 'Fee settled cleanly via verified wallet credits / promo.' : 'Fee receipt submitted for Admin verification.', {
    tx_code: tx.tx_code,
    original_amount_pkr: baseAmountPkr,
    promo_code: appliedPromo ? (appliedPromo.promo_code || appliedPromo.code) : null,
    discount_pkr: discountPkr,
    amount_pkr: tx.amount_pkr,
    credits_applied: creditsUsed,
    status: tx.status,
    enrollment_status: activatedEnrollment?.status || null
  }, 201);
});

router.get('/certificates/verify', rateLimit({ windowMs: 60_000, max: 40, keyPrefix: 'cert' }), (req, res) => {
  const code = sanitizeText(req.query?.code, 48).toUpperCase();
  if (!code) return sendErr(res, 'Enter a certificate verification code.', 400);

  const cert = db.certificates.find((c) => c.cert_code.toUpperCase() === code);
  if (!cert || cert.status !== 'VERIFIED') {
    return sendErr(res, 'Certificate not found or revoked. Contact Mian Channu administration.', 404);
  }
  const student = findUserById(cert.student_id);
  const course = findCourseById(cert.course_id);
  // Strictly non-sensitive output (no phone, email, CNIC, address)
  return sendOk(res, 'Valid Institute Certificate', {
    cert_code: cert.cert_code,
    holder_name: student?.full_name || 'Verified Graduate',
    static_id: student?.static_id || 'TGI-STU',
    course_title: course?.title || 'Institute Program',
    issued_at: cert.issued_at,
    status: cert.status
  });
});

router.post('/public/newsletter', rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'news' }), (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  if (!isValidEmail(email)) return sendErr(res, 'Please enter a valid email address.', 400);
  if (!db.newsletter_subscribers.some((s) => s.email === email)) {
    db.newsletter_subscribers.push({ id: db.counters.newsletter++, email, created_at: new Date().toISOString() });
    persistCmsState();
  }
  return sendOk(res, 'Subscribed to institute batch alerts.');
});

router.post('/public/contact', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'contact' }), (req, res) => {
  const name = sanitizeText(req.body?.name, 120);
  const phoneOrEmail = sanitizeText(req.body?.contact, 160);
  const message = sanitizeText(req.body?.message, 1000);
  if (!name || !phoneOrEmail || !message) {
    return sendErr(res, 'Name, contact detail, and message are required.', 400);
  }
  db.contact_inquiries.push({
    id: db.counters.contact++,
    name,
    contact: phoneOrEmail,
    message,
    created_at: new Date().toISOString()
  });
  persistCmsState();
  return sendOk(res, 'Inquiry received. Our admissions desk will respond shortly.', null, 201);
});

router.get('/public/site-config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const sec = getHostSecurityProfile(req);
  return sendOk(res, 'Public site configuration loaded.', {
    site_config: db.site_config,
    credit_rate_pkr: getCreditRatePkr(),
    public_media: db.media_library.filter((m) => m.is_public),
    target_packages: db.target_packages.filter((tp) => tp.is_active),
    security: sec,
    otp_policy: {
      student_registration: isOtpRequiredForFlow(req, 'student_registration'),
      agent_registration: isOtpRequiredForFlow(req, 'agent_registration'),
      login: isOtpRequiredForFlow(req, 'login'),
      otp_length: Number(db.otp_settings?.otp_length || 6),
      channels: db.otp_settings?.channels || { email: true, phone: true, whatsapp: true }
    },
    maintenance_mode: db.maintenance_mode || { enabled: false },
    public_connectivity: {
      whatsapp_enabled: Boolean(db.integrations.whatsapp_enabled && db.integrations.whatsapp_number),
      whatsapp_number: db.integrations.whatsapp_enabled ? db.integrations.whatsapp_number : '',
      adsense_active: Boolean(db.integrations.adsense_publisher_id),
      site_kit_connected: Boolean(db.integrations.site_kit_connected),
      ga4_enabled: Boolean(db.integrations.ga4_enabled && db.integrations.ga4_measurement_id)
    }
  });
});

// ─── STUDENT PORTAL ROUTES ───────────────────────────────────────────────────

router.get('/student/dashboard', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const studentId = req.user.id;
  const creditRate = getCreditRatePkr();
  const resumeCreditFee = safePositiveInt(db.system_settings.get('course_resume_credit_fee') || '50', 50, 10000);
  const enrollments = db.enrollments
    .filter((e) => e.student_id === studentId)
    .map((e) => ({
      ...e,
      course: findCourseById(e.course_id),
      package: findPackageById(e.package_id)
    }));
  const enrolledCourseIds = new Set(enrollments.filter((e) => e.status !== 'DROPPED').map((e) => e.course_id));
  const bookedBatchIds = enrollments
    .filter((e) => e.status === 'ADVANCE_BOOKED' && e.batch_id)
    .map((e) => e.batch_id);

  const lectures = db.lectures
    .filter((l) => enrolledCourseIds.has(l.course_id) || req.user.role === 'ADMIN')
    .map((l) => {
      const prog = db.lecture_progress.find((p) => p.lecture_id === l.id && p.student_id === studentId);
      return {
        ...l,
        course_title: findCourseById(l.course_id)?.title || '',
        watched_seconds: prog?.watched_seconds || 0,
        progress_status: prog?.status || 'NOT_STARTED'
      };
    });

  const modules = db.course_modules_assignments
    .filter((m) => enrolledCourseIds.has(m.course_id) || req.user.role === 'ADMIN')
    .map((m) => {
      const sub = db.assignment_submissions.find((s) => s.module_id === m.id && s.student_id === studentId);
      return {
        ...m,
        course_title: findCourseById(m.course_id)?.title || '',
        submission: sub || null
      };
    });

  const mediaAssets = db.media_library
    .filter((m) => m.is_public || enrolledCourseIds.has(m.course_id) || req.user.role === 'ADMIN')
    .map((m) => ({
      ...m,
      course_title: findCourseById(m.course_id)?.title || 'General Resource'
    }));

  const jobs = db.job_opportunities
    .filter((j) => j.is_active)
    .map((j) => {
      const isMatched = enrolledCourseIds.has(j.course_id);
      const app = db.job_applications.find((a) => a.job_id === j.id && a.student_id === studentId);
      return {
        ...j,
        course_title: findCourseById(j.course_id)?.title || 'Institute Program',
        is_matched: isMatched,
        applied: Boolean(app),
        application_status: app?.status || null
      };
    })
    .sort((a, b) => Number(b.is_matched) - Number(a.is_matched));

  const tickets = db.support_tickets
    .filter((t) => t.user_id === studentId)
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const notifications = db.notifications
    .filter((n) => n.user_id === studentId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const hourlyCreditRate = safePositiveInt(db.system_settings.get('hourly_credit_rate') || '5', 5, 5000);

  return sendOk(res, 'Student dashboard loaded.', {
    profile: sanitizeUserPublic(req.user),
    pkr_equivalent: req.user.credit_balance * creditRate,
    credit_rate_pkr: creditRate,
    hourly_credit_rate: hourlyCreditRate,
    min_withdrawal_credits: Number.parseInt(db.system_settings.get('student_min_withdrawal_credits') || db.system_settings.get('min_withdrawal_credits') || '300', 10),
    per_referral_credits: safePositiveInt(db.system_settings.get('student_per_referral_credits') || '25', 0, 50000),
    first_month_fee_pct: Number.parseFloat(db.system_settings.get('student_first_month_fee_pct') || '5') || 5,
    course_resume_credit_fee: resumeCreditFee,
    enrollments,
    booked_batch_ids: bookedBatchIds,
    lectures,
    modules,
    media_assets: mediaAssets,
    jobs,
    tickets,
    notifications,
    unread_notifications_count: notifications.filter((n) => !n.is_read).length,
    payment_methods: db.payment_methods.filter((pm) => pm.is_active),
    transactions: db.transactions.filter((t) => t.user_id === studentId),
    certificates: db.certificates
      .filter((c) => c.student_id === studentId && c.status === 'VERIFIED')
      .map((c) => ({ ...c, course_title: findCourseById(c.course_id)?.title || '' })),
    upcoming_batches: db.upcoming_batches.filter((b) => b.is_active).map((b) => ({
      ...b,
      course_title: findCourseById(b.course_id)?.title || '',
      already_booked: bookedBatchIds.includes(b.id)
    })),
    announcements: db.announcements_policies.filter((a) => a.is_active && (a.audience === 'ALL' || a.audience === 'STUDENT')),
    portal_navigation: db.site_config.portal_navigation
  });
});

router.post('/student/enrollments/:id/pause', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const enr = db.enrollments.find((e) => e.id === Number(req.params.id));
  if (!enr) return sendErr(res, 'Enrollment record not found.', 404);
  if (enr.student_id !== req.user.id && req.user.role !== 'ADMIN') {
    return sendErr(res, 'You do not have permission to pause this enrollment.', 403);
  }
  if (enr.status !== 'ACTIVE') {
    return sendErr(res, `Only active enrollments can be paused (current status: ${enr.status}).`, 400);
  }
  enr.status = 'PAUSED';
  enr.paused_at = new Date().toISOString();
  enr.pause_reason = sanitizeText(req.body?.reason, 200) || 'Student requested temporary pause';
  for (const wf of db.weekly_fee_schedules || []) {
    if (wf.enrollment_id === enr.id) recomputeWeeklyFeeSchedule(wf);
  }
  appendAuditLog({
    actorId: req.user.id,
    action: 'ENROLLMENT_PAUSED',
    targetTable: 'enrollments',
    targetId: enr.id,
    details: { course_id: enr.course_id, reason: enr.pause_reason },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Course paused. Weekly billing is also frozen until you resume.', enr);
});

router.post('/student/enrollments/:id/resume', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const enr = db.enrollments.find((e) => e.id === Number(req.params.id));
  if (!enr) return sendErr(res, 'Enrollment record not found.', 404);
  if (enr.student_id !== req.user.id && req.user.role !== 'ADMIN') {
    return sendErr(res, 'You do not have permission to resume this enrollment.', 403);
  }
  if (enr.status !== 'PAUSED') {
    return sendErr(res, 'Only paused courses can be resumed.', 400);
  }
  const fee = safePositiveInt(db.system_settings.get('course_resume_credit_fee') || '50', 50, 10000);
  try {
    let txResult = null;
    if (fee > 0) {
      txResult = atomicAdjustUserCredits({
        userId: enr.student_id,
        delta: -fee,
        txType: 'COURSE_RESUME',
        amountPkr: fee * getCreditRatePkr(),
        courseId: enr.course_id,
        enrollmentId: enr.id,
        txReference: `RESUME-ENR-${enr.id}`,
        status: 'VERIFIED'
      });
    }
    enr.status = 'ACTIVE';
    enr.resumed_at = new Date().toISOString();
    for (const wf of db.weekly_fee_schedules || []) {
      if (wf.enrollment_id === enr.id) recomputeWeeklyFeeSchedule(wf);
    }
    appendAuditLog({
      actorId: req.user.id,
      action: 'ENROLLMENT_RESUMED',
      targetTable: 'enrollments',
      targetId: enr.id,
      details: { course_id: enr.course_id, fee_deducted: fee },
      ipAddress: req.ip
    });
    persistCmsState();
    const studentUser = findUserById(enr.student_id);
    return sendOk(res, `Course resumed successfully (${fee} credits deducted).`, {
      enrollment: enr,
      fee_deducted: fee,
      credit_balance: studentUser?.credit_balance ?? req.user.credit_balance,
      tx: txResult?.tx || null
    });
  } catch (err) {
    return sendErr(res, `Insufficient credits. Resuming a paused course requires ${fee} credits.`, 400, [err.message]);
  }
});

router.post('/student/upcoming/:batchId/book', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_book' }), (req, res) => {
  const batchId = safePositiveInt(req.params.batchId, 0);
  const batch = db.upcoming_batches.find((b) => b.id === batchId);
  if (!batch || !batch.is_active) return sendErr(res, 'Upcoming batch not found or inactive.', 404);
  if (batch.seats_available <= 0) return sendErr(res, 'All advance seats for this batch are full.', 400);

  const duplicate = db.enrollments.some(
    (e) => e.student_id === req.user.id && (e.batch_id === batch.id || (e.course_id === batch.course_id && e.status === 'ADVANCE_BOOKED'))
  );
  if (duplicate) {
    return sendErr(res, 'You have already booked an advance seat for this upcoming batch.', 409);
  }

  const pkg = db.course_packages.find((p) => p.course_id === batch.course_id && p.is_active) || db.course_packages[0];
  const isPhysical = /physical/i.test(batch.schedule_mode);
  const shiftSlot = /night/i.test(batch.schedule_mode) ? 'NIGHT' : /evening/i.test(batch.schedule_mode) ? 'EVENING' : 'DAY';

  batch.seats_available -= 1;
  const enr = {
    id: db.counters.enrollment++,
    student_id: req.user.id,
    course_id: batch.course_id,
    package_id: pkg ? pkg.id : 1,
    batch_id: batch.id,
    study_mode: isPhysical ? 'PHYSICAL' : 'ONLINE',
    shift_slot: shiftSlot,
    status: 'ADVANCE_BOOKED',
    enrolled_at: new Date().toISOString()
  };
  db.enrollments.push(enr);
  persistCmsState();
  appendAuditLog({
    actorId: req.user.id,
    action: 'ADVANCE_BATCH_BOOKED',
    targetTable: 'enrollments',
    targetId: enr.id,
    details: { batch_id: batch.id, course_id: batch.course_id },
    ipAddress: req.ip
  });
  return sendOk(res, 'Advance seat booked successfully!', {
    enrollment: { ...enr, course: findCourseById(batch.course_id), package: pkg || null },
    batch
  }, 201);
});

router.post('/student/jobs/:id/apply', requireAuth, requireRole('STUDENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'jobs'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_job' }), (req, res) => {
  const jobId = safePositiveInt(req.params.id, 0);
  const job = db.job_opportunities.find((j) => j.id === jobId && j.is_active);
  if (!job) return sendErr(res, 'Job opportunity not found or closed.', 404);
  const dup = db.job_applications.some((a) => a.job_id === job.id && a.student_id === req.user.id);
  if (dup) return sendErr(res, 'You have already applied for this opportunity.', 409);

  const app = {
    id: db.counters.jobApp++,
    job_id: job.id,
    student_id: req.user.id,
    note: sanitizeText(req.body?.note, 500) || 'Interested in this position via The Grapes Institute Career Portal.',
    status: 'APPLIED',
    applied_at: new Date().toISOString()
  };
  db.job_applications.unshift(app);
  persistCmsState();
  return sendOk(res, `Application submitted for ${job.title}.`, app, 201);
});

router.patch('/student/profile', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  if (typeof req.body?.full_name === 'string' && req.body.full_name.trim()) {
    req.user.full_name = sanitizeText(req.body.full_name, 120);
  }
  if (typeof req.body?.phone === 'string' && isValidPhone(req.body.phone)) {
    req.user.phone = sanitizeText(req.body.phone, 32);
  }
  if (typeof req.body?.city === 'string' && req.body.city.trim()) {
    req.user.city = sanitizeText(req.body.city, 80);
  }
  if (typeof req.body?.address === 'string' && req.body.address.trim()) {
    req.user.address = sanitizeText(req.body.address, 255);
  }
  req.user.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Student profile saved.', sanitizeUserPublic(req.user));
});

router.post('/student/uploads', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_up' }), (req, res) => {
  const rawName = sanitizeText(req.body?.file_name, 160);
  const base64Input = typeof req.body?.content_base64 === 'string' ? req.body.content_base64.trim() : '';
  if (!rawName || !base64Input) {
    return sendErr(res, 'File name and file content are required.', 400);
  }
  const ext = path.extname(rawName).toLowerCase();
  const allowedMime = UPLOAD_MIME_BY_EXT[ext];
  if (!allowedMime) {
    return sendErr(res, `Unsupported file type "${ext || 'none'}". Allowed: pdf, doc/docx, xls/xlsx, ppt/pptx, txt, zip, jpg, png, webp, mp4.`, 400);
  }
  const stripped = base64Input.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(stripped, 'base64');
  const maxBytes = 15 * 1024 * 1024;
  if (!buffer.length || buffer.length > maxBytes) {
    return sendErr(res, 'Assignment file must be between 1 byte and 15 MB.', 400);
  }
  if (!verifyMagicBytesForExt(ext, buffer)) {
    return sendErr(res, `Uploaded file signature does not match a valid ${ext} file.`, 400);
  }
  const baseSlug = path.basename(rawName, ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'assignment';
  const storedName = `stu_${req.user.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}_${baseSlug}${ext}`;
  const destPath = safeResolveInDir(UPLOADS_DIR, storedName);
  if (!destPath) return sendErr(res, 'Invalid upload destination.', 400);

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(destPath, buffer);
  return sendOk(res, 'Assignment file uploaded.', {
    file_url: `/uploads/${storedName}`,
    file_name: rawName,
    stored_name: storedName,
    mime_type: allowedMime.mime,
    size_bytes: buffer.length
  }, 201);
});

router.post('/student/assignments/:moduleId/submit', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_sub' }), (req, res) => {
  const moduleId = safePositiveInt(req.params.moduleId, 0);
  const mod = db.course_modules_assignments.find((m) => m.id === moduleId);
  if (!mod) return sendErr(res, 'Assignment module not found.', 404);

  const isEnrolled = req.user.role === 'ADMIN' || db.enrollments.some(
    (e) => e.student_id === req.user.id && e.course_id === mod.course_id && e.status !== 'DROPPED'
  );
  if (!isEnrolled) return sendErr(res, 'You must be enrolled in this course to submit assignments.', 403);

  const fileUrl = typeof req.body?.file_url === 'string' && req.body.file_url.trim()
    ? safeHttpOrUploadUrl(req.body.file_url, 400)
    : '';
  if (req.body?.file_url && !fileUrl) {
    return sendErr(res, 'Invalid uploaded assignment file reference.', 400);
  }
  const filePath = sanitizeText(req.body?.file_name, 180) || (fileUrl ? path.basename(fileUrl) : `assignment_m${mod.id}.pdf`);
  const submissionNote = sanitizeText(req.body?.note, 400);
  const existing = db.assignment_submissions.find((s) => s.module_id === mod.id && s.student_id === req.user.id);
  if (existing) {
    existing.file_path = filePath;
    if (fileUrl) existing.file_url = fileUrl;
    if (submissionNote) existing.submission_note = submissionNote;
    existing.status = 'SUBMITTED';
    existing.submitted_at = new Date().toISOString();
    persistCmsState();
    return sendOk(res, 'Assignment file uploaded and submitted for grading.', existing);
  }

  const sub = {
    id: db.counters.submission++,
    module_id: mod.id,
    student_id: req.user.id,
    file_path: filePath,
    file_url: fileUrl,
    submission_note: submissionNote,
    score: null,
    status: 'SUBMITTED',
    submitted_at: new Date().toISOString()
  };
  db.assignment_submissions.unshift(sub);
  persistCmsState();
  return sendOk(res, 'Assignment submitted for instructor grading.', sub, 201);
});

router.post('/student/lectures/:id/progress', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const lectureId = safePositiveInt(req.params.id, 0);
  const lec = db.lectures.find((l) => l.id === lectureId);
  if (!lec) return sendErr(res, 'Lecture not found.', 404);
  const isEnrolled = req.user.role === 'ADMIN' || db.enrollments.some(
    (e) => e.student_id === req.user.id && e.course_id === lec.course_id && e.status !== 'DROPPED'
  );
  if (!isEnrolled) {
    return sendErr(res, 'You are not enrolled in this course.', 403, ['NOT_ENROLLED']);
  }
  if (!lec.watch_enabled) return sendErr(res, 'Watching is currently disabled for this lecture by Admin.', 403);

  const watchedSeconds = safePositiveInt(req.body?.watched_seconds, 0, lec.duration_seconds || 86400);
  const status = watchedSeconds >= (lec.duration_seconds || 60) * 0.9 ? 'COMPLETED' : 'IN_PROGRESS';
  const existing = db.lecture_progress.find((p) => p.lecture_id === lec.id && p.student_id === req.user.id);
  if (existing) {
    existing.watched_seconds = watchedSeconds;
    existing.status = status;
    existing.updated_at = new Date().toISOString();
  } else {
    db.lecture_progress.push({
      id: db.counters.progress++,
      lecture_id: lec.id,
      student_id: req.user.id,
      watched_seconds: watchedSeconds,
      status,
      updated_at: new Date().toISOString()
    });
  }
  persistCmsState();
  return sendOk(res, 'Lecture progress updated.', { lecture_id: lec.id, watched_seconds: watchedSeconds, status });
});

router.post('/student/reviews', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_rev' }), (req, res) => {
  const courseId = safePositiveInt(req.body?.course_id, 0, 999);
  const course = findCourseById(courseId);
  if (!course) return sendErr(res, 'Course not found.', 404);
  const isEnrolled = req.user.role === 'ADMIN' || db.enrollments.some(
    (e) => e.student_id === req.user.id && e.course_id === course.id && e.status !== 'DROPPED'
  );
  if (!isEnrolled) {
    return sendErr(res, 'Only enrolled students can rate and review this course.', 403, ['NOT_ENROLLED']);
  }
  const rating = Math.min(5, Math.max(1, safePositiveInt(req.body?.rating, 5, 5)));
  const reviewText = sanitizeText(req.body?.review_text, 500);
  const review = {
    id: db.counters.review++,
    course_id: course.id,
    student_id: req.user.id,
    rating,
    review_text: reviewText,
    is_published: 0, // Pending Admin moderation
    created_at: new Date().toISOString()
  };
  db.course_reviews.unshift(review);
  persistCmsState();
  return sendOk(res, 'Thank you! Your course rating has been submitted for admin review.', review, 201);
});

router.post('/student/wallet/topup', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_topup' }), (req, res) => {
  const amountPkr = safePositiveInt(req.body?.amount_pkr, 0, 500000);
  const txReference = sanitizeText(req.body?.tx_reference, 100);
  const paymentMethodId = safePositiveInt(req.body?.payment_method_id, 1, 999);
  const pm = db.payment_methods.find((m) => m.id === paymentMethodId && m.is_active);
  if (!pm) return sendErr(res, 'Selected payment method is invalid or inactive.', 400);
  if (amountPkr <= 0 || !txReference) {
    return sendErr(res, 'Enter a valid PKR amount and transaction reference.', 400);
  }
  const dupRef = db.transactions.some(
    (t) =>
      ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type) &&
      t.status !== 'REJECTED' &&
      String(t.tx_reference || '').trim().toLowerCase() === txReference.toLowerCase()
  );
  if (dupRef) {
    return sendErr(res, `Duplicate transaction reference "${txReference}" is already submitted or verified.`, 409, ['DUPLICATE_TX_REFERENCE']);
  }
  const creditsDelta = Math.floor(amountPkr / getCreditRatePkr());
  if (creditsDelta <= 0) {
    return sendErr(res, `Minimum top-up amount is Rs. ${getCreditRatePkr()} (1 credit).`, 400);
  }
  const { tx } = atomicAdjustUserCredits({
    userId: req.user.id,
    delta: creditsDelta,
    txType: 'CREDIT_TOPUP',
    amountPkr,
    paymentMethodId: pm.id,
    txReference,
    status: 'PENDING'
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'DEPOSIT_SUBMITTED',
    summary: `${req.user.full_name} submitted ${tx.tx_code} credit top-up (Rs. ${amountPkr.toLocaleString()} / +${creditsDelta} Cr).`,
    metadata: { tx_id: tx.id, tx_code: tx.tx_code }
  });
  persistCmsState();
  broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
  broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
  return sendOk(res, 'Credit top-up submitted for Admin verification.', tx, 201);
});

router.post('/student/redeem-code', requireAuth, requireRole('STUDENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'referrals'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_redeem' }), (req, res) => {
  const codeStr = sanitizeText(req.body?.code, 32).toUpperCase();
  const promo = db.referral_codes.find((c) => c.code.toUpperCase() === codeStr && c.is_active);
  if (!promo || promo.used_count >= promo.max_uses) {
    return sendErr(res, 'Promo code is invalid or exhausted.', 400);
  }
  if (promo.expires_at && new Date(promo.expires_at).getTime() < Date.now()) {
    return sendErr(res, 'This promo code has expired.', 400);
  }
  if (promo.eligible_role !== 'BOTH' && promo.eligible_role !== 'STUDENT') {
    return sendErr(res, 'This code is not valid for students.', 400);
  }
  const alreadyRedeemed = db.transactions.some(
    (t) => t.user_id === req.user.id && t.tx_reference === `REDEEM-${promo.code}`
  );
  if (alreadyRedeemed) {
    return sendErr(res, 'You have already redeemed this promo code on your account.', 409);
  }
  promo.used_count += 1;
  const bonus = promo.bonus_credits || 0;
  if (bonus > 0) {
    atomicAdjustUserCredits({
      userId: req.user.id,
      delta: bonus,
      txType: 'ADMIN_ADJUSTMENT',
      txReference: `REDEEM-${promo.code}`,
      status: 'VERIFIED'
    });
  }
  persistCmsState();
  return sendOk(res, `Code ${promo.code} redeemed (+${bonus} credits).`, {
    credit_balance: req.user.credit_balance,
    bonus_credits: bonus
  });
});

router.post('/student/withdraw', requireAuth, requireRole('STUDENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'finance'), rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'stu_wdr' }), (req, res) => {
  if (req.user.hold_status === 'RISK_HOLD') {
    return sendErr(res, `Withdrawals are paused under Risk Review Hold (${req.user.hold_reason || 'Verify via Grievance/Appeal'}).`, 403, ['RISK_HOLD']);
  }
  const lockKey = `wdr:${req.user.id}`;
  if (inFlightFinancialLocks.has(lockKey)) {
    return sendErr(res, 'Another withdrawal request is currently processing. Please wait a moment.', 409);
  }
  inFlightFinancialLocks.add(lockKey);
  try {
    const minCredits = Number.parseInt(db.system_settings.get('student_min_withdrawal_credits') || db.system_settings.get('min_withdrawal_credits') || '300', 10);
    const credits = safePositiveInt(req.body?.credits, 0, req.user.credit_balance);
    if (credits <= 0 || credits < minCredits || credits > req.user.credit_balance) {
      return sendErr(res, `Minimum student withdrawal is ${minCredits} credits and cannot exceed your balance (${req.user.credit_balance} Cr).`, 400);
    }
    const amountPkr = credits * getCreditRatePkr();
    const payoutDetails = sanitizeText(req.body?.payout_details, 140) || `WDR-${Date.now()}`;
    const { tx } = atomicAdjustUserCredits({
      userId: req.user.id,
      delta: -credits,
      txType: 'WITHDRAWAL',
      amountPkr,
      txReference: payoutDetails,
      status: 'PENDING'
    });
    req.user.credit_balance -= credits;
    recordWalletLedger({
      userId: req.user.id,
      accountBucket: 'CREDIT_WALLET',
      direction: 'DEBIT',
      amountPkr,
      creditsDelta: -credits,
      category: 'WITHDRAWAL_REQUEST',
      referenceKey: tx.tx_code,
      note: `Withdrawal request queued (${credits} Cr / Rs. ${amountPkr.toLocaleString()}).`
    });
    recordSystemActivity({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      eventType: 'WITHDRAWAL_REQUESTED',
      summary: `${req.user.full_name} requested withdrawal ${tx.tx_code} (Rs. ${amountPkr.toLocaleString()}).`,
      metadata: { tx_id: tx.id, credits }
    });
    persistCmsState();
    emitWalletRefresh(req.user.id, { tx_code: tx.tx_code });
    broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
    broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
    return sendOk(res, 'PKR withdrawal request submitted for Admin payout.', { tx, credit_balance: req.user.credit_balance }, 201);
  } finally {
    inFlightFinancialLocks.delete(lockKey);
  }
});

router.post('/student/credits/hourly-use', requireAuth, requireRole('STUDENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'referrals'), rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'stu_hr' }), (req, res) => {
  const rawHours = Number(req.body?.hours);
  if (!Number.isFinite(rawHours) || rawHours < 0.5 || rawHours > 24) {
    return sendErr(res, 'Enter valid session hours between 0.5 and 24.', 400);
  }
  const hours = Math.round(rawHours * 2) / 2;
  const hourlyRate = safePositiveInt(db.system_settings.get('hourly_credit_rate') || '5', 5, 5000);
  const creditsUsed = Math.max(1, Math.round(hours * hourlyRate));
  const courseId = req.body?.course_id ? safePositiveInt(req.body.course_id, 0, 999) : 0;
  const course = courseId ? findCourseById(courseId) : null;
  const note = sanitizeText(req.body?.note, 80);
  const refLabel = `HOURLY-${hours}H${course ? `-${course.slug.toUpperCase()}` : ''}${note ? ` (${note})` : ''}`.slice(0, 120);

  try {
    const { tx } = atomicAdjustUserCredits({
      userId: req.user.id,
      delta: -creditsUsed,
      txType: 'HOURLY_USAGE',
      amountPkr: creditsUsed * getCreditRatePkr(),
      courseId: course ? course.id : null,
      txReference: refLabel,
      status: 'VERIFIED'
    });
    recordWalletLedger({
      userId: req.user.id,
      accountBucket: 'CREDIT_WALLET',
      direction: 'DEBIT',
      amountPkr: creditsUsed * getCreditRatePkr(),
      creditsDelta: -creditsUsed,
      category: 'HOURLY_CREDIT_USAGE',
      referenceKey: tx.tx_code,
      note: `${hours} hour(s) hourly usage (${refLabel}).`
    });
    appendAuditLog({
      actorId: req.user.id,
      action: 'STUDENT_HOURLY_CREDIT_USAGE',
      targetTable: 'transactions',
      targetId: tx.id,
      details: { hours, hourly_rate: hourlyRate, credits_used: creditsUsed, course_id: courseId || null },
      ipAddress: req.ip
    });
    persistCmsState();
    emitWalletRefresh(req.user.id, { tx_code: tx.tx_code });
    broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
    broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
    return sendOk(res, `Used ${creditsUsed} credits for ${hours} hour(s) at ${hourlyRate} Cr/hour.`, {
      credit_balance: req.user.credit_balance,
      credits_used: creditsUsed,
      hours,
      rate_per_hour: hourlyRate,
      tx
    }, 201);
  } catch {
    return sendErr(res, `Insufficient credits. ${hours} hour(s) requires ${creditsUsed} credits (${hourlyRate} Cr/hr).`, 400);
  }
});

router.post('/student/credits/transfer', requireAuth, requireRole('STUDENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'referrals'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_xfer' }), (req, res) => {
  const recipientIdent = sanitizeText(req.body?.recipient_identifier, 160);
  const credits = safePositiveInt(req.body?.credits, 0, 100000);
  const note = sanitizeText(req.body?.note, 100);
  if (!recipientIdent || credits <= 0) {
    return sendErr(res, 'Enter a recipient student Static ID / email and a positive credit amount.', 400);
  }
  const recipient = findUserByEmailOrStaticId(recipientIdent);
  if (!recipient || recipient.role !== 'STUDENT' || recipient.status !== 'ACTIVE') {
    return sendErr(res, 'Recipient must be an active verified student account (e.g., TGI-STU-1042 or student email).', 404);
  }
  if (recipient.id === req.user.id) {
    return sendErr(res, 'You cannot transfer credits to your own account.', 400);
  }
  const lockKey = `xfer:${req.user.id}`;
  if (inFlightFinancialLocks.has(lockKey)) {
    return sendErr(res, 'Credit transfer in progress. Please wait.', 409);
  }
  inFlightFinancialLocks.add(lockKey);
  try {
    if (req.user.credit_balance < credits) {
      return sendErr(res, `Insufficient balance. Available: ${req.user.credit_balance} Cr.`, 400);
    }

    const creditRate = getCreditRatePkr();
    const suffix = note ? ` • ${note}` : '';
    const outRes = atomicAdjustUserCredits({
      userId: req.user.id,
      delta: -credits,
      txType: 'CREDIT_SHARE_OUT',
      amountPkr: credits * creditRate,
      txReference: `TO-${recipient.static_id || recipient.email}${suffix}`.slice(0, 140),
      status: 'VERIFIED'
    });
    const inRes = atomicAdjustUserCredits({
      userId: recipient.id,
      delta: credits,
      txType: 'CREDIT_SHARE_IN',
      amountPkr: credits * creditRate,
      txReference: `FROM-${req.user.static_id || req.user.email}${suffix}`.slice(0, 140),
      status: 'VERIFIED'
    });

    recordWalletLedger({
      userId: req.user.id,
      accountBucket: 'CREDIT_WALLET',
      direction: 'DEBIT',
      amountPkr: credits * creditRate,
      creditsDelta: -credits,
      category: 'CREDIT_TRANSFER_OUT',
      referenceKey: outRes.tx.tx_code,
      note: `Shared ${credits} credits with ${recipient.full_name} (${recipient.static_id || recipient.email}).`
    });
    recordWalletLedger({
      userId: recipient.id,
      accountBucket: 'CREDIT_WALLET',
      direction: 'CREDIT',
      amountPkr: credits * creditRate,
      creditsDelta: credits,
      category: 'CREDIT_TRANSFER_IN',
      referenceKey: inRes.tx.tx_code,
      note: `Received ${credits} credits from ${req.user.full_name} (${req.user.static_id || req.user.email}).`
    });

    pushNotification({
      userId: recipient.id,
      notifType: 'PERFORMANCE',
      title: `Received +${credits} Credits from ${req.user.full_name}`,
      message: `${req.user.full_name} (${req.user.static_id || 'Student'}) shared ${credits} credits directly with your wallet.${note ? ` Note: ${note}` : ''}`,
      requiresAction: false,
      createdBy: req.user.id
    });
    persistCmsState();
    emitWalletRefresh(req.user.id, { tx_code: outRes.tx.tx_code });
    emitWalletRefresh(recipient.id, { tx_code: inRes.tx.tx_code });
    broadcastToUser(req.user.id, 'tx:updated', { transaction: outRes.tx });
    broadcastToUser(recipient.id, 'tx:updated', { transaction: inRes.tx });

    appendAuditLog({
      actorId: req.user.id,
      action: 'STUDENT_CREDIT_TRANSFER',
      targetTable: 'users',
      targetId: recipient.id,
      details: { credits, to_static_id: recipient.static_id, note },
      ipAddress: req.ip
    });

    return sendOk(res, `Transferred ${credits} credits instantly to ${recipient.full_name} (${recipient.static_id || recipient.email}).`, {
      credit_balance: req.user.credit_balance,
      credits_transferred: credits,
      recipient_name: recipient.full_name,
      recipient_static_id: recipient.static_id,
      tx_out: outRes.tx,
      tx_in: inRes.tx
    }, 201);
  } finally {
    inFlightFinancialLocks.delete(lockKey);
  }
});

// ─── AGENT PORTAL ROUTES ─────────────────────────────────────────────────────

router.get('/agent/dashboard', requireAuth, requireRole('AGENT', 'ADMIN'), (req, res) => {
  const agentId = req.user.id;
  const creditRate = getCreditRatePkr();
  const profileExt = db.agent_profiles.find((p) => p.user_id === agentId) || null;
  const subscriptions = db.agent_target_subscriptions
    .filter((s) => s.agent_id === agentId)
    .map((s) => ({
      ...s,
      package: db.target_packages.find((tp) => tp.id === s.package_id) || null
    }));
  const activeSub = subscriptions[0] || null;
  const activePkg = activeSub?.package || null;
  const globalTarget = safePositiveInt(db.system_settings.get('default_monthly_target') || '4', 4, 500);
  const globalSalary = safePositiveInt(db.system_settings.get('default_base_salary_pkr') || '10000', 10000, 1000000);
  const agentTerms = computeAgentCommissionTerms(req.user.role === 'AGENT' ? req.user : { ...req.user, role: 'AGENT' });

  const effectiveTerms = {
    commission_pct: agentTerms.commission_pct,
    monthly_target: profileExt?.custom_monthly_target != null ? Number(profileExt.custom_monthly_target) : (activePkg ? Number(activePkg.min_admissions) : globalTarget),
    base_salary_pkr: profileExt?.custom_base_salary_pkr != null ? Number(profileExt.custom_base_salary_pkr) : (activePkg ? Number(activePkg.base_salary_pkr) : globalSalary),
    is_custom: Boolean(profileExt && (profileExt.custom_commission_pct != null || profileExt.custom_monthly_target != null || profileExt.custom_base_salary_pkr != null))
  };

  const course_package_commissions = db.courses
    .filter((c) => c.is_active)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((course) => ({
      course_id: course.id,
      slug: course.slug || '',
      title: course.title,
      title_ur: course.title_ur || '',
      category: course.category,
      category_label: course.category_label,
      thumbnail_url: course.thumbnail_url || '',
      packages: db.course_packages
        .filter((p) => p.course_id === course.id && p.is_active)
        .map((p) => ({
          id: p.id,
          tier_name: p.tier_name,
          tier_name_ur: p.tier_name_ur || '',
          fee_pkr: Number(p.fee_pkr || 0),
          duration_summary: p.duration_summary || '',
          is_featured: Boolean(p.is_featured),
          agent_commission: buildPackageAgentCommission(p.fee_pkr, agentTerms)
        }))
    }));

  const referrals = db.users
    .filter((u) => u.referred_by_user_id === agentId)
    .map((u) => ({
      id: u.id,
      full_name: u.full_name,
      static_id: u.static_id,
      role: u.role,
      status: u.status,
      created_at: u.created_at
    }));
  const transactions = db.transactions.filter((t) => t.user_id === agentId);
  const notifications = db.notifications
    .filter((n) => n.user_id === agentId)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  return sendOk(res, 'Agent dashboard loaded.', {
    profile: sanitizeUserPublic(req.user),
    agent_profile: profileExt,
    effective_terms: effectiveTerms,
    pkr_equivalent: req.user.credit_balance * creditRate,
    credit_rate_pkr: creditRate,
    min_withdrawal_credits: Number.parseInt(db.system_settings.get('agent_min_withdrawal_credits') || db.system_settings.get('min_withdrawal_credits') || '500', 10),
    per_admission_credits: agentTerms.per_admission_credits,
    first_month_fee_pct: agentTerms.commission_pct,
    course_package_commissions,
    target_packages: db.target_packages.filter((tp) => tp.is_active),
    payment_methods: db.payment_methods.filter((pm) => pm.is_active),
    subscriptions,
    referrals,
    transactions,
    notifications,
    unread_notifications_count: notifications.filter((n) => !n.is_read).length,
    tickets: db.support_tickets.filter((t) => t.user_id === agentId).sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)),
    updates: db.announcements_policies.filter((a) => a.is_active && (a.audience === 'ALL' || a.audience === 'AGENT')),
    portal_navigation: db.site_config.portal_navigation
  });
});

router.post('/agent/target-packages/activate', requireAuth, requireRole('AGENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'agt_pkg' }), (req, res) => {
  const pkgId = safePositiveInt(req.body?.package_id, 0);
  const pkg = db.target_packages.find((tp) => tp.id === pkgId && tp.is_active);
  if (!pkg) return sendErr(res, 'Target package not found.', 404);
  if (req.user.credit_balance < pkg.credit_cost) {
    return sendErr(res, `Insufficient credits. ${pkg.name} requires ${pkg.credit_cost} credits.`, 400);
  }
  atomicAdjustUserCredits({
    userId: req.user.id,
    delta: -pkg.credit_cost,
    txType: 'PACKAGE_ACTIVATION',
    amountPkr: pkg.credit_cost * getCreditRatePkr(),
    txReference: `PKG-${pkg.id}-${Date.now()}`,
    status: 'VERIFIED'
  });

  const monthKey = new Date().toISOString().slice(0, 7);
  const sub = {
    id: db.counters.subscription++,
    agent_id: req.user.id,
    package_id: pkg.id,
    month_key: monthKey,
    credits_paid: pkg.credit_cost,
    valid_admissions_count: 0,
    status: 'ACTIVE',
    activated_at: new Date().toISOString()
  };
  db.agent_target_subscriptions.unshift(sub);
  persistCmsState();
  return sendOk(res, `Activated ${pkg.name} (${pkg.min_admissions} admissions target).`, {
    subscription: { ...sub, package: pkg },
    credit_balance: req.user.credit_balance
  });
});

router.post('/agent/wallet/topup', requireAuth, requireRole('AGENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'agt_topup' }), (req, res) => {
  const amountPkr = safePositiveInt(req.body?.amount_pkr, 0, 500000);
  const txReference = sanitizeText(req.body?.tx_reference, 100);
  const paymentMethodId = safePositiveInt(req.body?.payment_method_id, 1, 999);
  const pm = db.payment_methods.find((m) => m.id === paymentMethodId && m.is_active);
  if (!pm) return sendErr(res, 'Selected payment method is invalid or inactive.', 400);
  if (!txReference) return sendErr(res, 'Transaction / TID reference is required.', 400);
  const dupRef = db.transactions.some(
    (t) =>
      ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type) &&
      t.status !== 'REJECTED' &&
      String(t.tx_reference || '').trim().toLowerCase() === txReference.toLowerCase()
  );
  if (dupRef) {
    return sendErr(res, `Duplicate transaction reference "${txReference}" already exists.`, 409, ['DUPLICATE_TX_REFERENCE']);
  }
  const effectiveAmount = amountPkr > 0 ? amountPkr : 5000;
  const creditsDelta = Math.floor(effectiveAmount / getCreditRatePkr());
  if (creditsDelta <= 0) return sendErr(res, `Minimum top-up amount is Rs. ${getCreditRatePkr()}.`, 400);
  const { tx } = atomicAdjustUserCredits({
    userId: req.user.id,
    delta: creditsDelta,
    txType: 'CREDIT_TOPUP',
    amountPkr: effectiveAmount,
    paymentMethodId: pm.id,
    txReference,
    status: 'PENDING'
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'DEPOSIT_SUBMITTED',
    summary: `Agent ${req.user.full_name} submitted top-up ${tx.tx_code} (Rs. ${effectiveAmount.toLocaleString()}).`,
    metadata: { tx_id: tx.id, creditsDelta }
  });
  persistCmsState();
  broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
  broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
  return sendOk(res, 'Top-up request submitted for admin credit verification.', tx, 201);
});

router.patch('/agent/banking', requireAuth, requireRole('AGENT', 'ADMIN'), requireDashboardFeature('AGENT', 'banking'), (req, res) => {
  let prof = db.agent_profiles.find((p) => p.user_id === req.user.id);
  if (!prof) {
    prof = { user_id: req.user.id, bank_verified: 0, preferred_target_package_id: null };
    db.agent_profiles.push(prof);
  }
  prof.bank_provider = sanitizeText(req.body?.bank_provider, 80);
  prof.account_title = sanitizeText(req.body?.account_title, 120);
  prof.iban_or_wallet = sanitizeText(req.body?.iban_or_wallet, 80);
  prof.branch_city = sanitizeText(req.body?.branch_city, 80);
  if (!prof.bank_provider || !prof.account_title || !prof.iban_or_wallet) {
    return sendErr(res, 'Bank/wallet provider, account title, and IBAN/number are required.', 400);
  }
  prof.bank_verified = 0; // Requires admin re-verification on change
  prof.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Banking details updated and queued for verification.', prof);
});

router.patch('/agent/profile', requireAuth, requireRole('AGENT', 'ADMIN'), (req, res) => {
  let prof = db.agent_profiles.find((p) => p.user_id === req.user.id);
  if (!prof) {
    prof = { user_id: req.user.id, bank_verified: 0, preferred_target_package_id: null };
    db.agent_profiles.push(prof);
  }
  if (typeof req.body?.full_name === 'string' && req.body.full_name.trim()) {
    req.user.full_name = sanitizeText(req.body.full_name, 120);
  }
  if (req.body?.phone && isValidPhone(req.body.phone)) {
    req.user.phone = sanitizeText(req.body.phone, 32);
  }
  if (req.body?.city) {
    req.user.city = sanitizeText(req.body.city, 80);
  }
  if (typeof req.body?.outreach_focus === 'string') {
    prof.outreach_focus = sanitizeText(req.body.outreach_focus, 160);
  }
  if (typeof req.body?.bio === 'string') {
    prof.bio = sanitizeText(req.body.bio, 600);
  }
  prof.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Professional profile saved.', { user: sanitizeUserPublic(req.user), agent_profile: prof });
});

router.post('/agent/withdraw', requireAuth, requireRole('AGENT', 'ADMIN'), requireDashboardFeature('AGENT', 'banking'), rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'agt_wdr' }), (req, res) => {
  if (req.user.hold_status === 'RISK_HOLD') {
    return sendErr(res, `Withdrawals are paused under Risk Review Hold (${req.user.hold_reason || 'Submit an appeal via Grievances'}).`, 403, ['RISK_HOLD']);
  }
  const lockKey = `wdr:${req.user.id}`;
  if (inFlightFinancialLocks.has(lockKey)) {
    return sendErr(res, 'Another withdrawal request is currently processing.', 409);
  }
  inFlightFinancialLocks.add(lockKey);
  try {
    const minCredits = Number.parseInt(db.system_settings.get('agent_min_withdrawal_credits') || db.system_settings.get('min_withdrawal_credits') || '500', 10);
    const credits = safePositiveInt(req.body?.credits, 0, req.user.credit_balance);
    if (credits <= 0 || credits < minCredits || credits > req.user.credit_balance) {
      return sendErr(res, `Minimum agent withdrawal is ${minCredits} credits and cannot exceed your balance (${req.user.credit_balance} Cr).`, 400);
    }
    const amountPkr = credits * getCreditRatePkr();
    const payoutDetails = sanitizeText(req.body?.payout_details, 140) || `WDR-${Date.now()}`;
    const { tx } = atomicAdjustUserCredits({
      userId: req.user.id,
      delta: -credits,
      txType: 'WITHDRAWAL',
      amountPkr,
      txReference: payoutDetails,
      status: 'PENDING'
    });
    // Deduct escrow balance immediately so user cannot double-withdraw
    req.user.credit_balance -= credits;
    recordWalletLedger({
      userId: req.user.id,
      accountBucket: 'COMMISSION_ACCOUNT',
      direction: 'DEBIT',
      amountPkr,
      creditsDelta: -credits,
      category: 'AGENT_WITHDRAWAL_REQUEST',
      referenceKey: tx.tx_code,
      note: `Agent withdrawal queued (${credits} Cr / Rs. ${amountPkr.toLocaleString()}).`
    });
    recordSystemActivity({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      eventType: 'WITHDRAWAL_REQUESTED',
      summary: `Agent ${req.user.full_name} requested payout ${tx.tx_code} (Rs. ${amountPkr.toLocaleString()}).`,
      metadata: { tx_id: tx.id, credits }
    });
    persistCmsState();
    emitWalletRefresh(req.user.id, { tx_code: tx.tx_code });
    broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
    broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
    return sendOk(res, 'Withdrawal request queued for Admin payout.', { tx, credit_balance: req.user.credit_balance }, 201);
  } finally {
    inFlightFinancialLocks.delete(lockKey);
  }
});

// ─── FACULTY & INSTRUCTOR PORTAL ROUTES ──────────────────────────────────────

router.get('/faculty/dashboard', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const modules = db.course_modules_assignments.map((m) => ({
    ...m,
    course_title: findCourseById(m.course_id)?.title || ''
  }));
  const submissions = db.assignment_submissions.map((s) => {
    const stu = findUserById(s.student_id);
    const mod = db.course_modules_assignments.find((m) => m.id === s.module_id);
    return {
      ...s,
      student_name: stu?.full_name || 'Student',
      student_static_id: stu?.static_id || 'PENDING',
      module_title: mod?.module_title || 'Module',
      course_title: mod ? (findCourseById(mod.course_id)?.title || '') : ''
    };
  });
  const notifications = db.notifications
    .filter((n) => n.user_id === req.user.id)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return sendOk(res, 'Instructor portal loaded.', {
    profile: sanitizeUserPublic(req.user),
    courses: db.courses.filter((c) => c.is_active),
    modules,
    submissions,
    notifications,
    dashboard_config: db.dashboard_configs?.FACULTY || null,
    tickets: db.support_tickets.filter((t) => t.user_id === req.user.id).sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
  });
});

router.post('/faculty/modules', requireAuth, requireRole('FACULTY', 'ADMIN'), requireDashboardFeature('FACULTY', 'modules'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Publishing or modifying modules is restricted while under suspension. You may view your suspension notice and submit an appeal.', 403, ['TEACHER_SUSPENDED']);
  }
  const courseId = safePositiveInt(req.body?.course_id, 0, 999);
  const course = findCourseById(courseId);
  const moduleTitle = sanitizeText(req.body?.module_title, 180);
  if (!course || !moduleTitle) {
    return sendErr(res, 'Select a valid course and enter a module/assignment title.', 400);
  }
  const mod = {
    id: db.counters.module++,
    course_id: course.id,
    module_title: moduleTitle,
    notes_file_path: sanitizeText(req.body?.notes_file_path, 180) || 'module_notes.pdf',
    due_date: sanitizeText(req.body?.due_date, 40) || new Date(Date.now() + 7 * 86400 * 1000).toISOString()
  };
  db.course_modules_assignments.unshift(mod);
  persistCmsState();
  return sendOk(res, 'Module and assignment published to enrolled students.', { ...mod, course_title: course.title }, 201);
});

router.delete('/faculty/modules/:id', requireAuth, requireRole('FACULTY', 'ADMIN'), requireDashboardFeature('FACULTY', 'modules'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Deleting course modules is restricted while under suspension.', 403, ['TEACHER_SUSPENDED']);
  }
  const idx = db.course_modules_assignments.findIndex((m) => m.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Module not found.', 404);
  const [removed] = db.course_modules_assignments.splice(idx, 1);
  deleteModuleCascade(removed.id);
  persistCmsState();
  return sendOk(res, `Module "${removed.module_title}" removed.`);
});

router.post('/faculty/submissions/:id/grade', requireAuth, requireRole('FACULTY', 'ADMIN'), requireDashboardFeature('FACULTY', 'modules'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Grading submissions is restricted while under suspension.', 403, ['TEACHER_SUSPENDED']);
  }
  const sub = db.assignment_submissions.find((s) => s.id === Number(req.params.id));
  if (!sub) return sendErr(res, 'Submission not found.', 404);
  const score = Math.min(100, Math.max(0, safePositiveInt(req.body?.score, 0, 100)));
  sub.score = score;
  sub.status = 'GRADED';
  const mod = db.course_modules_assignments.find((m) => m.id === sub.module_id);
  pushNotification({
    userId: sub.student_id,
    notifType: 'PERFORMANCE',
    title: `Assignment Graded: ${score}%`,
    message: `Instructor graded your submission (${sub.file_path}) for "${mod?.module_title || 'Course Module'}" with ${score}%.`,
    requiresAction: false,
    createdBy: req.user.id
  });
  persistCmsState();
  return sendOk(res, `Submission graded (${score}%).`, sub);
});

// ─── MEMBER SUPPORT TICKETS (ALL AUTHENTICATED ROLES) ─────────────────────────

router.get('/tickets', requireAuth, (req, res) => {
  const list = req.user.role === 'ADMIN'
    ? db.support_tickets
    : db.support_tickets.filter((t) => t.user_id === req.user.id);
  const enriched = [...list]
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at))
    .map((t) => {
      const owner = findUserById(t.user_id);
      return {
        ...t,
        user_name: owner?.full_name || 'Member',
        user_static_id: owner?.static_id || 'MEMBER'
      };
    });
  return sendOk(res, 'Support tickets loaded.', enriched);
});

router.post('/tickets', requireAuth, rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'tkt_new' }), (req, res) => {
  const subject = sanitizeText(req.body?.subject, 160);
  const body = sanitizeText(req.body?.message, 1500);
  const category = ['GENERAL', 'ADMISSIONS', 'FEES_CREDITS', 'TECHNICAL', 'BATCH_SCHEDULE', 'JOBS'].includes(req.body?.category)
    ? req.body.category
    : 'GENERAL';
  const priority = ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(req.body?.priority)
    ? req.body.priority
    : 'NORMAL';

  if (!subject || !body) {
    return sendErr(res, 'Ticket subject and message are required.', 400);
  }
  const now = new Date().toISOString();
  const ticket = {
    id: db.counters.ticket++,
    ticket_code: `TKT-${1000 + db.counters.ticket}`,
    user_id: req.user.id,
    user_role: req.user.role,
    category,
    subject,
    priority,
    status: 'OPEN',
    messages: [
      {
        id: db.counters.ticketMsg++,
        sender_id: req.user.id,
        sender_name: req.user.full_name,
        sender_role: req.user.role,
        body,
        created_at: now
      }
    ],
    created_at: now,
    updated_at: now
  };
  db.support_tickets.unshift(ticket);
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'TICKET_CREATED',
    summary: `Support Ticket ${ticket.ticket_code} opened by ${req.user.full_name}: ${ticket.subject}.`,
    metadata: { ticket_id: ticket.id, ticket_code: ticket.ticket_code }
  });
  persistCmsState();
  broadcastToUser(req.user.id, 'ticket:updated', { ticket });
  broadcastToRole('ADMIN', 'ticket:updated', { ticket });
  return sendOk(res, `Support ticket ${ticket.ticket_code} opened.`, {
    ...ticket,
    user_name: req.user.full_name,
    user_static_id: req.user.static_id
  }, 201);
});

router.post('/tickets/:id/reply', requireAuth, rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'tkt_rep' }), (req, res) => {
  const ticket = db.support_tickets.find((t) => t.id === Number(req.params.id));
  if (!ticket) return sendErr(res, 'Ticket not found.', 404);
  if (ticket.user_id !== req.user.id && req.user.role !== 'ADMIN') {
    return sendErr(res, 'You do not have permission to reply to this ticket.', 403);
  }
  const body = sanitizeText(req.body?.message, 1500);
  if (!body) return sendErr(res, 'Reply message cannot be empty.', 400);
  const now = new Date().toISOString();
  ticket.messages.push({
    id: db.counters.ticketMsg++,
    sender_id: req.user.id,
    sender_name: req.user.full_name,
    sender_role: req.user.role,
    body,
    created_at: now
  });
  if (req.user.role === 'ADMIN') {
    if (ticket.status === 'OPEN' || ticket.status === 'WAITING_ADMIN') ticket.status = 'WAITING_CUSTOMER';
    pushNotification({
      userId: ticket.user_id,
      notifType: 'INQUIRY',
      title: `Support Reply on ${ticket.ticket_code}`,
      message: `${req.user.full_name}: ${body.slice(0, 140)}`,
      requiresAction: true,
      createdBy: req.user.id
    });
  } else if (ticket.status === 'WAITING_CUSTOMER') {
    ticket.status = 'WAITING_ADMIN';
  }
  ticket.updated_at = now;
  persistCmsState();
  broadcastToUser(ticket.user_id, 'ticket:updated', { ticket });
  broadcastToRole('ADMIN', 'ticket:updated', { ticket });
  return sendOk(res, 'Reply added to ticket.', ticket, 201);
});

router.patch('/tickets/:id/status', requireAuth, requireRole('ADMIN'), (req, res) => {
  const ticket = db.support_tickets.find((t) => t.id === Number(req.params.id));
  if (!ticket) return sendErr(res, 'Ticket not found.', 404);
  const status = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'WAITING_ADMIN', 'RESOLVED', 'CLOSED'].includes(req.body?.status) ? req.body.status : null;
  if (!status) return sendErr(res, 'Invalid ticket status.', 400);
  ticket.status = status;
  ticket.updated_at = new Date().toISOString();
  pushNotification({
    userId: ticket.user_id,
    notifType: 'SUPPORT_RESPONSE',
    title: `Ticket ${ticket.ticket_code} Status: ${status}`,
    message: `Your support ticket "${ticket.subject}" was updated to ${status}.`,
    requiresAction: status === 'WAITING_CUSTOMER',
    createdBy: req.user.id
  });
  persistCmsState();
  broadcastToUser(ticket.user_id, 'ticket:updated', { ticket });
  broadcastToRole('ADMIN', 'ticket:updated', { ticket });
  return sendOk(res, `Ticket ${ticket.ticket_code} marked ${status}.`, ticket);
});

// ─── PERFORMANCE, INQUIRY & ACTION NOTIFICATIONS (STUDENTS & AGENTS) ─────────

router.get('/notifications', requireAuth, (req, res) => {
  const list = (req.user.role === 'ADMIN'
    ? db.notifications
    : db.notifications.filter((n) => n.user_id === req.user.id))
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map((n) => {
      const targetUser = findUserById(n.user_id);
      return {
        ...n,
        user_name: targetUser?.full_name || 'Member',
        user_static_id: targetUser?.static_id || 'MEMBER',
        user_role: targetUser?.role || 'STUDENT'
      };
    });
  return sendOk(res, 'Notifications loaded.', list);
});

router.post('/notifications/:id/read', requireAuth, (req, res) => {
  const n = db.notifications.find((item) => item.id === Number(req.params.id));
  if (!n) return sendErr(res, 'Notification not found.', 404);
  if (n.user_id !== req.user.id && req.user.role !== 'ADMIN') {
    return sendErr(res, 'Not authorized to update this notification.', 403);
  }
  n.is_read = 1;
  persistCmsState();
  return sendOk(res, 'Notification marked as read.', n);
});

router.post('/notifications/read-all', requireAuth, (req, res) => {
  let updated = 0;
  for (const n of db.notifications) {
    if (n.user_id === req.user.id && !n.is_read) {
      n.is_read = 1;
      updated += 1;
    }
  }
  if (updated > 0) persistCmsState();
  return sendOk(res, `Marked ${updated} notifications as read.`, { updated });
});

router.post('/admin/notifications', requireAdminPermission('campaigns', 'create'), (req, res) => {
  const targetScope = ['USER', 'ALL_STUDENTS', 'ALL_AGENTS', 'ALL'].includes(req.body?.target_scope) ? req.body.target_scope : 'USER';
  const notifType = ['PERFORMANCE', 'INFO_REQUIRED', 'INQUIRY', 'ANNOUNCEMENT'].includes(req.body?.notif_type)
    ? req.body.notif_type
    : 'PERFORMANCE';
  const title = sanitizeText(req.body?.title, 180);
  const message = sanitizeText(req.body?.message, 800);
  const requiresAction = Boolean(req.body?.requires_action || notifType === 'INFO_REQUIRED' || notifType === 'INQUIRY');

  if (!title || !message) {
    return sendErr(res, 'Notification title and message are required.', 400);
  }

  let recipients = [];
  if (targetScope === 'ALL_STUDENTS') {
    recipients = db.users.filter((u) => u.role === 'STUDENT' && u.status === 'ACTIVE');
  } else if (targetScope === 'ALL_AGENTS') {
    recipients = db.users.filter((u) => u.role === 'AGENT' && u.status === 'ACTIVE');
  } else if (targetScope === 'ALL') {
    recipients = db.users.filter((u) => (u.role === 'STUDENT' || u.role === 'AGENT') && u.status === 'ACTIVE');
  } else {
    const u = findUserById(req.body?.target_user_id);
    if (!u || (u.role !== 'STUDENT' && u.role !== 'AGENT')) {
      return sendErr(res, 'Select a valid active student or agent recipient.', 404);
    }
    recipients = [u];
  }

  const created = recipients.map((u) =>
    pushNotification({
      userId: u.id,
      notifType,
      title,
      message,
      requiresAction,
      createdBy: req.user.id
    })
  );
  persistCmsState();
  appendAuditLog({
    actorId: req.user.id,
    action: 'ADMIN_NOTIFICATION_SENT',
    targetTable: 'notifications',
    targetId: targetScope,
    details: { count: created.length, notif_type: notifType, title },
    ipAddress: req.ip
  });
  return sendOk(res, `Sent ${notifType} notification to ${created.length} recipient(s).`, created, 201);
});

// ─── SUPERADMIN CONTROL CENTRE ───────────────────────────────────────────────

router.get('/admin/overview', requireAdminPermission('dashboard', 'view'), (req, res) => {
  const settings = Object.fromEntries(db.system_settings.entries());
  const verifications = db.users
    .filter((u) => u.role === 'STUDENT' || u.role === 'AGENT')
    .map((u) => {
      const doc = db.identity_documents.find((d) => d.user_id === u.id) || null;
      return {
        ...sanitizeUserPublic(u),
        identity_document: doc
      };
    });

  const students = db.users
    .filter((u) => u.role === 'STUDENT')
    .map((u) => ({
      ...sanitizeUserPublic(u),
      enrollments: db.enrollments.filter((e) => e.student_id === u.id).map((e) => ({
        ...e,
        course_title: findCourseById(e.course_id)?.title || ''
      }))
    }));

  const agents = db.users
    .filter((u) => u.role === 'AGENT')
    .map((u) => ({
      ...sanitizeUserPublic(u),
      agent_profile: db.agent_profiles.find((p) => p.user_id === u.id) || null,
      referral_count: db.users.filter((x) => x.referred_by_user_id === u.id).length,
      subscription: db.agent_target_subscriptions.find((s) => s.agent_id === u.id && s.status === 'ACTIVE') || null
    }));

  const allUsers = db.users.map((u) => sanitizeUserPublic(u));

  return sendOk(res, 'Admin control centre loaded.', {
    settings,
    site_config: db.site_config,
    integrations: db.integrations,
    users: allUsers,
    verifications,
    students,
    agents,
    courses: db.courses.map((c) => ({
      ...c,
      packages: db.course_packages.filter((p) => p.course_id === c.id)
    })),
    reviews: db.course_reviews.map((r) => ({
      ...r,
      course_title: findCourseById(r.course_id)?.title || '',
      student_name: findUserById(r.student_id)?.full_name || ''
    })),
    payment_methods: [...db.payment_methods].sort((a, b) => (Number(a.sort_order || 99) - Number(b.sort_order || 99)) || (a.id - b.id)),
    transactions: db.transactions.map((t) => ({
      ...t,
      user_name: findUserById(t.user_id)?.full_name || '',
      user_static_id: findUserById(t.user_id)?.static_id || ''
    })),
    lectures: db.lectures.map((l) => ({
      ...l,
      course_title: findCourseById(l.course_id)?.title || ''
    })),
    upcoming_batches: db.upcoming_batches.map((b) => ({
      ...b,
      course_title: findCourseById(b.course_id)?.title || ''
    })),
    announcements: db.announcements_policies,
    faculty: db.faculty_directory,
    certificates: db.certificates.map((c) => ({
      ...c,
      student_name: findUserById(c.student_id)?.full_name || '',
      student_static_id: findUserById(c.student_id)?.static_id || '',
      course_title: findCourseById(c.course_id)?.title || ''
    })),
    admin_profile: sanitizeUserPublic(req.user),
    media_library: db.media_library.map((m) => ({
      ...m,
      course_title: findCourseById(m.course_id)?.title || 'General Media'
    })),
    jobs: db.job_opportunities.map((j) => ({
      ...j,
      course_title: findCourseById(j.course_id)?.title || 'Institute Program',
      applicant_count: db.job_applications.filter((a) => a.job_id === j.id).length
    })),
    job_applications: db.job_applications.map((a) => {
      const stu = findUserById(a.student_id);
      const job = db.job_opportunities.find((j) => j.id === a.job_id);
      return {
        ...a,
        student_name: stu?.full_name || 'Student',
        student_static_id: stu?.static_id || 'PENDING',
        student_email: stu?.email || '',
        job_title: job?.title || 'Opportunity',
        company: job?.company || '',
        course_title: job ? (findCourseById(job.course_id)?.title || '') : ''
      };
    }),
    tickets: db.support_tickets
      .map((t) => {
        const owner = findUserById(t.user_id);
        return {
          ...t,
          user_name: owner?.full_name || 'Member',
          user_static_id: owner?.static_id || 'MEMBER'
        };
      })
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)),
    target_packages: db.target_packages,
    notifications: db.notifications
      .slice()
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 40)
      .map((n) => {
        const owner = findUserById(n.user_id);
        return {
          ...n,
          user_name: owner?.full_name || 'Member',
          user_static_id: owner?.static_id || 'MEMBER',
          user_role: owner?.role || 'STUDENT'
        };
      }),
    inquiries: db.contact_inquiries,
    newsletter_subscribers: db.newsletter_subscribers,
    referral_codes: db.referral_codes,
    audit_logs: db.audit_logs.slice(0, 50)
  });
});

router.get('/admin/profile', requireAuth, requireRole('ADMIN'), (req, res) => {
  return sendOk(res, 'Admin profile loaded.', {
    profile: sanitizeUserPublic(req.user),
    env_password_locked: Boolean((process.env.ADMIN_PASSCODE || '').trim())
  });
});

const handleAdminProfileUpdate = (req, res) => {
  const b = req.body || {};
  if (typeof b.full_name === 'string' && b.full_name.trim()) {
    req.user.full_name = sanitizeText(b.full_name, 120);
  }
  if (typeof b.short_bio === 'string') {
    req.user.short_bio = sanitizeText(b.short_bio, 300);
  }
  if (typeof b.phone === 'string' && b.phone.trim()) {
    if (!isValidPhone(b.phone)) return sendErr(res, 'Enter a valid phone number.', 400);
    req.user.phone = sanitizeText(b.phone, 32);
  }
  if (typeof b.dp_url === 'string') {
    const cleanDp = safeHttpOrUploadUrl(b.dp_url, 400);
    if (b.dp_url.trim() && !cleanDp) {
      return sendErr(res, 'Invalid display picture URL.', 400);
    }
    req.user.dp_url = cleanDp;
  }
  if (typeof b.email === 'string' && b.email.trim()) {
    const email = sanitizeText(b.email, 160).toLowerCase();
    if (!isValidEmail(email)) return sendErr(res, 'Enter a valid email address.', 400);
    if (db.users.some((u) => u.id !== req.user.id && u.email.toLowerCase() === email)) {
      return sendErr(res, 'Email is already in use by another account.', 409);
    }
    req.user.email = email;
  }

  let passwordUpdated = false;
  if (typeof b.new_password === 'string' && b.new_password.length > 0) {
    if ((process.env.ADMIN_PASSCODE || '').trim()) {
      return sendErr(res, 'Admin password is locked by the ADMIN_PASSCODE environment variable on this host.', 400);
    }
    const curPass = typeof b.current_password === 'string' ? b.current_password : '';
    if (!curPass || !req.user.password_hash || !verifyPassword(curPass, req.user.password_hash)) {
      return sendErr(res, 'Current password is incorrect.', 401);
    }
    if (b.new_password.length < 6 || b.new_password.length > 128) {
      return sendErr(res, 'New password must be between 6 and 128 characters.', 400);
    }
    req.user.password_hash = hashPassword(b.new_password);
    passwordUpdated = true;
  }

  req.user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: passwordUpdated ? 'ADMIN_PROFILE_AND_PASSWORD_UPDATED' : 'ADMIN_PROFILE_UPDATED',
    targetTable: 'users',
    targetId: req.user.id,
    details: { full_name: req.user.full_name },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, passwordUpdated ? 'Admin profile and password updated.' : 'Admin profile updated.', {
    profile: sanitizeUserPublic(req.user)
  });
};

router.patch('/admin/profile', requireAuth, requireRole('ADMIN'), handleAdminProfileUpdate);
router.post('/admin/profile', requireAuth, requireRole('ADMIN'), handleAdminProfileUpdate);
router.put('/admin/profile', requireAuth, requireRole('ADMIN'), handleAdminProfileUpdate);

router.post('/admin/verifications/:id/approve', requireAdminPermission('students', 'approve'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'Applicant not found.', 404);
  if (!user.static_id) {
    user.static_id = nextStaticIdForRole(user.role);
  }
  user.status = 'ACTIVE';
  user.updated_at = new Date().toISOString();

  const doc = db.identity_documents.find((d) => d.user_id === user.id);
  if (doc) {
    doc.verified_by = req.user.id;
    doc.verified_at = new Date().toISOString();
  }

  if (user.referred_by_code_id && !user.promo_bonus_awarded) {
    const code = db.referral_codes.find((c) => c.id === user.referred_by_code_id);
    if (code) {
      code.used_count += 1;
      user.promo_bonus_awarded = true;
      if (code.bonus_credits > 0) {
        atomicAdjustUserCredits({
          userId: user.id,
          delta: code.bonus_credits,
          txType: 'ADMIN_ADJUSTMENT',
          amountPkr: code.bonus_credits * getCreditRatePkr(),
          txReference: `SIGNUP-BONUS-${code.code}`,
          status: 'VERIFIED',
          reviewedBy: req.user.id
        });
      }
    }
  }

  // Attribute admission & first-month fee commission to referring active Agent or Student
  awardReferralCommissionsOnApproval(user, { actorId: req.user.id });

  pushNotification({
    userId: user.id,
    notifType: 'ANNOUNCEMENT',
    title: `Static ID Issued: ${user.static_id}`,
    message: `Your identity review is approved! Your permanent Institute ID is ${user.static_id}.`,
    requiresAction: false,
    createdBy: req.user.id
  });

  appendAuditLog({
    actorId: req.user.id,
    action: 'APPROVE_AND_ISSUE_ID',
    targetTable: 'users',
    targetId: user.id,
    details: { static_id: user.static_id },
    ipAddress: req.ip
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'USER_VERIFIED',
    summary: `Approved ${user.full_name} (${user.role}) and issued ${user.static_id}.`,
    metadata: { user_id: user.id, static_id: user.static_id }
  });
  persistCmsState();
  emitWalletRefresh(user.id);
  if (user.referred_by_user_id) {
    emitWalletRefresh(user.referred_by_user_id);
    broadcastToUser(user.referred_by_user_id, 'agent:referral', { student_id: user.id, static_id: user.static_id, full_name: user.full_name });
  }

  return sendOk(res, `Approved and issued Static ID ${user.static_id}.`, { user: sanitizeUserPublic(user) });
});

router.post('/admin/verifications/:id/reject', requireAdminPermission('students', 'approve'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'Applicant not found.', 404);
  if (user.role === 'ADMIN') return sendErr(res, 'Cannot reject primary Admin account.', 400);
  user.status = 'REJECTED';
  user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: 'REJECT_APPLICATION',
    targetTable: 'users',
    targetId: user.id,
    details: {},
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Application marked as rejected.', { user: sanitizeUserPublic(user) });
});

function parseLineList(val, maxItems = 25, maxLen = 200) {
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeText(String(item || ''), maxLen)).filter(Boolean).slice(0, maxItems);
  }
  if (typeof val === 'string') {
    return val
      .split(/\r?\n|\|/)
      .map((item) => sanitizeText(item, maxLen))
      .filter(Boolean)
      .slice(0, maxItems);
  }
  return null;
}

router.patch('/admin/courses/:id', requireAdminPermission('courses', 'edit'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  if (typeof req.body?.title === 'string' && req.body.title.trim()) course.title = sanitizeText(req.body.title, 160);
  if (typeof req.body?.title_ur === 'string') course.title_ur = sanitizeText(req.body.title_ur, 200);
  if (typeof req.body?.description === 'string') course.description = sanitizeText(req.body.description, 600);
  if (typeof req.body?.description_ur === 'string') course.description_ur = sanitizeText(req.body.description_ur, 800);
  if (typeof req.body?.target_audience === 'string') course.target_audience = sanitizeText(req.body.target_audience, 300);
  if (typeof req.body?.target_audience_ur === 'string') course.target_audience_ur = sanitizeText(req.body.target_audience_ur, 400);
  const parsedBenefits = parseLineList(req.body?.benefits, 20, 220);
  if (parsedBenefits !== null) course.benefits = parsedBenefits;
  const parsedBenefitsUr = parseLineList(req.body?.benefits_ur, 20, 260);
  if (parsedBenefitsUr !== null) course.benefits_ur = parsedBenefitsUr;
  if (typeof req.body?.seo_title === 'string') course.seo_title = sanitizeText(req.body.seo_title, 160);
  if (typeof req.body?.seo_description === 'string') course.seo_description = sanitizeText(req.body.seo_description, 320);
  if (typeof req.body?.seo_keywords === 'string') course.seo_keywords = sanitizeText(req.body.seo_keywords, 240);
  if (typeof req.body?.thumbnail_url === 'string') {
    const rawThumb = req.body.thumbnail_url.trim();
    if (!rawThumb) {
      course.thumbnail_url = db.courses[0].thumbnail_url;
    } else {
      const safeThumb = safeHttpOrUploadUrl(rawThumb, 500);
      if (!safeThumb) return sendErr(res, 'Invalid course thumbnail URL. Upload an image or use an https:// URL.', 400);
      course.thumbnail_url = safeThumb;
    }
  }
  if (typeof req.body?.feature_video_url === 'string') {
    const rawFv = req.body.feature_video_url.trim();
    if (!rawFv) {
      course.feature_video_url = '';
    } else {
      const safeFv = safeHttpOrUploadUrl(rawFv, 500);
      if (!safeFv) return sendErr(res, 'Invalid course feature video URL. Upload an MP4/WebM video or use an https:// URL.', 400);
      course.feature_video_url = safeFv;
    }
  }
  if (typeof req.body?.policy_video_url === 'string') {
    const rawPv = req.body.policy_video_url.trim();
    if (!rawPv) {
      course.policy_video_url = '';
    } else {
      const safePv = safeHttpOrUploadUrl(rawPv, 500);
      if (!safePv) return sendErr(res, 'Invalid course policy video URL. Upload an MP4/WebM video or use an https:// URL.', 400);
      course.policy_video_url = safePv;
    }
  }
  if (req.body?.rating !== undefined) {
    const r = Number(req.body.rating);
    if (Number.isFinite(r) && r >= 1 && r <= 5) course.rating = Math.round(r * 10) / 10;
  }
  for (const flag of ['show_stars', 'online_day', 'online_night', 'physical_day', 'physical_evening', 'is_active']) {
    if (req.body?.[flag] !== undefined) course[flag] = req.body[flag] ? 1 : 0;
  }
  persistCmsState();
  return sendOk(res, 'Course updated.', course);
});

router.post('/admin/courses/:id/packages', requireAdminPermission('courses', 'edit'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  const tierName = sanitizeText(req.body?.tier_name, 80);
  if (!tierName) return sendErr(res, 'Tier name is required.', 400);
  const feePkr = safePositiveInt(req.body?.fee_pkr, 12000, 500000);
  const pkg = {
    id: db.counters.package++,
    course_id: course.id,
    tier_name: tierName,
    tier_name_ur: sanitizeText(req.body?.tier_name_ur, 120),
    fee_pkr: feePkr,
    duration_summary: sanitizeText(req.body?.duration_summary, 120) || '8 Weeks',
    description: sanitizeText(req.body?.description, 400) || 'Practical curriculum and mentor feedback.',
    features: parseLineList(req.body?.features, 20, 180) || ['Core Curriculum', 'Certificate Access'],
    features_ur: parseLineList(req.body?.features_ur, 20, 220) || [],
    is_featured: req.body?.is_featured ? 1 : 0,
    sort_order: safePositiveInt(req.body?.sort_order, db.course_packages.length + 1, 999),
    is_archived: 0,
    is_active: 1
  };
  db.course_packages.push(pkg);
  persistCmsState();
  return sendOk(res, `Added tier "${pkg.tier_name}" to ${course.title}.`, pkg, 201);
});

router.patch('/admin/packages/:id', requireAdminPermission('courses', 'edit'), (req, res) => {
  const pkg = findPackageById(req.params.id);
  if (!pkg) return sendErr(res, 'Package not found.', 404);
  if (req.body?.fee_pkr !== undefined) pkg.fee_pkr = safePositiveInt(req.body.fee_pkr, pkg.fee_pkr, 500000);
  if (typeof req.body?.tier_name === 'string' && req.body.tier_name.trim()) pkg.tier_name = sanitizeText(req.body.tier_name, 80);
  if (typeof req.body?.tier_name_ur === 'string') pkg.tier_name_ur = sanitizeText(req.body.tier_name_ur, 120);
  if (typeof req.body?.duration_summary === 'string') pkg.duration_summary = sanitizeText(req.body.duration_summary, 120);
  if (typeof req.body?.description === 'string') pkg.description = sanitizeText(req.body.description, 400);
  if (req.body?.is_featured !== undefined) pkg.is_featured = req.body.is_featured ? 1 : 0;
  if (req.body?.sort_order !== undefined) pkg.sort_order = safePositiveInt(req.body.sort_order, pkg.sort_order || 1, 999);
  if (req.body?.is_active !== undefined) pkg.is_active = req.body.is_active ? 1 : 0;
  const parsedFeatures = parseLineList(req.body?.features, 20, 180);
  if (parsedFeatures !== null) pkg.features = parsedFeatures;
  const parsedFeaturesUr = parseLineList(req.body?.features_ur, 20, 220);
  if (parsedFeaturesUr !== null) pkg.features_ur = parsedFeaturesUr;
  persistCmsState();
  return sendOk(res, 'Package updated.', pkg);
});

router.post('/admin/packages/:id/archive', requireAdminPermission('courses', 'edit'), (req, res) => {
  const pkg = findPackageById(req.params.id);
  if (!pkg) return sendErr(res, 'Package tier not found.', 404);
  const siblingCount = db.course_packages.filter((p) => p.course_id === pkg.course_id && p.is_active && !p.is_archived && p.id !== pkg.id).length;
  if (siblingCount < 1) {
    return sendErr(res, 'Each course must keep at least 1 active pricing tier.', 400);
  }
  pkg.is_archived = 1;
  pkg.is_active = 0;
  persistCmsState();
  return sendOk(res, `Tier "${pkg.tier_name}" archived.`, pkg);
});

router.post('/admin/packages/:id/restore', requireAdminPermission('courses', 'restore'), (req, res) => {
  const pkg = findPackageById(req.params.id);
  if (!pkg) return sendErr(res, 'Package tier not found.', 404);
  pkg.is_archived = 0;
  pkg.is_active = 1;
  persistCmsState();
  return sendOk(res, `Tier "${pkg.tier_name}" restored.`, pkg);
});

router.delete('/admin/packages/:id', requireAdminPermission('courses', 'delete'), (req, res) => {
  const idx = db.course_packages.findIndex((p) => p.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Package tier not found.', 404);
  const pkg = db.course_packages[idx];
  const siblingCount = db.course_packages.filter((p) => p.course_id === pkg.course_id && p.is_active).length;
  if (siblingCount <= 1) {
    return sendErr(res, 'Each course must keep at least 1 active pricing tier.', 400);
  }
  db.course_packages.splice(idx, 1);
  persistCmsState();
  return sendOk(res, `Tier "${pkg.tier_name}" removed.`);
});

router.patch('/admin/reviews/:id', requireAdminPermission('courses', 'edit'), (req, res) => {
  const review = db.course_reviews.find((r) => r.id === Number(req.params.id));
  if (!review) return sendErr(res, 'Review not found.', 404);
  review.is_published = req.body?.is_published ? 1 : 0;
  recalculateCourseRating(review.course_id);
  persistCmsState();
  return sendOk(res, 'Review moderation updated.', review);
});

router.post('/admin/users/:id/credits', requireAdminPermission('finance', 'edit'), (req, res) => {
  const delta = Number.parseInt(String(req.body?.delta || 0), 10);
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100000) {
    return sendErr(res, 'Provide a valid non-zero credit adjustment.', 400);
  }
  try {
    const { user, tx } = atomicAdjustUserCredits({
      userId: Number(req.params.id),
      delta,
      txType: 'ADMIN_ADJUSTMENT',
      amountPkr: Math.abs(delta) * getCreditRatePkr(),
      txReference: sanitizeText(req.body?.note, 80) || 'ADMIN-MANUAL',
      status: 'VERIFIED',
      reviewedBy: req.user.id
    });
    recordWalletLedger({
      userId: user.id,
      accountBucket: 'CREDIT_WALLET',
      direction: delta > 0 ? 'CREDIT' : 'DEBIT',
      amountPkr: Math.abs(delta) * getCreditRatePkr(),
      creditsDelta: delta,
      category: 'ADMIN_CREDIT_ADJUSTMENT',
      referenceKey: tx.tx_code,
      note: tx.tx_reference || 'Admin manual credit adjustment'
    });
    const settled = delta > 0 ? (settleOutstandingObligationsForUser(user.id, req.user.id).settled || []) : [];
    appendAuditLog({
      actorId: req.user.id,
      action: 'ADMIN_CREDIT_ADJUSTMENT',
      targetTable: 'users',
      targetId: user.id,
      details: { delta, new_balance: user.credit_balance, settled_obligations: settled.length },
      ipAddress: req.ip
    });
    recordSystemActivity({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      eventType: 'ADMIN_CREDIT_ADJUSTMENT',
      summary: `Admin adjusted ${user.full_name} credits by ${delta > 0 ? '+' : ''}${delta} Cr.`,
      metadata: { user_id: user.id, delta }
    });
    persistCmsState();
    emitWalletRefresh(user.id, { tx_code: tx.tx_code });
    broadcastToUser(user.id, 'tx:updated', { transaction: tx });
    broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
    return sendOk(res, 'Credit balance adjusted.', { user: sanitizeUserPublic(user), tx, settled_obligations: settled });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/transactions/:id/review', requireAdminPermission('finance', 'approve'), (req, res) => {
  const txId = Number(req.params.id);
  const lockKey = `tx:${txId}`;
  if (inFlightFinancialLocks.has(lockKey)) {
    return sendErr(res, 'Transaction review already in progress.', 409);
  }
  inFlightFinancialLocks.add(lockKey);
  try {
    const tx = db.transactions.find((t) => t.id === txId);
    if (!tx) return sendErr(res, 'Transaction not found.', 404);
    if (tx.status !== 'PENDING') return sendErr(res, 'Transaction has already been reviewed.', 409);
    const approve = Boolean(req.body?.approve);
    const user = findUserById(tx.user_id);
    if (!user) return sendErr(res, 'Account linked to transaction not found.', 404);

    tx.status = approve ? 'VERIFIED' : 'REJECTED';
    tx.reviewed_by = req.user.id;
    let settledObligations = [];

    if (approve && tx.tx_type === 'CREDIT_TOPUP' && tx.credits_delta > 0) {
      user.credit_balance += tx.credits_delta;
      recordWalletLedger({
        userId: user.id,
        accountBucket: 'CREDIT_WALLET',
        direction: 'CREDIT',
        amountPkr: tx.amount_pkr,
        creditsDelta: tx.credits_delta,
        category: 'CREDIT_TOPUP_APPROVED',
        referenceKey: tx.tx_code,
        note: `Verified deposit ${tx.tx_reference} (+${tx.credits_delta} credits).`
      });
      pushNotification({
        userId: user.id,
        notifType: 'PERFORMANCE',
        title: `Top-Up Verified (+${tx.credits_delta} Credits)`,
        message: `Your payment receipt (${tx.tx_code} / ${tx.tx_reference}) has been approved. +${tx.credits_delta} credits added to your wallet.`,
        requiresAction: false,
        createdBy: req.user.id
      });
      settledObligations = settleOutstandingObligationsForUser(user.id, req.user.id).settled || [];
    } else if (approve && tx.tx_type === 'PREPAID_TUITION_DEPOSIT' && Number(tx.amount_pkr || 0) > 0) {
      user.prepaid_fee_pkr = Number(user.prepaid_fee_pkr || 0) + Number(tx.amount_pkr || 0);
      for (const wf of db.weekly_fee_schedules || []) {
        if (wf.student_id === user.id) recomputeWeeklyFeeSchedule(wf, user);
      }
      recordWalletLedger({
        userId: user.id,
        accountBucket: 'COURSE_PREPAID',
        direction: 'CREDIT',
        amountPkr: tx.amount_pkr,
        creditsDelta: 0,
        category: 'PREPAID_TUITION_APPROVED',
        referenceKey: tx.tx_code,
        note: `Verified course prepaid deposit ${tx.tx_reference} (+Rs. ${Number(tx.amount_pkr).toLocaleString()}).`
      });
      pushNotification({
        userId: user.id,
        notifType: 'ANNOUNCEMENT',
        title: `Prepaid Tuition Wallet Credited (Rs. ${Number(tx.amount_pkr).toLocaleString()})`,
        message: `Your deposit ${tx.tx_code} was verified. Available Prepaid Tuition Wallet: Rs. ${user.prepaid_fee_pkr.toLocaleString()}.`,
        createdBy: req.user.id
      });
      settledObligations = settleOutstandingObligationsForUser(user.id, req.user.id).settled || [];
    } else if (approve && tx.tx_type === 'COURSE_FEE') {
      const activatedEnr = activateEnrollmentOnFeeVerified({
        userId: user.id,
        courseId: tx.course_id,
        packageId: tx.package_id,
        enrollmentId: tx.enrollment_id,
        studyMode: tx.study_mode || 'ONLINE',
        shiftSlot: tx.shift_slot || 'DAY',
        txCode: tx.tx_code,
        actorId: req.user.id
      });
      if (user.status === 'ACTIVE' && !user.fee_commission_awarded) {
        awardReferralCommissionsOnApproval(user, { feePkrOverride: tx.amount_pkr, actorId: req.user.id });
      }
      if (activatedEnr) {
        broadcastToUser(user.id, 'enrollment:updated', { enrollment: activatedEnr });
        broadcastToRole('ADMIN', 'enrollment:updated', { enrollment: activatedEnr });
      }
    } else if (approve && tx.tx_type === 'WITHDRAWAL') {
      pushNotification({
        userId: user.id,
        notifType: 'PERFORMANCE',
        title: `Withdrawal Paid (${tx.tx_code})`,
        message: `Your withdrawal of Rs. ${Number(tx.amount_pkr || 0).toLocaleString()} (${Math.abs(tx.credits_delta || 0)} Cr) has been approved and processed.`,
        requiresAction: false,
        createdBy: req.user.id
      });
    } else if (!approve && tx.tx_type === 'WITHDRAWAL' && tx.credits_delta < 0) {
      // Refund held withdrawal credits on rejection
      user.credit_balance += Math.abs(tx.credits_delta);
      recordWalletLedger({
        userId: user.id,
        accountBucket: 'CREDIT_WALLET',
        direction: 'CREDIT',
        amountPkr: tx.amount_pkr,
        creditsDelta: Math.abs(tx.credits_delta),
        category: 'WITHDRAWAL_REFUNDED',
        referenceKey: `${tx.tx_code}-REFUND`,
        note: `Withdrawal ${tx.tx_code} declined; ${Math.abs(tx.credits_delta)} credits returned to wallet.`
      });
      pushNotification({
        userId: user.id,
        notifType: 'INFO_REQUIRED',
        title: `Withdrawal Declined (${tx.tx_code})`,
        message: `Your withdrawal request was not approved and ${Math.abs(tx.credits_delta)} credits have been returned to your wallet.`,
        requiresAction: false,
        createdBy: req.user.id
      });
    }

    appendAuditLog({
      actorId: req.user.id,
      action: approve ? 'TX_APPROVED' : 'TX_REJECTED',
      targetTable: 'transactions',
      targetId: tx.id,
      details: { tx_code: tx.tx_code, tx_type: tx.tx_type, settled_obligations: settledObligations.length },
      ipAddress: req.ip
    });
    recordSystemActivity({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: req.user.role,
      eventType: approve ? 'TRANSACTION_APPROVED' : 'TRANSACTION_REJECTED',
      summary: `${tx.tx_code} (${tx.tx_type}, Rs. ${Number(tx.amount_pkr || 0).toLocaleString()}) ${tx.status} for ${user.full_name}.`,
      metadata: { tx_id: tx.id, user_id: user.id, settled_count: settledObligations.length }
    });
    persistCmsState();
    emitWalletRefresh(user.id, { tx_code: tx.tx_code, settled_count: settledObligations.length });
    broadcastToUser(user.id, 'tx:updated', { transaction: tx });
    broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
    if (user.referred_by_user_id) {
      emitWalletRefresh(user.referred_by_user_id);
    }
    return sendOk(res, `Transaction ${tx.tx_code} ${tx.status.toLowerCase()}.`, {
      tx,
      user: sanitizeUserPublic(user),
      settled_obligations: settledObligations
    });
  } finally {
    inFlightFinancialLocks.delete(lockKey);
  }
});

function normalizePaymentPayload(body = {}, existing = null) {
  const title = sanitizeText(body.title !== undefined ? body.title : existing?.title, 80);
  const methodType = ['BANK', 'MOBILE_WALLET', 'RAAST', 'CARD', 'OTHER'].includes(body.method_type)
    ? body.method_type
    : (existing?.method_type || 'BANK');
  const providerName = sanitizeText(body.provider_name !== undefined ? body.provider_name : existing?.provider_name, 100);
  const accountTitle = sanitizeText(body.account_title !== undefined ? body.account_title : existing?.account_title, 120);
  const accountNumber = sanitizeText(body.account_number !== undefined ? body.account_number : existing?.account_number, 100);
  const rawDetails = sanitizeText(body.account_details !== undefined ? body.account_details : '', 240);
  const composedDetails = [accountNumber, accountTitle ? `(${accountTitle})` : '', providerName && providerName !== title ? `• ${providerName}` : '']
    .filter(Boolean)
    .join(' ');
  const accountDetails = rawDetails || composedDetails || sanitizeText(existing?.account_details, 240);
  const instructions = sanitizeText(body.instructions !== undefined ? body.instructions : existing?.instructions, 400);
  const supportedFor = ['ALL', 'FEES', 'TOPUP'].includes(body.supported_for)
    ? body.supported_for
    : (existing?.supported_for || 'ALL');
  const sortOrder = body.sort_order !== undefined
    ? safePositiveInt(body.sort_order, existing?.sort_order || 1, 999)
    : (existing?.sort_order || 1);

  let qrCodeUrl = existing?.qr_code_url || '';
  if (typeof body.qr_code_url === 'string') {
    const trimmed = body.qr_code_url.trim();
    if (!trimmed) {
      qrCodeUrl = '';
    } else {
      const safeQr = safeHttpOrUploadUrl(trimmed, 400);
      if (!safeQr) return { error: 'QR code must be an uploaded image or valid https:// URL.' };
      qrCodeUrl = safeQr;
    }
  }

  return {
    title,
    method_type: methodType,
    provider_name: providerName,
    account_title: accountTitle,
    account_number: accountNumber,
    account_details: accountDetails,
    instructions,
    qr_code_url: qrCodeUrl,
    supported_for: supportedFor,
    sort_order: sortOrder
  };
}

router.post('/admin/payment-methods', requireAdminPermission('finance', 'create'), (req, res) => {
  const parsed = normalizePaymentPayload(req.body || {});
  if (parsed.error) return sendErr(res, parsed.error, 400);
  if (!parsed.title || !parsed.account_details) {
    return sendErr(res, 'Method title and account number / details are required.', 400);
  }
  const pm = {
    id: db.counters.paymentMethod++,
    ...parsed,
    is_active: req.body?.is_active === false ? 0 : 1
  };
  db.payment_methods.push(pm);
  appendAuditLog({
    actorId: req.user.id,
    action: 'PAYMENT_METHOD_CREATED',
    targetTable: 'payment_methods',
    targetId: pm.id,
    details: { title: pm.title, method_type: pm.method_type, has_qr: Boolean(pm.qr_code_url) },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Payment method "${pm.title}" added.`, pm, 201);
});

router.patch('/admin/payment-methods/:id', requireAdminPermission('finance', 'edit'), (req, res) => {
  const pm = db.payment_methods.find((p) => p.id === Number(req.params.id));
  if (!pm) return sendErr(res, 'Payment method not found.', 404);
  const parsed = normalizePaymentPayload(req.body || {}, pm);
  if (parsed.error) return sendErr(res, parsed.error, 400);
  if (!parsed.title || !parsed.account_details) {
    return sendErr(res, 'Method title and account number / details are required.', 400);
  }
  Object.assign(pm, parsed);
  if (req.body?.is_active !== undefined) {
    pm.is_active = req.body.is_active ? 1 : 0;
  }
  appendAuditLog({
    actorId: req.user.id,
    action: 'PAYMENT_METHOD_UPDATED',
    targetTable: 'payment_methods',
    targetId: pm.id,
    details: { title: pm.title, is_active: pm.is_active, has_qr: Boolean(pm.qr_code_url) },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Payment method "${pm.title}" updated.`, pm);
});

router.delete('/admin/payment-methods/:id', requireAdminPermission('finance', 'delete'), (req, res) => {
  const idx = db.payment_methods.findIndex((p) => p.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Payment method not found.', 404);
  const pm = db.payment_methods[idx];
  const permanent = req.query?.permanent === '1' || req.body?.permanent === true;
  if (permanent) {
    for (const tx of db.transactions) {
      if (tx.payment_method_id === pm.id) tx.payment_method_id = null;
    }
    db.payment_methods.splice(idx, 1);
    appendAuditLog({
      actorId: req.user.id,
      action: 'PAYMENT_METHOD_DELETED',
      targetTable: 'payment_methods',
      targetId: pm.id,
      details: { title: pm.title },
      ipAddress: req.ip
    });
    persistCmsState();
    return sendOk(res, `Payment method "${pm.title}" permanently removed.`);
  }
  pm.is_active = 0;
  persistCmsState();
  return sendOk(res, `Payment method "${pm.title}" disabled.`);
});

router.post('/admin/lectures', requireAdminPermission('lectures', 'create'), (req, res) => {
  const courseId = safePositiveInt(req.body?.course_id, 1, 999);
  const title = sanitizeText(req.body?.title, 180);
  const batchLabel = sanitizeText(req.body?.batch_label, 80) || 'Online Night';
  if (!title || !findCourseById(courseId)) return sendErr(res, 'Valid course and lecture title are required.', 400);
  const lec = {
    id: db.counters.lecture++,
    course_id: courseId,
    batch_label: batchLabel,
    title,
    video_path: sanitizeText(req.body?.video_path, 255) || 'uploaded_lecture.mp4',
    duration_seconds: safePositiveInt(req.body?.duration_seconds, 1800, 36000),
    watch_enabled: req.body?.watch_enabled === false ? 0 : 1,
    download_enabled: req.body?.download_enabled ? 1 : 0,
    created_at: new Date().toISOString()
  };
  db.lectures.unshift(lec);
  persistCmsState();
  return sendOk(res, 'Lecture published.', lec, 201);
});

router.post('/admin/referral-codes', requireAdminPermission('campaigns', 'create'), (req, res) => {
  const code = sanitizeText(req.body?.code, 32).toUpperCase();
  const eligibleRole = ['STUDENT', 'AGENT', 'BOTH'].includes(req.body?.eligible_role) ? req.body.eligible_role : 'BOTH';
  if (!code || db.referral_codes.some((c) => c.code === code)) {
    return sendErr(res, 'Provide a unique referral/promo code.', 400);
  }
  const rc = {
    id: db.counters.referral++,
    code,
    eligible_role: eligibleRole,
    waives_signup_fee: 1,
    bonus_credits: safePositiveInt(req.body?.bonus_credits, 0, 5000),
    max_uses: safePositiveInt(req.body?.max_uses, 50, 10000),
    used_count: 0,
    is_active: 1,
    expires_at: sanitizeText(req.body?.expires_at, 40) || null,
    created_by: req.user.id,
    created_at: new Date().toISOString()
  };
  db.referral_codes.unshift(rc);
  persistCmsState();
  return sendOk(res, `Referral code ${rc.code} created.`, rc, 201);
});

router.patch('/admin/referral-codes/:id', requireAdminPermission('campaigns', 'edit'), (req, res) => {
  const rc = db.referral_codes.find((c) => c.id === Number(req.params.id));
  if (!rc) return sendErr(res, 'Referral code not found.', 404);
  if (req.body?.is_active !== undefined) rc.is_active = req.body.is_active ? 1 : 0;
  persistCmsState();
  return sendOk(res, 'Referral code updated.', rc);
});

router.patch('/admin/settings', requireAdminPermission('finance', 'manage'), (req, res) => {
  const allowed = [
    'credit_rate_pkr',
    'default_monthly_target',
    'default_commission_pct',
    'default_base_salary_pkr',
    'min_withdrawal_credits',
    'agent_min_withdrawal_credits',
    'agent_per_admission_credits',
    'agent_first_month_fee_pct',
    'student_min_withdrawal_credits',
    'student_per_referral_credits',
    'student_first_month_fee_pct',
    'student_signup_fee_pkr',
    'agent_signup_fee_pkr',
    'course_resume_credit_fee',
    'hourly_credit_rate'
  ];
  for (const k of allowed) {
    if (req.body?.[k] !== undefined) {
      const clean = sanitizeText(String(req.body[k]), 32);
      if (/^[0-9]+(\.[0-9]+)?$/.test(clean)) {
        db.system_settings.set(k, clean);
      }
    }
  }
  if (req.body?.agent_min_withdrawal_credits !== undefined && req.body?.min_withdrawal_credits === undefined) {
    const clean = sanitizeText(String(req.body.agent_min_withdrawal_credits), 32);
    if (/^[0-9]+(\.[0-9]+)?$/.test(clean)) db.system_settings.set('min_withdrawal_credits', clean);
  }
  if (req.body?.agent_first_month_fee_pct !== undefined && req.body?.default_commission_pct === undefined) {
    const clean = sanitizeText(String(req.body.agent_first_month_fee_pct), 32);
    if (/^[0-9]+(\.[0-9]+)?$/.test(clean)) db.system_settings.set('default_commission_pct', clean);
  }
  appendAuditLog({
    actorId: req.user.id,
    action: 'SETTINGS_UPDATED',
    targetTable: 'system_settings',
    targetId: 'global',
    details: Object.fromEntries(db.system_settings.entries()),
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Global institute rules updated.', Object.fromEntries(db.system_settings.entries()));
});

// ─── MASTER CREDIT CONTROL, FULL ADMIN USER MANAGEMENT & EXPORTS ─────────────

router.get('/admin/users', requireAdminPermission('users', 'view'), (_req, res) => {
  return sendOk(res, 'All users loaded.', db.users.map(sanitizeUserPublic));
});

router.patch('/admin/users/:id', requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User account not found.', 404);
  const b = req.body || {};
  if (typeof b.full_name === 'string' && b.full_name.trim()) user.full_name = sanitizeText(b.full_name, 120);
  if (typeof b.email === 'string' && b.email.trim()) {
    const email = sanitizeText(b.email, 160).toLowerCase();
    if (!isValidEmail(email)) return sendErr(res, 'Enter a valid email address.', 400);
    if (db.users.some((u) => u.id !== user.id && u.email.toLowerCase() === email)) {
      return sendErr(res, 'Email already assigned to another account.', 409);
    }
    user.email = email;
  }
  if (typeof b.phone === 'string' && b.phone.trim()) {
    if (!isValidPhone(b.phone)) return sendErr(res, 'Enter a valid phone number.', 400);
    user.phone = sanitizeText(b.phone, 32);
  }
  if (typeof b.whatsapp === 'string' && b.whatsapp.trim()) {
    if (!isValidPhone(b.whatsapp)) return sendErr(res, 'Enter a valid WhatsApp number.', 400);
    user.whatsapp = sanitizeText(b.whatsapp, 32);
  }
  if (typeof b.city === 'string' && b.city.trim()) {
    user.city = sanitizeText(b.city, 80);
  }
  if (typeof b.city === 'string' && b.city.trim()) {
    user.city = sanitizeText(b.city, 80);
  }
  if (user.role !== 'ADMIN' && ['STUDENT', 'AGENT', 'FACULTY'].includes(b.role)) {
    user.role = b.role;
    if (!user.static_id && user.status === 'ACTIVE') {
      user.static_id = nextStaticIdForRole(user.role);
    }
  }
  if (user.role !== 'ADMIN' && ['ACTIVE', 'PENDING_REVIEW', 'SUSPENDED', 'REJECTED'].includes(b.status)) {
    user.status = b.status;
    if (user.status === 'ACTIVE' && !user.static_id) {
      user.static_id = nextStaticIdForRole(user.role);
    }
  }
  if (b.two_factor_enabled !== undefined) {
    user.two_factor_enabled = Boolean(b.two_factor_enabled);
  }
  if (['EMAIL', 'PHONE', 'WHATSAPP'].includes(b.two_factor_channel)) {
    user.two_factor_channel = b.two_factor_channel;
  }
  user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: 'ADMIN_USER_UPDATED',
    targetTable: 'users',
    targetId: user.id,
    details: { full_name: user.full_name, status: user.status, two_factor_enabled: user.two_factor_enabled },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Updated user ${user.full_name}.`, sanitizeUserPublic(user));
});

router.post('/admin/users/:id/reset-security', requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User account not found.', 404);
  const action = sanitizeText(req.body?.action, 40) || 'reset_2fa';

  if (action === 'reset_2fa') {
    user.two_factor_enabled = false;
    user.two_factor_channel = 'EMAIL';
    pushNotification({
      userId: user.id,
      notifType: 'INFO_REQUIRED',
      title: 'Two-Step Verification Reset by Admin',
      message: 'An administrator turned off and reset your Two-Step Verification (2FA) settings.',
      requiresAction: false,
      createdBy: req.user.id
    });
  } else if (action === 'reset_otp') {
    user.two_factor_enabled = false;
    user.otp_verified_channels = { email: false, phone: false, whatsapp: false };
    pushNotification({
      userId: user.id,
      notifType: 'INFO_REQUIRED',
      title: 'OTP & Verification Settings Reset',
      message: 'Your OTP/2FA settings have been reset by Administration.',
      requiresAction: false,
      createdBy: req.user.id
    });
  } else if (action === 'reset_account') {
    if (user.role === 'ADMIN' && (process.env.ADMIN_PASSCODE || '').trim()) {
      return sendErr(res, 'Primary Admin password is managed via ADMIN_PASSCODE environment variable.', 403);
    }
    user.password_hash = null;
    user.two_factor_enabled = false;
    user.two_factor_channel = 'EMAIL';
    for (const r of db.password_resets) {
      if (r.user_id === user.id && !r.used_at) r.used_at = new Date().toISOString();
    }
  } else {
    return sendErr(res, 'Unknown security reset action.', 400);
  }

  user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: `ADMIN_${action.toUpperCase()}`,
    targetTable: 'users',
    targetId: user.id,
    details: { static_id: user.static_id, email: user.email },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Completed ${action.replace('_', ' ')} for ${user.full_name}.`, sanitizeUserPublic(user));
});

router.post('/admin/credits/master-action', requireAdminPermission('finance', 'manage'), (req, res) => {
  const rateRaw = req.body?.credit_rate_pkr;
  const bulkDelta = Number.parseInt(String(req.body?.bulk_delta || 0), 10);
  const targetRole = ['ALL', 'STUDENT', 'AGENT'].includes(req.body?.target_role) ? req.body.target_role : 'ALL';
  const note = sanitizeText(req.body?.note, 80) || 'MASTER-CREDIT-CTRL';

  if (rateRaw !== undefined && rateRaw !== '') {
    const cleanRate = sanitizeText(String(rateRaw), 16);
    if (!/^[0-9]+$/.test(cleanRate) || Number.parseInt(cleanRate, 10) <= 0) {
      return sendErr(res, 'Master credit rate (PKR per 1 Credit) must be a positive whole number.', 400);
    }
    db.system_settings.set('credit_rate_pkr', cleanRate);
  }

  let affectedUsers = 0;
  if (Number.isFinite(bulkDelta) && bulkDelta !== 0 && Math.abs(bulkDelta) <= 50000) {
    const rate = getCreditRatePkr();
    const candidates = db.users.filter((u) => {
      if (u.status !== 'ACTIVE') return false;
      if (targetRole === 'ALL') return u.role === 'STUDENT' || u.role === 'AGENT';
      return u.role === targetRole;
    });
    for (const u of candidates) {
      const actualDelta = bulkDelta < 0 ? -Math.min(u.credit_balance, Math.abs(bulkDelta)) : bulkDelta;
      if (actualDelta === 0) continue;
      atomicAdjustUserCredits({
        userId: u.id,
        delta: actualDelta,
        txType: 'ADMIN_ADJUSTMENT',
        amountPkr: Math.abs(actualDelta) * rate,
        txReference: note,
        status: 'VERIFIED',
        reviewedBy: req.user.id
      });
      affectedUsers += 1;
      emitWalletRefresh(u.id);
    }
  }

  appendAuditLog({
    actorId: req.user.id,
    action: 'MASTER_CREDIT_CONTROL',
    targetTable: 'system_settings',
    targetId: 'credit_rate_pkr',
    details: { credit_rate_pkr: getCreditRatePkr(), bulk_delta: bulkDelta || 0, target_role: targetRole, affected_users: affectedUsers },
    ipAddress: req.ip
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'MASTER_CREDIT_CONTROL',
    summary: `Master credit control updated (1 Cr = Rs. ${getCreditRatePkr()}, affected ${affectedUsers} accounts).`,
    metadata: { bulk_delta: bulkDelta || 0, target_role: targetRole, affected_users: affectedUsers }
  });
  persistCmsState();
  broadcastToRole('ADMIN', 'admin:activity', { event_type: 'MASTER_CREDIT_CONTROL' });
  return sendOk(res, `Master credit settings updated (1 Cr = Rs. ${getCreditRatePkr()} PKR${affectedUsers ? `, updated ${affectedUsers} accounts` : ''}).`, {
    credit_rate_pkr: getCreditRatePkr(),
    affected_users: affectedUsers
  });
});

function csvCell(val) {
  let s = val == null ? '' : String(val);
  s = s.replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function getExportDatasetRows(dataset) {
  const rate = getCreditRatePkr();
  switch (dataset) {
    case 'transactions':
      return db.transactions.map((t) => {
        const u = findUserById(t.user_id);
        return {
          tx_code: t.tx_code,
          user_name: u?.full_name || '',
          static_id: u?.static_id || '',
          role: u?.role || '',
          tx_type: t.tx_type,
          credits_delta: t.credits_delta,
          amount_pkr: t.amount_pkr,
          tx_reference: t.tx_reference || '',
          status: t.status,
          created_at: t.created_at
        };
      });
    case 'students':
      return db.users.filter((u) => u.role === 'STUDENT').map((u) => ({
        static_id: u.static_id || 'PENDING',
        full_name: u.full_name,
        email: u.email,
        phone: u.phone,
        whatsapp: u.whatsapp || u.phone,
        city: u.city,
        status: u.status,
        credit_balance: u.credit_balance,
        pkr_value: u.credit_balance * rate,
        two_factor_enabled: u.two_factor_enabled ? 'ON' : 'OFF',
        created_at: u.created_at
      }));
    case 'agents':
      return db.users.filter((u) => u.role === 'AGENT').map((u) => ({
        static_id: u.static_id || 'PENDING',
        full_name: u.full_name,
        email: u.email,
        phone: u.phone,
        whatsapp: u.whatsapp || u.phone,
        city: u.city,
        status: u.status,
        credit_balance: u.credit_balance,
        pkr_value: u.credit_balance * rate,
        referrals: db.users.filter((x) => x.referred_by_user_id === u.id).length,
        two_factor_enabled: u.two_factor_enabled ? 'ON' : 'OFF',
        created_at: u.created_at
      }));
    case 'users':
      return db.users.map((u) => ({
        id: u.id,
        static_id: u.static_id || 'PENDING',
        role: u.role,
        full_name: u.full_name,
        email: u.email,
        phone: u.phone,
        whatsapp: u.whatsapp || u.phone,
        status: u.status,
        credit_balance: u.credit_balance,
        two_factor_enabled: u.two_factor_enabled ? 'ON' : 'OFF',
        created_at: u.created_at
      }));
    case 'verifications':
      return db.identity_documents.map((d) => {
        const u = findUserById(d.user_id);
        return {
          applicant: u?.full_name || '',
          email: u?.email || '',
          role: u?.role || '',
          status: u?.status || '',
          doc_type: d.doc_type,
          duplicate_flag: d.duplicate_flag ? 'YES' : 'NO',
          verified_at: d.verified_at || 'PENDING',
          created_at: d.created_at
        };
      });
    case 'enrollments':
      return db.enrollments.map((e) => {
        const stu = findUserById(e.student_id);
        const c = findCourseById(e.course_id);
        const pkg = findPackageById(e.package_id);
        return {
          enrollment_id: e.id,
          student_name: stu?.full_name || '',
          static_id: stu?.static_id || 'PENDING',
          course: c?.title || '',
          tier: pkg?.tier_name || '',
          fee_pkr: pkg?.fee_pkr || 0,
          study_mode: e.study_mode,
          shift_slot: e.shift_slot,
          status: e.status,
          enrolled_at: e.enrolled_at
        };
      });
    case 'tickets':
      return db.support_tickets.map((t) => {
        const u = findUserById(t.user_id);
        return {
          ticket_code: t.ticket_code,
          member: u?.full_name || '',
          role: t.user_role,
          category: t.category,
          priority: t.priority,
          status: t.status,
          subject: t.subject,
          messages_count: t.messages?.length || 0,
          updated_at: t.updated_at
        };
      });
    case 'inquiries':
      return db.contact_inquiries.map((q) => ({
        id: q.id,
        name: q.name,
        contact: q.contact,
        message: q.message,
        created_at: q.created_at
      }));
    case 'certificates':
      return db.certificates.map((c) => {
        const u = findUserById(c.student_id);
        return {
          cert_code: c.cert_code,
          student_name: u?.full_name || '',
          static_id: u?.static_id || '',
          course: findCourseById(c.course_id)?.title || '',
          status: c.status,
          issued_at: c.issued_at
        };
      });
    case 'audit_logs':
      return db.audit_logs.map((a) => ({
        id: a.id,
        actor_id: a.actor_id,
        action: a.action,
        target_table: a.target_table,
        target_id: a.target_id,
        details: a.details_json,
        ip_address: a.ip_address,
        created_at: a.created_at
      }));
    default:
      return null;
  }
}

router.get('/admin/export/:dataset', requireAdminPermission('exports', 'export'), (req, res) => {
  const dataset = sanitizeText(req.params.dataset, 40).toLowerCase();
  const format = ['csv', 'xls', 'txt'].includes(String(req.query?.format || 'csv').toLowerCase())
    ? String(req.query.format).toLowerCase()
    : 'csv';

  const rows = getExportDatasetRows(dataset);
  if (!rows) return sendErr(res, 'Unsupported export dataset.', 400);

  const cols = rows.length ? Object.keys(rows[0]) : ['notice'];
  const effectiveRows = rows.length ? rows : [{ notice: `No records available in ${dataset}` }];
  const stamp = new Date().toISOString().slice(0, 10);
  const baseName = `tgi_${dataset}_${stamp}`;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (format === 'csv') {
    const lines = [cols.map(csvCell).join(',')];
    for (const r of effectiveRows) lines.push(cols.map((k) => csvCell(r[k])).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
    return res.send(`\uFEFF${lines.join('\r\n')}`);
  }
  if (format === 'txt') {
    const lines = [`THE GRAPES INSTITUTE — ${dataset.toUpperCase()} EXPORT (${stamp})`, '='.repeat(64)];
    for (const r of effectiveRows) {
      lines.push(cols.map((k) => `${k}: ${String(r[k] ?? '').replace(/\r?\n/g, ' ')}`).join(' | '));
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.txt"`);
    return res.send(lines.join('\r\n'));
  }

  // Excel-compatible HTML spreadsheet (.xls) with strict XML/HTML escaping
  const thCells = cols.map((k) => `<th>${escapeXml(k)}</th>`).join('');
  const bodyRows = effectiveRows
    .map((r) => `<tr>${cols.map((k) => `<td>${escapeXml(r[k] ?? '')}</td>`).join('')}</tr>`)
    .join('');
  const htmlSheet = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>table{border-collapse:collapse;font-family:Arial,sans-serif;font-size:12px;}th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;}th{background:#14213D;color:#fff;}</style></head><body><table><thead><tr>${thCells}</tr></thead><tbody>${bodyRows}</tbody></table></body></html>`;
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xls"`);
  return res.send(htmlSheet);
});

// ─── CMS SITE EDITOR (TOP BAR, BRANDING, LOGO, SEO, CSS, ADS, SOCIAL) ───────

router.get('/admin/site-config', requireAdminPermission('updates', 'view'), (_req, res) => {
  return sendOk(res, 'Site configuration loaded.', db.site_config);
});

const handleAdminSiteConfigUpdate = (req, res) => {
  const b = req.body || {};
  const textFields = [
    ['topbar_address', 160],
    ['topbar_phone_primary', 80],
    ['topbar_phone_secondary', 80],
    ['topbar_email', 160],
    ['topbar_schedule_text', 120],
    ['topbar_notice_text', 140],
    ['brand_title', 80],
    ['brand_subtitle', 120],
    ['hero_badge', 120],
    ['hero_title', 180],
    ['hero_subtitle', 500],
    ['hero_primary_cta', 60],
    ['hero_secondary_cta', 60],
    ['hero_caption', 140],
    ['admissions_badge_text', 40],
    ['online_mode_title', 80],
    ['online_mode_desc', 160],
    ['physical_mode_title', 80],
    ['physical_mode_desc', 160],
    ['catalogue_title', 120],
    ['catalogue_subtitle', 300],
    ['footer_about_text', 300],
    ['footer_copyright_text', 160],
    ['seo_meta_title', 160],
    ['seo_meta_description', 340],
    ['seo_meta_keywords', 320],
    ['seo_robots', 120]
  ];
  for (const [key, maxLen] of textFields) {
    if (typeof b[key] === 'string') {
      db.site_config[key] = sanitizeText(b[key], maxLen);
    }
  }
  if (b.topbar_enabled !== undefined) db.site_config.topbar_enabled = Boolean(b.topbar_enabled);
  if (typeof b.topbar_bg_color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(b.topbar_bg_color.trim())) {
    db.site_config.topbar_bg_color = b.topbar_bg_color.trim();
  }
  if (typeof b.topbar_text_color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(b.topbar_text_color.trim())) {
    db.site_config.topbar_text_color = b.topbar_text_color.trim();
  }
  if (typeof b.topbar_notice_url === 'string') {
    const rawUrl = b.topbar_notice_url.trim();
    if (!rawUrl || /^(https?:\/\/|\.\.\/|\/|#)/.test(rawUrl)) {
      db.site_config.topbar_notice_url = sanitizeText(rawUrl, 240);
    }
  }
  if (typeof b.logo_url === 'string') {
    db.site_config.logo_url = safeHttpOrUploadUrl(b.logo_url, 400);
  }
  if (typeof b.seo_og_image === 'string') {
    db.site_config.seo_og_image = safeHttpOrUploadUrl(b.seo_og_image, 400);
  }
  if (typeof b.seo_canonical_base === 'string') {
    const c = b.seo_canonical_base.trim().replace(/\/+$/, '');
    db.site_config.seo_canonical_base = (!c || /^https?:\/\//i.test(c)) ? sanitizeText(c, 200) : db.site_config.seo_canonical_base;
  }
  if (typeof b.custom_css === 'string') {
    db.site_config.custom_css = sanitizeCss(b.custom_css, 12000);
  }
  if (typeof b.custom_head_meta === 'string') {
    db.site_config.custom_head_meta = b.custom_head_meta
      .split(/\r?\n/)
      .map((line) => sanitizeText(line, 240))
      .filter((line) => /^[A-Za-z0-9._:-]+\s*=\s*.+$/.test(line))
      .slice(0, 20)
      .join('\n');
  }
  const socialKeys = [
    'social_youtube',
    'social_youtube_video',
    'social_facebook',
    'social_instagram',
    'social_tiktok',
    'social_linkedin',
    'social_x'
  ];
  for (const sKey of socialKeys) {
    if (typeof b[sKey] === 'string') {
      db.site_config[sKey] = safeHttpOrUploadUrl(b[sKey], 300);
    }
  }
  if (b.ad_placements && typeof b.ad_placements === 'object') {
    const cur = db.site_config.ad_placements || { header: {}, infeed: {}, footer: {} };
    const nextAds = {};
    for (const slotName of ['header', 'infeed', 'footer']) {
      const incoming = b.ad_placements[slotName];
      const existing = cur[slotName] || {};
      if (incoming && typeof incoming === 'object') {
        const rawLink = typeof incoming.link_url === 'string' ? incoming.link_url.trim() : (existing.link_url || '');
        const validLink = !rawLink || /^(https?:\/\/|\.\.\/|\/|#)/.test(rawLink) ? sanitizeText(rawLink, 240) : '';
        nextAds[slotName] = {
          enabled: incoming.enabled !== undefined ? Boolean(incoming.enabled) : Boolean(existing.enabled),
          label: typeof incoming.label === 'string' ? sanitizeText(incoming.label, 80) : (existing.label || 'Sponsored'),
          slot_id: typeof incoming.slot_id === 'string' ? sanitizeText(incoming.slot_id, 40).replace(/[^A-Za-z0-9_-]/g, '') : (existing.slot_id || ''),
          link_url: validLink,
          banner_text: typeof incoming.banner_text === 'string' ? sanitizeText(incoming.banner_text, 200) : (existing.banner_text || '')
        };
      } else {
        nextAds[slotName] = existing;
      }
    }
    db.site_config.ad_placements = nextAds;
  }

  if (b.portal_navigation && typeof b.portal_navigation === 'object') {
    const sanitizeTabList = (existingList, incomingList) => {
      if (!Array.isArray(incomingList)) return existingList;
      const incomingByKey = new Map(incomingList.map((item) => [item?.key, item]));
      const next = existingList.map((def) => {
        const inc = incomingByKey.get(def.key);
        if (!inc || typeof inc !== 'object') return def;
        return {
          key: def.key,
          label: typeof inc.label === 'string' && inc.label.trim() ? sanitizeText(inc.label, 60) : def.label,
          label_ur: typeof inc.label_ur === 'string' ? sanitizeText(inc.label_ur, 80) : (def.label_ur || ''),
          enabled: inc.enabled !== undefined ? Boolean(inc.enabled) : Boolean(def.enabled)
        };
      });
      if (!next.some((t) => t.enabled) && next.length > 0) {
        next[0].enabled = true;
      }
      return next;
    };
    const curNav = db.site_config.portal_navigation || { student_tabs: [], agent_tabs: [] };
    db.site_config.portal_navigation = {
      student_tabs: sanitizeTabList(curNav.student_tabs || [], b.portal_navigation.student_tabs),
      agent_tabs: sanitizeTabList(curNav.agent_tabs || [], b.portal_navigation.agent_tabs)
    };
  }

  if (b.admission_help_desk && typeof b.admission_help_desk === 'object') {
    const inc = b.admission_help_desk;
    const curHd = db.site_config.admission_help_desk || { enabled: true, title: '', subtitle: '', items: [] };
    const nextItems = Array.isArray(inc.items)
      ? inc.items
          .slice(0, 20)
          .map((item, idx) => ({
            id: sanitizeText(item?.id || `help-${idx + 1}`, 40) || `help-${idx + 1}`,
            label: sanitizeText(item?.label || '', 120),
            value: sanitizeText(item?.value || '', 160),
            note: sanitizeText(item?.note || '', 120)
          }))
          .filter((item) => item.label || item.value)
      : (Array.isArray(curHd.items) ? curHd.items : []);
    db.site_config.admission_help_desk = {
      enabled: inc.enabled !== undefined ? Boolean(inc.enabled) : Boolean(curHd.enabled),
      title: typeof inc.title === 'string' ? sanitizeText(inc.title, 120) : (curHd.title || ''),
      subtitle: typeof inc.subtitle === 'string' ? sanitizeText(inc.subtitle, 240) : (curHd.subtitle || ''),
      items: nextItems
    };
  }

  appendAuditLog({
    actorId: req.user.id,
    action: 'SITE_CONFIG_UPDATED',
    targetTable: 'site_config',
    targetId: 'global',
    details: { topbar_address: db.site_config.topbar_address, logo_updated: Boolean(b.logo_url !== undefined) },
    ipAddress: req.ip
  });
  persistCmsState();
  broadcastCampaignUpdate('site_config:updated', { topbar_enabled: db.site_config.topbar_enabled });
  return sendOk(res, 'Site content, SEO, logo, custom styling & ads updated live.', db.site_config);
};

router.patch('/admin/site-config', verifySameOriginMutation, requireAdminPermission('updates', 'edit'), handleAdminSiteConfigUpdate);
router.post('/admin/site-config', verifySameOriginMutation, requireAdminPermission('updates', 'edit'), handleAdminSiteConfigUpdate);
router.put('/admin/site-config', verifySameOriginMutation, requireAdminPermission('updates', 'edit'), handleAdminSiteConfigUpdate);

// ─── GOOGLE SITE KIT, ADSENSE & WEBMASTER CONNECTIVITY ───────────────────────

router.get('/admin/integrations', requireAdminPermission('updates', 'view'), (_req, res) => {
  return sendOk(res, 'Connectivity settings loaded.', db.integrations);
});

router.patch('/admin/integrations', requireAdminPermission('updates', 'manage'), (req, res) => {
  const b = req.body || {};
  const next = { ...db.integrations };

  if (b.site_kit_connected !== undefined) next.site_kit_connected = Boolean(b.site_kit_connected);
  if (b.ga4_enabled !== undefined) next.ga4_enabled = Boolean(b.ga4_enabled);
  if (b.gtm_enabled !== undefined) next.gtm_enabled = Boolean(b.gtm_enabled);
  if (b.adsense_auto_ads !== undefined) next.adsense_auto_ads = Boolean(b.adsense_auto_ads);
  if (b.adsense_infeed_enabled !== undefined) next.adsense_infeed_enabled = Boolean(b.adsense_infeed_enabled);
  if (b.adsense_footer_enabled !== undefined) next.adsense_footer_enabled = Boolean(b.adsense_footer_enabled);
  if (b.whatsapp_enabled !== undefined) next.whatsapp_enabled = Boolean(b.whatsapp_enabled);

  if (typeof b.ga4_measurement_id === 'string') {
    const v = b.ga4_measurement_id.trim().toUpperCase();
    if (v && !/^G-[A-Z0-9]{6,16}$/.test(v)) {
      return sendErr(res, 'Invalid GA4 Measurement ID format (expected G-XXXXXXXXXX).', 400);
    }
    next.ga4_measurement_id = v;
  }
  if (typeof b.gtm_container_id === 'string') {
    const v = b.gtm_container_id.trim().toUpperCase();
    if (v && !/^GTM-[A-Z0-9]{5,12}$/.test(v)) {
      return sendErr(res, 'Invalid Google Tag Manager ID format (expected GTM-XXXXXXX).', 400);
    }
    next.gtm_container_id = v;
  }
  if (typeof b.adsense_publisher_id === 'string') {
    const v = b.adsense_publisher_id.trim().replace(/^ca-/, '');
    if (v && !/^pub-[0-9]{10,20}$/.test(v)) {
      return sendErr(res, 'Invalid AdSense Publisher ID (expected pub-XXXXXXXXXXXXXXXX or ca-pub-XXXXXXXXXXXXXXXX).', 400);
    }
    next.adsense_publisher_id = v;
  }
  if (typeof b.google_site_verification === 'string') {
    const v = sanitizeText(b.google_site_verification, 128);
    if (v && !/^[A-Za-z0-9_-]{8,128}$/.test(v)) {
      return sendErr(res, 'Invalid Google Search Console verification token.', 400);
    }
    next.google_site_verification = v;
  }
  if (typeof b.bing_site_verification === 'string') {
    const v = sanitizeText(b.bing_site_verification, 128);
    if (v && !/^[A-Za-z0-9_-]{8,128}$/.test(v)) {
      return sendErr(res, 'Invalid Bing Webmaster verification token.', 400);
    }
    next.bing_site_verification = v;
  }
  if (typeof b.indexnow_key === 'string') {
    const v = sanitizeText(b.indexnow_key, 128);
    if (v && !/^[A-Za-z0-9-]{8,128}$/.test(v)) {
      return sendErr(res, 'IndexNow key must be 8-128 alphanumeric/hyphen characters.', 400);
    }
    next.indexnow_key = v;
  }
  if (typeof b.meta_pixel_id === 'string') {
    const v = b.meta_pixel_id.trim();
    if (v && !/^[0-9]{10,20}$/.test(v)) {
      return sendErr(res, 'Meta Pixel ID must be numeric (10-20 digits).', 400);
    }
    next.meta_pixel_id = v;
  }
  if (typeof b.whatsapp_number === 'string') {
    const v = b.whatsapp_number.replace(/[^0-9]/g, '');
    if (v && (v.length < 10 || v.length > 15)) {
      return sendErr(res, 'WhatsApp number must be 10-15 digits with country code (e.g., 923309996272).', 400);
    }
    next.whatsapp_number = v;
  }
  if (typeof b.google_business_place_id === 'string') {
    next.google_business_place_id = sanitizeText(b.google_business_place_id, 120);
  }
  if (typeof b.google_business_hours === 'string') {
    next.google_business_hours = sanitizeText(b.google_business_hours, 120);
  }
  if (b.whatsapp_support_available !== undefined) {
    next.whatsapp_support_available = Boolean(b.whatsapp_support_available);
  }
  if (typeof b.whatsapp_business_hours === 'string') {
    next.whatsapp_business_hours = sanitizeText(b.whatsapp_business_hours, 140);
  }
  if (typeof b.whatsapp_welcome_message === 'string') {
    next.whatsapp_welcome_message = sanitizeText(b.whatsapp_welcome_message, 320);
  }
  if (typeof b.whatsapp_default_message === 'string') {
    next.whatsapp_default_message = sanitizeText(b.whatsapp_default_message, 320);
  }

  db.integrations = next;
  appendAuditLog({
    actorId: req.user.id,
    action: 'INTEGRATIONS_UPDATED',
    targetTable: 'integrations',
    targetId: 'google_site_kit_adsense',
    details: {
      ga4_enabled: next.ga4_enabled,
      adsense_configured: Boolean(next.adsense_publisher_id),
      gsc_configured: Boolean(next.google_site_verification),
      whatsapp_enabled: next.whatsapp_enabled
    },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, 'Google Site Kit, AdSense & WhatsApp settings saved.', db.integrations);
});

// ─── ADDITIONAL ADMIN CRUD (COURSES, USERS, BATCHES, NEWS, CODES, LECTURES) ──

router.post('/admin/courses', requireAdminPermission('courses', 'create'), (req, res) => {
  const title = sanitizeText(req.body?.title, 160).toUpperCase();
  const category = ['ecommerce', 'digital', 'programming', 'it'].includes(req.body?.category) ? req.body.category : 'it';
  const desc = sanitizeText(req.body?.description, 600);
  if (!title || !desc) return sendErr(res, 'Course title and description are required.', 400);

  const labelMap = {
    ecommerce: 'E-Commerce',
    digital: 'Digital Skills',
    programming: 'Programming',
    it: 'IT Foundations'
  };
  const slugBase = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `course-${db.counters.course}`;
  const slug = db.courses.some((c) => c.slug === slugBase) ? `${slugBase}-${db.counters.course}` : slugBase;
  const courseId = db.counters.course++;
  const benefits = parseLineList(req.body?.benefits, 20, 220) || [
    'Hands-on project workflow & practical assignments',
    'Verified certificate with public QR & code check'
  ];
  const targetAudience = sanitizeText(req.body?.target_audience, 300) || 'Beginners, students, and freelancers seeking practical career skills.';
  const course = {
    id: courseId,
    slug,
    title,
    title_ur: sanitizeText(req.body?.title_ur, 200),
    category,
    category_label: labelMap[category],
    icon_name: sanitizeText(req.body?.icon_name, 48) || 'school',
    thumbnail_url: safeHttpOrUploadUrl(req.body?.thumbnail_url, 500) || db.courses[0].thumbnail_url,
    feature_video_url: safeHttpOrUploadUrl(req.body?.feature_video_url, 500) || '',
    policy_video_url: safeHttpOrUploadUrl(req.body?.policy_video_url, 500) || '',
    description: desc,
    description_ur: sanitizeText(req.body?.description_ur, 800),
    benefits,
    benefits_ur: parseLineList(req.body?.benefits_ur, 20, 260) || [],
    target_audience: targetAudience,
    target_audience_ur: sanitizeText(req.body?.target_audience_ur, 400),
    seo_title: sanitizeText(req.body?.seo_title, 160),
    seo_description: sanitizeText(req.body?.seo_description, 320),
    seo_keywords: sanitizeText(req.body?.seo_keywords, 240),
    rating: 4.8,
    review_count: 1,
    show_stars: 1,
    online_day: 1,
    online_night: 1,
    physical_day: 1,
    physical_evening: 0,
    is_active: 1,
    sort_order: courseId
  };
  db.courses.push(course);

  const baseFee = safePositiveInt(req.body?.base_fee_pkr, 12000, 500000);
  const customPackages = Array.isArray(req.body?.packages) && req.body.packages.length ? req.body.packages : null;
  const pkgs = customPackages
    ? customPackages.slice(0, 10).map((cp, idx) => ({
        id: db.counters.package++,
        course_id: courseId,
        tier_name: sanitizeText(cp.tier_name, 80) || `Tier ${idx + 1}`,
        tier_name_ur: sanitizeText(cp.tier_name_ur, 120),
        fee_pkr: safePositiveInt(cp.fee_pkr, baseFee + idx * 6000, 500000),
        duration_summary: sanitizeText(cp.duration_summary, 120) || '8 Weeks',
        description: sanitizeText(cp.description, 400) || 'Practical modules and lab evaluation.',
        features: parseLineList(cp.features, 20, 180) || ['Core Modules', 'Certificate Eligibility'],
        features_ur: parseLineList(cp.features_ur, 20, 220) || [],
        is_featured: cp.is_featured ? 1 : 0,
        is_active: 1
      }))
    : [
        {
          id: db.counters.package++,
          course_id: courseId,
          tier_name: 'Foundation',
          fee_pkr: baseFee,
          duration_summary: '6 Weeks • Core Syllabus',
          description: 'Core syllabus and batch schedule access.',
          features: ['Live Online/Campus Classes', 'Recorded Recap Notes', 'Completion Certificate'],
          features_ur: [],
          is_featured: 0,
          is_active: 1
        },
        {
          id: db.counters.package++,
          course_id: courseId,
          tier_name: 'Standard Lab',
          fee_pkr: baseFee + 6000,
          duration_summary: '10 Weeks • Practical Lab',
          description: 'Full practical labs, assignments & certificate.',
          features: ['Live Online/Campus Classes', 'Recorded Recap Notes', 'Graded Assignments', 'Freelance Profile Prep', 'Completion Certificate'],
          features_ur: [],
          is_featured: 1,
          is_active: 1
        }
      ];
  db.course_packages.push(...pkgs);
  persistCmsState();
  return sendOk(res, `Course ${course.title} created with ${pkgs.length} pricing tiers.`, { ...course, packages: pkgs }, 201);
});

router.patch('/admin/users/:id/status', requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User not found.', 404);
  if (user.role === 'ADMIN') return sendErr(res, 'Cannot suspend primary Admin account.', 400);
  const nextStatus = ['ACTIVE', 'SUSPENDED', 'REJECTED'].includes(req.body?.status) ? req.body.status : 'ACTIVE';
  user.status = nextStatus;
  user.updated_at = new Date().toISOString();
  appendAuditLog({
    actorId: req.user.id,
    action: 'USER_STATUS_CHANGED',
    targetTable: 'users',
    targetId: user.id,
    details: { status: nextStatus },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Account status updated to ${nextStatus}.`, sanitizeUserPublic(user));
});

router.patch('/admin/enrollments/:id', requireAdminPermission('students', 'edit'), (req, res) => {
  const enr = db.enrollments.find((e) => e.id === Number(req.params.id));
  if (!enr) return sendErr(res, 'Enrollment not found.', 404);
  const nextStatus = ['PENDING_FEE', 'ACTIVE', 'PAUSED', 'ADVANCE_BOOKED', 'COMPLETED', 'DROPPED'].includes(req.body?.status)
    ? req.body.status
    : null;
  if (!nextStatus) return sendErr(res, 'Invalid enrollment status.', 400);
  enr.status = nextStatus;
  if (nextStatus === 'PAUSED') enr.paused_at = new Date().toISOString();
  if (nextStatus === 'ACTIVE') enr.resumed_at = new Date().toISOString();
  const wf = (db.weekly_fee_schedules || []).find((w) => w.enrollment_id === enr.id);
  if (wf) recomputeWeeklyFeeSchedule(wf);
  persistCmsState();
  broadcastToUser(enr.student_id, 'enrollment:updated', { enrollment: enr });
  broadcastToRole('ADMIN', 'enrollment:updated', { enrollment: enr });
  return sendOk(res, `Enrollment #${enr.id} updated to ${nextStatus}.`, enr);
});

router.post('/admin/users/:id/reset-code', requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user || user.status !== 'ACTIVE') return sendErr(res, 'Active user account not found.', 404);
  const rawCode = String(crypto.randomInt(100000, 999999));
  db.password_resets.push({
    id: db.counters.reset++,
    user_id: user.id,
    token_hash: sha256(rawCode),
    failed_attempts: 0,
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    used_at: null
  });
  appendAuditLog({
    actorId: req.user.id,
    action: 'ADMIN_RECOVERY_CODE_ISSUED',
    targetTable: 'users',
    targetId: user.id,
    details: { static_id: user.static_id },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `One-time 30-min recovery code generated for ${user.static_id || user.email}.`, {
    static_id: user.static_id,
    email: user.email,
    recovery_code: rawCode
  });
});

router.post('/admin/upcoming-batches', requireAdminPermission('courses', 'create'), (req, res) => {
  const courseId = safePositiveInt(req.body?.course_id, 1, 999);
  if (!findCourseById(courseId)) return sendErr(res, 'Course not found.', 404);
  const batch = {
    id: db.counters.batch++,
    course_id: courseId,
    schedule_mode: sanitizeText(req.body?.schedule_mode, 80) || 'Online Night (8:00 PM PKT)',
    start_date: sanitizeText(req.body?.start_date, 20) || '2026-12-28',
    seats_available: safePositiveInt(req.body?.seats_available, 20, 500),
    is_active: 1
  };
  db.upcoming_batches.unshift(batch);
  persistCmsState();
  return sendOk(res, 'Upcoming batch published.', { ...batch, course_title: findCourseById(courseId).title }, 201);
});

router.patch('/admin/upcoming-batches/:id', requireAdminPermission('courses', 'edit'), (req, res) => {
  const batch = db.upcoming_batches.find((b) => b.id === Number(req.params.id));
  if (!batch) return sendErr(res, 'Batch not found.', 404);
  if (typeof req.body?.schedule_mode === 'string' && req.body.schedule_mode.trim()) {
    batch.schedule_mode = sanitizeText(req.body.schedule_mode, 80);
  }
  if (typeof req.body?.start_date === 'string' && req.body.start_date.trim()) {
    batch.start_date = sanitizeText(req.body.start_date, 20);
  }
  if (req.body?.seats_available !== undefined) {
    batch.seats_available = safePositiveInt(req.body.seats_available, batch.seats_available, 500);
  }
  if (req.body?.is_active !== undefined) batch.is_active = req.body.is_active ? 1 : 0;
  persistCmsState();
  return sendOk(res, 'Upcoming batch updated.', { ...batch, course_title: findCourseById(batch.course_id)?.title || '' });
});

router.delete('/admin/upcoming-batches/:id', requireAdminPermission('courses', 'delete'), (req, res) => {
  const idx = db.upcoming_batches.findIndex((b) => b.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Batch not found.', 404);
  const [removed] = db.upcoming_batches.splice(idx, 1);
  unlinkBatchReferences(removed.id);
  persistCmsState();
  return sendOk(res, 'Batch removed.');
});

router.post('/admin/updates', requireAdminPermission('campaigns', 'create'), (req, res) => {
  const category = ['OFFER', 'NEWS', 'POLICY', 'NOTICE'].includes(req.body?.category) ? req.body.category : 'NOTICE';
  const audience = ['ALL', 'STUDENT', 'AGENT'].includes(req.body?.audience) ? req.body.audience : 'ALL';
  const title = sanitizeText(req.body?.title, 180);
  const body = sanitizeText(req.body?.body, 1000);
  if (!title || !body) return sendErr(res, 'Title and message body are required.', 400);
  const item = { id: db.counters.announcement++, category, audience, title, body, is_active: 1, created_at: new Date().toISOString() };
  db.announcements_policies.unshift(item);
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'CREATED', source: 'updates', id: item.id });
  return sendOk(res, 'Announcement published.', item, 201);
});

router.patch('/admin/updates/:id', (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : next('route')), requireAdminPermission('campaigns', 'edit'), (req, res) => {
  const item = db.announcements_policies.find((a) => a.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Offer or announcement not found.', 404);
  if (['OFFER', 'NEWS', 'POLICY', 'NOTICE'].includes(req.body?.category)) item.category = req.body.category;
  if (['ALL', 'STUDENT', 'AGENT'].includes(req.body?.audience)) item.audience = req.body.audience;
  if (typeof req.body?.title === 'string' && req.body.title.trim()) item.title = sanitizeText(req.body.title, 180);
  if (typeof req.body?.body === 'string' && req.body.body.trim()) item.body = sanitizeText(req.body.body, 1000);
  if (req.body?.is_active !== undefined) item.is_active = req.body.is_active ? 1 : 0;
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'UPDATED', source: 'updates', id: item.id });
  return sendOk(res, 'Announcement / offer updated.', item);
});

router.delete('/admin/updates/:id', (req, res, next) => (/^\d+$/.test(req.params.id) ? next() : next('route')), requireAdminPermission('campaigns', 'delete'), (req, res) => {
  const idx = db.announcements_policies.findIndex((a) => a.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Announcement not found.', 404);
  const [removed] = db.announcements_policies.splice(idx, 1);
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'DELETED', source: 'updates', id: removed.id });
  return sendOk(res, 'Announcement deleted.');
});

// ─── AGENT TARGET OFFERS, COMMISSIONS & INDIVIDUAL TERMS (ADMIN) ──────────────

router.post('/admin/target-packages', requireAdminPermission('agents', 'create'), (req, res) => {
  const name = sanitizeText(req.body?.name, 80);
  if (!name) return sendErr(res, 'Agent offer / target name is required.', 400);
  const commRaw = Number(req.body?.commission_pct);
  const commPct = Number.isFinite(commRaw) && commRaw >= 0 && commRaw <= 50 ? Math.round(commRaw * 100) / 100 : 5;
  const pkg = {
    id: db.counters.targetPackage++,
    name,
    min_admissions: safePositiveInt(req.body?.min_admissions, 4, 500),
    credit_cost: safePositiveInt(req.body?.credit_cost, 0, 100000),
    base_salary_pkr: safePositiveInt(req.body?.base_salary_pkr, 10000, 1000000),
    commission_pct: commPct,
    is_active: 1
  };
  db.target_packages.push(pkg);
  persistCmsState();
  return sendOk(res, `Agent target offer "${pkg.name}" created.`, pkg, 201);
});

router.patch('/admin/target-packages/:id', requireAdminPermission('agents', 'edit'), (req, res) => {
  const pkg = db.target_packages.find((tp) => tp.id === Number(req.params.id));
  if (!pkg) return sendErr(res, 'Agent target package not found.', 404);
  if (typeof req.body?.name === 'string' && req.body.name.trim()) pkg.name = sanitizeText(req.body.name, 80);
  if (req.body?.min_admissions !== undefined) pkg.min_admissions = safePositiveInt(req.body.min_admissions, pkg.min_admissions, 500);
  if (req.body?.credit_cost !== undefined) pkg.credit_cost = safePositiveInt(req.body.credit_cost, pkg.credit_cost, 100000);
  if (req.body?.base_salary_pkr !== undefined) pkg.base_salary_pkr = safePositiveInt(req.body.base_salary_pkr, pkg.base_salary_pkr, 1000000);
  if (req.body?.commission_pct !== undefined) {
    const c = Number(req.body.commission_pct);
    if (Number.isFinite(c) && c >= 0 && c <= 50) pkg.commission_pct = Math.round(c * 100) / 100;
  }
  if (req.body?.is_active !== undefined) {
    const nextActive = req.body.is_active ? 1 : 0;
    const activeCount = db.target_packages.filter((tp) => tp.is_active && tp.id !== pkg.id).length;
    if (!nextActive && activeCount === 0) {
      return sendErr(res, 'At least 1 active agent target offer must remain.', 400);
    }
    pkg.is_active = nextActive;
  }
  persistCmsState();
  return sendOk(res, `Updated agent target offer "${pkg.name}".`, pkg);
});

router.delete('/admin/target-packages/:id', requireAdminPermission('agents', 'delete'), (req, res) => {
  const idx = db.target_packages.findIndex((tp) => tp.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Agent target package not found.', 404);
  const activeOthers = db.target_packages.filter((tp, i) => i !== idx && tp.is_active).length;
  if (activeOthers === 0) {
    return sendErr(res, 'At least 1 active agent target offer must remain.', 400);
  }
  const [removed] = db.target_packages.splice(idx, 1);
  persistCmsState();
  return sendOk(res, `Removed agent target offer "${removed.name}".`);
});

router.patch('/admin/agents/:id/terms', requireAdminPermission('agents', 'edit'), (req, res) => {
  const agent = findUserById(req.params.id);
  if (!agent || agent.role !== 'AGENT') return sendErr(res, 'Agent account not found.', 404);
  let prof = db.agent_profiles.find((p) => p.user_id === agent.id);
  if (!prof) {
    prof = {
      user_id: agent.id,
      outreach_focus: '',
      bio: '',
      bank_verified: 0,
      custom_commission_pct: null,
      custom_monthly_target: null,
      custom_base_salary_pkr: null,
      updated_at: new Date().toISOString()
    };
    db.agent_profiles.push(prof);
  }

  if (req.body?.custom_commission_pct === null || req.body?.custom_commission_pct === '') {
    prof.custom_commission_pct = null;
  } else if (req.body?.custom_commission_pct !== undefined) {
    const c = Number(req.body.custom_commission_pct);
    if (!Number.isFinite(c) || c < 0 || c > 50) return sendErr(res, 'Commission % must be between 0 and 50.', 400);
    prof.custom_commission_pct = Math.round(c * 100) / 100;
  }

  if (req.body?.custom_monthly_target === null || req.body?.custom_monthly_target === '') {
    prof.custom_monthly_target = null;
  } else if (req.body?.custom_monthly_target !== undefined) {
    prof.custom_monthly_target = safePositiveInt(req.body.custom_monthly_target, 1, 500);
  }

  if (req.body?.custom_base_salary_pkr === null || req.body?.custom_base_salary_pkr === '') {
    prof.custom_base_salary_pkr = null;
  } else if (req.body?.custom_base_salary_pkr !== undefined) {
    prof.custom_base_salary_pkr = safePositiveInt(req.body.custom_base_salary_pkr, 0, 1000000);
  }
  prof.updated_at = new Date().toISOString();

  pushNotification({
    userId: agent.id,
    notifType: 'PERFORMANCE',
    title: 'Agent Commission & Target Terms Updated',
    message: `Admin updated your agent commission/target terms (Commission: ${prof.custom_commission_pct ?? 'Package Default'}%, Target: ${prof.custom_monthly_target ?? 'Package Default'}, Base Salary: ${prof.custom_base_salary_pkr != null ? `Rs. ${prof.custom_base_salary_pkr}` : 'Package Default'}).`,
    requiresAction: false,
    createdBy: req.user.id
  });
  persistCmsState();
  appendAuditLog({
    actorId: req.user.id,
    action: 'AGENT_TERMS_UPDATED',
    targetTable: 'agent_profiles',
    targetId: agent.id,
    details: {
      custom_commission_pct: prof.custom_commission_pct,
      custom_monthly_target: prof.custom_monthly_target,
      custom_base_salary_pkr: prof.custom_base_salary_pkr
    },
    ipAddress: req.ip
  });
  return sendOk(res, `Updated custom terms for ${agent.full_name}.`, prof);
});

router.post('/admin/agents/:id/payout-salary', requireAdminPermission('finance', 'approve'), (req, res) => {
  const agent = findUserById(req.params.id);
  if (!agent || agent.role !== 'AGENT') return sendErr(res, 'Agent account not found.', 404);
  const sub = db.agent_target_subscriptions.find(
    (s) => s.agent_id === agent.id && (s.status === 'TARGET_MET' || s.status === 'ACTIVE')
  );
  const agentProf = db.agent_profiles.find((p) => p.user_id === agent.id);
  const subPkg = sub ? db.target_packages.find((tp) => tp.id === sub.package_id) : null;
  const globalSalary = safePositiveInt(db.system_settings.get('default_base_salary_pkr') || '10000', 10000, 1000000);
  const defaultSalary = agentProf?.custom_base_salary_pkr != null
    ? Number(agentProf.custom_base_salary_pkr)
    : (subPkg ? Number(subPkg.base_salary_pkr) : globalSalary);
  const salaryPkr = safePositiveInt(req.body?.amount_pkr, defaultSalary, 1000000);
  const creditsBonus = safePositiveInt(req.body?.credits_bonus, 0, 100000);

  const { tx } = atomicAdjustUserCredits({
    userId: agent.id,
    delta: creditsBonus,
    txType: 'SALARY_PAYOUT',
    amountPkr: salaryPkr,
    txReference: `SAL-${new Date().toISOString().slice(0, 7)}-${agent.static_id || agent.id}`,
    status: 'VERIFIED',
    reviewedBy: req.user.id
  });
  if (sub) {
    sub.status = 'COMPLETED';
  }
  pushNotification({
    userId: agent.id,
    notifType: 'PERFORMANCE',
    title: `Monthly Salary Payout Recorded: Rs. ${salaryPkr.toLocaleString()} PKR`,
    message: `Admin verified your monthly base salary payout of Rs. ${salaryPkr.toLocaleString()} PKR (${tx.tx_code})${creditsBonus > 0 ? ` + ${creditsBonus} bonus credits` : ''}.`,
    requiresAction: false,
    createdBy: req.user.id
  });
  appendAuditLog({
    actorId: req.user.id,
    action: 'AGENT_SALARY_PAYOUT',
    targetTable: 'transactions',
    targetId: tx.id,
    details: { agent_id: agent.id, salary_pkr: salaryPkr, credits_bonus: creditsBonus },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Recorded Rs. ${salaryPkr.toLocaleString()} PKR salary payout for ${agent.full_name}.`, { tx, subscription: sub || null }, 201);
});

router.post('/admin/faculty', requireAdminPermission('teachers', 'create'), (req, res) => {
  const fullName = sanitizeText(req.body?.full_name, 120);
  const specialty = sanitizeText(req.body?.specialty, 180);
  const bio = sanitizeText(req.body?.bio, 500);
  const contactPhone = sanitizeText(req.body?.contact_phone, 32);
  if (!fullName || !specialty || !bio) {
    return sendErr(res, 'Instructor name, specialty, and bio are required.', 400);
  }
  const fac = {
    id: db.counters.faculty++,
    full_name: fullName,
    specialty,
    bio,
    contact_phone: contactPhone || '03309996272',
    rating: 4.9,
    review_count: 1,
    is_active: 1
  };
  db.faculty_directory.push(fac);
  persistCmsState();
  return sendOk(res, `Instructor ${fac.full_name} added to Faculty Directory.`, fac, 201);
});

router.delete('/admin/faculty/:id', requireAdminPermission('teachers', 'delete'), (req, res) => {
  const idx = db.faculty_directory.findIndex((f) => f.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Faculty member not found.', 404);
  db.faculty_directory.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Faculty member removed.');
});

router.post('/admin/certificates', requireAdminPermission('courses', 'create'), (req, res) => {
  const studentId = safePositiveInt(req.body?.student_id, 0);
  const courseId = safePositiveInt(req.body?.course_id, 0);
  const student = findUserById(studentId);
  const course = findCourseById(courseId);
  if (!student || student.status !== 'ACTIVE') return sendErr(res, 'Active student account not found.', 404);
  if (!course) return sendErr(res, 'Course not found.', 404);

  const customCode = sanitizeText(req.body?.cert_code, 48).toUpperCase();
  const certCode = customCode || `CERT-TGI-${new Date().getFullYear()}-${880 + db.counters.cert}`;
  if (db.certificates.some((c) => c.cert_code.toUpperCase() === certCode)) {
    return sendErr(res, 'Certificate code already exists.', 409);
  }

  const cert = {
    id: db.counters.cert++,
    cert_code: certCode,
    student_id: student.id,
    course_id: course.id,
    issued_at: new Date().toISOString(),
    status: 'VERIFIED'
  };
  db.certificates.unshift(cert);
  pushNotification({
    userId: student.id,
    notifType: 'ANNOUNCEMENT',
    title: `Verified Certificate Issued (${cert.cert_code})`,
    message: `Your official certificate for ${course.title} (${cert.cert_code}) has been issued and is verifiable publicly.`,
    requiresAction: false,
    createdBy: req.user.id
  });
  appendAuditLog({
    actorId: req.user.id,
    action: 'CERTIFICATE_ISSUED',
    targetTable: 'certificates',
    targetId: cert.id,
    details: { cert_code: cert.cert_code, student_static_id: student.static_id },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Certificate ${cert.cert_code} issued.`, {
    ...cert,
    student_name: student.full_name,
    student_static_id: student.static_id,
    course_title: course.title
  }, 201);
});

router.patch('/admin/certificates/:id', requireAdminPermission('courses', 'edit'), (req, res) => {
  const cert = db.certificates.find((c) => c.id === Number(req.params.id));
  if (!cert) return sendErr(res, 'Certificate not found.', 404);
  cert.status = req.body?.status === 'REVOKED' ? 'REVOKED' : 'VERIFIED';
  appendAuditLog({
    actorId: req.user.id,
    action: cert.status === 'REVOKED' ? 'CERTIFICATE_REVOKED' : 'CERTIFICATE_RESTORED',
    targetTable: 'certificates',
    targetId: cert.id,
    details: { cert_code: cert.cert_code },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Certificate ${cert.cert_code} marked ${cert.status}.`, cert);
});

router.delete('/admin/referral-codes/:id', requireAdminPermission('campaigns', 'delete'), (req, res) => {
  const idx = db.referral_codes.findIndex((c) => c.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Referral code not found.', 404);
  db.referral_codes.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Referral code deleted.');
});

router.delete('/admin/lectures/:id', requireAdminPermission('lectures', 'delete'), (req, res) => {
  const idx = db.lectures.findIndex((l) => l.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Lecture not found.', 404);
  db.lectures.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Lecture deleted.');
});

// ─── FILE UPLOADS, MEDIA LIBRARY & JOB OPPORTUNITIES ─────────────────────────

router.post('/admin/uploads', requireAdminPermission('media', 'create'), rateLimit({ windowMs: 60_000, max: 25, keyPrefix: 'adm_up' }), (req, res) => {
  const rawName = sanitizeText(req.body?.file_name, 160);
  const base64Input = typeof req.body?.content_base64 === 'string' ? req.body.content_base64.trim() : '';
  if (!rawName || !base64Input) {
    return sendErr(res, 'File name and base64 file content are required.', 400);
  }
  const ext = path.extname(rawName).toLowerCase();
  const allowedMime = UPLOAD_MIME_BY_EXT[ext];
  if (!allowedMime) {
    return sendErr(res, `Unsupported or unsafe file extension "${ext || 'none'}". Allowed: mp4, webm, mp3, jpg, png, webp, pdf, doc/docx, xls/xlsx, ppt/pptx, txt, zip.`, 400);
  }
  const stripped = base64Input.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(stripped, 'base64');
  const isVideoUpload = ext === '.mp4' || ext === '.webm';
  const maxBytes = isVideoUpload ? 40 * 1024 * 1024 : 15 * 1024 * 1024;
  if (!buffer.length || buffer.length > maxBytes) {
    return sendErr(res, `Uploaded file must be between 1 byte and ${isVideoUpload ? '40 MB' : '15 MB'}.`, 400);
  }
  if (!securityVerifyMagicBytes(ext, buffer)) {
    return sendErr(res, `Uploaded file failed magic-byte signature validation for "${ext}".`, 400);
  }

  const baseSlug = path.basename(rawName, ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'file';
  const storedName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${baseSlug}${ext}`;
  const destPath = safeResolveInDir(UPLOADS_DIR, storedName);
  if (!destPath) return sendErr(res, 'Invalid upload destination.', 400);

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(destPath, buffer);

  const mediaType = ['.mp4', '.webm'].includes(ext)
    ? 'VIDEO'
    : ['.jpg', '.jpeg', '.png', '.webp'].includes(ext)
      ? 'PHOTO'
      : ext === '.pdf'
        ? 'PDF'
        : 'OTHER';

  appendAuditLog({
    actorId: req.user.id,
    action: 'FILE_UPLOADED',
    targetTable: 'uploads',
    targetId: storedName,
    details: { original_name: rawName, size_bytes: buffer.length, media_type: mediaType },
    ipAddress: req.ip
  });

  return sendOk(res, 'File uploaded safely.', {
    file_url: `/uploads/${storedName}`,
    file_name: rawName,
    stored_name: storedName,
    mime_type: allowedMime,
    size_bytes: buffer.length,
    media_type: mediaType
  }, 201);
});

router.get('/admin/media', requireAdminPermission('media', 'view'), (_req, res) => {
  return sendOk(res, 'Media library loaded.', db.media_library.map((m) => ({
    ...m,
    course_title: findCourseById(m.course_id)?.title || 'General Media'
  })));
});

router.post('/admin/media', requireAdminPermission('media', 'create'), (req, res) => {
  const title = sanitizeText(req.body?.title, 180);
  const fileUrl = safeHttpOrUploadUrl(req.body?.file_url, 400);
  const mediaType = ['VIDEO', 'PHOTO', 'PDF', 'OTHER'].includes(req.body?.media_type) ? req.body.media_type : 'OTHER';
  if (!title || !fileUrl) {
    return sendErr(res, 'Media title and a valid file upload or https URL are required.', 400);
  }
  const courseId = req.body?.course_id ? safePositiveInt(req.body.course_id, 0, 999) : 0;
  const item = {
    id: db.counters.media++,
    course_id: courseId && findCourseById(courseId) ? courseId : 0,
    media_type: mediaType,
    title,
    description: sanitizeText(req.body?.description, 400),
    file_url: fileUrl,
    file_name: sanitizeText(req.body?.file_name, 160) || path.basename(fileUrl.split('?')[0]) || 'asset',
    mime_type: sanitizeText(req.body?.mime_type, 80) || 'application/octet-stream',
    size_bytes: safePositiveInt(req.body?.size_bytes, 0, 500 * 1024 * 1024),
    is_public: req.body?.is_public ? 1 : 0,
    watch_enabled: req.body?.watch_enabled === false ? 0 : 1,
    download_enabled: req.body?.download_enabled ? 1 : 0,
    created_at: new Date().toISOString()
  };
  db.media_library.unshift(item);
  persistCmsState();
  return sendOk(res, `Media asset "${item.title}" published.`, {
    ...item,
    course_title: findCourseById(item.course_id)?.title || 'General Media'
  }, 201);
});

router.patch('/admin/media/:id', requireAdminPermission('media', 'edit'), (req, res) => {
  const item = db.media_library.find((m) => m.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Media item not found.', 404);
  if (typeof req.body?.title === 'string' && req.body.title.trim()) item.title = sanitizeText(req.body.title, 180);
  if (typeof req.body?.description === 'string') item.description = sanitizeText(req.body.description, 400);
  for (const flag of ['is_public', 'watch_enabled', 'download_enabled']) {
    if (req.body?.[flag] !== undefined) item[flag] = req.body[flag] ? 1 : 0;
  }
  persistCmsState();
  return sendOk(res, 'Media permissions updated.', item);
});

router.delete('/admin/media/:id', requireAdminPermission('media', 'delete'), (req, res) => {
  const idx = db.media_library.findIndex((m) => m.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Media item not found.', 404);
  db.media_library.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Media asset deleted.');
});

router.patch('/admin/job-applications/:id', requireAdminPermission('candidates', 'edit'), (req, res) => {
  const app = db.job_applications.find((a) => a.id === Number(req.params.id));
  if (!app) return sendErr(res, 'Job application not found.', 404);
  const status = ['RECEIVED', 'UNDER_REVIEW', 'APPLIED', 'SHORTLISTED', 'INTERVIEW_SCHEDULED', 'INTERVIEWED', 'OFFERED', 'HIRED', 'REJECTED', 'WITHDRAWN'].includes(req.body?.status) ? req.body.status : null;
  if (!status) return sendErr(res, 'Invalid application status.', 400);
  app.status = status;
  const job = db.job_opportunities.find((j) => j.id === app.job_id);
  if (app.student_id) {
    pushNotification({
      userId: app.student_id,
      notifType: 'PERFORMANCE',
      title: `Job Application Update: ${status}`,
      message: `Your application for "${job?.title || 'Job Opening'}" (${job?.company || 'Partner Employer'}) has been updated to ${status}.`,
      requiresAction: false,
      createdBy: req.user.id
    });
  }
  persistCmsState();
  return sendOk(res, `Job application marked ${status}.`, app);
});

router.delete('/admin/jobs/:id', requireAdminPermission('jobs', 'delete'), (req, res) => {
  const idx = db.job_opportunities.findIndex((j) => j.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Job opportunity not found.', 404);
  const [removed] = db.job_opportunities.splice(idx, 1);
  deleteJobCascade(removed.id);
  persistCmsState();
  return sendOk(res, 'Job opportunity removed.');
});

export default router;
