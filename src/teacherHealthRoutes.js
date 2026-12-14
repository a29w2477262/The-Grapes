import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, findUserById, findCourseById, persistCmsState } from './db.js';
import { broadcastToUser, broadcastToRole } from './realtimeHub.js';
import {
  verifySessionToken,
  parseCookies,
  sanitizeText,
  safePositiveInt,
  safeResolveInDir,
  safeHttpOrUploadUrl,
  rateLimit,
  verifySameOriginMutation
} from './security.js';
import {
  TEACHER_STATUSES,
  computeTeacherHealthSnapshot,
  evaluateTeacherCompliance,
  buildTeacherFullProfile,
  detectFeedbackAnomaly,
  recordTeacherStatusTransition,
  logTeacherAudit,
  pushTeacherNotification,
  ensureTeacherImprovementPlan,
  enrichAppeal
} from './teacherHealthEngine.js';
import { requireAdminPermission } from './rbacMiddleware.js';

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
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
      return sendErr(res, 'You do not have permission to access this resource.', 403, ['FORBIDDEN']);
    }
    next();
  };
}

function hasMagicSignature(ext, buf) {
  if (!buf || buf.length < 4) return false;
  if (ext === '.pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  return false;
}

// ─── STUDENT VERIFIED LECTURE / TEACHER FEEDBACK ────────────────────────────

router.get('/student/teachers', requireAuth, requireRole('STUDENT', 'ADMIN'), (_req, res) => {
  const teachers = db.users
    .filter((u) => u.role === 'FACULTY' && u.status === 'ACTIVE')
    .map((t) => ({
      id: t.id,
      full_name: t.full_name,
      static_id: t.static_id,
      assigned_course_ids: t.assigned_course_ids || []
    }));
  return sendOk(res, 'Faculty list loaded.', { teachers });
});

router.post('/student/teacher-feedback', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_tfb' }), (req, res) => {
  const teacherId = safePositiveInt(req.body?.teacher_id, 0);
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') {
    return sendErr(res, 'Select a valid faculty instructor.', 400);
  }
  const courseId = safePositiveInt(req.body?.course_id, 0) || null;
  const lectureId = safePositiveInt(req.body?.lecture_id, 0) || null;
  const overallRating = Math.min(5, Math.max(1, safePositiveInt(req.body?.overall_rating, 5, 5)));
  const lectureRating = req.body?.lecture_rating !== undefined && req.body?.lecture_rating !== ''
    ? Math.min(5, Math.max(1, safePositiveInt(req.body.lecture_rating, 5, 5)))
    : null;
  const teachingScore = req.body?.teaching_score !== undefined && req.body?.teaching_score !== ''
    ? Math.min(5, Math.max(1, safePositiveInt(req.body.teaching_score, 5, 5)))
    : null;
  const comment = sanitizeText(req.body?.comment, 800);

  if (req.user.role === 'STUDENT' && courseId) {
    const enrolled = db.enrollments.some(
      (e) => e.student_id === req.user.id && e.course_id === Number(courseId) && e.status !== 'DROPPED'
    );
    if (!enrolled) {
      return sendErr(res, 'Only enrolled students can submit verified lecture or teacher feedback for this course.', 403);
    }
  }

  const anomaly = detectFeedbackAnomaly({
    teacherId: teacher.id,
    studentId: req.user.id,
    lectureId,
    overallRating,
    comment
  });

  const fb = {
    id: db.counters.teacherFeedback++,
    teacher_id: teacher.id,
    student_id: req.user.id,
    course_id: courseId,
    lecture_id: lectureId,
    overall_rating: overallRating,
    lecture_rating: lectureRating,
    teaching_score: teachingScore,
    comment,
    is_suspicious: anomaly.suspicious ? 1 : 0,
    suspicious_reason: anomaly.reason,
    dispute_status: anomaly.suspicious ? 'FLAGGED' : 'VERIFIED',
    created_at: new Date().toISOString()
  };
  db.teacher_feedback.unshift(fb);

  const evalResult = evaluateTeacherCompliance(teacher.id, null, { allowAutoDiscipline: true });
  persistCmsState();
  broadcastToUser(teacher.id, 'teacher:health', { teacher_id: teacher.id, event: 'NEW_FEEDBACK' });
  broadcastToRole('ADMIN', 'teacher:health', { teacher_id: teacher.id, event: 'NEW_FEEDBACK' });
  return sendOk(res, anomaly.suspicious
    ? 'Feedback recorded and queued for verification (suspicious duplicate pattern flagged).'
    : 'Verified feedback recorded and instructor health recalculated.', {
    feedback: fb,
    teacher_health: evalResult?.snapshot || computeTeacherHealthSnapshot(teacher.id)
  }, 201);
});

// ─── TEACHER DASHBOARD: ACCOUNT HEALTH, WARNINGS, PLANS & APPEALS ────────────

router.get('/teacher/health', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const targetId = req.user.role === 'ADMIN' && req.query.teacher_id
    ? safePositiveInt(req.query.teacher_id, req.user.id)
    : req.user.id;
  const profile = buildTeacherFullProfile(targetId);
  if (!profile) return sendErr(res, 'Teacher profile not found.', 404);
  return sendOk(res, 'Teacher account health loaded.', profile);
});

