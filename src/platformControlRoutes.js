import express from 'express';
import {
  db,
  findUserById,
  persistCmsState,
  appendAuditLog,
  recordSystemActivity,
  findCourseById
} from './db.js';
import {
  verifySessionToken,
  parseCookies,
  sanitizeText,
  safePositiveInt,
  safeHttpOrUploadUrl,
  verifySameOriginMutation,
  rateLimit,
  getHostSecurityProfile
} from './security.js';
import { getSchemaInspectionSummary, runPendingMigrations } from './migrationManager.js';
import {
  createBackup,
  getBackupDownloadPath,
  verifyBackupIntegrity,
  deleteBackupRecord,
  restoreFromBackup,
  runUpdatePrecheck,
  createPreUpdateBackup,
  stageUpdatePackage,
  runUpdateMigrationStage,
  runUpdateHealthCheck,
  activateStagedUpdate,
  rollbackLastUpdate,
  getUpdateCenterStatus
} from './backupUpdateService.js';
import {
  getPublicEmailSettings,
  updateEmailSettings,
  verifySmtpConnection,
  sendTransactionalEmail,
  getOtpSettings,
  updateOtpSettings,
  issueOtpChallengeWithPolicy
} from './emailOtpService.js';
import {
  getAuthUserFromRequest,
  hasAdminPermission as sharedHasAdminPermission,
  requireAdminPermission,
  requireAdminAuth,
  validatePrivilegeSafety,
  RBAC_PERMISSION_CATALOG,
  getAdminEffectivePermissions
} from './rbacMiddleware.js';
import { getEncryptionKeyStatus } from './security.js';
import { broadcastCampaignUpdate, broadcastToRole } from './realtimeHub.js';

const router = express.Router();

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, data: null, errors });
}

const getAuthUser = getAuthUserFromRequest;
const hasAdminPermission = sharedHasAdminPermission;
const requireAdminPerm = (permKey, action = null) => requireAdminPermission(permKey, action);

const CRITICAL_DASHBOARD_TABS = new Set(['overview', 'profile']);

export function isDashboardFeatureEnabled(role, tabKey) {
  const r = String(role || '').toUpperCase();
  if (CRITICAL_DASHBOARD_TABS.has(tabKey)) return true;
  const cfg = db.dashboard_configs?.[r];
  if (!cfg || !Array.isArray(cfg.tabs)) return true;
  const found = cfg.tabs.find((t) => t.key === tabKey);
  if (!found) return true;
  return found.enabled !== false;
}

export function requireDashboardFeature(role, tabKey) {
  return (req, res, next) => {
    const user = getAuthUser(req);
    if (!user) return next();
    if (user.role === 'ADMIN') return next();
    if (user.role === role && !isDashboardFeatureEnabled(role, tabKey)) {
      return sendErr(res, `This ${role.toLowerCase()} dashboard section (${tabKey}) has been disabled by administration.`, 403, ['FEATURE_DISABLED_BY_ADMIN']);
    }
    return next();
  };
}

function isWithinSchedule(item, nowMs = Date.now()) {
  if (!item || !item.is_active || item.is_archived) return false;
  if (item.starts_at) {
    const s = Date.parse(item.starts_at);
    if (Number.isFinite(s) && s > nowMs) return false;
  }
  if (item.ends_at) {
    const e = Date.parse(item.ends_at);
    if (Number.isFinite(e) && e < nowMs) return false;
  }
  return true;
}

function matchesAudienceAndPage(item, role, pagePath) {
  const audiences = Array.isArray(item.audiences) && item.audiences.length ? item.audiences.map((a) => String(a).toUpperCase()) : ['ALL'];
  const normRole = String(role || 'PUBLIC').toUpperCase();
  const audOk = audiences.includes('ALL')
    || audiences.includes(normRole)
    || (normRole !== 'PUBLIC' && audiences.includes('LOGGED_IN'));
  if (!audOk) return false;

  const scope = String(item.page_scope || 'ALL').trim();
  if (!scope || scope.toUpperCase() === 'ALL') return true;
  const p = String(pagePath || '').toLowerCase();
  return scope.split(',').some((rawSeg) => {
    let s = rawSeg.trim().toLowerCase();
    if (!s) return false;
    if (s === 'all' || s === '*') return true;
    s = s.replace(/^https?:\/\/[^/]+/i, '').replace(/\/+$/, '') || '/';
    if (s === '/') {
      return p === '/' || p === '' || p.includes('/home/');
    }
    if (s === 'home' || s === '/home') {
      return p === '/' || p.includes('/home');
    }
    return p.includes(s);
  });
}

// ── PUBLIC / PORTAL CAMPAIGNS, ANNOUNCEMENTS, PROMOTIONS & POPUPS ───────────
router.get('/public/campaigns', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const user = getAuthUser(req);
  const role = user ? user.role : 'PUBLIC';
  const pagePath = sanitizeText(req.query.page || '', 120);
  const nowMs = Date.now();

  const bars = (db.announcement_bars || [])
    .filter((b) => isWithinSchedule(b, nowMs) && matchesAudienceAndPage(b, role, pagePath))
    .sort((a, b) => Number(a.priority || 10) - Number(b.priority || 10));

  const popups = (db.popup_messages || [])
    .filter((p) => isWithinSchedule(p, nowMs) && matchesAudienceAndPage(p, role, pagePath));

  // Public/Student safe promotion view (never expose internal Agent bonus margins to students/public)
  const visiblePromos = (db.promotions || [])
    .filter((pr) => isWithinSchedule(pr, nowMs))
    .filter((pr) => {
      if (role === 'AGENT' || role === 'ADMIN') return true;
      return pr.promo_type !== 'AGENT_BONUS' && pr.eligible_role !== 'AGENT';
    })
    .map((pr) => ({
      id: pr.id,
      promo_code: pr.promo_code,
      title: pr.title,
      title_ur: pr.title_ur || '',
      promo_type: pr.promo_type,
      discount_kind: pr.discount_kind,
      discount_value: Number(pr.discount_value || 0),
      max_discount_pkr: pr.max_discount_pkr ? Number(pr.max_discount_pkr) : null,
      min_spend_pkr: Number(pr.min_spend_pkr || 0),
      target_scope: pr.target_scope || 'ALL',
      eligible_role: pr.eligible_role || 'ALL',
      banner_text: pr.banner_text || '',
      ends_at: pr.ends_at || null
    }));

  const secProfile = getHostSecurityProfile(req);
  const otpPublicPolicy = {
    otp_length: Number(db.otp_settings?.otp_length || 6),
    resend_cooldown_seconds: Number(db.otp_settings?.resend_cooldown_seconds || 60),
    flows: db.otp_settings?.flows || {},
    channels: db.otp_settings?.channels || { email: true, phone: true, whatsapp: true },
    student_otp_required: Boolean(db.otp_settings?.flows?.student_registration || (db.otp_settings?.auto_require_on_domain !== false && secProfile.is_hosted_domain)),
    agent_otp_required: Boolean(db.otp_settings?.flows?.agent_registration || (db.otp_settings?.auto_require_on_domain !== false && secProfile.is_hosted_domain)),
    login_otp_required: Boolean(db.otp_settings?.flows?.login),
    email_configured: Boolean(db.email_settings?.is_configured && db.email_settings?.is_verified)
  };

  return sendOk(res, 'Active campaigns & policy config loaded.', {
    announcement_bars: bars,
    popups,
    promotions: visiblePromos,
    maintenance_mode: db.maintenance_mode?.enabled ? { enabled: true, message: db.maintenance_mode.message } : { enabled: false },
    otp_policy: otpPublicPolicy,
    dashboard_config: user && db.dashboard_configs?.[user.role] ? db.dashboard_configs[user.role] : null
  });
});

