import { db, findUserById, findCourseById, appendAuditLog, persistCmsState, pushUnifiedNotification } from './db.js';
import { broadcastToUser, broadcastToRole } from './realtimeHub.js';
import { sanitizeText } from './security.js';

export const TEACHER_STATUSES = [
  'ACTIVE',
  'WARNING',
  'AT_RISK',
  'UNDER_REVIEW',
  'SUSPENDED',
  'APPEAL_PENDING',
  'REINSTATED'
];

export function isTeacherSuspended(user) {
  if (!user) return false;
  return String(user.teacher_account_status || 'ACTIVE').toUpperCase() === 'SUSPENDED';
}

export function getEffectiveTeacherSettings(teacherId = null) {
  const base = db.teacher_performance_settings || {};
  const override = teacherId && base.per_teacher_overrides && base.per_teacher_overrides[String(teacherId)]
    ? base.per_teacher_overrides[String(teacherId)]
    : {};
  return {
    ...base,
    ...override,
    rules_enabled: {
      ...(base.rules_enabled || {}),
      ...(override.rules_enabled || {})
    }
  };
}

export function pushTeacherNotification({
  teacherId,
  notifType = 'PERFORMANCE',
  title,
  message,
  requiresAction = false,
  createdBy = 1
}) {
  const item = pushUnifiedNotification({
    userId: teacherId,
    notifType: ['PERFORMANCE', 'INFO_REQUIRED', 'INQUIRY', 'ANNOUNCEMENT'].includes(notifType) ? notifType : 'PERFORMANCE',
    title: sanitizeText(title, 180),
    message: sanitizeText(message, 900),
    actionTab: 'health',
    requiresAction: Boolean(requiresAction),
    createdBy: createdBy || 1
  });
  broadcastToUser(teacherId, 'teacher:health', { teacher_id: Number(teacherId), event: notifType });
  broadcastToRole('ADMIN', 'teacher:health', { teacher_id: Number(teacherId), event: notifType });

  // Support optional email/webhook notification integration when enabled
  const hookUrl = (process.env.TEACHER_ALERT_WEBHOOK_URL || process.env.OTP_WEBHOOK_URL || '').trim();
  const cfg = db.teacher_performance_settings || {};
  const teacher = findUserById(teacherId);
  if (cfg.email_notifications_enabled !== false && hookUrl && /^https?:\/\//i.test(hookUrl) && teacher?.email) {
    fetch(hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'TEACHER_HEALTH_ALERT',
        recipient_email: teacher.email,
        recipient_name: teacher.full_name,
        title: item.title,
        message: item.message,
        created_at: item.created_at
      })
    }).catch(() => {});
  }
  return item;
}

export function logTeacherAudit({ teacherId, actorId = null, action, details = {} }) {
  const entry = {
    id: db.counters.teacherAudit++,
    teacher_id: Number(teacherId),
    actor_id: actorId ? Number(actorId) : null,
    action: String(action),
    details_json: JSON.stringify(details || {}),
    created_at: new Date().toISOString()
  };
  db.teacher_audit_logs.unshift(entry);
  appendAuditLog({
    actorId: actorId || null,
    action: `TEACHER_${action}`,
    targetTable: 'teacher_performance',
    targetId: String(teacherId),
    details,
    ipAddress: 'system'
  });
  return entry;
}

export function recordTeacherStatusTransition({ teacher, newStatus, reason, actorId = null }) {
  if (!teacher || !TEACHER_STATUSES.includes(newStatus)) return null;
  const prevStatus = String(teacher.teacher_account_status || 'ACTIVE').toUpperCase();
  if (prevStatus === newStatus) return null;
  teacher.teacher_account_status = newStatus;
  teacher.updated_at = new Date().toISOString();
  const hist = {
    id: db.counters.teacherStatusHist++,
    teacher_id: teacher.id,
    previous_status: prevStatus,
    new_status: newStatus,
    reason: sanitizeText(reason || '', 500),
    actor_id: actorId ? Number(actorId) : null,
    created_at: new Date().toISOString()
  };
  db.teacher_status_history.unshift(hist);
  return hist;
}

