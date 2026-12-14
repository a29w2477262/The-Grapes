import express from 'express';
import crypto from 'node:crypto';
import { db, findUserById, persistCmsState } from './db.js';
import {
  verifySessionToken,
  parseCookies,
  sanitizeText,
  safePositiveInt,
  rateLimit,
  verifySameOriginMutation
} from './security.js';
import {
  getTwoWeekAdvanceQuote,
  getStudentWalletSummary,
  enrollCourseTwoWeekAdvance,
  previewServiceActivation,
  activateServiceSubscription,
  cancelServiceSubscription,
  runBillingCycle,
  sanitizeServiceCatalogInput
} from './billingEngine.js';
import { requireDashboardFeature } from './platformControlRoutes.js';
import { requireAdminPermission } from './rbacMiddleware.js';

const router = express.Router();
router.use(verifySameOriginMutation);

const COOKIE_NAME = 'tgi_session';

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, data: null, errors });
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
      return sendErr(res, 'Forbidden resource.', 403, ['FORBIDDEN']);
    }
    next();
  };
}

// ─── WALLET SUMMARY & TWO-WEEK ADVANCE COURSE ENROLLMENT ─────────────────────

router.get('/wallet/summary', requireAuth, (req, res) => {
  const targetUser = req.user.role === 'ADMIN' && req.query.user_id
    ? findUserById(safePositiveInt(req.query.user_id, req.user.id))
    : req.user;
  if (!targetUser) return sendErr(res, 'User not found.', 404);
  return sendOk(res, 'Wallet and separated ledger loaded.', getStudentWalletSummary(targetUser));
});

router.get('/courses/advance-quote', (req, res) => {
  const courseId = safePositiveInt(req.query.course_id, 0, 999);
  const packageId = safePositiveInt(req.query.package_id, 0, 9999);
  try {
    const quote = getTwoWeekAdvanceQuote({ courseId, packageId });
    return sendOk(res, 'Two-week advance enrollment quote ready.', quote);
  } catch (err) {
    return sendErr(res, err.message === 'PACKAGE_NOT_FOUND' ? 'Course package not found.' : 'Course not found.', 404);
  }
});

router.post('/student/courses/advance-enroll', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 12, keyPrefix: 'stu_adv_enr' }), (req, res) => {
  const targetStudentId = req.user.role === 'ADMIN' && req.body?.student_id
    ? safePositiveInt(req.body.student_id, req.user.id)
    : req.user.id;
  const courseId = safePositiveInt(req.body?.course_id, 0, 999);
  const packageId = safePositiveInt(req.body?.package_id, 0, 9999);
  const studyMode = req.body?.study_mode === 'PHYSICAL' ? 'PHYSICAL' : 'ONLINE';
  const shiftSlot = ['DAY', 'NIGHT', 'EVENING'].includes(req.body?.shift_slot) ? req.body.shift_slot : 'DAY';

  try {
    const result = enrollCourseTwoWeekAdvance({
      studentId: targetStudentId,
      courseId,
      packageId,
      studyMode,
      shiftSlot,
      actorId: req.user.id
    });
    return sendOk(res, `Enrolled in ${result.quote.course_title} with ${result.quote.advance_weeks}-week advance paid.`, result, 201);
  } catch (err) {
    const status = err.status || 400;
    return res.status(status).json({
      success: false,
      message: err.message || 'Unable to complete two-week advance enrollment.',
      data: err.details || null,
      errors: [err.code || 'ENROLLMENT_FAILED']
    });
  }
});

// ─── CREDIT-BASED SERVICES CATALOG & SUBSCRIPTIONS ───────────────────────────

router.get('/services/catalog', (req, res) => {
  const includeInactive = req.query.all === '1';
  const user = getAuthenticatedUser(req);
  const canSeeAll = includeInactive && user?.role === 'ADMIN';
  const items = (db.services_catalog || []).filter((s) => (canSeeAll ? true : Boolean(s.is_active)));
  return sendOk(res, 'Credit-based services catalog loaded.', { services: items });
});

router.get('/services/:id/preview', requireAuth, requireRole('STUDENT', 'AGENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'services'), (req, res) => {
  const serviceId = safePositiveInt(req.params.id, 0);
  try {
    const preview = previewServiceActivation(req.user, serviceId);
    return sendOk(res, 'Service activation preview calculated.', preview);
  } catch (err) {
    return sendErr(res, err.message, err.status || 400);
  }
});

router.post('/services/:id/activate', requireAuth, requireRole('STUDENT', 'AGENT', 'ADMIN'), requireDashboardFeature('STUDENT', 'services'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'svc_act' }), (req, res) => {
  const serviceId = safePositiveInt(req.params.id, 0);
  try {
    const result = activateServiceSubscription(req.user, serviceId, req.user.id);
    return sendOk(res, `Service "${result.subscription.service_name}" activated successfully.`, result, 201);
  } catch (err) {
    return sendErr(res, err.message, err.status || 400, err.code ? [err.code] : []);
  }
});

router.post('/services/subscriptions/:subId/cancel', requireAuth, requireRole('STUDENT', 'AGENT', 'ADMIN'), (req, res) => {
  const subId = safePositiveInt(req.params.subId, 0);
  try {
    const sub = cancelServiceSubscription(req.user, subId, req.user.id);
    return sendOk(res, `Subscription ${sub.subscription_code} cancelled.`, { subscription: sub });
  } catch (err) {
    return sendErr(res, err.message, err.status || 400);
  }
});