router.post('/teacher/improvement-plans/:id/toggle-step', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const planId = safePositiveInt(req.params.id, 0);
  const stepNum = safePositiveInt(req.body?.step, 0);
  const plan = (db.teacher_improvement_plans || []).find((p) => p.id === planId);
  if (!plan || (req.user.role !== 'ADMIN' && plan.teacher_id !== req.user.id)) {
    return sendErr(res, 'Improvement plan not found.', 404);
  }
  const item = (plan.action_items || []).find((a) => Number(a.step) === stepNum);
  if (!item) return sendErr(res, 'Action step not found.', 404);
  item.completed = Boolean(req.body?.completed);
  if ((plan.action_items || []).every((a) => a.completed)) {
    plan.status = 'COMPLETED';
  } else {
    plan.status = 'ACTIVE';
  }
  persistCmsState();
  return sendOk(res, 'Improvement plan updated.', plan);
});

router.post('/teacher/feedback/:id/dispute', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const fbId = safePositiveInt(req.params.id, 0);
  const fb = (db.teacher_feedback || []).find((f) => f.id === fbId);
  if (!fb || (req.user.role !== 'ADMIN' && fb.teacher_id !== req.user.id)) {
    return sendErr(res, 'Feedback entry not found.', 404);
  }
  const disputeNote = sanitizeText(req.body?.reason, 500);
  if (!disputeNote) return sendErr(res, 'Enter a reason explaining why this feedback is disputed.', 400);
  fb.dispute_status = 'DISPUTED';
  fb.dispute_reason = disputeNote;
  logTeacherAudit({
    teacherId: fb.teacher_id,
    actorId: req.user.id,
    action: 'FEEDBACK_DISPUTED',
    details: { feedback_id: fb.id, reason: disputeNote }
  });
  persistCmsState();
  return sendOk(res, 'Feedback flagged for administrator dispute review.', fb);
});

// ─── TEACHER SUSPENSION APPEAL SUBMISSION & TRACKING ─────────────────────────

router.post('/teacher/appeals/upload', requireAuth, requireRole('FACULTY', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'app_up' }), (req, res) => {
  const rawName = sanitizeText(req.body?.file_name, 160);
  const base64Input = typeof req.body?.content_base64 === 'string' ? req.body.content_base64.trim() : '';
  if (!rawName || !base64Input) {
    return sendErr(res, 'File name and file content are required.', 400);
  }
  const ext = path.extname(rawName).toLowerCase();
  if (!['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) {
    return sendErr(res, 'Only PDF, JPG, JPEG, and PNG evidence files are permitted.', 400);
  }
  const stripped = base64Input.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(stripped, 'base64');
  const maxMb = Math.max(1, Math.min(25, Number(db.teacher_performance_settings?.max_appeal_file_mb || 10)));
  const maxBytes = maxMb * 1024 * 1024;
  if (!buffer.length || buffer.length > maxBytes) {
    return sendErr(res, `Evidence file size must be between 1 byte and ${maxMb} MB.`, 400);
  }
  if (!hasMagicSignature(ext, buffer)) {
    return sendErr(res, 'Uploaded file header does not match a valid PDF, JPG, or PNG document.', 400);
  }

  const mime = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : 'image/jpeg';
  const baseSlug = path.basename(rawName, ext).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'evidence';
  const storedName = `appeal_${req.user.id}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}_${baseSlug}${ext}`;
  const destPath = safeResolveInDir(UPLOADS_DIR, storedName);
  if (!destPath) return sendErr(res, 'Invalid upload destination.', 400);

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(destPath, buffer);
  return sendOk(res, 'Appeal evidence uploaded securely.', {
    file_url: `/uploads/${storedName}`,
    file_name: rawName,
    mime_type: mime,
    size_bytes: buffer.length
  }, 201);
});

router.get('/teacher/appeals', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const teacherId = req.user.role === 'ADMIN' && req.query.teacher_id
    ? safePositiveInt(req.query.teacher_id, req.user.id)
    : req.user.id;
  const appeals = (db.teacher_appeals || [])
    .filter((a) => a.teacher_id === teacherId)
    .map((a) => enrichAppeal(a));
  return sendOk(res, 'Teacher appeals loaded.', { appeals });
});