export function resolveHealthBand(score, settings) {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) {
    return 'Insufficient Data';
  }
  const s = Number(score);
  const exc = Number(settings.band_excellent ?? 90);
  const good = Number(settings.band_good ?? 80);
  const avg = Number(settings.band_average ?? 70);
  const needs = Number(settings.band_needs_improvement ?? 50);
  if (s >= exc) return 'Excellent';
  if (s >= good) return 'Good';
  if (s >= avg) return 'Average';
  if (s >= needs) return 'Needs Improvement';
  return 'Critical';
}

export function detectFeedbackAnomaly({ teacherId, studentId, lectureId, overallRating, comment }) {
  const nowMs = Date.now();
  const recentSameStudent = (db.teacher_feedback || []).filter(
    (f) => f.teacher_id === Number(teacherId)
      && f.student_id === Number(studentId)
      && (lectureId ? Number(f.lecture_id) === Number(lectureId) : true)
      && (nowMs - new Date(f.created_at).getTime()) < 24 * 3600 * 1000
  );
  if (recentSameStudent.length > 0) {
    return { suspicious: true, reason: 'Duplicate feedback from the same student within 24 hours.' };
  }
  const cleanComment = sanitizeText(comment || '', 400).toLowerCase();
  if (cleanComment.length >= 10) {
    const burst = (db.teacher_feedback || []).filter(
      (f) => f.teacher_id === Number(teacherId)
        && Number(f.overall_rating) === Number(overallRating)
        && sanitizeText(f.comment || '', 400).toLowerCase() === cleanComment
        && (nowMs - new Date(f.created_at).getTime()) < 3600 * 1000
    );
    if (burst.length >= 2) {
      return { suspicious: true, reason: 'Identical automated/coordinated comment flood detected.' };
    }
  }
  return { suspicious: false, reason: '' };
}

export function expireOldTeacherItems(teacherId) {
  const now = Date.now();
  const settings = getEffectiveTeacherSettings(teacherId);
  const expiryDays = Math.max(1, Number(settings.warning_expiry_days || 90));
  for (const w of db.teacher_warnings || []) {
    if (w.teacher_id === Number(teacherId) && w.status === 'ACTIVE') {
      const expTime = w.expires_at
        ? new Date(w.expires_at).getTime()
        : new Date(w.created_at).getTime() + expiryDays * 86400 * 1000;
      if (expTime <= now) {
        w.status = 'EXPIRED';
      }
    }
  }
  const teacher = findUserById(teacherId);
  for (const s of db.teacher_suspensions || []) {
    if (s.teacher_id === Number(teacherId) && s.status === 'ACTIVE' && s.ends_at) {
      if (new Date(s.ends_at).getTime() <= now) {
        s.status = 'EXPIRED';
        if (teacher && teacher.teacher_account_status === 'SUSPENDED') {
          recordTeacherStatusTransition({
            teacher,
            newStatus: 'UNDER_REVIEW',
            reason: 'Suspension duration elapsed; queued for administrative reinstatement review.'
          });
        }
      }
    }
  }
}