router.get('/services/my-subscriptions', requireAuth, (req, res) => {
  const uid = req.user.role === 'ADMIN' && req.query.user_id
    ? safePositiveInt(req.query.user_id, req.user.id)
    : req.user.id;
  const subs = (db.service_subscriptions || []).filter((s) => s.user_id === uid);
  const txs = (db.service_billing_transactions || []).filter((t) => t.user_id === uid).slice(0, 50);
  return sendOk(res, 'Service subscriptions loaded.', { subscriptions: subs, transactions: txs });
});

// ─── SUPERADMIN SERVICES CRUD & AUTOMATED BILLING CONTROL ────────────────────

router.get('/admin/services', requireAdminPermission('services', 'view'), (_req, res) => {
  const catalog = db.services_catalog || [];
  const subs = (db.service_subscriptions || []).map((s) => ({
    ...s,
    user_name: findUserById(s.user_id)?.full_name || 'Student',
    user_static_id: findUserById(s.user_id)?.static_id || ''
  }));
  const txs = (db.service_billing_transactions || []).slice(0, 100);
  const obligations = (db.outstanding_obligations || []).filter((o) => o.status === 'OPEN').map((o) => ({
    ...o,
    user_name: findUserById(o.user_id)?.full_name || 'Student'
  }));
  const runs = (db.billing_job_runs || []).slice(0, 25);
  return sendOk(res, 'Admin service & billing console loaded.', {
    services: catalog,
    subscriptions: subs,
    service_transactions: txs,
    open_obligations: obligations,
    billing_runs: runs
  });
});

router.post('/admin/services', requireAdminPermission('services', 'create'), (req, res) => {
  try {
    const parsed = sanitizeServiceCatalogInput(req.body);
    const code = sanitizeText(req.body?.service_code, 32).toUpperCase() || `SVC-${100 + db.counters.service}`;
    const item = {
      id: db.counters.service++,
      service_code: code,
      ...parsed,
      is_archived: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    db.services_catalog.unshift(item);
    persistCmsState();
    return sendOk(res, `Service "${item.name}" created.`, { service: item }, 201);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.patch('/admin/services/:id', requireAdminPermission('services', 'edit'), (req, res) => {
  const svc = (db.services_catalog || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!svc) return sendErr(res, 'Service not found.', 404);
  try {
    const parsed = sanitizeServiceCatalogInput(req.body, svc);
    Object.assign(svc, parsed, { updated_at: new Date().toISOString() });
    persistCmsState();
    return sendOk(res, `Service "${svc.name}" updated.`, { service: svc });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/services/:id/archive', requireAdminPermission('services', 'edit'), (req, res) => {
  const svc = (db.services_catalog || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!svc) return sendErr(res, 'Service not found.', 404);
  svc.is_archived = 1;
  svc.is_active = 0;
  svc.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `Service "${svc.name}" archived.`, { service: svc });
});

router.post('/admin/services/:id/restore', requireAdminPermission('services', 'restore'), (req, res) => {
  const svc = (db.services_catalog || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!svc) return sendErr(res, 'Service not found.', 404);
  svc.is_archived = 0;
  svc.is_active = 1;
  svc.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `Service "${svc.name}" restored.`, { service: svc });
});

router.delete('/admin/services/:id', requireAdminPermission('services', 'delete'), (req, res) => {
  const idx = (db.services_catalog || []).findIndex((s) => s.id === safePositiveInt(req.params.id, 0));
  if (idx === -1) return sendErr(res, 'Service not found.', 404);
  const [removed] = db.services_catalog.splice(idx, 1);
  persistCmsState();
  return sendOk(res, `Service "${removed.name}" deleted.`);
});

router.post('/admin/billing/run-now', requireAdminPermission('finance', 'manage'), rateLimit({ windowMs: 30_000, max: 10, keyPrefix: 'adm_bill' }), (req, res) => {
  const asOfDate = typeof req.body?.as_of_date === 'string' ? sanitizeText(req.body.as_of_date, 20) : null;
  const result = runBillingCycle({
    triggerSource: 'ADMIN_MANUAL',
    asOfDate,
    actorId: req.user.id
  });
  return sendOk(res, 'Automated billing cycle executed.', result);
});

// Hostinger HTTP Cron endpoint (X-Cron-Secret or Admin authenticated)
router.post('/cron/billing-run', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'cron_bill' }), (req, res) => {
  const configuredSecret = String(process.env.CRON_SECRET || '').trim();
  const providedSecret = String(req.get('x-cron-secret') || req.body?.cron_secret || '').trim();
  const adminUser = getAuthenticatedUser(req);

  let authorized = Boolean(adminUser && adminUser.role === 'ADMIN');
  if (!authorized && configuredSecret && providedSecret && configuredSecret.length === providedSecret.length) {
    authorized = crypto.timingSafeEqual(Buffer.from(configuredSecret), Buffer.from(providedSecret));
  }
  if (!authorized) {
    return sendErr(res, 'Unauthorized cron invocation.', 401, ['UNAUTHORIZED']);
  }

  const asOfDate = typeof req.body?.as_of_date === 'string' ? sanitizeText(req.body.as_of_date, 20) : null;
  const result = runBillingCycle({
    triggerSource: 'HOSTINGER_CRON',
    asOfDate,
    actorId: adminUser?.id || null
  });
  return sendOk(res, 'Cron billing cycle executed.', result);
});

export default router;