router.get('/announcements/active', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const user = getAuthUser(req);
  const role = user ? user.role : 'PUBLIC';
  const pagePath = sanitizeText(req.query.page || '', 120);
  const nowMs = Date.now();
  const bars = (db.announcement_bars || [])
    .filter((b) => isWithinSchedule(b, nowMs) && matchesAudienceAndPage(b, role, pagePath))
    .sort((a, b) => Number(a.priority || 10) - Number(b.priority || 10));
  return sendOk(res, 'Active announcement bars loaded.', { announcements: bars });
});

router.get('/popups/active', (req, res) => {
  const user = getAuthUser(req);
  const role = user ? user.role : 'PUBLIC';
  const pagePath = sanitizeText(req.query.page || '', 120);
  const nowMs = Date.now();
  const popups = (db.popup_messages || [])
    .filter((p) => isWithinSchedule(p, nowMs) && matchesAudienceAndPage(p, role, pagePath));
  return sendOk(res, 'Active popups loaded.', { popups });
});

router.get('/promotions/active', (req, res) => {
  const user = getAuthUser(req);
  const role = user ? user.role : 'PUBLIC';
  const nowMs = Date.now();
  const promos = (db.promotions || [])
    .filter((pr) => isWithinSchedule(pr, nowMs))
    .filter((pr) => (role === 'AGENT' || role === 'ADMIN') ? true : (pr.promo_type !== 'AGENT_BONUS' && pr.eligible_role !== 'AGENT'));
  return sendOk(res, 'Active promotions loaded.', { promotions: promos });
});

router.post('/promotions/evaluate', verifySameOriginMutation, rateLimit({ windowMs: 60_000, max: 40, keyPrefix: 'promo-eval' }), (req, res) => {
  const user = getAuthUser(req);
  const code = sanitizeText(req.body?.promo_code || req.body?.code || '', 40).toUpperCase();
  const baseAmount = Number(req.body?.amount_pkr || 0);
  const courseId = safePositiveInt(req.body?.course_id, 0, 9999);
  const role = user?.role || sanitizeText(req.body?.role || 'STUDENT', 20).toUpperCase();

  if (!code) return sendErr(res, 'Please enter a promo or discount code.', 400);
  const promo = (db.promotions || []).find((p) => p.promo_code.toUpperCase() === code);
  if (!promo) return sendErr(res, `Promotion code "${code}" was not found.`, 404);
  if (!isWithinSchedule(promo)) return sendErr(res, 'This promotion is inactive or outside its valid schedule window.', 400);
  if (promo.usage_limit && Number(promo.used_count || 0) >= Number(promo.usage_limit)) {
    return sendErr(res, 'This promotion code has reached its redemption limit.', 400);
  }
  if (user && promo.per_user_limit && Number(promo.per_user_limit) > 0) {
    const usedByUser = (db.transactions || []).filter((t) =>
      t.user_id === user.id &&
      String(t.promo_code || '').toUpperCase() === code &&
      t.status !== 'REJECTED'
    ).length;
    if (usedByUser >= Number(promo.per_user_limit)) {
      return sendErr(res, `You have already reached the per-user redemption limit (${promo.per_user_limit}) for "${code}".`, 400);
    }
  }
  if (promo.eligible_role !== 'ALL' && promo.eligible_role !== role && role !== 'ADMIN') {
    return sendErr(res, `Promotion "${code}" is restricted to ${promo.eligible_role} accounts.`, 403);
  }
  if (promo.promo_type === 'AGENT_BONUS' && role !== 'AGENT' && role !== 'ADMIN') {
    return sendErr(res, 'This promotion code is not valid for student tuition checkout.', 403);
  }

  let effectiveBase = Number.isFinite(baseAmount) && baseAmount > 0 ? baseAmount : 0;
  if (!effectiveBase && courseId) {
    const course = findCourseById(courseId);
    const pkg = db.course_packages.find((p) => p.course_id === course?.id && p.is_active);
    effectiveBase = Number(pkg?.fee_pkr || 0);
  }
  if (effectiveBase < Number(promo.min_spend_pkr || 0)) {
    return sendErr(res, `Minimum order amount of Rs. ${Number(promo.min_spend_pkr).toLocaleString()} required for code ${code}.`, 400);
  }

  let discountPkr = promo.discount_kind === 'PERCENT'
    ? Math.round((effectiveBase * Number(promo.discount_value || 0)) / 100)
    : Math.round(Number(promo.discount_value || 0));
  if (promo.max_discount_pkr && Number(promo.max_discount_pkr) > 0) {
    discountPkr = Math.min(discountPkr, Number(promo.max_discount_pkr));
  }
  discountPkr = Math.min(effectiveBase, Math.max(0, discountPkr));
  const netPkr = Math.max(0, effectiveBase - discountPkr);

  return sendOk(res, `Promo ${promo.promo_code} applied: Rs. ${discountPkr.toLocaleString()} discount.`, {
    promo_code: promo.promo_code,
    title: promo.title,
    promo_type: promo.promo_type,
    original_pkr: effectiveBase,
    discount_pkr: discountPkr,
    net_payable_pkr: netPkr
  });
});

// ── ADMIN: SCHEMA MIGRATIONS & DB INSPECTOR ─────────────────────────────────
router.get('/admin/system/schema', requireAdminPerm('backups_updates'), async (_req, res) => {
  try {
    const summary = await getSchemaInspectionSummary();
    return sendOk(res, 'Schema inspection loaded.', summary);
  } catch (err) {
    return sendErr(res, err.message, 500);
  }
});