export function computeTeacherHealthSnapshot(teacherId, { recordHistory = false } = {}) {
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return null;

  expireOldTeacherItems(teacher.id);
  const settings = getEffectiveTeacherSettings(teacher.id);
  const assignedIds = Array.isArray(teacher.assigned_course_ids) ? teacher.assigned_course_ids.map(Number) : [];

  // Only verified, non-dismissed feedback contributes to metrics
  const allFb = (db.teacher_feedback || []).filter((f) => f.teacher_id === teacher.id);
  const verifiedFb = allFb.filter(
    (f) => f.dispute_status !== 'DISMISSED_MANIPULATED' && f.dispute_status !== 'FLAGGED'
  );
  const flaggedCount = allFb.filter((f) => f.is_suspicious || f.dispute_status === 'FLAGGED' || f.dispute_status === 'DISPUTED').length;

  const feedbackCount = verifiedFb.length;
  const avgOverallRating = feedbackCount
    ? Math.round((verifiedFb.reduce((sum, f) => sum + Number(f.overall_rating || 0), 0) / feedbackCount) * 100) / 100
    : null;

  const lectureRated = verifiedFb.filter((f) => Number(f.lecture_rating || 0) > 0);
  const avgLectureRating = lectureRated.length
    ? Math.round((lectureRated.reduce((sum, f) => sum + Number(f.lecture_rating || 0), 0) / lectureRated.length) * 100) / 100
    : null;

  const negativeCount = verifiedFb.filter((f) => Number(f.overall_rating || 0) <= 2).length;
  const negativeFeedbackPct = feedbackCount
    ? Math.round((negativeCount / feedbackCount) * 1000) / 10
    : null;

  // Lectures & completion (only from verified records in assigned courses or uploaded lectures)
  const teacherLectures = (db.lectures || []).filter(
    (l) => l.uploaded_by === teacher.id || (assignedIds.length ? assignedIds.includes(Number(l.course_id)) : false)
  );
  const teacherLectureIds = new Set(teacherLectures.map((l) => l.id));
  const relevantProgress = (db.lecture_progress || []).filter((p) => teacherLectureIds.has(Number(p.lecture_id)));
  const relevantEnrollments = (db.enrollments || []).filter(
    (e) => assignedIds.includes(Number(e.course_id)) && e.status !== 'DROPPED'
  );
  let lectureCompletionPct = null;
  if (teacherLectures.length > 0 && relevantProgress.length > 0) {
    const completedCount = relevantProgress.filter((p) => Boolean(p.is_completed)).length;
    const expectedDenominator = Math.max(relevantProgress.length, teacherLectures.length * Math.max(1, relevantEnrollments.length));
    lectureCompletionPct = Math.min(100, Math.round((completedCount / expectedDenominator) * 1000) / 10);
  }

  // Teaching performance from verified teaching scores OR graded submission turnaround
  const teachingScoredFb = verifiedFb.filter((f) => Number(f.teaching_score || 0) > 0);
  const courseMods = (db.course_modules_assignments || []).filter(
    (m) => assignedIds.includes(Number(m.course_id))
  );
  const modIds = new Set(courseMods.map((m) => m.id));
  const teacherSubmissions = (db.assignment_submissions || []).filter((s) => modIds.has(Number(s.module_id)));
  let teachingPerfScore = null;
  if (teachingScoredFb.length > 0) {
    const avgTeach = teachingScoredFb.reduce((sum, f) => sum + Number(f.teaching_score || 0), 0) / teachingScoredFb.length;
    teachingPerfScore = Math.round(((avgTeach / 5) * 100) * 10) / 10;
  } else if (teacherSubmissions.length > 0) {
    const graded = teacherSubmissions.filter((s) => s.status === 'GRADED').length;
    teachingPerfScore = Math.round(((graded / teacherSubmissions.length) * 100) * 10) / 10;
  }

  // Administrative & attendance compliance from verified leave reviews / marked sessions
  const markedAttendance = (db.attendance_records || []).filter(
    (a) => a.marked_by === teacher.id || (assignedIds.length && assignedIds.includes(Number(a.course_id)))
  );
  const courseLeaves = (db.leave_requests || []).filter((l) => assignedIds.includes(Number(l.course_id)));
  let adminComplianceScore = null;
  if (markedAttendance.length > 0 || courseLeaves.length > 0) {
    const reviewedLeaves = courseLeaves.filter((l) => l.status !== 'PENDING').length;
    const leaveRatio = courseLeaves.length ? (reviewedLeaves / courseLeaves.length) * 100 : 100;
    const attendanceRatio = markedAttendance.length > 0 ? 100 : leaveRatio;
    adminComplianceScore = Math.round(((leaveRatio * 0.5 + attendanceRatio * 0.5)) * 10) / 10;
  }

  // Build weighted factors (strictly NO 0-penalty for INSUFFICIENT_DATA)
  const wSat = Number(settings.weight_lecture_satisfaction ?? 35);
  const wRat = Number(settings.weight_teacher_rating ?? 25);
  const wTeach = Number(settings.weight_teaching_performance ?? 20);
  const wComp = Number(settings.weight_lecture_completion ?? 10);
  const wAdm = Number(settings.weight_admin_compliance ?? 10);

  const rawFactors = [
    {
      key: 'lecture_satisfaction',
      label: 'Student Lecture Satisfaction',
      weight: wSat,
      raw_score: avgLectureRating !== null ? Math.round(((avgLectureRating / 5) * 100) * 10) / 10 : null,
      display_value: avgLectureRating !== null ? `${avgLectureRating}/5` : 'Insufficient Data',
      status: avgLectureRating !== null ? 'VERIFIED' : 'INSUFFICIENT_DATA'
    },
    {
      key: 'teacher_rating',
      label: 'Average Teacher Rating',
      weight: wRat,
      raw_score: avgOverallRating !== null ? Math.round(((avgOverallRating / 5) * 100) * 10) / 10 : null,
      display_value: avgOverallRating !== null ? `${avgOverallRating}/5` : 'Insufficient Data',
      status: avgOverallRating !== null ? 'VERIFIED' : 'INSUFFICIENT_DATA'
    },
    {
      key: 'teaching_performance',
      label: 'Teaching & Grading Performance',
      weight: wTeach,
      raw_score: teachingPerfScore,
      display_value: teachingPerfScore !== null ? `${teachingPerfScore}%` : 'Insufficient Data',
      status: teachingPerfScore !== null ? 'VERIFIED' : 'INSUFFICIENT_DATA'
    },
    {
      key: 'lecture_completion',
      label: 'Lecture Completion Performance',
      weight: wComp,
      raw_score: lectureCompletionPct,
      display_value: lectureCompletionPct !== null ? `${lectureCompletionPct}%` : 'Insufficient Data',
      status: lectureCompletionPct !== null ? 'VERIFIED' : 'INSUFFICIENT_DATA'
    },
    {
      key: 'admin_compliance',
      label: 'Schedule & Admin Compliance',
      weight: wAdm,
      raw_score: adminComplianceScore,
      display_value: adminComplianceScore !== null ? `${adminComplianceScore}%` : 'Insufficient Data',
      status: adminComplianceScore !== null ? 'VERIFIED' : 'INSUFFICIENT_DATA'
    }
  ];

  const available = rawFactors.filter((f) => f.raw_score !== null && f.weight > 0);
  let overallScore = null;
  if (available.length > 0) {
    if (settings.insufficient_data_policy === 'BASELINE_75') {
      const totalW = rawFactors.reduce((sum, f) => sum + Math.max(0, f.weight), 0) || 100;
      const weightedSum = rawFactors.reduce((sum, f) => {
        const val = f.raw_score !== null ? f.raw_score : 75;
        return sum + val * Math.max(0, f.weight);
      }, 0);
      overallScore = Math.round((weightedSum / totalW) * 10) / 10;
    } else {
      const availW = available.reduce((sum, f) => sum + f.weight, 0) || 1;
      const weightedSum = available.reduce((sum, f) => sum + f.raw_score * f.weight, 0);
      overallScore = Math.round((weightedSum / availW) * 10) / 10;
    }
  }

  const healthBand = resolveHealthBand(overallScore, settings);

  // Performance trend based on verified history
  const prevHistory = (db.teacher_health_history || [])
    .filter((h) => h.teacher_id === teacher.id && h.health_score !== null)
    .sort((a, b) => new Date(b.recorded_at) - new Date(a.recorded_at));
  let trend = 'INSUFFICIENT_DATA';
  if (overallScore !== null) {
    if (!prevHistory.length) {
      trend = 'BASELINE';
    } else {
      const prev = Number(prevHistory[0].health_score);
      if (overallScore - prev >= 2) trend = 'IMPROVING';
      else if (prev - overallScore >= 2) trend = 'DECLINING';
      else trend = 'STABLE';
    }
  }

  const activeWarnings = (db.teacher_warnings || []).filter(
    (w) => w.teacher_id === teacher.id && w.status === 'ACTIVE'
  );

  // Determine violations against enabled rules (never penalizing when insufficient verified feedback)
  const violations = [];
  const rules = settings.rules_enabled || {};
  const minFbRequired = Math.max(2, Number(settings.min_feedback_for_penalty || 3));

  if (feedbackCount >= minFbRequired) {
    if (rules.min_rating !== false && avgOverallRating !== null && avgOverallRating < Number(settings.min_teacher_rating ?? 3.5)) {
      violations.push(`Average teacher rating (${avgOverallRating}) is below minimum threshold (${settings.min_teacher_rating}).`);
    }
    if (rules.min_lecture_feedback !== false && avgLectureRating !== null && avgLectureRating < Number(settings.min_lecture_feedback_score ?? 3.5)) {
      violations.push(`Average lecture rating (${avgLectureRating}) is below required (${settings.min_lecture_feedback_score}).`);
    }
    if (rules.max_negative_pct !== false && negativeFeedbackPct !== null && negativeFeedbackPct > Number(settings.max_negative_feedback_pct ?? 30)) {
      violations.push(`Negative student feedback (${negativeFeedbackPct}%) exceeds allowed maximum (${settings.max_negative_feedback_pct}%).`);
    }
    if (rules.min_health_score !== false && overallScore !== null && overallScore < Number(settings.warning_threshold ?? settings.min_health_score ?? 70)) {
      violations.push(`Account health score (${overallScore}/100) is below minimum acceptable threshold (${settings.warning_threshold ?? settings.min_health_score}).`);
    }
  }
  if (
    rules.min_lecture_completion !== false
    && lectureCompletionPct !== null
    && relevantProgress.length >= 3
    && lectureCompletionPct < Number(settings.min_lecture_completion_pct ?? 60)
  ) {
    violations.push(`Lecture completion (${lectureCompletionPct}%) is below required (${settings.min_lecture_completion_pct}%).`);
  }

  const lastHistory = prevHistory[0];
  if (
    recordHistory
    && overallScore !== null
    && (!lastHistory || Math.abs(Number(lastHistory.health_score) - overallScore) >= 0.5 || lastHistory.feedback_count !== feedbackCount)
  ) {
    db.teacher_health_history.unshift({
      id: db.counters.teacherHealthHist++,
      teacher_id: teacher.id,
      health_score: overallScore,
      health_band: healthBand,
      average_rating: avgOverallRating,
      feedback_count: feedbackCount,
      factors_json: JSON.stringify(rawFactors),
      recorded_at: new Date().toISOString()
    });
  }

  const record = {
    teacher_id: teacher.id,
    teacher_name: teacher.full_name,
    static_id: teacher.static_id,
    dp_url: teacher.dp_url || '',
    email: teacher.email,
    assigned_course_ids: assignedIds,
    assigned_courses: assignedIds.map((cid) => findCourseById(cid)?.title).filter(Boolean),
    account_status: String(teacher.teacher_account_status || 'ACTIVE').toUpperCase(),
    health_score: overallScore,
    health_band: healthBand,
    average_rating: avgOverallRating,
    average_lecture_rating: avgLectureRating,
    feedback_count: feedbackCount,
    flagged_feedback_count: flaggedCount,
    negative_feedback_pct: negativeFeedbackPct,
    lecture_completion_pct: lectureCompletionPct,
    teaching_performance_pct: teachingPerfScore,
    admin_compliance_pct: adminComplianceScore,
    total_lectures: teacherLectures.length,
    performance_trend: trend,
    active_warning_count: activeWarnings.length,
    total_warning_count: (db.teacher_warnings || []).filter((w) => w.teacher_id === teacher.id).length,
    factors: rawFactors,
    violations,
    last_activity: teacher.updated_at || teacher.created_at,
    last_calculated_at: new Date().toISOString()
  };

  const idx = db.teacher_performance.findIndex((p) => p.teacher_id === teacher.id);
  if (idx === -1) db.teacher_performance.push(record);
  else db.teacher_performance[idx] = record;

  return record;
}