router.post('/teacher/appeals', requireAuth, requireRole('FACULTY', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'app_sub' }), (req, res) => {
  const teacher = req.user;
  const settings = db.teacher_performance_settings || {};
  const activeSuspension = (db.teacher_suspensions || []).find(
    (s) => s.teacher_id === teacher.id && s.status === 'ACTIVE'
  );
  const teacherStatus = String(teacher.teacher_account_status || 'ACTIVE').toUpperCase();

  if (teacherStatus !== 'SUSPENDED' && !activeSuspension) {
    return sendErr(res, 'Appeals can only be submitted when your teacher account has an active suspension.', 400);
  }
  const hasOpenAppeal = (db.teacher_appeals || []).some(
    (a) => a.teacher_id === teacher.id
      && (activeSuspension ? a.suspension_id === activeSuspension.id : true)
      && ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED'].includes(a.status)
  );
  if (hasOpenAppeal) {
    return sendErr(res, 'You already have an active appeal under administrative review for this suspension.', 409);
  }
  const hadRejected = (db.teacher_appeals || []).some(
    (a) => a.teacher_id === teacher.id
      && (activeSuspension ? a.suspension_id === activeSuspension.id : true)
      && a.status === 'REJECTED'
  );
  if (hadRejected && settings.allow_new_appeal_after_reject === false) {
    return sendErr(res, 'Re-appealing a rejected decision is currently disabled by institute policy.', 403);
  }

  const reasonCategory = ['FEEDBACK_DISPUTE', 'TECHNICAL_ISSUE', 'IMPROVEMENT_COMPLETED', 'EXTENUATING_CIRCUMSTANCES', 'OTHER']
    .includes(String(req.body?.reason_category || '').toUpperCase())
    ? String(req.body.reason_category).toUpperCase()
    : 'IMPROVEMENT_COMPLETED';
  const explanation = sanitizeText(req.body?.explanation, 2500);
  const correctiveActions = sanitizeText(req.body?.corrective_actions, 2500);
  const ack = Boolean(req.body?.acknowledgment_confirmed);

  if (explanation.length < 20 || correctiveActions.length < 15) {
    return sendErr(res, 'Provide a clear explanation (min 20 chars) and corrective actions taken (min 15 chars).', 400);
  }
  if (!ack) {
    return sendErr(res, 'You must confirm the policy acknowledgment checkbox before submitting.', 400);
  }

  const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
  const validAttachments = [];
  for (const att of rawAttachments.slice(0, 6)) {
    const cleanUrl = safeHttpOrUploadUrl(att?.file_url, 400);
    const fname = sanitizeText(att?.file_name, 160);
    if (cleanUrl && fname && /\.(pdf|jpg|jpeg|png)$/i.test(cleanUrl)) {
      validAttachments.push({
        file_url: cleanUrl,
        file_name: fname,
        mime_type: sanitizeText(att?.mime_type, 80) || 'application/pdf',
        size_bytes: safePositiveInt(att?.size_bytes, 0)
      });
    }
  }

  const now = new Date().toISOString();
  const appeal = {
    id: db.counters.teacherAppeal++,
    appeal_code: `APL-${new Date().getFullYear()}-${String(db.counters.teacherAppeal + 100)}`,
    teacher_id: teacher.id,
    suspension_id: activeSuspension ? activeSuspension.id : null,
    reason_category: reasonCategory,
    explanation,
    corrective_actions: correctiveActions,
    acknowledgment_confirmed: true,
    status: 'SUBMITTED',
    submitted_at: now,
    updated_at: now
  };
  db.teacher_appeals.unshift(appeal);

  for (const va of validAttachments) {
    db.teacher_appeal_attachments.push({
      id: db.counters.teacherAppealAttach++,
      appeal_id: appeal.id,
      file_name: va.file_name,
      file_url: va.file_url,
      mime_type: va.mime_type,
      size_bytes: va.size_bytes,
      uploaded_by: teacher.id,
      created_at: now
    });
  }

  db.teacher_appeal_history.unshift({
    id: db.counters.teacherAppealHist++,
    appeal_id: appeal.id,
    previous_status: null,
    new_status: 'SUBMITTED',
    note: `Appeal submitted (${reasonCategory}) with ${validAttachments.length} attachment(s).`,
    actor_id: teacher.id,
    created_at: now
  });

  recordTeacherStatusTransition({
    teacher,
    newStatus: 'APPEAL_PENDING',
    reason: `Submitted appeal ${appeal.appeal_code}.`,
    actorId: teacher.id
  });
  logTeacherAudit({
    teacherId: teacher.id,
    actorId: teacher.id,
    action: 'APPEAL_SUBMITTED',
    details: { appeal_id: appeal.id, appeal_code: appeal.appeal_code, category: reasonCategory }
  });
  computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });

  // Notify Principal Admins
  for (const adm of db.users.filter((u) => u.role === 'ADMIN' && u.status === 'ACTIVE')) {
    pushTeacherNotification({
      teacherId: adm.id,
      notifType: 'PERFORMANCE',
      title: `New Teacher Suspension Appeal: ${appeal.appeal_code}`,
      message: `${teacher.full_name} (${teacher.static_id}) submitted appeal ${appeal.appeal_code} for review.`,
      requiresAction: true,
      createdBy: teacher.id
    });
  }
  pushTeacherNotification({
    teacherId: teacher.id,
    notifType: 'PERFORMANCE',
    title: `Appeal Received: ${appeal.appeal_code}`,
    message: `Your appeal (${appeal.appeal_code}) has been submitted and is awaiting administrative review.`,
    requiresAction: false,
    createdBy: teacher.id
  });

  persistCmsState();
  return sendOk(res, `Appeal ${appeal.appeal_code} submitted for administrative review.`, {
    appeal: enrichAppeal(appeal)
  }, 201);
});