router.post('/admin/system/migrations/run', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  try {
    const dryRun = Boolean(req.body?.dry_run);
    if (!dryRun) {
      await createBackup({ scope: 'DATABASE', format: 'json', trigger: 'PRE_UPDATE', actorId: req.user.id, note: 'Auto safety snapshot before migration run' });
    }
    const result = await runPendingMigrations({ dryRun, actorId: req.user.id });
    return sendOk(res, dryRun ? 'Dry-run inspection complete.' : `Migrations complete (${result.executed.length} executed).`, result);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

// ── ADMIN: BACKUP & RESTORE CENTER ──────────────────────────────────────────
router.get('/admin/backups', requireAdminPerm('backups_updates'), (_req, res) => {
  return sendOk(res, 'Backups loaded.', {
    backups: (db.backup_history || []).filter((b) => b.status !== 'DELETED'),
    schedule: db.backup_schedule,
    available_tables: [
      'users', 'identity_documents', 'courses', 'course_packages', 'enrollments', 'weekly_fee_schedules',
      'transactions', 'wallet_ledger', 'services_catalog', 'service_subscriptions', 'announcement_bars',
      'promotions', 'popup_messages', 'api_keys', 'email_settings', 'otp_settings', 'teacher_performance'
    ]
  });
});

router.post('/admin/backups', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  try {
    const record = await createBackup({
      scope: req.body?.scope || 'FULL',
      format: req.body?.format || 'zip',
      tables: Array.isArray(req.body?.tables) ? req.body.tables : [],
      trigger: 'MANUAL',
      actorId: req.user.id,
      note: req.body?.note || ''
    });
    return sendOk(res, `Backup ${record.backup_code} created safely.`, { backup: record }, 201);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.get('/admin/backups/:id/download', requireAdminPerm('backups_updates'), (req, res) => {
  const found = getBackupDownloadPath(req.params.id);
  if (!found) return sendErr(res, 'Backup archive not found.', 404);
  return res.download(found.filePath, found.record.file_name);
});

router.post('/admin/backups/:id/verify', verifySameOriginMutation, requireAdminPerm('backups_updates'), (req, res) => {
  try {
    const result = verifyBackupIntegrity(req.params.id);
    return sendOk(res, result.valid ? 'Backup SHA-256 checksum verified OK.' : 'Backup integrity mismatch detected!', result);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/backups/:id/restore', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  if (!hasAdminPermission(req.user, '*')) {
    return sendErr(res, 'Only Super Administrator can restore live system backups.', 403, ['SUPER_ADMIN_ONLY']);
  }
  try {
    const out = await restoreFromBackup({
      backupId: req.params.id,
      confirmRestore: Boolean(req.body?.confirm_restore),
      restoreMode: req.body?.restore_mode === 'EXACT_SNAPSHOT' ? 'EXACT_SNAPSHOT' : 'MERGE_ADDITIVE',
      actorId: req.user.id
    });
    return sendOk(res, `Restored safely from ${out.restored_from}. Fresh safety snapshot ${out.safety_backup.backup_code} saved first.`, out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.delete('/admin/backups/:id', verifySameOriginMutation, requireAdminPerm('backups_updates'), (req, res) => {
  try {
    const confirm = req.body?.confirm === true || req.query.confirm === '1';
    const rec = deleteBackupRecord(req.params.id, { confirm, actorId: req.user.id });
    return sendOk(res, `Backup ${rec.backup_code} deleted.`, { backup: rec });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.patch('/admin/backups/schedule', verifySameOriginMutation, requireAdminPerm('backups_updates'), (req, res) => {
  const sched = db.backup_schedule;
  if (req.body?.enabled !== undefined) sched.enabled = Boolean(req.body.enabled);
  if (['DAILY', 'WEEKLY', 'MONTHLY'].includes(String(req.body?.frequency || '').toUpperCase())) {
    sched.frequency = String(req.body.frequency).toUpperCase();
  }
  if (req.body?.include_db !== undefined) sched.include_db = Boolean(req.body.include_db);
  if (req.body?.include_files !== undefined) sched.include_files = Boolean(req.body.include_files);
  if (req.body?.retention_count !== undefined) {
    sched.retention_count = Math.max(2, Math.min(100, safePositiveInt(req.body.retention_count, 10, 100)));
  }
  if (req.body?.max_storage_mb !== undefined) {
    sched.max_storage_mb = Math.max(50, Math.min(20000, safePositiveInt(req.body.max_storage_mb, 500, 20000)));
  }
  persistCmsState();
  return sendOk(res, 'Automated backup schedule updated.', { schedule: sched });
});

// ── ADMIN: 6-STAGE SAFE WEBSITE UPDATE & HOSTINGER DEPLOYMENT ───────────────
router.get('/admin/updates/status', requireAdminPerm('backups_updates'), (_req, res) => {
  return sendOk(res, 'Update center status loaded.', getUpdateCenterStatus());
});

router.post('/admin/updates/precheck', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (_req, res) => {
  try {
    const out = await runUpdatePrecheck();
    return sendOk(res, 'Stage 1 pre-update checks completed.', out);
  } catch (err) {
    return sendErr(res, err.message, 500);
  }
});

router.post('/admin/updates/pre-backup', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  try {
    const out = await createPreUpdateBackup({ actorId: req.user.id });
    return sendOk(res, `Stage 2 complete: Pre-update backup ${out.backup.backup_code} created.`, out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/updates/stage', verifySameOriginMutation, requireAdminPerm('backups_updates'), (req, res) => {
  try {
    const staged = stageUpdatePackage({
      fileName: req.body?.file_name || 'update.zip',
      contentBase64: req.body?.content_base64 || '',
      targetVersion: req.body?.target_version || '',
      actorId: req.user.id
    });
    return sendOk(res, `Stage 3 complete: Validated ${staged.files_count} files (${staged.protected_skipped.length} protected paths preserved).`, { workflow: staged });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/updates/migrate', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  try {
    const out = await runUpdateMigrationStage({ actorId: req.user.id });
    return sendOk(res, 'Stage 4 complete: Additive database migrations verified.', out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/updates/health-check', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (_req, res) => {
  try {
    const out = await runUpdateHealthCheck();
    return sendOk(res, out.health.healthy ? 'Stage 5 complete: System health check passed.' : 'Health check detected pending items.', out);
  } catch (err) {
    return sendErr(res, err.message, 500);
  }
});

router.post('/admin/updates/activate', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  if (!hasAdminPermission(req.user, '*')) {
    return sendErr(res, 'Only Super Administrator can activate system updates.', 403);
  }
  try {
    const out = await activateStagedUpdate({ actorId: req.user.id });
    return sendOk(res, `Stage 6 complete: ${out.files_applied} update files activated safely.`, out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/updates/rollback', verifySameOriginMutation, requireAdminPerm('backups_updates'), async (req, res) => {
  if (!hasAdminPermission(req.user, '*')) {
    return sendErr(res, 'Only Super Administrator can trigger rollback.', 403);
  }
  try {
    const out = await rollbackLastUpdate({ confirmRollback: Boolean(req.body?.confirm_rollback), actorId: req.user.id });
    return sendOk(res, `Rollback complete from ${out.restored.restored_from}.`, out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.patch('/admin/updates/maintenance', verifySameOriginMutation, requireAdminPerm('backups_updates'), (req, res) => {
  const mm = db.maintenance_mode;
  mm.enabled = Boolean(req.body?.enabled);
  if (typeof req.body?.message === 'string' && req.body.message.trim()) {
    mm.message = sanitizeText(req.body.message, 300);
  }
  mm.started_at = mm.enabled ? new Date().toISOString() : null;
  mm.enabled_by = mm.enabled ? req.user.id : null;
  persistCmsState();
  broadcastCampaignUpdate('maintenance:updated', { maintenance_mode: mm });
  return sendOk(res, mm.enabled ? 'Maintenance mode enabled.' : 'Maintenance mode disabled.', { maintenance_mode: mm });
});

// ── ADMIN: EMAIL & SMTP + OTP SETTINGS ──────────────────────────────────────
router.get('/admin/email-settings', requireAdminPerm('email_otp', 'view'), (_req, res) => {
  return sendOk(res, 'Email & SMTP configuration loaded.', {
    email_settings: getPublicEmailSettings(),
    recent_logs: (db.email_logs || []).slice(0, 60)
  });
});

router.get('/admin/email-settings/diagnostics', requireAdminPerm('email_otp', 'view'), (_req, res) => {
  const pub = getPublicEmailSettings();
  return sendOk(res, 'Email & encryption diagnostics loaded.', {
    provider: pub.provider,
    smtp_host: pub.smtp_host,
    smtp_port: pub.smtp_port,
    encryption: pub.encryption,
    sender_email: pub.sender_email,
    has_smtp_pass: pub.has_smtp_pass,
    decryption_ok: pub.decryption_ok,
    decryption_code: pub.decryption_code,
    health_code: pub.health_code,
    encryption_status: getEncryptionKeyStatus(),
    dns_checklist: pub.dns_checklist,
    last_error: pub.last_error,
    last_verified_at: pub.last_verified_at
  });
});

router.patch('/admin/email-settings', verifySameOriginMutation, requireAdminPerm('email_otp', 'edit'), (req, res) => {
  try {
    const updated = updateEmailSettings(req.body || {}, req.user.id);
    const passMsg = updated.password_status === 'UPDATED'
      ? 'Password encrypted and saved.'
      : updated.password_status === 'CLEARED'
        ? 'Saved password cleared.'
        : updated.password_status === 'RETAINED'
          ? 'Existing saved password retained.'
          : 'No password saved yet.';
    return sendOk(res, `Email SMTP settings saved (${passMsg}). Click "Test Connection" to verify.`, {
      email_settings: updated,
      password_status: updated.password_status
    });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/email-settings/test-connection', verifySameOriginMutation, requireAdminPerm('email_otp', 'manage'), async (req, res) => {
  try {
    const result = await verifySmtpConnection({ actorId: req.user.id });
    if (!result.verified) {
      return res.status(400).json({
        success: false,
        message: result.error || 'SMTP verification failed.',
        data: result,
        errors: [result.error_category || 'SMTP_VERIFY_FAILED']
      });
    }
    return sendOk(res, 'SMTP server handshake verified successfully!', result);
  } catch (err) {
    return sendErr(res, err.message || 'SMTP verification failed.', 500, ['SMTP_VERIFY_ERROR']);
  }
});

router.post('/admin/email-settings/test-send', verifySameOriginMutation, requireAdminPerm('email_otp', 'manage'), async (req, res) => {
  try {
    const to = sanitizeText(req.body?.to || req.user.email, 160);
    const out = await sendTransactionalEmail({
      to,
      subject: 'The Grapes Institute — SMTP Verification Test Email',
      text: `Assalam-o-Alaikum! This test email confirms live SMTP delivery from ${db.email_settings?.sender_email || 'noreply@thegrapesofficial.com'} at ${new Date().toISOString()}.`,
      templateType: 'TEST_EMAIL',
      flow: 'ADMIN_TEST'
    });
    if (!out.sent) {
      return res.status(400).json({
        success: false,
        message: out.error || 'Test email delivery failed.',
        data: out,
        errors: [out.error_category || out.status || 'EMAIL_FAILED']
      });
    }
    return sendOk(res, `Test email sent to ${to} (Message ID: ${out.message_id || 'OK'}).`, out);
  } catch (err) {
    return sendErr(res, err.message || 'Test email failed.', 500, ['EMAIL_SEND_ERROR']);
  }
});

router.get('/admin/email-logs', requireAdminPerm('email_otp'), (_req, res) => {
  return sendOk(res, 'Email delivery logs loaded.', { logs: (db.email_logs || []).slice(0, 120) });
});

router.get('/admin/otp-settings', requireAdminPerm('email_otp'), (_req, res) => {
  return sendOk(res, 'OTP policy configuration loaded.', { otp_settings: getOtpSettings() });
});

router.patch('/admin/otp-settings', verifySameOriginMutation, requireAdminPerm('email_otp'), (req, res) => {
  try {
    const updated = updateOtpSettings(req.body || {}, req.user.id);
    broadcastCampaignUpdate('otp_policy:updated', { flows: updated.flows });
    return sendOk(res, 'OTP flows and verification rules updated.', { otp_settings: updated });
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

router.post('/admin/otp-settings/test-send', verifySameOriginMutation, requireAdminPerm('email_otp'), async (req, res) => {
  try {
    const channel = String(req.body?.channel || 'EMAIL').toUpperCase();
    const target = sanitizeText(req.body?.target || req.user.email, 160);
    const out = await issueOtpChallengeWithPolicy({
      req,
      channel,
      target,
      flow: 'admin_test',
      userId: req.user.id,
      lang: req.body?.lang === 'ur' ? 'ur' : 'en'
    });
    return sendOk(res, `OTP test dispatched via ${channel} (${out.delivery_status}).`, out);
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
});

// ── ADMIN: ANNOUNCEMENT BARS, PROMOTIONS, POPUPS ────────────────────────────
router.get('/admin/announcement-bars', requireAdminPerm('campaigns'), (_req, res) => {
  return sendOk(res, 'Announcement bars loaded.', { bars: db.announcement_bars || [] });
});

router.post('/admin/announcement-bars', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 180);
  const message = sanitizeText(b.message, 600);
  if (!title || !message) return sendErr(res, 'Announcement title and message are required.', 400);
  const now = new Date().toISOString();
  const item = {
    id: db.counters.announcementBar++,
    title,
    title_ur: sanitizeText(b.title_ur, 220),
    message,
    message_ur: sanitizeText(b.message_ur, 600),
    cta_text: sanitizeText(b.cta_text, 60),
    cta_text_ur: sanitizeText(b.cta_text_ur, 80),
    cta_url: sanitizeText(b.cta_url, 255),
    icon_name: sanitizeText(b.icon_name || 'campaign', 40),
    bg_color: /^#[0-9A-Fa-f]{6}$/.test(String(b.bg_color || '')) ? b.bg_color : '#14213D',
    text_color: /^#[0-9A-Fa-f]{6}$/.test(String(b.text_color || '')) ? b.text_color : '#FFFFFF',
    font_size_px: Math.max(11, Math.min(20, safePositiveInt(b.font_size_px, 13, 20))),
    scrolling_enabled: Boolean(b.scrolling_enabled),
    scroll_speed_sec: Math.max(8, Math.min(60, safePositiveInt(b.scroll_speed_sec, 18, 60))),
    audiences: Array.isArray(b.audiences) && b.audiences.length ? b.audiences.map((x) => sanitizeText(x, 20).toUpperCase()) : ['ALL'],
    page_scope: sanitizeText(b.page_scope || 'ALL', 120) || 'ALL',
    priority: safePositiveInt(b.priority, 10, 999),
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    is_archived: 0,
    created_at: now,
    updated_at: now
  };
  db.announcement_bars.unshift(item);
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'CREATED', id: item.id });
  return sendOk(res, 'Announcement bar published.', { bar: item }, 201);
});

router.patch('/admin/announcement-bars/:id', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const item = (db.announcement_bars || []).find((x) => x.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Announcement bar not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) item.title = sanitizeText(b.title, 180);
  if (typeof b.title_ur === 'string') item.title_ur = sanitizeText(b.title_ur, 220);
  if (typeof b.message === 'string' && b.message.trim()) item.message = sanitizeText(b.message, 600);
  if (typeof b.message_ur === 'string') item.message_ur = sanitizeText(b.message_ur, 600);
  if (typeof b.cta_text === 'string') item.cta_text = sanitizeText(b.cta_text, 60);
  if (typeof b.cta_text_ur === 'string') item.cta_text_ur = sanitizeText(b.cta_text_ur, 80);
  if (typeof b.cta_url === 'string') item.cta_url = sanitizeText(b.cta_url, 255);
  if (typeof b.icon_name === 'string') item.icon_name = sanitizeText(b.icon_name, 40);
  if (/^#[0-9A-Fa-f]{6}$/.test(String(b.bg_color || ''))) item.bg_color = b.bg_color;
  if (/^#[0-9A-Fa-f]{6}$/.test(String(b.text_color || ''))) item.text_color = b.text_color;
  if (b.font_size_px !== undefined) item.font_size_px = Math.max(11, Math.min(20, safePositiveInt(b.font_size_px, 13, 20)));
  if (b.scrolling_enabled !== undefined) item.scrolling_enabled = Boolean(b.scrolling_enabled);
  if (b.scroll_speed_sec !== undefined) item.scroll_speed_sec = Math.max(8, Math.min(60, safePositiveInt(b.scroll_speed_sec, 18, 60)));
  if (Array.isArray(b.audiences)) item.audiences = b.audiences.map((x) => sanitizeText(x, 20).toUpperCase());
  if (typeof b.page_scope === 'string') item.page_scope = sanitizeText(b.page_scope, 120) || 'ALL';
  if (b.priority !== undefined) item.priority = safePositiveInt(b.priority, 10, 999);
  if (b.starts_at !== undefined) item.starts_at = b.starts_at || null;
  if (b.ends_at !== undefined) item.ends_at = b.ends_at || null;
  if (b.is_active !== undefined) item.is_active = b.is_active ? 1 : 0;
  if (b.is_archived !== undefined) item.is_archived = b.is_archived ? 1 : 0;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'UPDATED', id: item.id });
  return sendOk(res, 'Announcement bar updated.', { bar: item });
});

router.delete('/admin/announcement-bars/:id', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const idx = (db.announcement_bars || []).findIndex((x) => x.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Announcement bar not found.', 404);
  const [removed] = db.announcement_bars.splice(idx, 1);
  persistCmsState();
  broadcastCampaignUpdate('announcement:updated', { action: 'DELETED', id: removed.id });
  return sendOk(res, 'Announcement bar deleted.');
});

// Promotions
router.get('/admin/promotions', requireAdminPerm('promotions'), (_req, res) => {
  return sendOk(res, 'Promotions loaded.', { promotions: db.promotions || [] });
});

router.post('/admin/promotions', verifySameOriginMutation, requireAdminPerm('promotions'), (req, res) => {
  const b = req.body || {};
  const promoCode = sanitizeText(b.promo_code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const title = sanitizeText(b.title, 180);
  if (!promoCode || !title) return sendErr(res, 'Promo code and title are required.', 400);
  if ((db.promotions || []).some((p) => p.promo_code.toUpperCase() === promoCode)) {
    return sendErr(res, `Promotion code ${promoCode} already exists.`, 409);
  }
  const now = new Date().toISOString();
  const item = {
    id: db.counters.promotion++,
    promo_code: promoCode,
    title,
    title_ur: sanitizeText(b.title_ur, 220),
    promo_type: ['COURSE_DISCOUNT', 'SERVICE_DISCOUNT', 'AGENT_BONUS', 'REGISTRATION_OFFER'].includes(b.promo_type) ? b.promo_type : 'COURSE_DISCOUNT',
    discount_kind: b.discount_kind === 'FIXED_PKR' ? 'FIXED_PKR' : 'PERCENT',
    discount_value: Math.max(1, Number(b.discount_value || 10)),
    max_discount_pkr: b.max_discount_pkr ? Number(b.max_discount_pkr) : null,
    min_spend_pkr: Math.max(0, Number(b.min_spend_pkr || 0)),
    target_scope: sanitizeText(b.target_scope || 'ALL', 80),
    eligible_role: ['ALL', 'STUDENT', 'AGENT', 'PUBLIC'].includes(String(b.eligible_role || 'ALL').toUpperCase()) ? String(b.eligible_role || 'ALL').toUpperCase() : 'ALL',
    usage_limit: b.usage_limit ? safePositiveInt(b.usage_limit, 100, 1000000) : null,
    per_user_limit: safePositiveInt(b.per_user_limit, 1, 100),
    used_count: 0,
    banner_text: sanitizeText(b.banner_text, 255),
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    created_at: now,
    updated_at: now
  };
  db.promotions.unshift(item);
  persistCmsState();
  broadcastCampaignUpdate('promotion:updated', { action: 'CREATED', id: item.id });
  return sendOk(res, `Promotion ${promoCode} created.`, { promotion: item }, 201);
});

router.patch('/admin/promotions/:id', verifySameOriginMutation, requireAdminPerm('promotions', 'edit'), (req, res) => {
  const item = (db.promotions || []).find((x) => x.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Promotion not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) item.title = sanitizeText(b.title, 180);
  if (typeof b.title_ur === 'string') item.title_ur = sanitizeText(b.title_ur, 220);
  if (b.discount_kind === 'FIXED_PKR' || b.discount_kind === 'PERCENT') item.discount_kind = b.discount_kind;
  if (b.discount_value !== undefined) item.discount_value = Math.max(1, Number(b.discount_value || 10));
  if (b.max_discount_pkr !== undefined) item.max_discount_pkr = b.max_discount_pkr ? Number(b.max_discount_pkr) : null;
  if (b.min_spend_pkr !== undefined) item.min_spend_pkr = Math.max(0, Number(b.min_spend_pkr || 0));
  if (b.eligible_role && ['ALL', 'STUDENT', 'AGENT', 'PUBLIC'].includes(String(b.eligible_role).toUpperCase())) {
    item.eligible_role = String(b.eligible_role).toUpperCase();
  }
  if (typeof b.banner_text === 'string') item.banner_text = sanitizeText(b.banner_text, 255);
  if (b.usage_limit !== undefined) item.usage_limit = b.usage_limit ? safePositiveInt(b.usage_limit, 100, 1000000) : null;
  if (b.starts_at !== undefined) item.starts_at = b.starts_at || null;
  if (b.ends_at !== undefined) item.ends_at = b.ends_at || null;
  if (b.is_active !== undefined) item.is_active = b.is_active ? 1 : 0;
  if (b.is_archived !== undefined) item.is_archived = b.is_archived ? 1 : 0;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('promotion:updated', { action: 'UPDATED', id: item.id });
  return sendOk(res, 'Promotion updated.', { promotion: item });
});

router.post('/admin/promotions/:id/archive', verifySameOriginMutation, requireAdminPerm('promotions', 'edit'), (req, res) => {
  const item = (db.promotions || []).find((x) => x.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Promotion not found.', 404);
  item.is_archived = 1;
  item.is_active = 0;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('promotion:updated', { action: 'ARCHIVED', id: item.id });
  return sendOk(res, 'Promotion archived.', { promotion: item });
});

router.post('/admin/promotions/:id/restore', verifySameOriginMutation, requireAdminPerm('promotions', 'restore'), (req, res) => {
  const item = (db.promotions || []).find((x) => x.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Promotion not found.', 404);
  item.is_archived = 0;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('promotion:updated', { action: 'RESTORED', id: item.id });
  return sendOk(res, 'Promotion restored.', { promotion: item });
});

router.delete('/admin/promotions/:id', verifySameOriginMutation, requireAdminPerm('promotions', 'delete'), (req, res) => {
  const idx = (db.promotions || []).findIndex((x) => x.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Promotion not found.', 404);
  const [removed] = db.promotions.splice(idx, 1);
  persistCmsState();
  broadcastCampaignUpdate('promotion:updated', { action: 'DELETED', id: removed.id });
  return sendOk(res, 'Promotion deleted.');
});

// Popups
router.get('/admin/popups', requireAdminPerm('campaigns'), (_req, res) => {
  return sendOk(res, 'Popups loaded.', { popups: db.popup_messages || [] });
});

router.post('/admin/popups', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 180);
  const body = sanitizeText(b.body, 1500);
  if (!title || !body) return sendErr(res, 'Popup title and body content are required.', 400);
  const now = new Date().toISOString();
  const item = {
    id: db.counters.popupMessage++,
    title,
    title_ur: sanitizeText(b.title_ur, 220),
    body,
    body_ur: sanitizeText(b.body_ur, 1500),
    image_url: safeHttpOrUploadUrl(b.image_url || ''),
    cta_text: sanitizeText(b.cta_text, 60),
    cta_text_ur: sanitizeText(b.cta_text_ur, 80),
    cta_url: sanitizeText(b.cta_url, 255),
    position: ['CENTER', 'BOTTOM_RIGHT', 'BOTTOM_LEFT', 'TOP_CENTER'].includes(String(b.position || 'CENTER').toUpperCase()) ? String(b.position || 'CENTER').toUpperCase() : 'CENTER',
    width_px: Math.max(280, Math.min(820, safePositiveInt(b.width_px, 480, 820))),
    bg_color: /^#[0-9A-Fa-f]{6}$/.test(String(b.bg_color || '')) ? b.bg_color : '#FFFFFF',
    text_color: /^#[0-9A-Fa-f]{6}$/.test(String(b.text_color || '')) ? b.text_color : '#18181B',
    delay_seconds: Math.max(0, Math.min(120, safePositiveInt(b.delay_seconds, 2, 120))),
    frequency: ['EVERY_VISIT', 'ONCE_PER_SESSION', 'ONCE_PER_DAY', 'ONCE_PER_USER', 'UNTIL_DISMISSED', 'CUSTOM_HOURS'].includes(String(b.frequency || 'ONCE_PER_DAY').toUpperCase())
      ? String(b.frequency || 'ONCE_PER_DAY').toUpperCase()
      : 'ONCE_PER_DAY',
    custom_hours: Math.max(1, Math.min(720, safePositiveInt(b.custom_hours, 24, 720))),
    audiences: Array.isArray(b.audiences) && b.audiences.length ? b.audiences.map((x) => sanitizeText(x, 20).toUpperCase()) : ['ALL'],
    page_scope: sanitizeText(b.page_scope || 'ALL', 120) || 'ALL',
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    created_at: now,
    updated_at: now
  };
  db.popup_messages.unshift(item);
  persistCmsState();
  broadcastCampaignUpdate('popup:updated', { action: 'CREATED', id: item.id });
  return sendOk(res, 'Popup created.', { popup: item }, 201);
});

router.patch('/admin/popups/:id', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const item = (db.popup_messages || []).find((x) => x.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Popup not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) item.title = sanitizeText(b.title, 180);
  if (typeof b.title_ur === 'string') item.title_ur = sanitizeText(b.title_ur, 220);
  if (typeof b.body === 'string' && b.body.trim()) item.body = sanitizeText(b.body, 1500);
  if (typeof b.body_ur === 'string') item.body_ur = sanitizeText(b.body_ur, 1500);
  if (typeof b.image_url === 'string') item.image_url = safeHttpOrUploadUrl(b.image_url);
  if (typeof b.cta_text === 'string') item.cta_text = sanitizeText(b.cta_text, 60);
  if (typeof b.cta_text_ur === 'string') item.cta_text_ur = sanitizeText(b.cta_text_ur, 80);
  if (typeof b.cta_url === 'string') item.cta_url = sanitizeText(b.cta_url, 255);
  if (['CENTER', 'BOTTOM_RIGHT', 'BOTTOM_LEFT', 'TOP_CENTER'].includes(String(b.position || '').toUpperCase())) item.position = String(b.position).toUpperCase();
  if (b.width_px !== undefined) item.width_px = Math.max(280, Math.min(820, safePositiveInt(b.width_px, 480, 820)));
  if (/^#[0-9A-Fa-f]{6}$/.test(String(b.bg_color || ''))) item.bg_color = b.bg_color;
  if (/^#[0-9A-Fa-f]{6}$/.test(String(b.text_color || ''))) item.text_color = b.text_color;
  if (b.delay_seconds !== undefined) item.delay_seconds = Math.max(0, Math.min(120, safePositiveInt(b.delay_seconds, 2, 120)));
  if (['EVERY_VISIT', 'ONCE_PER_SESSION', 'ONCE_PER_DAY', 'ONCE_PER_USER', 'UNTIL_DISMISSED', 'CUSTOM_HOURS'].includes(String(b.frequency || '').toUpperCase())) {
    item.frequency = String(b.frequency).toUpperCase();
  }
  if (b.custom_hours !== undefined) item.custom_hours = Math.max(1, Math.min(720, safePositiveInt(b.custom_hours, 24, 720)));
  if (Array.isArray(b.audiences)) item.audiences = b.audiences.map((x) => sanitizeText(x, 20).toUpperCase());
  if (typeof b.page_scope === 'string') item.page_scope = sanitizeText(b.page_scope, 120) || 'ALL';
  if (b.starts_at !== undefined) item.starts_at = b.starts_at || null;
  if (b.ends_at !== undefined) item.ends_at = b.ends_at || null;
  if (b.is_active !== undefined) item.is_active = b.is_active ? 1 : 0;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('popup:updated', { action: 'UPDATED', id: item.id });
  return sendOk(res, 'Popup updated.', { popup: item });
});

router.delete('/admin/popups/:id', verifySameOriginMutation, requireAdminPerm('campaigns'), (req, res) => {
  const idx = (db.popup_messages || []).findIndex((x) => x.id === Number(req.params.id));
  if (idx === -1) return sendErr(res, 'Popup not found.', 404);
  const [removed] = db.popup_messages.splice(idx, 1);
  persistCmsState();
  broadcastCampaignUpdate('popup:updated', { action: 'DELETED', id: removed.id });
  return sendOk(res, 'Popup deleted.');
});

// ── ADMIN: ROLE DASHBOARD CONFIGURATOR (STUDENT / AGENT / FACULTY) ──────────
router.get('/admin/dashboard-configs', requireAdminPerm('dashboard'), (_req, res) => {
  return sendOk(res, 'Dashboard configurations loaded.', {
    dashboard_configs: db.dashboard_configs,
    critical_tabs: Array.from(CRITICAL_DASHBOARD_TABS)
  });
});

router.patch('/admin/dashboard-configs/:role', verifySameOriginMutation, requireAdminPerm('dashboard'), (req, res) => {
  const roleKey = String(req.params.role || '').toUpperCase();
  if (!['STUDENT', 'AGENT', 'FACULTY'].includes(roleKey)) {
    return sendErr(res, 'Target role must be STUDENT, AGENT, or FACULTY.', 400);
  }
  const current = db.dashboard_configs[roleKey];
  if (!current) return sendErr(res, 'Dashboard config missing.', 404);

  if (Array.isArray(req.body?.tabs)) {
    const incomingMap = new Map(req.body.tabs.map((t) => [String(t?.key || ''), t]));
    const updatedTabs = current.tabs.map((t) => {
      const ov = incomingMap.get(t.key);
      if (!ov) return t;
      const isCritical = CRITICAL_DASHBOARD_TABS.has(t.key);
      return {
        ...t,
        label: sanitizeText(ov.label || t.label, 60) || t.label,
        label_ur: sanitizeText(ov.label_ur ?? t.label_ur ?? '', 80),
        enabled: isCritical ? true : (ov.enabled !== undefined ? Boolean(ov.enabled) : t.enabled)
      };
    });
    current.tabs = updatedTabs;
    if (roleKey === 'STUDENT') db.site_config.portal_navigation.student_tabs = updatedTabs;
    if (roleKey === 'AGENT') db.site_config.portal_navigation.agent_tabs = updatedTabs;
  }

  if (req.body?.widgets && typeof req.body.widgets === 'object') {
    for (const [k, v] of Object.entries(req.body.widgets)) {
      if (Object.prototype.hasOwnProperty.call(current.widgets, k)) {
        current.widgets[k] = Boolean(v);
      }
    }
  }
  if (Array.isArray(req.body?.quick_actions)) {
    current.quick_actions = req.body.quick_actions.map((q) => sanitizeText(q, 40)).filter(Boolean);
  }

  appendAuditLog({
    actorId: req.user.id,
    action: 'DASHBOARD_CONFIG_UPDATED',
    targetTable: 'dashboard_configs',
    targetId: roleKey,
    details: { tabs: current.tabs.map((t) => ({ key: t.key, enabled: t.enabled })) },
    ipAddress: req.ip
  });
  persistCmsState();
  broadcastToRole(roleKey, 'dashboard:config_updated', { role: roleKey, config: current });
  return sendOk(res, `${roleKey} dashboard modules & backend feature controls updated.`, { role: roleKey, config: current });
});

// ── ADMIN: GRANULAR RBAC, SIDEBAR UI PREFERENCES, SECURITY AUDIT & CLEANUP ──
router.get('/admin/ui-preferences', requireAdminAuth, (req, res) => {
  const key = String(req.user.id);
  const prefs = (db.admin_ui_preferences && db.admin_ui_preferences[key]) || { expanded_groups: {}, density: 'COMFORTABLE' };
  return sendOk(res, 'Admin UI preferences loaded.', {
    preferences: prefs,
    effective_permissions: getAdminEffectivePermissions(req.user),
    admin_role_key: req.user.admin_role_key || (req.user.id === 1 ? 'SUPER_ADMIN' : 'ADMIN_STAFF')
  });
});

router.patch('/admin/ui-preferences', verifySameOriginMutation, requireAdminAuth, (req, res) => {
  const key = String(req.user.id);
  if (!db.admin_ui_preferences || typeof db.admin_ui_preferences !== 'object') db.admin_ui_preferences = {};
  const current = db.admin_ui_preferences[key] || { expanded_groups: {}, density: 'COMFORTABLE' };
  if (req.body?.expanded_groups && typeof req.body.expanded_groups === 'object') {
    const cleanGroups = {};
    for (const [gk, gv] of Object.entries(req.body.expanded_groups)) {
      const cleanKey = sanitizeText(gk, 40);
      if (cleanKey) cleanGroups[cleanKey] = Boolean(gv);
    }
    current.expanded_groups = { ...current.expanded_groups, ...cleanGroups };
  }
  if (['COMFORTABLE', 'COMPACT'].includes(String(req.body?.density || '').toUpperCase())) {
    current.density = String(req.body.density).toUpperCase();
  }
  current.updated_at = new Date().toISOString();
  db.admin_ui_preferences[key] = current;
  persistCmsState();
  return sendOk(res, 'Sidebar preferences saved.', { preferences: current });
});

router.get('/admin/rbac/roles', requireAdminPerm('rbac', 'view'), (req, res) => {
  const admins = (db.users || []).filter((u) => u.role === 'ADMIN').map((u) => ({
    id: u.id,
    static_id: u.static_id,
    full_name: u.full_name,
    email: u.email,
    status: u.status,
    admin_role_key: u.admin_role_key || (u.id === 1 ? 'SUPER_ADMIN' : 'ADMISSIONS_OFFICER')
  }));
  return sendOk(res, 'Admin roles & staff assignments loaded.', {
    roles: db.admin_roles,
    admins,
    permission_catalog: RBAC_PERMISSION_CATALOG,
    effective_permissions: getAdminEffectivePermissions(req.user)
  });
});

router.post('/admin/rbac/roles', verifySameOriginMutation, requireAdminPerm('*'), (req, res) => {
  const key = sanitizeText(req.body?.role_key, 40).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const displayName = sanitizeText(req.body?.display_name, 80);
  if (!key || !displayName) return sendErr(res, 'role_key and display_name are required.', 400);
  if ((db.admin_roles || []).some((r) => r.role_key === key)) return sendErr(res, 'Role already exists.', 409);
  const perms = Array.isArray(req.body?.permissions) ? req.body.permissions.map((p) => sanitizeText(p, 60)).filter(Boolean) : ['dashboard:view'];
  const errMsg = validatePrivilegeSafety({ actor: req.user, nextPermissions: perms });
  if (errMsg) return sendErr(res, errMsg, 403, ['RBAC_PRIVILEGE_GUARD']);
  const roleObj = {
    role_key: key,
    display_name: displayName,
    description: sanitizeText(req.body?.description, 240),
    permissions: perms,
    is_system: false
  };
  db.admin_roles.push(roleObj);
  appendAuditLog({ actorId: req.user.id, action: 'RBAC_ROLE_CREATED', targetTable: 'admin_roles', targetId: key, details: { permissions: perms }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, `Role ${displayName} created.`, { role: roleObj }, 201);
});

router.patch('/admin/rbac/roles/:key', verifySameOriginMutation, requireAdminPerm('*'), (req, res) => {
  const roleKey = String(req.params.key || '').toUpperCase();
  const roleObj = (db.admin_roles || []).find((r) => r.role_key === roleKey);
  if (!roleObj) return sendErr(res, 'Role not found.', 404);
  if (roleObj.role_key === 'SUPER_ADMIN') {
    return sendErr(res, 'Super Administrator wildcard permissions cannot be locked out.', 400);
  }
  const perms = Array.isArray(req.body?.permissions) ? req.body.permissions.map((p) => sanitizeText(p, 60)).filter(Boolean) : null;
  const errMsg = validatePrivilegeSafety({ actor: req.user, nextPermissions: perms });
  if (errMsg) return sendErr(res, errMsg, 403, ['RBAC_PRIVILEGE_GUARD']);
  if (typeof req.body?.display_name === 'string' && req.body.display_name.trim()) {
    roleObj.display_name = sanitizeText(req.body.display_name, 80);
  }
  if (typeof req.body?.description === 'string') {
    roleObj.description = sanitizeText(req.body.description, 240);
  }
  if (perms) {
    roleObj.permissions = perms;
  }
  appendAuditLog({ actorId: req.user.id, action: 'RBAC_ROLE_UPDATED', targetTable: 'admin_roles', targetId: roleKey, details: { permissions: roleObj.permissions }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, `Updated permissions for ${roleObj.display_name}.`, { role: roleObj });
});

router.patch('/admin/rbac/users/:id', verifySameOriginMutation, requireAdminPerm('*'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user || user.role !== 'ADMIN') return sendErr(res, 'Admin user not found.', 404);
  const nextRoleKey = sanitizeText(req.body?.admin_role_key, 40).toUpperCase();
  if (!(db.admin_roles || []).some((r) => r.role_key === nextRoleKey)) {
    return sendErr(res, 'Selected admin sub-role does not exist.', 400);
  }
  const errMsg = validatePrivilegeSafety({ actor: req.user, targetUser: user, nextRoleKey });
  if (errMsg) return sendErr(res, errMsg, 403, ['RBAC_PRIVILEGE_GUARD']);
  user.admin_role_key = nextRoleKey;
  appendAuditLog({ actorId: req.user.id, action: 'RBAC_USER_ROLE_CHANGED', targetTable: 'users', targetId: String(user.id), details: { admin_role_key: nextRoleKey }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, `${user.full_name} assigned role ${nextRoleKey}.`, { user_id: user.id, admin_role_key: nextRoleKey });
});

router.get('/admin/security/audit', requireAdminPerm('security_rbac'), (req, res) => {
  const q = sanitizeText(req.query.q || '', 80).toLowerCase();
  let logs = db.audit_logs || [];
  if (q) {
    logs = logs.filter((l) =>
      String(l.action || '').toLowerCase().includes(q)
      || String(l.target_table || '').toLowerCase().includes(q)
      || String(l.details_json || '').toLowerCase().includes(q)
    );
  }
  return sendOk(res, 'Security audit logs loaded.', {
    audit_logs: logs.slice(0, 120),
    risk_flags: (db.risk_flags || []).slice(0, 50),
    email_verified: Boolean(db.email_settings?.is_verified),
    host_profile: getHostSecurityProfile(req)
  });
});

// Safe Demo / Test Data Inspector & Selective Cleanup (NEVER wipes real accounts silently)
function findSuspiciousDemoUsers() {
  return (db.users || []).filter((u) => {
    if (u.role === 'ADMIN' || u.id <= 4) return false;
    const email = String(u.email || '').toLowerCase();
    const name = String(u.full_name || '').toLowerCase();
    return email.endsWith('.test')
      || email.includes('@example.')
      || name.includes('dummy')
      || name.includes('test ')
      || name.startsWith('test_')
      || (!u.father_name && u.status === 'PENDING_REVIEW');
  });
}

router.get('/admin/demo-records/preview', requireAdminPerm('security_rbac'), (_req, res) => {
  const candidates = findSuspiciousDemoUsers().map((u) => ({
    id: u.id,
    static_id: u.static_id,
    role: u.role,
    full_name: u.full_name,
    email: u.email,
    phone: u.phone,
    status: u.status,
    credit_balance: Number(u.credit_balance || 0),
    prepaid_fee_pkr: Number(u.prepaid_fee_pkr || 0),
    created_at: u.created_at
  }));
  return sendOk(res, 'Demo / incomplete registration candidates inspected.', {
    count: candidates.length,
    candidates
  });
});

router.post('/admin/demo-records/cleanup', verifySameOriginMutation, requireAdminPerm('*'), async (req, res) => {
  try {
    if (!req.body?.confirm_cleanup) {
      return sendErr(res, 'Explicit confirmation (confirm_cleanup) required before removing flagged records.', 400);
    }
    const targetIds = Array.isArray(req.body?.user_ids) && req.body.user_ids.length
      ? new Set(req.body.user_ids.map((n) => Number(n)))
      : new Set(findSuspiciousDemoUsers().map((u) => u.id));

    const candidates = findSuspiciousDemoUsers().filter((u) => targetIds.has(u.id));
    if (!candidates.length) {
      return sendOk(res, 'No matching demo or incomplete test records selected.', { removed_count: 0 });
    }

    await createBackup({ scope: 'DATABASE', format: 'json', trigger: 'PRE_RESTORE', actorId: req.user.id, note: 'Auto snapshot before demo record cleanup' });

    const removeSet = new Set(candidates.map((c) => c.id));
    db.users = db.users.filter((u) => !removeSet.has(u.id));
    db.identity_documents = db.identity_documents.filter((d) => !removeSet.has(d.user_id));
    db.enrollments = db.enrollments.filter((e) => !removeSet.has(e.student_id));
    db.agent_profiles = db.agent_profiles.filter((a) => !removeSet.has(a.user_id));

    appendAuditLog({
      actorId: req.user.id,
      action: 'DEMO_RECORDS_CLEANUP',
      targetTable: 'users',
      targetId: Array.from(removeSet).join(','),
      details: { removed_count: removeSet.size },
      ipAddress: req.ip
    });
    recordSystemActivity({
      actorId: req.user.id,
      actorName: req.user.full_name,
      actorRole: 'ADMIN',
      eventType: 'DEMO_CLEANUP',
      summary: `Safely removed ${removeSet.size} inspected demo/incomplete application record(s)`
    });
    persistCmsState();
    return sendOk(res, `Safely removed ${removeSet.size} flagged demo/test record(s).`, { removed_count: removeSet.size, removed_ids: Array.from(removeSet) });
  } catch (err) {
    return sendErr(res, err.message || 'Demo record cleanup failed.', 500);
  }
});

export default router;