export function ensureTeacherImprovementPlan(teacherId, violations = []) {
  const settings = getEffectiveTeacherSettings(teacherId);
  const existing = (db.teacher_improvement_plans || []).find(
    (p) => p.teacher_id === Number(teacherId) && p.status === 'ACTIVE'
  );
  const deadline = new Date(Date.now() + Number(settings.review_period_days || 30) * 86400 * 1000).toISOString().slice(0, 10);
  const items = violations.length
    ? violations.map((v, idx) => ({ step: idx + 1, action: `Address: ${v}`, completed: false }))
    : [
        { step: 1, action: 'Publish updated lecture recaps and respond to pending student questions.', completed: false },
        { step: 2, action: 'Ensure pending assignment submissions and leave requests are reviewed promptly.', completed: false }
      ];
  if (existing) {
    existing.action_items = items;
    existing.deadline_date = deadline;
    return existing;
  }
  const plan = {
    id: db.counters.teacherPlan++,
    teacher_id: Number(teacherId),
    target_health_score: Number(settings.min_health_score || 70),
    target_rating: Number(settings.min_teacher_rating || 3.5),
    action_items: items,
    deadline_date: deadline,
    status: 'ACTIVE',
    created_at: new Date().toISOString()
  };
  db.teacher_improvement_plans.unshift(plan);
  return plan;
}