router.post('/teacher/appeals/:id/respond', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const id = safePositiveInt(req.params.id, 0);
  const appeal = (db.teacher_appeals || []).find((a) => a.id === id);
  if (!appeal || (req.user.role !== 'ADMIN' && appeal.teacher_id !== req.user.id)) {
    return sendErr(res, 'Appeal not found.', 404);
  }
  const message = sanitizeText(req.body?.message, 2000);
  if (!message) return sendErr(res, 'Enter your response details.', 400);

  const now = new Date().toISOString();
  db.teacher_appeal_comments.push({
    id: db.counters.teacherAppealComment++,
    appeal_id: appeal.id,
    author_id: req.user.id,
    author_role: req.user.role,
    body: message,
    created_at: now
  });

  const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
  for (const att of rawAttachments.slice(0, 4)) {
    const cleanUrl = safeHttpOrUploadUrl(att?.file_url, 400);
    const fname = sanitizeText(att?.file_name, 160);
    if (cleanUrl && fname && /\.(pdf|jpg|jpeg|png)$/i.test(cleanUrl)) {
      db.teacher_appeal_attachments.push({
        id: db.counters.teacherAppealAttach++,
        appeal_id: appeal.id,
        file_name: fname,
        file_url: cleanUrl,
        mime_type: sanitizeText(att?.mime_type, 80) || 'application/pdf',
        size_bytes: safePositiveInt(att?.size_bytes, 0),
        uploaded_by: req.user.id,
        created_at: now
      });
    }
  }

  if (appeal.status === 'INFO_REQUESTED' && req.user.role === 'FACULTY') {
    const prev = appeal.status;
    appeal.status = 'UNDER_REVIEW';
    appeal.updated_at = now;
    db.teacher_appeal_history.unshift({
      id: db.counters.teacherAppealHist++,
      appeal_id: appeal.id,
      previous_status: prev,
      new_status: 'UNDER_REVIEW',
      note: 'Teacher provided requested information & evidence.',
      actor_id: req.user.id,
      created_at: now
    });
  } else {
    appeal.updated_at = now;
  }

  logTeacherAudit({
    teacherId: appeal.teacher_id,
    actorId: req.user.id,
    action: 'APPEAL_RESPONSE_ADDED',
    details: { appeal_id: appeal.id, appeal_code: appeal.appeal_code }
  });
  persistCmsState();
  return sendOk(res, 'Response posted to appeal timeline.', { appeal: enrichAppeal(appeal) });
});

// ─── ADMIN TEACHER PERFORMANCE & HEALTH MANAGEMENT ───────────────────────────