export function evaluateTeacherCompliance(teacherId, actorId = null, { allowAutoDiscipline = true } = {}) {
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return null;

  const snapshot = computeTeacherHealthSnapshot(teacher.id, { recordHistory: true });
  if (!snapshot) return null;
  if (!allowAutoDiscipline || snapshot.account_status === 'SUSPENDED' || snapshot.account_status === 'APPEAL_PENDING') {
    return { snapshot, issued_warning: null, issued_suspension: null };
  }

  const settings = getEffectiveTeacherSettings(teacher.id);
  const rules = settings.rules_enabled || {};
  if (!snapshot.violations.length || rules.progressive_auto_warning === false) {
    return { snapshot, issued_warning: null, issued_suspension: null };
  }

  // Prevent issuing duplicate automated warnings rapidly for identical feedback count unless feedback increased
  const existingActive = (db.teacher_warnings || []).filter(
    (w) => w.teacher_id === teacher.id && w.status === 'ACTIVE'
  );
  const latestWarning = existingActive[0];
  if (latestWarning && Number(latestWarning.feedback_count_at_issue || 0) === snapshot.feedback_count) {
    return { snapshot, issued_warning: null, issued_suspension: null };
  }

  const nextLevel = existingActive.length + 1;
  const maxWarnings = Math.max(1, Number(settings.warnings_before_suspension || 3));
  const warningExpiryAt = new Date(Date.now() + Number(settings.warning_expiry_days || 90) * 86400 * 1000).toISOString();
  const improvementDeadline = new Date(Date.now() + Number(settings.review_period_days || 30) * 86400 * 1000).toISOString().slice(0, 10);

  let issuedWarning = null;
  let issuedSuspension = null;

  if (nextLevel <= maxWarnings) {
    const label = nextLevel === 1
      ? 'Warning 1 — Account Health Below Threshold'
      : nextLevel === maxWarnings
        ? `Final Warning (${nextLevel}/${maxWarnings}) — Suspension Risk`
        : `Warning ${nextLevel} — Account Marked At Risk`;

    issuedWarning = {
      id: db.counters.teacherWarning++,
      teacher_id: teacher.id,
      warning_level: nextLevel,
      title: label,
      reasons: [...snapshot.violations],
      health_score_at_issue: snapshot.health_score,
      feedback_count_at_issue: snapshot.feedback_count,
      required_improvement: `Raise account health score to at least ${settings.min_health_score}/100 and teacher rating to ${settings.min_teacher_rating}/5.`,
      improvement_deadline: improvementDeadline,
      status: 'ACTIVE',
      issued_by: actorId ? Number(actorId) : null,
      expires_at: warningExpiryAt,
      created_at: new Date().toISOString()
    };
    db.teacher_warnings.unshift(issuedWarning);

    const nextStatus = nextLevel === 1 ? 'WARNING' : 'AT_RISK';
    recordTeacherStatusTransition({
      teacher,
      newStatus: nextStatus,
      reason: `${label}: ${snapshot.violations.join('; ')}`,
      actorId
    });
    ensureTeacherImprovementPlan(teacher.id, snapshot.violations);
    logTeacherAudit({
      teacherId: teacher.id,
      actorId,
      action: 'WARNING_ISSUED',
      details: { warning_level: nextLevel, health_score: snapshot.health_score, reasons: snapshot.violations }
    });
    pushTeacherNotification({
      teacherId: teacher.id,
      notifType: 'PERFORMANCE',
      title: label,
      message: `Teacher Account Health: ${snapshot.health_score}/100. Reasons: ${snapshot.violations.join(' | ')}. Improvement deadline: ${improvementDeadline}.`,
      requiresAction: true,
      createdBy: actorId || 1
    });
  } else if (rules.progressive_auto_suspension !== false) {
    // Continued violation beyond configured warning limit -> Progressive Suspension
    const suspDays = Math.max(1, Number(settings.suspension_duration_days || 14));
    const endsAt = new Date(Date.now() + suspDays * 86400 * 1000).toISOString();
    const reason = `Continued threshold violations after ${existingActive.length} active warnings: ${snapshot.violations.join('; ')}`;
    issuedSuspension = {
      id: db.counters.teacherSuspension++,
      teacher_id: teacher.id,
      reason,
      trigger_type: 'AUTO_PROGRESSIVE',
      previous_health_score: snapshot.health_score,
      warning_snapshot: existingActive.map((w) => ({
        id: w.id,
        warning_level: w.warning_level,
        title: w.title,
        created_at: w.created_at
      })),
      status: 'ACTIVE',
      starts_at: new Date().toISOString(),
      ends_at: endsAt,
      suspended_by: actorId ? Number(actorId) : null,
      lifted_by: null,
      lifted_at: null
    };
    db.teacher_suspensions.unshift(issuedSuspension);

    recordTeacherStatusTransition({
      teacher,
      newStatus: 'SUSPENDED',
      reason,
      actorId
    });
    ensureTeacherImprovementPlan(teacher.id, snapshot.violations);
    logTeacherAudit({
      teacherId: teacher.id,
      actorId,
      action: 'ACCOUNT_SUSPENDED',
      details: { suspension_id: issuedSuspension.id, trigger_type: 'AUTO_PROGRESSIVE', previous_health_score: snapshot.health_score, reason }
    });
    pushTeacherNotification({
      teacherId: teacher.id,
      notifType: 'PERFORMANCE',
      title: 'Teacher Account Suspended — Administrative Review',
      message: `Your teacher account has been suspended (${snapshot.health_score}/100). Reason: ${reason}. Existing courses & earnings are preserved. You may submit an appeal from your dashboard.`,
      requiresAction: true,
      createdBy: actorId || 1
    });
  }

  const updatedSnapshot = computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  persistCmsState();
  return { snapshot: updatedSnapshot, issued_warning: issuedWarning, issued_suspension: issuedSuspension };
}

export function buildTeacherFullProfile(teacherId) {
  const teacher = findUserById(teacherId);
  if (!teacher || teacher.role !== 'FACULTY') return null;
  const health = computeTeacherHealthSnapshot(teacher.id, { recordHistory: false });
  const settings = getEffectiveTeacherSettings(teacher.id);
  const warnings = (db.teacher_warnings || []).filter((w) => w.teacher_id === teacher.id);
  const suspensions = (db.teacher_suspensions || []).filter((s) => s.teacher_id === teacher.id);
  const activeSuspension = suspensions.find((s) => s.status === 'ACTIVE') || null;
  const improvementPlans = (db.teacher_improvement_plans || []).filter((p) => p.teacher_id === teacher.id);
  const healthHistory = (db.teacher_health_history || []).filter((h) => h.teacher_id === teacher.id).slice(0, 30);
  const statusHistory = (db.teacher_status_history || []).filter((h) => h.teacher_id === teacher.id).slice(0, 30);
  const auditLogs = (db.teacher_audit_logs || []).filter((l) => l.teacher_id === teacher.id).slice(0, 40);
  const feedback = (db.teacher_feedback || [])
    .filter((f) => f.teacher_id === teacher.id)
    .map((f) => ({
      ...f,
      student_name: findUserById(f.student_id)?.full_name || 'Verified Student',
      course_title: findCourseById(f.course_id)?.title || 'Course'
    }));
  const appeals = (db.teacher_appeals || [])
    .filter((a) => a.teacher_id === teacher.id)
    .map((a) => enrichAppeal(a));

  return {
    health,
    settings,
    warnings,
    suspensions,
    active_suspension: activeSuspension,
    improvement_plans: improvementPlans,
    health_history: healthHistory,
    status_history: statusHistory,
    audit_logs: auditLogs,
    feedback,
    appeals
  };
}

export function enrichAppeal(appeal) {
  if (!appeal) return null;
  const teacher = findUserById(appeal.teacher_id);
  const suspension = (db.teacher_suspensions || []).find((s) => s.id === appeal.suspension_id) || null;
  const attachments = (db.teacher_appeal_attachments || []).filter((att) => att.appeal_id === appeal.id);
  const comments = (db.teacher_appeal_comments || []).filter((c) => c.appeal_id === appeal.id).map((c) => ({
    ...c,
    author_name: findUserById(c.author_id)?.full_name || c.author_role
  }));
  const history = (db.teacher_appeal_history || []).filter((h) => h.appeal_id === appeal.id);
  const reviews = (db.teacher_appeal_reviews || []).filter((r) => r.appeal_id === appeal.id).map((r) => ({
    ...r,
    admin_name: findUserById(r.admin_id)?.full_name || 'Principal Admin'
  }));
  return {
    ...appeal,
    teacher_name: teacher?.full_name || 'Teacher',
    teacher_static_id: teacher?.static_id || '',
    teacher_email: teacher?.email || '',
    teacher_status: teacher?.teacher_account_status || 'ACTIVE',
    suspension,
    attachments,
    comments,
    history,
    reviews
  };
}