router.get('/admin/teachers/performance', requireAdminPermission('teachers', 'view'), (req, res) => {
  const teachers = db.users.filter((u) => u.role === 'FACULTY');
  const computed = teachers.map((t) => computeTeacherHealthSnapshot(t.id, { recordHistory: false })).filter(Boolean);

  const search = sanitizeText(req.query.search, 80).toLowerCase();
  const statusFilter = sanitizeText(req.query.status, 30).toUpperCase();
  const sortBy = sanitizeText(req.query.sort, 30) || 'health_asc';
  const page = Math.max(1, safePositiveInt(req.query.page, 1, 500));
  const limit = Math.min(50, Math.max(5, safePositiveInt(req.query.limit, 20, 50)));

  let filtered = computed.filter((t) => {
    if (statusFilter && statusFilter !== 'ALL' && t.account_status !== statusFilter) return false;
    if (search) {
      const hay = `${t.teacher_name} ${t.static_id} ${t.email} ${(t.assigned_courses || []).join(' ')}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sortBy === 'health_desc') return (b.health_score ?? -1) - (a.health_score ?? -1);
    if (sortBy === 'health_asc') return (a.health_score ?? 999) - (b.health_score ?? 999);
    if (sortBy === 'rating_desc') return (b.average_rating ?? -1) - (a.average_rating ?? -1);
    if (sortBy === 'warnings_desc') return b.active_warning_count - a.active_warning_count;
    return a.teacher_name.localeCompare(b.teacher_name);
  });

  const total = filtered.length;
  const paged = filtered.slice((page - 1) * limit, page * limit);

  const summary = {
    total_teachers: computed.length,
    active_count: computed.filter((t) => ['ACTIVE', 'REINSTATED'].includes(t.account_status)).length,
    warning_or_risk_count: computed.filter((t) => ['WARNING', 'AT_RISK', 'UNDER_REVIEW'].includes(t.account_status)).length,
    suspended_count: computed.filter((t) => ['SUSPENDED', 'APPEAL_PENDING'].includes(t.account_status)).length,
    pending_appeals_count: (db.teacher_appeals || []).filter((a) => ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED'].includes(a.status)).length,
    flagged_feedback_count: (db.teacher_feedback || []).filter((f) => f.dispute_status === 'FLAGGED' || f.dispute_status === 'DISPUTED').length
  };

  return sendOk(res, 'Teacher performance overview loaded.', {
    teachers: paged,
    total,
    page,
    limit,
    summary,
    settings: db.teacher_performance_settings,
    courses: db.courses.filter((c) => c.is_active).map((c) => ({ id: c.id, title: c.title }))
  });
});

router.get('/admin/teachers/:id/performance', requireAdminPermission('teachers', 'view'), (req, res) => {
  const teacherId = safePositiveInt(req.params.id, 0);
  const profile = buildTeacherFullProfile(teacherId);
  if (!profile) return sendErr(res, 'Teacher not found.', 404);
  return sendOk(res, 'Teacher performance detail loaded.', profile);
});

router.patch('/admin/teachers/settings', requireAdminPermission('teachers', 'edit'), (req, res) => {
  const cur = db.teacher_performance_settings || {};
  const b = req.body || {};

  const numClamp = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  cur.min_teacher_rating = numClamp(b.min_teacher_rating, 1, 5, cur.min_teacher_rating ?? 3.5);
  cur.min_health_score = numClamp(b.min_health_score, 10, 100, cur.min_health_score ?? 70);
  cur.min_lecture_feedback_score = numClamp(b.min_lecture_feedback_score, 1, 5, cur.min_lecture_feedback_score ?? 3.5);
  cur.max_negative_feedback_pct = numClamp(b.max_negative_feedback_pct, 5, 100, cur.max_negative_feedback_pct ?? 30);
  cur.min_lecture_completion_pct = numClamp(b.min_lecture_completion_pct, 5, 100, cur.min_lecture_completion_pct ?? 60);
  cur.warning_threshold = numClamp(b.warning_threshold, 10, 100, cur.warning_threshold ?? 70);
  cur.warnings_before_suspension = Math.round(numClamp(b.warnings_before_suspension, 1, 10, cur.warnings_before_suspension ?? 3));
  cur.warning_expiry_days = Math.round(numClamp(b.warning_expiry_days, 7, 365, cur.warning_expiry_days ?? 90));
  cur.suspension_duration_days = Math.round(numClamp(b.suspension_duration_days, 1, 365, cur.suspension_duration_days ?? 14));
  cur.review_period_days = Math.round(numClamp(b.review_period_days, 7, 365, cur.review_period_days ?? 30));
  cur.min_feedback_for_penalty = Math.round(numClamp(b.min_feedback_for_penalty, 2, 50, cur.min_feedback_for_penalty ?? 3));
  cur.insufficient_data_policy = b.insufficient_data_policy === 'BASELINE_75' ? 'BASELINE_75' : 'NEUTRAL_EXCLUDE';

  cur.weight_lecture_satisfaction = Math.round(numClamp(b.weight_lecture_satisfaction, 0, 100, cur.weight_lecture_satisfaction ?? 35));
  cur.weight_teacher_rating = Math.round(numClamp(b.weight_teacher_rating, 0, 100, cur.weight_teacher_rating ?? 25));
  cur.weight_teaching_performance = Math.round(numClamp(b.weight_teaching_performance, 0, 100, cur.weight_teaching_performance ?? 20));
  cur.weight_lecture_completion = Math.round(numClamp(b.weight_lecture_completion, 0, 100, cur.weight_lecture_completion ?? 10));
  cur.weight_admin_compliance = Math.round(numClamp(b.weight_admin_compliance, 0, 100, cur.weight_admin_compliance ?? 10));

  cur.band_excellent = Math.round(numClamp(b.band_excellent, 50, 100, cur.band_excellent ?? 90));
  cur.band_good = Math.round(numClamp(b.band_good, 40, cur.band_excellent, cur.band_good ?? 80));
  cur.band_average = Math.round(numClamp(b.band_average, 30, cur.band_good, cur.band_average ?? 70));
  cur.band_needs_improvement = Math.round(numClamp(b.band_needs_improvement, 10, cur.band_average, cur.band_needs_improvement ?? 50));

  cur.max_appeal_file_mb = Math.round(numClamp(b.max_appeal_file_mb, 1, 25, cur.max_appeal_file_mb ?? 10));
  if (b.allow_appeal_resubmit !== undefined) cur.allow_appeal_resubmit = Boolean(b.allow_appeal_resubmit);
  if (b.allow_new_appeal_after_reject !== undefined) cur.allow_new_appeal_after_reject = Boolean(b.allow_new_appeal_after_reject);
  if (b.email_notifications_enabled !== undefined) cur.email_notifications_enabled = Boolean(b.email_notifications_enabled);

  if (b.rules_enabled && typeof b.rules_enabled === 'object') {
    cur.rules_enabled = { ...cur.rules_enabled };
    for (const k of ['min_rating', 'min_health_score', 'min_lecture_feedback', 'max_negative_pct', 'min_lecture_completion', 'progressive_auto_warning', 'progressive_auto_suspension']) {
      if (b.rules_enabled[k] !== undefined) cur.rules_enabled[k] = Boolean(b.rules_enabled[k]);
    }
  }
  cur.updated_at = new Date().toISOString();
  db.teacher_performance_settings = cur;

  for (const t of db.users.filter((u) => u.role === 'FACULTY')) {
    computeTeacherHealthSnapshot(t.id, { recordHistory: false });
  }
  persistCmsState();
  return sendOk(res, 'Performance monitoring settings updated and teacher scores recalculated.', { settings: cur });
});

router.patch('/admin/teachers/:id/override', requireAdminPermission('teachers', 'approve'), (req, res) => {
  const teacherId = safePositiveInt(req.params.id, 0);
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return sendErr(res, 'Teacher not found.', 404);

  if (Array.isArray(req.body?.assigned_course_ids)) {
    teacher.assigned_course_ids = req.body.assigned_course_ids
      .map((cid) => Number(cid))
      .filter((cid) => Boolean(findCourseById(cid)));
  }

  const ov = {};
  if (req.body?.min_teacher_rating !== undefined && req.body.min_teacher_rating !== '') {
    ov.min_teacher_rating = Math.min(5, Math.max(1, Number(req.body.min_teacher_rating)));
  }
  if (req.body?.min_health_score !== undefined && req.body.min_health_score !== '') {
    ov.min_health_score = Math.min(100, Math.max(10, Number(req.body.min_health_score)));
  }
  if (!db.teacher_performance_settings.per_teacher_overrides) {
    db.teacher_performance_settings.per_teacher_overrides = {};
  }
  if (Object.keys(ov).length) {
    db.teacher_performance_settings.per_teacher_overrides[String(teacher.id)] = ov;
  }

  logTeacherAudit({
    teacherId: teacher.id,
    actorId: req.user.id,
    action: 'PROFILE_CONFIG_UPDATED',
    details: { assigned_course_ids: teacher.assigned_course_ids, overrides: ov }
  });
  const health = computeTeacherHealthSnapshot(teacher.id, { recordHistory: true });
  persistCmsState();
  return sendOk(res, 'Teacher courses and threshold overrides saved.', { health });
});

router.post('/admin/teachers/:id/warn', requireAdminPermission('teachers', 'edit'), (req, res) => {
  const teacherId = safePositiveInt(req.params.id, 0);
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return sendErr(res, 'Teacher not found.', 404);

  const reason = sanitizeText(req.body?.reason, 600);
  const title = sanitizeText(req.body?.title, 180) || 'Administrative Performance Warning';
  if (!reason) return sendErr(res, 'Written reason is required when issuing a warning.', 400);

  const snapshot = computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  const activeCount = (db.teacher_warnings || []).filter((w) => w.teacher_id === teacher.id && w.status === 'ACTIVE').length;
  const settings = db.teacher_performance_settings || {};
  const warning = {
    id: db.counters.teacherWarning++,
    teacher_id: teacher.id,
    warning_level: activeCount + 1,
    title,
    reasons: [reason],
    health_score_at_issue: snapshot?.health_score ?? null,
    feedback_count_at_issue: snapshot?.feedback_count ?? 0,
    required_improvement: sanitizeText(req.body?.required_improvement, 400) || `Meet institute health threshold (${settings.min_health_score || 70}/100).`,
    improvement_deadline: new Date(Date.now() + Number(settings.review_period_days || 30) * 86400 * 1000).toISOString().slice(0, 10),
    status: 'ACTIVE',
    issued_by: req.user.id,
    expires_at: new Date(Date.now() + Number(settings.warning_expiry_days || 90) * 86400 * 1000).toISOString(),
    created_at: new Date().toISOString()
  };
  db.teacher_warnings.unshift(warning);

  if (!['SUSPENDED', 'APPEAL_PENDING'].includes(teacher.teacher_account_status)) {
    recordTeacherStatusTransition({
      teacher,
      newStatus: activeCount + 1 >= 2 ? 'AT_RISK' : 'WARNING',
      reason,
      actorId: req.user.id
    });
  }
  ensureTeacherImprovementPlan(teacher.id, [reason]);
  logTeacherAudit({ teacherId: teacher.id, actorId: req.user.id, action: 'MANUAL_WARNING', details: { title, reason } });
  pushTeacherNotification({
    teacherId: teacher.id,
    notifType: 'PERFORMANCE',
    title,
    message: `Administrative Warning Issued: ${reason}`,
    requiresAction: true,
    createdBy: req.user.id
  });

  computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  persistCmsState();
  return sendOk(res, 'Warning issued to teacher.', { warning }, 201);
});

router.post('/admin/teachers/:id/suspend', requireAdminPermission('teachers', 'approve'), (req, res) => {
  const teacherId = safePositiveInt(req.params.id, 0);
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return sendErr(res, 'Teacher not found.', 404);

  const reason = sanitizeText(req.body?.reason, 800);
  if (!reason) return sendErr(res, 'Written reason is mandatory to suspend a teacher account.', 400);

  const durationDays = Math.max(1, safePositiveInt(req.body?.duration_days, db.teacher_performance_settings?.suspension_duration_days || 14, 365));
  const snapshot = computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  const activeWarnings = (db.teacher_warnings || []).filter((w) => w.teacher_id === teacher.id && w.status === 'ACTIVE');

  for (const s of db.teacher_suspensions || []) {
    if (s.teacher_id === teacher.id && s.status === 'ACTIVE') s.status = 'LIFTED';
  }

  const suspension = {
    id: db.counters.teacherSuspension++,
    teacher_id: teacher.id,
    reason,
    trigger_type: 'ADMIN_MANUAL',
    previous_health_score: snapshot?.health_score ?? null,
    warning_snapshot: activeWarnings.map((w) => ({ id: w.id, warning_level: w.warning_level, title: w.title })),
    status: 'ACTIVE',
    starts_at: new Date().toISOString(),
    ends_at: new Date(Date.now() + durationDays * 86400 * 1000).toISOString(),
    suspended_by: req.user.id,
    lifted_by: null,
    lifted_at: null
  };
  db.teacher_suspensions.unshift(suspension);

  recordTeacherStatusTransition({
    teacher,
    newStatus: 'SUSPENDED',
    reason,
    actorId: req.user.id
  });
  ensureTeacherImprovementPlan(teacher.id, [reason]);
  logTeacherAudit({ teacherId: teacher.id, actorId: req.user.id, action: 'MANUAL_SUSPENSION', details: { suspension_id: suspension.id, duration_days: durationDays, reason } });
  pushTeacherNotification({
    teacherId: teacher.id,
    notifType: 'PERFORMANCE',
    title: 'Teacher Account Suspended',
    message: `Your teacher account has been suspended for ${durationDays} days. Reason: ${reason}. Existing records & earnings remain preserved; you may submit an appeal.`,
    requiresAction: true,
    createdBy: req.user.id
  });

  computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  persistCmsState();
  return sendOk(res, 'Teacher account suspended (content & earnings preserved; appeal submission available).', { suspension }, 201);
});

router.post('/admin/teachers/:id/reinstate', requireAdminPermission('teachers', 'approve'), (req, res) => {
  const teacherId = safePositiveInt(req.params.id, 0);
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return sendErr(res, 'Teacher not found.', 404);

  const reason = sanitizeText(req.body?.reason, 800);
  if (!reason) return sendErr(res, 'Written reason is mandatory to reinstate a teacher account.', 400);
  const nextStatus = TEACHER_STATUSES.includes(String(req.body?.next_status || '').toUpperCase())
    ? String(req.body.next_status).toUpperCase()
    : 'REINSTATED';

  for (const s of db.teacher_suspensions || []) {
    if (s.teacher_id === teacher.id && s.status === 'ACTIVE') {
      s.status = 'LIFTED';
      s.lifted_by = req.user.id;
      s.lifted_at = new Date().toISOString();
    }
  }
  if (req.body?.clear_warnings) {
    for (const w of db.teacher_warnings || []) {
      if (w.teacher_id === teacher.id && w.status === 'ACTIVE') w.status = 'RESOLVED';
    }
  }

  recordTeacherStatusTransition({ teacher, newStatus: nextStatus, reason, actorId: req.user.id });
  logTeacherAudit({ teacherId: teacher.id, actorId: req.user.id, action: 'REINSTATED', details: { next_status: nextStatus, reason } });
  pushTeacherNotification({
    teacherId: teacher.id,
    notifType: 'PERFORMANCE',
    title: `Teacher Account Status Updated: ${nextStatus}`,
    message: `Administrator updated your account status to ${nextStatus}. Reason: ${reason}`,
    requiresAction: false,
    createdBy: req.user.id
  });

  const health = computeTeacherHealthSnapshot(teacher.id, { recordHistory: true });
  persistCmsState();
  return sendOk(res, `Teacher account updated to ${nextStatus}.`, { health });
});

router.patch('/admin/teacher-feedback/:id/review', requireAdminPermission('teachers', 'approve'), (req, res) => {
  const fbId = safePositiveInt(req.params.id, 0);
  const fb = (db.teacher_feedback || []).find((f) => f.id === fbId);
  if (!fb) return sendErr(res, 'Feedback item not found.', 404);
  const status = ['VERIFIED', 'DISMISSED_MANIPULATED'].includes(String(req.body?.dispute_status || '').toUpperCase())
    ? String(req.body.dispute_status).toUpperCase()
    : '';
  if (!status) return sendErr(res, 'Status must be VERIFIED or DISMISSED_MANIPULATED.', 400);
  fb.dispute_status = status;
  if (status === 'DISMISSED_MANIPULATED') fb.is_suspicious = 1;
  fb.reviewed_by = req.user.id;
  fb.review_note = sanitizeText(req.body?.note, 400);
  logTeacherAudit({
    teacherId: fb.teacher_id,
    actorId: req.user.id,
    action: 'FEEDBACK_REVIEWED',
    details: { feedback_id: fb.id, status, note: fb.review_note }
  });
  const health = computeTeacherHealthSnapshot(fb.teacher_id, { recordHistory: true });
  persistCmsState();
  return sendOk(res, `Feedback marked ${status} and health score updated.`, { feedback: fb, health });
});

// ─── ADMIN APPEALS & SUSPENSION REVIEWS WORKFLOW ─────────────────────────────

router.get('/admin/appeals', requireAdminPermission('teachers', 'view'), (req, res) => {
  const statusFilter = sanitizeText(req.query.status, 40).toUpperCase();
  const search = sanitizeText(req.query.search, 80).toLowerCase();

  let list = (db.teacher_appeals || []).map((a) => enrichAppeal(a));
  if (statusFilter && statusFilter !== 'ALL') {
    list = list.filter((a) => a.status === statusFilter);
  }
  if (search) {
    list = list.filter((a) => `${a.appeal_code} ${a.teacher_name} ${a.teacher_static_id} ${a.reason_category}`.toLowerCase().includes(search));
  }
  return sendOk(res, 'Teacher appeals loaded.', { appeals: list });
});

router.get('/admin/appeals/:id', requireAdminPermission('teachers', 'view'), (req, res) => {
  const appeal = (db.teacher_appeals || []).find((a) => a.id === Number(req.params.id));
  if (!appeal) return sendErr(res, 'Appeal not found.', 404);
  return sendOk(res, 'Appeal details loaded.', {
    appeal: enrichAppeal(appeal),
    teacher_profile: buildTeacherFullProfile(appeal.teacher_id)
  });
});

router.post('/admin/appeals/:id/decision', requireAdminPermission('teachers', 'approve'), (req, res) => {
  const appeal = (db.teacher_appeals || []).find((a) => a.id === Number(req.params.id));
  if (!appeal) return sendErr(res, 'Appeal not found.', 404);
  const teacher = findUserById(appeal.teacher_id);
  if (!teacher) return sendErr(res, 'Teacher account not found.', 404);

  const decision = String(req.body?.decision || '').toUpperCase();
  const allowed = ['APPROVE_FULL', 'APPROVE_CONDITIONAL', 'APPROVE_MONITORED', 'REQUEST_INFO', 'EXTEND_SUSPENSION', 'REJECT', 'MARK_UNDER_REVIEW'];
  if (!allowed.includes(decision)) {
    return sendErr(res, 'Unsupported appeal decision.', 400);
  }
  const decisionReason = sanitizeText(req.body?.decision_reason, 1200);
  if (!decisionReason) {
    return sendErr(res, 'A written decision reason is required for administrative transparency.', 400);
  }

  const now = new Date().toISOString();
  const prevAppealStatus = appeal.status;
  const probationDays = Math.max(7, safePositiveInt(req.body?.probation_days, 30, 180));
  const targetHealthScore = Math.min(100, Math.max(50, safePositiveInt(req.body?.target_health_score, 75, 100)));
  const extendDays = Math.max(1, safePositiveInt(req.body?.extend_days, 14, 180));
  const conditionsNote = sanitizeText(req.body?.conditions_note, 600);

  if (decision === 'MARK_UNDER_REVIEW') {
    appeal.status = 'UNDER_REVIEW';
  } else if (decision === 'REQUEST_INFO') {
    appeal.status = 'INFO_REQUESTED';
    db.teacher_appeal_comments.push({
      id: db.counters.teacherAppealComment++,
      appeal_id: appeal.id,
      author_id: req.user.id,
      author_role: 'ADMIN',
      body: `Additional Information Requested: ${decisionReason}`,
      created_at: now
    });
  } else if (decision === 'REJECT') {
    appeal.status = 'REJECTED';
    recordTeacherStatusTransition({
      teacher,
      newStatus: 'SUSPENDED',
      reason: `Appeal ${appeal.appeal_code} rejected: ${decisionReason}`,
      actorId: req.user.id
    });
  } else if (decision === 'EXTEND_SUSPENSION') {
    appeal.status = 'REJECTED';
    const activeSusp = (db.teacher_suspensions || []).find((s) => s.id === appeal.suspension_id || (s.teacher_id === teacher.id && s.status === 'ACTIVE'));
    if (activeSusp) {
      const baseTime = activeSusp.ends_at ? Math.max(Date.now(), new Date(activeSusp.ends_at).getTime()) : Date.now();
      activeSusp.ends_at = new Date(baseTime + extendDays * 86400 * 1000).toISOString();
      activeSusp.status = 'ACTIVE';
    }
    recordTeacherStatusTransition({
      teacher,
      newStatus: 'SUSPENDED',
      reason: `Suspension extended by ${extendDays} days: ${decisionReason}`,
      actorId: req.user.id
    });
  } else {
    // Reinstatement (APPROVE_FULL | APPROVE_CONDITIONAL | APPROVE_MONITORED)
    appeal.status = decision === 'APPROVE_FULL'
      ? 'APPROVED_FULL'
      : decision === 'APPROVE_CONDITIONAL'
        ? 'APPROVED_CONDITIONAL'
        : 'APPROVED_MONITORED';

    for (const s of db.teacher_suspensions || []) {
      if (s.teacher_id === teacher.id && s.status === 'ACTIVE') {
        s.status = 'LIFTED';
        s.lifted_by = req.user.id;
        s.lifted_at = now;
      }
    }
    if (decision === 'APPROVE_FULL') {
      for (const w of db.teacher_warnings || []) {
        if (w.teacher_id === teacher.id && w.status === 'ACTIVE') w.status = 'RESOLVED';
      }
    } else {
      ensureTeacherImprovementPlan(teacher.id, [conditionsNote || `Maintain health >= ${targetHealthScore}/100 for ${probationDays} days.`]);
    }

    const nextTeacherStatus = decision === 'APPROVE_MONITORED' ? 'UNDER_REVIEW' : 'REINSTATED';
    recordTeacherStatusTransition({
      teacher,
      newStatus: nextTeacherStatus,
      reason: `Appeal ${appeal.appeal_code} approved (${decision}): ${decisionReason}`,
      actorId: req.user.id
    });
  }

  appeal.updated_at = now;
  db.teacher_appeal_reviews.unshift({
    id: db.counters.teacherAppealReview++,
    appeal_id: appeal.id,
    admin_id: req.user.id,
    decision,
    decision_reason: decisionReason,
    probation_days: decision === 'APPROVE_CONDITIONAL' || decision === 'APPROVE_MONITORED' ? probationDays : null,
    target_health_score: decision === 'APPROVE_CONDITIONAL' || decision === 'APPROVE_MONITORED' ? targetHealthScore : null,
    conditions_note: conditionsNote,
    reviewed_at: now
  });

  db.teacher_appeal_history.unshift({
    id: db.counters.teacherAppealHist++,
    appeal_id: appeal.id,
    previous_status: prevAppealStatus,
    new_status: appeal.status,
    note: `${decision}: ${decisionReason}`,
    actor_id: req.user.id,
    created_at: now
  });

  logTeacherAudit({
    teacherId: teacher.id,
    actorId: req.user.id,
    action: `APPEAL_${decision}`,
    details: { appeal_id: appeal.id, appeal_code: appeal.appeal_code, decision_reason: decisionReason }
  });

  pushTeacherNotification({
    teacherId: teacher.id,
    notifType: decision === 'REQUEST_INFO' ? 'INFO_REQUIRED' : 'PERFORMANCE',
    title: `Appeal ${appeal.appeal_code} Update: ${appeal.status}`,
    message: `Decision (${decision}): ${decisionReason}${conditionsNote ? ` | Conditions: ${conditionsNote}` : ''}`,
    requiresAction: decision === 'REQUEST_INFO',
    createdBy: req.user.id
  });

  computeTeacherHealthSnapshot(teacher.id, { recordHistory: true });
  persistCmsState();
  broadcastToUser(teacher.id, 'teacher:health', { teacher_id: teacher.id, appeal_id: appeal.id, decision });
  broadcastToRole('ADMIN', 'teacher:health', { teacher_id: teacher.id, appeal_id: appeal.id, decision });
  return sendOk(res, `Appeal decision (${decision}) recorded.`, { appeal: enrichAppeal(appeal) });
});

export default router;
