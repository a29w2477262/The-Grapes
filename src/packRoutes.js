import express from 'express';
import {
  db,
  findUserById,
  findCourseById,
  findPackageById,
  getCreditRatePkr,
  appendAuditLog,
  atomicAdjustUserCredits,
  persistCmsState,
  recomputeWeeklyFeeSchedule,
  getAgentVestingBreakdown,
  pushUnifiedNotification,
  recordWalletLedger,
  recordSystemActivity
} from './db.js';
import { broadcastToUser, broadcastToRole, emitWalletRefresh } from './realtimeHub.js';
import { settleOutstandingObligationsForUser } from './billingEngine.js';
import { isTeacherSuspended } from './teacherHealthEngine.js';
import {
  verifySessionToken,
  parseCookies,
  sanitizeText,
  isValidEmail,
  isValidPhone,
  safePositiveInt,
  rateLimit,
  verifySameOriginMutation
} from './security.js';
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
      return sendErr(res, 'You do not have permission to access this resource.', 403, ['FORBIDDEN']);
    }
    next();
  };
}

function pushNotif({ userId, notifType = 'ANNOUNCEMENT', title, message, requiresAction = false, createdBy = 1 }) {
  return pushUnifiedNotification({
    userId,
    notifType: sanitizeText(notifType, 40) || 'ANNOUNCEMENT',
    title: sanitizeText(title, 180),
    message: sanitizeText(message, 800),
    requiresAction: Boolean(requiresAction),
    createdBy: createdBy || 1
  });
}

// ─── PUBLIC PACK ROUTES (POLICIES, SEMINARS, SCHOLARSHIPS, LEADS) ────────────

router.get('/public/policies', (_req, res) => {
  const policies = (db.policy_registry || []).filter((p) => p.is_published !== false);
  return sendOk(res, 'Policy registry loaded.', { policies });
});

router.post('/public/policies/:code/accept', rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'pol_acc' }), (req, res) => {
  const code = sanitizeText(req.params.code, 20).toUpperCase();
  const policy = (db.policy_registry || []).find((p) => p.code.toUpperCase() === code && p.is_published !== false);
  if (!policy) return sendErr(res, 'Policy not found.', 404);
  const authUser = getAuthenticatedUser(req);
  const record = {
    id: db.counters.policyAccept++,
    user_id: authUser ? authUser.id : null,
    policy_code: policy.code,
    policy_version: policy.version,
    accepted_at: new Date().toISOString()
  };
  db.policy_acceptances.unshift(record);
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} acknowledged (v${policy.version}).`, record, 201);
});

router.get('/public/seminars', (_req, res) => {
  const seminars = (db.seminars_events || [])
    .filter((s) => s.is_active)
    .map((s) => {
      const registeredCount = (db.seminar_registrations || []).filter((r) => r.seminar_id === s.id).length;
      return {
        ...s,
        registered_count: registeredCount,
        seats_remaining: Math.max(0, Number(s.seat_limit || 0) - registeredCount)
      };
    });
  return sendOk(res, 'Upcoming seminars loaded.', { seminars });
});

router.post('/public/seminars/:id/register', rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'sem_reg' }), (req, res) => {
  const semId = safePositiveInt(req.params.id, 0);
  const seminar = (db.seminars_events || []).find((s) => s.id === semId && s.is_active);
  if (!seminar) return sendErr(res, 'Seminar event not found or registration closed.', 404);

  const fullName = sanitizeText(req.body?.full_name, 120);
  const phone = sanitizeText(req.body?.phone, 32);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const attendanceMode = req.body?.attendance_mode === 'ONLINE' ? 'ONLINE' : 'PHYSICAL';
  const genderSection = req.body?.gender_section === 'Female' ? 'Female' : 'Male';
  if (!fullName || !isValidPhone(phone) || !isValidEmail(email)) {
    return sendErr(res, 'Please enter your valid full name, phone number, and email.', 400);
  }

  const regsForSem = (db.seminar_registrations || []).filter((r) => r.seminar_id === seminar.id);
  if (regsForSem.length >= Number(seminar.seat_limit || 0)) {
    return sendErr(res, 'This seminar has reached full seat capacity.', 400);
  }
  const normPhone = phone.replace(/\D+/g, '').slice(-10);
  const duplicate = regsForSem.find(
    (r) => r.email.toLowerCase() === email || (normPhone && r.phone.replace(/\D+/g, '').slice(-10) === normPhone)
  );
  if (duplicate) {
    return sendOk(res, `You are already registered! Your seminar pass code is ${duplicate.pass_code}.`, duplicate);
  }

  const reg = {
    id: db.counters.seminarReg++,
    seminar_id: seminar.id,
    full_name: fullName,
    phone,
    email,
    attendance_mode: attendanceMode,
    gender_section: genderSection,
    pass_code: `SEM-${1000 + db.counters.seminarReg}`,
    checked_in: false,
    checked_in_at: null,
    created_at: new Date().toISOString()
  };
  db.seminar_registrations.unshift(reg);
  persistCmsState();
  return sendOk(res, `Seminar seat reserved! Show pass code ${reg.pass_code} at check-in.`, reg, 201);
});

router.post('/public/scholarships/apply', rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'sch_app' }), (req, res) => {
  const applicantName = sanitizeText(req.body?.applicant_name, 120);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const phone = sanitizeText(req.body?.phone, 32);
  const courseId = safePositiveInt(req.body?.course_id, 0, 999);
  const householdReason = sanitizeText(req.body?.household_reason, 800);
  const discountRequestedPct = Math.min(100, Math.max(10, safePositiveInt(req.body?.discount_requested_pct, 25, 100)));

  if (!applicantName || !isValidEmail(email) || !isValidPhone(phone) || !householdReason) {
    return sendErr(res, 'Please complete applicant name, email, phone, and scholarship justification.', 400);
  }
  const appRecord = {
    id: db.counters.scholarship++,
    applicant_name: applicantName,
    email,
    phone,
    course_id: courseId && findCourseById(courseId) ? courseId : null,
    household_reason: householdReason,
    discount_requested_pct: discountRequestedPct,
    status: 'PENDING',
    approved_pct: 0,
    reviewed_by: null,
    created_at: new Date().toISOString()
  };
  db.scholarship_applications.unshift(appRecord);
  persistCmsState();
  return sendOk(res, 'Scholarship & Financial Aid request submitted for Admin review.', appRecord, 201);
});

router.post('/public/leads', rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'pub_lead' }), (req, res) => {
  const fullName = sanitizeText(req.body?.full_name, 120);
  const phone = sanitizeText(req.body?.phone, 32);
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const interestedCourse = sanitizeText(req.body?.interested_course, 120);
  const utmSource = sanitizeText(req.body?.utm_source, 80) || 'direct';
  const utmCampaign = sanitizeText(req.body?.utm_campaign, 100) || 'website';
  const notes = sanitizeText(req.body?.notes, 400);

  if (!fullName || !isValidPhone(phone)) {
    return sendErr(res, 'Please enter a valid name and phone/WhatsApp number.', 400);
  }
  const normPhone = phone.replace(/\D+/g, '').slice(-10);
  const existing = (db.marketing_leads || []).find((l) => normPhone && l.phone.replace(/\D+/g, '').slice(-10) === normPhone);
  if (existing) {
    existing.interested_course = interestedCourse || existing.interested_course;
    existing.notes = notes ? `${existing.notes ? `${existing.notes} | ` : ''}${notes}`.slice(0, 400) : existing.notes;
    persistCmsState();
    return sendOk(res, 'Thank you! Our admissions counsellor has updated your inquiry.', existing);
  }

  const lead = {
    id: db.counters.lead++,
    full_name: fullName,
    phone,
    email,
    interested_course: interestedCourse || 'General Inquiry',
    utm_source: utmSource,
    utm_campaign: utmCampaign,
    stage: 'NEW',
    assigned_to: 'Admissions Desk',
    notes,
    created_at: new Date().toISOString()
  };
  db.marketing_leads.unshift(lead);
  persistCmsState();
  return sendOk(res, 'Callback inquiry logged! Admissions Desk will contact you shortly.', lead, 201);
});

// ─── STUDENT ACADEMICS-PLUS, WEEKLY WALLET, GUARDIAN & GRIEVANCES ────────────

router.get('/student/academics-plus', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const stuId = req.user.id;
  const studentEnrs = db.enrollments.filter((e) => e.student_id === stuId);
  const enrolledCourseIds = new Set(studentEnrs.map((e) => e.course_id));

  const attendance = (db.attendance_records || [])
    .filter((a) => a.student_id === stuId)
    .map((a) => ({
      ...a,
      course_title: findCourseById(a.course_id)?.title || 'Course'
    }));

  const countedClasses = attendance.filter((a) => a.status !== 'EXCUSED_LEAVE');
  const attendedCount = countedClasses.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
  const attendancePct = countedClasses.length > 0 ? Math.round((attendedCount / countedClasses.length) * 100) : 100;

  const leaveRequests = (db.leave_requests || [])
    .filter((l) => l.student_id === stuId)
    .map((l) => ({
      ...l,
      course_title: findCourseById(l.course_id)?.title || 'Course'
    }));

  const myAttempts = (db.quiz_attempts || []).filter((qa) => qa.student_id === stuId);
  const quizzes = (db.quizzes || [])
    .filter((q) => q.is_active && (enrolledCourseIds.has(q.course_id) || req.user.role === 'ADMIN'))
    .map((q) => {
      const attempts = myAttempts.filter((qa) => qa.quiz_id === q.id);
      const bestScore = attempts.length ? Math.max(...attempts.map((a) => Number(a.score_pct || 0))) : null;
      return {
        id: q.id,
        course_id: q.course_id,
        course_title: findCourseById(q.course_id)?.title || 'Course',
        title: q.title,
        duration_mins: q.duration_mins,
        pass_pct: q.pass_pct,
        max_attempts: q.max_attempts,
        attempts_used: attempts.length,
        best_score: bestScore,
        passed: attempts.some((a) => Boolean(a.passed)),
        // Strip correct_idx before sending to student client!
        questions: (q.questions || []).map((item, idx) => ({
          idx,
          q: item.q,
          options: item.options
        }))
      };
    });

  // Ensure weekly fee schedule records exist for active/paused enrollments if not created yet
  for (const enr of studentEnrs) {
    if (enr.status === 'ACTIVE' || enr.status === 'PAUSED') {
      const exists = (db.weekly_fee_schedules || []).find((w) => w.enrollment_id === enr.id);
      if (!exists) {
        const pkg = findPackageById(enr.package_id);
        const totalFee = Number(pkg?.fee_pkr || 12000);
        const weeksTotal = 10;
        const schedule = {
          id: db.counters.weeklyFee++,
          enrollment_id: enr.id,
          student_id: stuId,
          course_id: enr.course_id,
          total_fee_pkr: totalFee,
          paid_pkr: 0,
          weekly_installment_pkr: Math.max(500, Math.round(totalFee / weeksTotal)),
          weeks_total: weeksTotal,
          weeks_paid: 0,
          next_due_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
          low_balance_alert: false,
          frozen_on_pause: enr.status === 'PAUSED',
          status: enr.status === 'PAUSED' ? 'FROZEN_ON_PAUSE' : 'ACTIVE',
          updated_at: new Date().toISOString()
        };
        recomputeWeeklyFeeSchedule(schedule, req.user);
        db.weekly_fee_schedules.push(schedule);
      } else {
        recomputeWeeklyFeeSchedule(exists, req.user);
      }
    }
  }

  const weeklySchedules = (db.weekly_fee_schedules || [])
    .filter((w) => w.student_id === stuId)
    .map((w) => ({
      ...w,
      course_title: findCourseById(w.course_id)?.title || 'Course'
    }));

  const grievances = (db.grievances_appeals || []).filter((g) => g.user_id === stuId);

  return sendOk(res, 'Student extended academics & wallet loaded.', {
    attendance,
    attendance_summary: {
      total_sessions: attendance.length,
      attendance_pct: attendancePct,
      target_pct: 75
    },
    leave_requests: leaveRequests,
    quizzes,
    quiz_attempts: myAttempts.map((qa) => ({
      ...qa,
      quiz_title: (db.quizzes || []).find((q) => q.id === qa.quiz_id)?.title || 'Quiz'
    })),
    wallet: {
      withdrawable_credits: Number(req.user.credit_balance || 0),
      service_credits: Number(req.user.service_credits || 0),
      prepaid_fee_pkr: Number(req.user.prepaid_fee_pkr || 0),
      credit_rate_pkr: getCreditRatePkr(),
      hold_status: req.user.hold_status || 'NONE',
      hold_reason: req.user.hold_reason || '',
      weekly_schedules: weeklySchedules
    },
    guardian: {
      guardian_name: req.user.guardian_name || '',
      guardian_phone: req.user.guardian_phone || '',
      is_minor: Boolean(req.user.is_minor)
    },
    grievances,
    enrolled_courses: studentEnrs.map((e) => ({
      enrollment_id: e.id,
      course_id: e.course_id,
      course_title: findCourseById(e.course_id)?.title || 'Course',
      status: e.status
    }))
  });
});

router.post('/student/leave-requests', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_leave' }), (req, res) => {
  const courseId = safePositiveInt(req.body?.course_id, 0, 999);
  const fromDate = sanitizeText(req.body?.from_date, 20);
  const toDate = sanitizeText(req.body?.to_date, 20) || fromDate;
  const reason = sanitizeText(req.body?.reason, 400);
  if (!findCourseById(courseId) || !fromDate || !reason) {
    return sendErr(res, 'Select a course, leave date, and valid reason.', 400);
  }
  const item = {
    id: db.counters.leaveRequest++,
    student_id: req.user.id,
    course_id: courseId,
    from_date: fromDate,
    to_date: toDate,
    reason,
    status: 'PENDING',
    reviewed_by: null,
    review_note: '',
    created_at: new Date().toISOString()
  };
  db.leave_requests.unshift(item);
  persistCmsState();
  return sendOk(res, 'Leave request submitted for Faculty/Admin review.', item, 201);
});

router.post('/student/quizzes/:id/attempt', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_quiz' }), (req, res) => {
  const quizId = safePositiveInt(req.params.id, 0);
  const quiz = (db.quizzes || []).find((q) => q.id === quizId && q.is_active);
  if (!quiz) return sendErr(res, 'Quiz not found or inactive.', 404);

  const prevAttempts = (db.quiz_attempts || []).filter((qa) => qa.quiz_id === quiz.id && qa.student_id === req.user.id);
  if (prevAttempts.length >= Number(quiz.max_attempts || 3)) {
    return sendErr(res, `Maximum quiz attempts (${quiz.max_attempts}) reached for this module.`, 400);
  }

  const answers = Array.isArray(req.body?.answers) ? req.body.answers.map((x) => Number.parseInt(String(x), 10)) : [];
  const totalQ = (quiz.questions || []).length;
  if (!totalQ || answers.length !== totalQ) {
    return sendErr(res, 'Please answer all quiz questions before submitting.', 400);
  }

  let correctCount = 0;
  quiz.questions.forEach((q, idx) => {
    if (answers[idx] === Number(q.correct_idx)) correctCount += 1;
  });
  const scorePct = Math.round((correctCount / totalQ) * 100);
  const passed = scorePct >= Number(quiz.pass_pct || 60);

  const attempt = {
    id: db.counters.quizAttempt++,
    quiz_id: quiz.id,
    student_id: req.user.id,
    answers,
    correct_count: correctCount,
    total_questions: totalQ,
    score_pct: scorePct,
    passed,
    submitted_at: new Date().toISOString()
  };
  db.quiz_attempts.unshift(attempt);
  pushNotif({
    userId: req.user.id,
    notifType: 'PERFORMANCE',
    title: `Quiz Result: ${quiz.title} (${scorePct}%)`,
    message: passed
      ? `Passed with ${correctCount}/${totalQ} correct (${scorePct}%). Result recorded on your academic profile.`
      : `Scored ${scorePct}% (${correctCount}/${totalQ}). Review module notes before your next attempt.`,
    createdBy: 1
  });
  persistCmsState();
  return sendOk(res, `Quiz submitted: ${scorePct}% (${passed ? 'PASSED' : 'NEEDS IMPROVEMENT'}).`, attempt, 201);
});

router.post('/student/wallet/prepay', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_prepay' }), (req, res) => {
  const amountPkr = safePositiveInt(req.body?.amount_pkr, 0, 500000);
  const txReference = sanitizeText(req.body?.tx_reference, 140);
  const paymentMethodId = req.body?.payment_method_id ? safePositiveInt(req.body.payment_method_id, 1, 999) : null;
  if (amountPkr < 500 || !txReference) {
    return sendErr(res, 'Minimum prepaid tuition deposit is Rs. 500 with a valid payment reference/TID.', 400);
  }
  const dupRef = db.transactions.some(
    (t) =>
      ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type) &&
      t.status !== 'REJECTED' &&
      String(t.tx_reference || '').trim().toLowerCase() === txReference.toLowerCase()
  );
  if (dupRef) {
    return sendErr(res, `Duplicate transaction reference "${txReference}" already exists.`, 409, ['DUPLICATE_TX_REFERENCE']);
  }
  const { tx } = atomicAdjustUserCredits({
    userId: req.user.id,
    delta: 0,
    txType: 'PREPAID_TUITION_DEPOSIT',
    amountPkr,
    paymentMethodId,
    txReference,
    status: 'PENDING'
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'PREPAID_DEPOSIT_SUBMITTED',
    summary: `${req.user.full_name} submitted prepaid course deposit ${tx.tx_code} (Rs. ${amountPkr.toLocaleString()}).`,
    metadata: { tx_id: tx.id }
  });
  persistCmsState();
  broadcastToUser(req.user.id, 'tx:updated', { transaction: tx });
  broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
  return sendOk(res, `Prepaid tuition deposit receipt (Rs. ${amountPkr.toLocaleString()}) submitted for Admin verification.`, { tx }, 201);
});

router.post('/student/wallet/pay-week', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'stu_week' }), (req, res) => {
  const schedId = safePositiveInt(req.body?.schedule_id, 0);
  const sched = (db.weekly_fee_schedules || []).find((w) => w.id === schedId && (w.student_id === req.user.id || req.user.role === 'ADMIN'));
  if (!sched) return sendErr(res, 'Weekly tuition schedule not found.', 404);
  const student = findUserById(sched.student_id);
  recomputeWeeklyFeeSchedule(sched, student);
  if (sched.frozen_on_pause) {
    return sendErr(res, 'Weekly billing is frozen while this enrollment is Paused. Resume the course first.', 400);
  }
  const remaining = Math.max(0, Number(sched.total_fee_pkr || 0) - Number(sched.paid_pkr || 0));
  if (remaining <= 0) {
    return sendOk(res, 'This course tuition schedule is already paid in full.', { schedule: sched, prepaid_fee_pkr: student.prepaid_fee_pkr });
  }
  const due = Math.min(remaining, Number(sched.weekly_installment_pkr || 1000));
  if (Number(student.prepaid_fee_pkr || 0) < due) {
    return sendErr(res, `Insufficient prepaid tuition wallet (Rs. ${student.prepaid_fee_pkr || 0}). Weekly installment requires Rs. ${due}.`, 400);
  }

  student.prepaid_fee_pkr -= due;
  sched.paid_pkr += due;
  sched.weeks_paid = Math.min(sched.weeks_total, Number(sched.weeks_paid || 0) + 1);
  sched.next_due_date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  recomputeWeeklyFeeSchedule(sched, student);

  atomicAdjustUserCredits({
    userId: student.id,
    delta: 0,
    txType: 'WEEKLY_TUITION_DEDUCTION',
    amountPkr: due,
    courseId: sched.course_id,
    enrollmentId: sched.enrollment_id,
    txReference: `WEEK-${sched.weeks_paid}-ENR-${sched.enrollment_id}`,
    status: 'VERIFIED'
  });
  appendAuditLog({
    actorId: req.user.id,
    action: 'WEEKLY_TUITION_PAID',
    targetTable: 'weekly_fee_schedules',
    targetId: sched.id,
    details: { amount_pkr: due, remaining_prepaid_pkr: student.prepaid_fee_pkr },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Weekly tuition installment (Rs. ${due.toLocaleString()}) settled from Prepaid Wallet.`, {
    schedule: sched,
    prepaid_fee_pkr: student.prepaid_fee_pkr
  });
});

router.post('/student/service-credits/use', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'stu_srvcr' }), (req, res) => {
  const credits = safePositiveInt(req.body?.credits, 0, 10000);
  const purpose = sanitizeText(req.body?.purpose, 120) || 'LAB_OR_SERVICE_CHARGE';
  if (credits <= 0 || Number(req.user.service_credits || 0) < credits) {
    return sendErr(res, `Insufficient non-cash Service Credits (available: ${req.user.service_credits || 0} SCr).`, 400);
  }
  req.user.service_credits -= credits;
  atomicAdjustUserCredits({
    userId: req.user.id,
    delta: 0,
    txType: 'SERVICE_CREDIT_REDEMPTION',
    amountPkr: credits * getCreditRatePkr(),
    txReference: `${purpose} (${credits} SCr non-cash)`.slice(0, 120),
    status: 'VERIFIED'
  });
  appendAuditLog({
    actorId: req.user.id,
    action: 'SERVICE_CREDITS_USED',
    targetTable: 'users',
    targetId: req.user.id,
    details: { service_credits_used: credits, purpose },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Redeemed ${credits} non-cash Service Credits for ${purpose}.`, {
    service_credits: req.user.service_credits
  });
});

router.patch('/student/guardian', requireAuth, requireRole('STUDENT', 'ADMIN'), (req, res) => {
  const guardianName = sanitizeText(req.body?.guardian_name, 120);
  const guardianPhone = sanitizeText(req.body?.guardian_phone, 32);
  const isMinor = Boolean(req.body?.is_minor);
  if (!guardianName || !isValidPhone(guardianPhone)) {
    return sendErr(res, 'Enter valid Parent/Guardian name and phone number.', 400);
  }
  req.user.guardian_name = guardianName;
  req.user.guardian_phone = guardianPhone;
  req.user.is_minor = isMinor;
  req.user.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Parent / Guardian safeguarding record updated.', {
    guardian_name: req.user.guardian_name,
    guardian_phone: req.user.guardian_phone,
    is_minor: req.user.is_minor
  });
});

router.post('/student/grievances', requireAuth, requireRole('STUDENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'stu_grv' }), (req, res) => {
  const category = ['CONDUCT', 'FEE_DISPUTE', 'ATTENDANCE', 'COMMISSION', 'TECHNICAL', 'SAFEGUARDING'].includes(req.body?.category)
    ? req.body.category
    : 'CONDUCT';
  const subject = sanitizeText(req.body?.subject, 180);
  const description = sanitizeText(req.body?.description, 1500);
  const isAnonymous = Boolean(req.body?.is_anonymous);
  if (!subject || !description) {
    return sendErr(res, 'Please enter grievance subject and description.', 400);
  }
  const item = {
    id: db.counters.grievance++,
    user_id: req.user.id,
    category,
    subject,
    description,
    is_anonymous: isAnonymous,
    status: 'OPEN',
    goodwill_service_credits: 0,
    admin_resolution: '',
    created_at: new Date().toISOString()
  };
  db.grievances_appeals.unshift(item);
  persistCmsState();
  return sendOk(res, 'Confidential grievance/appeal logged for Principal review.', item, 201);
});

// ─── AGENT FINANCE-PLUS (VESTING LEDGER, RISK HOLD & GRIEVANCES) ─────────────

router.get('/agent/finance-plus', requireAuth, requireRole('AGENT', 'ADMIN'), (req, res) => {
  const vesting = getAgentVestingBreakdown(req.user.id);
  const enrichedEntries = vesting.entries.map((e) => {
    const stu = findUserById(e.student_id);
    return {
      ...e,
      student_name: stu?.full_name || 'Student',
      student_static_id: stu?.static_id || 'PENDING'
    };
  });
  return sendOk(res, 'Agent vesting breakdown loaded.', {
    ...vesting,
    entries: enrichedEntries,
    hold_status: req.user.hold_status || 'NONE',
    hold_reason: req.user.hold_reason || '',
    grievances: (db.grievances_appeals || []).filter((g) => g.user_id === req.user.id)
  });
});

router.post('/agent/grievances', requireAuth, requireRole('AGENT', 'ADMIN'), rateLimit({ windowMs: 60_000, max: 10, keyPrefix: 'agt_grv' }), (req, res) => {
  const category = ['CONDUCT', 'FEE_DISPUTE', 'ATTENDANCE', 'COMMISSION', 'TECHNICAL', 'SAFEGUARDING'].includes(req.body?.category)
    ? req.body.category
    : 'COMMISSION';
  const subject = sanitizeText(req.body?.subject, 180);
  const description = sanitizeText(req.body?.description, 1500);
  if (!subject || !description) return sendErr(res, 'Subject and description are required.', 400);
  const item = {
    id: db.counters.grievance++,
    user_id: req.user.id,
    category,
    subject,
    description,
    is_anonymous: false,
    status: 'OPEN',
    goodwill_service_credits: 0,
    admin_resolution: '',
    created_at: new Date().toISOString()
  };
  db.grievances_appeals.unshift(item);
  persistCmsState();
  return sendOk(res, 'Agent appeal/grievance submitted for Admin review.', item, 201);
});

// ─── FACULTY ACADEMICS-PLUS (ATTENDANCE, LEAVES, QUIZZES, PARTNER PROMO) ────

router.get('/faculty/academics-plus', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  const students = db.users
    .filter((u) => u.role === 'STUDENT' && u.status === 'ACTIVE')
    .map((u) => {
      const enr = db.enrollments.find((e) => e.student_id === u.id && e.status === 'ACTIVE') || db.enrollments.find((e) => e.student_id === u.id);
      return {
        id: u.id,
        full_name: u.full_name,
        static_id: u.static_id || 'PENDING',
        course_id: enr?.course_id || null,
        course_title: enr ? (findCourseById(enr.course_id)?.title || '') : ''
      };
    });

  const attendance = (db.attendance_records || []).map((a) => ({
    ...a,
    student_name: findUserById(a.student_id)?.full_name || 'Student',
    student_static_id: findUserById(a.student_id)?.static_id || 'PENDING',
    course_title: findCourseById(a.course_id)?.title || 'Course'
  }));

  const leaveRequests = (db.leave_requests || []).map((l) => ({
    ...l,
    student_name: findUserById(l.student_id)?.full_name || 'Student',
    student_static_id: findUserById(l.student_id)?.static_id || 'PENDING',
    course_title: findCourseById(l.course_id)?.title || 'Course'
  }));

  const quizzes = (db.quizzes || []).map((q) => ({
    ...q,
    course_title: findCourseById(q.course_id)?.title || 'Course',
    attempts_count: (db.quiz_attempts || []).filter((qa) => qa.quiz_id === q.id).length
  }));

  const quizAttempts = (db.quiz_attempts || []).map((qa) => ({
    ...qa,
    student_name: findUserById(qa.student_id)?.full_name || 'Student',
    quiz_title: (db.quizzes || []).find((q) => q.id === qa.quiz_id)?.title || 'Quiz'
  }));

  return sendOk(res, 'Faculty extended academics loaded.', {
    students,
    attendance,
    leave_requests: leaveRequests,
    quizzes,
    quiz_attempts: quizAttempts,
    courses: db.courses.filter((c) => c.is_active).map((c) => ({ id: c.id, title: c.title }))
  });
});

router.post('/faculty/attendance', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Marking attendance is restricted until reinstated.', 403, ['TEACHER_SUSPENDED']);
  }
  const studentId = safePositiveInt(req.body?.student_id, 0);
  const courseId = safePositiveInt(req.body?.course_id, 0);
  const sessionDate = sanitizeText(req.body?.session_date, 20) || new Date().toISOString().slice(0, 10);
  const status = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED_LEAVE'].includes(req.body?.status) ? req.body.status : 'PRESENT';
  const batchLabel = sanitizeText(req.body?.batch_label, 120) || 'Class Session';
  const note = sanitizeText(req.body?.note, 255);

  if (!findUserById(studentId) || !findCourseById(courseId)) {
    return sendErr(res, 'Valid student and course are required to mark attendance.', 400);
  }
  const existing = (db.attendance_records || []).find(
    (a) => a.student_id === studentId && a.course_id === courseId && a.session_date === sessionDate
  );
  if (existing) {
    existing.status = status;
    existing.batch_label = batchLabel;
    existing.note = note;
    existing.marked_by = req.user.id;
    persistCmsState();
    return sendOk(res, `Updated attendance (${status}) for ${sessionDate}.`, existing);
  }
  const record = {
    id: db.counters.attendance++,
    course_id: courseId,
    student_id: studentId,
    batch_label: batchLabel,
    session_date: sessionDate,
    status,
    marked_by: req.user.id,
    note,
    created_at: new Date().toISOString()
  };
  db.attendance_records.unshift(record);
  persistCmsState();
  return sendOk(res, `Attendance marked (${status}).`, record, 201);
});

router.patch('/faculty/leave-requests/:id', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Reviewing leave requests is restricted until reinstated.', 403, ['TEACHER_SUSPENDED']);
  }
  const lr = (db.leave_requests || []).find((l) => l.id === Number(req.params.id));
  if (!lr) return sendErr(res, 'Leave request not found.', 404);
  const nextStatus = ['APPROVED', 'REJECTED'].includes(req.body?.status) ? req.body.status : '';
  if (!nextStatus) return sendErr(res, 'Status must be APPROVED or REJECTED.', 400);
  lr.status = nextStatus;
  lr.reviewed_by = req.user.id;
  lr.review_note = sanitizeText(req.body?.review_note, 255);

  if (nextStatus === 'APPROVED') {
    const existsAtt = (db.attendance_records || []).some(
      (a) => a.student_id === lr.student_id && a.course_id === lr.course_id && a.session_date === lr.from_date
    );
    if (!existsAtt) {
      db.attendance_records.unshift({
        id: db.counters.attendance++,
        course_id: lr.course_id,
        student_id: lr.student_id,
        batch_label: 'Approved Leave',
        session_date: lr.from_date,
        status: 'EXCUSED_LEAVE',
        marked_by: req.user.id,
        note: lr.reason,
        created_at: new Date().toISOString()
      });
    }
  }
  pushNotif({
    userId: lr.student_id,
    notifType: 'ANNOUNCEMENT',
    title: `Leave Request ${nextStatus}`,
    message: `Your leave request for ${lr.from_date} was ${nextStatus}${lr.review_note ? `: ${lr.review_note}` : '.'}`,
    createdBy: req.user.id
  });
  persistCmsState();
  return sendOk(res, `Leave request marked ${nextStatus}.`, lr);
});

router.post('/faculty/quizzes', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Publishing quizzes is restricted until reinstated.', 403, ['TEACHER_SUSPENDED']);
  }
  const courseId = safePositiveInt(req.body?.course_id, 0);
  const title = sanitizeText(req.body?.title, 180);
  const durationMins = Math.max(5, safePositiveInt(req.body?.duration_mins, 15, 180));
  const passPct = Math.min(100, Math.max(40, safePositiveInt(req.body?.pass_pct, 60, 100)));
  const maxAttempts = Math.min(10, Math.max(1, safePositiveInt(req.body?.max_attempts, 3, 10)));
  const rawQuestions = Array.isArray(req.body?.questions) ? req.body.questions : [];
  if (!findCourseById(courseId) || !title || !rawQuestions.length) {
    return sendErr(res, 'Course, quiz title, and at least 1 MCQ question are required.', 400);
  }
  const questions = rawQuestions
    .slice(0, 25)
    .map((q) => {
      const opts = Array.isArray(q?.options) ? q.options.map((o) => sanitizeText(o, 200)).filter(Boolean).slice(0, 5) : [];
      const correctIdx = Math.min(Math.max(0, safePositiveInt(q?.correct_idx, 0, 4)), Math.max(0, opts.length - 1));
      return {
        q: sanitizeText(q?.q, 320),
        options: opts,
        correct_idx: correctIdx
      };
    })
    .filter((q) => q.q && q.options.length >= 2);
  if (!questions.length) {
    return sendErr(res, 'Each MCQ question requires question text and at least 2 options.', 400);
  }
  const quiz = {
    id: db.counters.quiz++,
    course_id: courseId,
    title,
    duration_mins: durationMins,
    pass_pct: passPct,
    max_attempts: maxAttempts,
    questions,
    created_by: req.user.id,
    is_active: 1,
    created_at: new Date().toISOString()
  };
  db.quizzes.unshift(quiz);
  persistCmsState();
  return sendOk(res, `Quiz "${quiz.title}" published (${questions.length} MCQs).`, quiz, 201);
});

router.delete('/faculty/quizzes/:id', requireAuth, requireRole('FACULTY', 'ADMIN'), (req, res) => {
  if (req.user.role === 'FACULTY' && isTeacherSuspended(req.user)) {
    return sendErr(res, 'Your teacher account is currently suspended. Deleting quizzes is restricted until reinstated.', 403, ['TEACHER_SUSPENDED']);
  }
  const id = safePositiveInt(req.params.id, 0);
  const idx = (db.quizzes || []).findIndex((q) => q.id === id);
  if (idx === -1) return sendErr(res, 'Quiz not found.', 404);
  db.quizzes.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Quiz removed.', { id });
});

// ─── ADMIN PACK MANAGEMENT (FINANCE, SEMINARS, PARTNERS, GRIEVANCES, POLICIES) ─

router.get('/admin/pack-overview', requireAdminPermission('dashboard', 'view'), (_req, res) => {
  const attendance = (db.attendance_records || []).slice(0, 80).map((a) => ({
    ...a,
    student_name: findUserById(a.student_id)?.full_name || 'Student',
    course_title: findCourseById(a.course_id)?.title || 'Course'
  }));
  const leaveRequests = (db.leave_requests || []).map((l) => ({
    ...l,
    student_name: findUserById(l.student_id)?.full_name || 'Student',
    course_title: findCourseById(l.course_id)?.title || 'Course'
  }));
  const quizzes = (db.quizzes || []).map((q) => ({
    ...q,
    course_title: findCourseById(q.course_id)?.title || 'Course',
    attempts_count: (db.quiz_attempts || []).filter((qa) => qa.quiz_id === q.id).length
  }));
  const pendingPrepayTx = (db.transactions || [])
    .filter((t) => t.tx_type === 'PREPAID_TUITION_DEPOSIT' && t.status === 'PENDING')
    .map((t) => ({
      ...t,
      user_name: findUserById(t.user_id)?.full_name || 'Student',
      static_id: findUserById(t.user_id)?.static_id || 'PENDING'
    }));
  const vesting = (db.commission_vesting_entries || []).map((e) => ({
    ...e,
    agent_name: findUserById(e.agent_id)?.full_name || 'Agent',
    agent_static_id: findUserById(e.agent_id)?.static_id || 'AGENT',
    student_name: findUserById(e.student_id)?.full_name || 'Student'
  }));
  const seminars = (db.seminars_events || []).map((s) => ({
    ...s,
    registrations: (db.seminar_registrations || []).filter((r) => r.seminar_id === s.id)
  }));
  const grievances = (db.grievances_appeals || []).map((g) => ({
    ...g,
    user_name: g.is_anonymous ? 'Anonymous Reporter' : (findUserById(g.user_id)?.full_name || 'Member'),
    user_role: findUserById(g.user_id)?.role || 'USER'
  }));
  const riskFlags = (db.risk_flags || []).map((rf) => ({
    ...rf,
    user_name: findUserById(rf.user_id)?.full_name || 'Member',
    hold_status: findUserById(rf.user_id)?.hold_status || 'NONE'
  }));

  return sendOk(res, 'Admin Master Prompt Pack overview loaded.', {
    attendance,
    leave_requests: leaveRequests,
    quizzes,
    pending_prepay_tx: pendingPrepayTx,
    weekly_schedules: (db.weekly_fee_schedules || []).map((w) => ({
      ...w,
      student_name: findUserById(w.student_id)?.full_name || 'Student',
      prepaid_fee_pkr: findUserById(w.student_id)?.prepaid_fee_pkr || 0,
      course_title: findCourseById(w.course_id)?.title || 'Course'
    })),
    vesting_entries: vesting,
    seminars,
    scholarships: (db.scholarship_applications || []).map((sa) => ({
      ...sa,
      course_title: sa.course_id ? (findCourseById(sa.course_id)?.title || '') : 'Any Course'
    })),
    marketing_leads: db.marketing_leads || [],
    institutional_partners: db.institutional_partners || [],
    grievances,
    risk_flags: riskFlags,
    policies: db.policy_registry || []
  });
});

router.post('/admin/wallet/verify-prepay/:txId', requireAdminPermission('finance', 'approve'), (req, res) => {
  const tx = db.transactions.find((t) => t.id === Number(req.params.txId) && t.tx_type === 'PREPAID_TUITION_DEPOSIT');
  if (!tx) return sendErr(res, 'Prepaid tuition deposit transaction not found.', 404);
  if (tx.status !== 'PENDING') return sendErr(res, `Deposit already marked ${tx.status}.`, 409);
  const approve = req.body?.action !== 'REJECT';
  const student = findUserById(tx.user_id);
  if (!student) return sendErr(res, 'Student not found.', 404);

  tx.reviewed_by = req.user.id;
  let settledObligations = [];
  if (approve) {
    tx.status = 'VERIFIED';
    student.prepaid_fee_pkr = Number(student.prepaid_fee_pkr || 0) + Number(tx.amount_pkr || 0);
    for (const wf of db.weekly_fee_schedules || []) {
      if (wf.student_id === student.id) recomputeWeeklyFeeSchedule(wf, student);
    }
    recordWalletLedger({
      userId: student.id,
      accountBucket: 'COURSE_PREPAID',
      direction: 'CREDIT',
      amountPkr: tx.amount_pkr,
      creditsDelta: 0,
      category: 'PREPAID_TUITION_APPROVED',
      referenceKey: tx.tx_code,
      note: `Verified prepaid tuition deposit ${tx.tx_reference} (+Rs. ${Number(tx.amount_pkr).toLocaleString()}).`
    });
    pushNotif({
      userId: student.id,
      notifType: 'ANNOUNCEMENT',
      title: `Prepaid Tuition Wallet Credited (Rs. ${Number(tx.amount_pkr).toLocaleString()})`,
      message: `Your deposit ${tx.tx_code} was verified. Available Prepaid Tuition Wallet: Rs. ${student.prepaid_fee_pkr.toLocaleString()}.`,
      createdBy: req.user.id
    });
    settledObligations = settleOutstandingObligationsForUser(student.id, req.user.id).settled || [];
  } else {
    tx.status = 'REJECTED';
  }
  appendAuditLog({
    actorId: req.user.id,
    action: approve ? 'PREPAID_TUITION_VERIFIED' : 'PREPAID_TUITION_REJECTED',
    targetTable: 'transactions',
    targetId: tx.id,
    details: { amount_pkr: tx.amount_pkr, student_id: student.id, settled: settledObligations.length },
    ipAddress: req.ip
  });
  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: approve ? 'PREPAID_DEPOSIT_APPROVED' : 'PREPAID_DEPOSIT_REJECTED',
    summary: `Prepaid deposit ${tx.tx_code} (Rs. ${Number(tx.amount_pkr).toLocaleString()}) ${tx.status} for ${student.full_name}.`,
    metadata: { tx_id: tx.id, student_id: student.id }
  });
  persistCmsState();
  emitWalletRefresh(student.id, { tx_code: tx.tx_code, settled_count: settledObligations.length });
  broadcastToUser(student.id, 'tx:updated', { transaction: tx });
  broadcastToRole('ADMIN', 'tx:updated', { transaction: tx });
  return sendOk(res, `Prepaid deposit ${tx.tx_code} ${tx.status}.`, {
    tx,
    prepaid_fee_pkr: student.prepaid_fee_pkr,
    settled_obligations: settledObligations
  });
});

router.post('/admin/commissions/:id/action', requireAdminPermission('finance', 'approve'), (req, res) => {
  const entry = (db.commission_vesting_entries || []).find((e) => e.id === Number(req.params.id));
  if (!entry) return sendErr(res, 'Commission vesting entry not found.', 404);
  const action = sanitizeText(req.body?.action, 20).toUpperCase();
  if (!['RELEASE', 'HOLD', 'REVERSE', 'MARK_PAID'].includes(action)) {
    return sendErr(res, 'Action must be RELEASE, HOLD, REVERSE, or MARK_PAID.', 400);
  }
  const agent = findUserById(entry.agent_id);
  if (action === 'RELEASE') {
    if (entry.status === 'PENDING_UNVESTED' || entry.status === 'ON_HOLD') {
      entry.status = 'WITHDRAWABLE';
      if (agent) {
        atomicAdjustUserCredits({
          userId: agent.id,
          delta: Number(entry.amount_credits || 0),
          txType: 'REFERRAL_COMMISSION',
          amountPkr: Number(entry.amount_pkr || 0),
          txReference: `VEST-RELEASE-${entry.id}`,
          status: 'VERIFIED',
          reviewedBy: req.user.id
        });
      }
    }
  } else if (action === 'HOLD') {
    entry.status = 'ON_HOLD';
  } else if (action === 'REVERSE') {
    if (entry.status === 'WITHDRAWABLE' && agent && agent.credit_balance >= entry.amount_credits) {
      atomicAdjustUserCredits({
        userId: agent.id,
        delta: -Number(entry.amount_credits || 0),
        txType: 'ADMIN_ADJUSTMENT',
        amountPkr: Number(entry.amount_pkr || 0),
        txReference: `VEST-REVERSE-${entry.id}`,
        status: 'VERIFIED',
        reviewedBy: req.user.id
      });
    }
    entry.status = 'REVERSED';
  } else if (action === 'MARK_PAID') {
    entry.status = 'PAID';
  }
  if (req.body?.reason) entry.reason = sanitizeText(req.body.reason, 255);
  appendAuditLog({
    actorId: req.user.id,
    action: `COMMISSION_VEST_${action}`,
    targetTable: 'commission_vesting_entries',
    targetId: entry.id,
    details: { agent_id: entry.agent_id, amount_credits: entry.amount_credits, status: entry.status },
    ipAddress: req.ip
  });
  persistCmsState();
  if (agent) {
    emitWalletRefresh(agent.id, { commission_entry_id: entry.id, commission_status: entry.status });
    broadcastToUser(agent.id, 'agent:commission', { entry });
  }
  return sendOk(res, `Commission entry #${entry.id} updated to ${entry.status}.`, entry);
});

router.patch('/admin/users/:id/hold', requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User not found.', 404);
  const holdStatus = req.body?.hold_status === 'RISK_HOLD' ? 'RISK_HOLD' : 'NONE';
  user.hold_status = holdStatus;
  user.hold_reason = holdStatus === 'RISK_HOLD' ? (sanitizeText(req.body?.hold_reason, 255) || 'Under Financial Audit Review') : '';
  user.updated_at = new Date().toISOString();
  if (holdStatus === 'NONE') {
    for (const rf of db.risk_flags || []) {
      if (rf.user_id === user.id && rf.status === 'OPEN') rf.status = 'CLEARED';
    }
  }
  appendAuditLog({
    actorId: req.user.id,
    action: holdStatus === 'RISK_HOLD' ? 'USER_RISK_HOLD_SET' : 'USER_RISK_HOLD_CLEARED',
    targetTable: 'users',
    targetId: user.id,
    details: { hold_reason: user.hold_reason },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Account hold status set to ${holdStatus}.`, { id: user.id, hold_status: user.hold_status, hold_reason: user.hold_reason });
});

router.post('/admin/seminars', requireAdminPermission('seminars', 'create'), (req, res) => {
  const title = sanitizeText(req.body?.title, 180);
  const titleUr = sanitizeText(req.body?.title_ur, 220);
  const dateTime = sanitizeText(req.body?.date_time, 100);
  const venue = sanitizeText(req.body?.venue, 220);
  const mode = ['PHYSICAL', 'ONLINE', 'HYBRID'].includes(req.body?.mode) ? req.body.mode : 'HYBRID';
  const seatLimit = Math.max(10, safePositiveInt(req.body?.seat_limit, 100, 5000));
  const maleFemaleNote = sanitizeText(req.body?.male_female_note, 300);
  const speaker = sanitizeText(req.body?.speaker, 160);
  if (!title || !dateTime || !venue) {
    return sendErr(res, 'Seminar title, date/time, and venue are required.', 400);
  }
  const sem = {
    id: db.counters.seminar++,
    title,
    title_ur: titleUr,
    date_time: dateTime,
    venue,
    mode,
    seat_limit: seatLimit,
    male_female_note: maleFemaleNote || 'Separate arrangements & Q&A sections for male and female attendees.',
    speaker: speaker || 'M Awais & Faculty',
    is_active: 1,
    is_archived: 0,
    created_at: new Date().toISOString()
  };
  db.seminars_events.unshift(sem);
  persistCmsState();
  return sendOk(res, 'Seminar event created.', sem, 201);
});

router.patch('/admin/seminars/:id', requireAdminPermission('seminars', 'edit'), (req, res) => {
  const sem = (db.seminars_events || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!sem) return sendErr(res, 'Seminar not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) sem.title = sanitizeText(b.title, 180);
  if (typeof b.title_ur === 'string') sem.title_ur = sanitizeText(b.title_ur, 220);
  if (typeof b.date_time === 'string' && b.date_time.trim()) sem.date_time = sanitizeText(b.date_time, 100);
  if (typeof b.venue === 'string' && b.venue.trim()) sem.venue = sanitizeText(b.venue, 220);
  if (['PHYSICAL', 'ONLINE', 'HYBRID'].includes(b.mode)) sem.mode = b.mode;
  if (b.seat_limit !== undefined) sem.seat_limit = Math.max(10, safePositiveInt(b.seat_limit, sem.seat_limit || 100, 5000));
  if (typeof b.male_female_note === 'string') sem.male_female_note = sanitizeText(b.male_female_note, 300);
  if (typeof b.speaker === 'string') sem.speaker = sanitizeText(b.speaker, 160);
  if (b.is_active !== undefined) sem.is_active = b.is_active ? 1 : 0;
  sem.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `Seminar "${sem.title}" updated.`, sem);
});

router.post('/admin/seminars/:id/archive', requireAdminPermission('seminars', 'edit'), (req, res) => {
  const sem = (db.seminars_events || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!sem) return sendErr(res, 'Seminar not found.', 404);
  sem.is_archived = 1;
  sem.is_active = 0;
  persistCmsState();
  return sendOk(res, `Seminar "${sem.title}" archived.`, sem);
});

router.post('/admin/seminars/:id/restore', requireAdminPermission('seminars', 'restore'), (req, res) => {
  const sem = (db.seminars_events || []).find((s) => s.id === safePositiveInt(req.params.id, 0));
  if (!sem) return sendErr(res, 'Seminar not found.', 404);
  sem.is_archived = 0;
  sem.is_active = 1;
  persistCmsState();
  return sendOk(res, `Seminar "${sem.title}" restored.`, sem);
});

router.delete('/admin/seminars/:id', requireAdminPermission('seminars', 'delete'), (req, res) => {
  const id = safePositiveInt(req.params.id, 0);
  const idx = (db.seminars_events || []).findIndex((s) => s.id === id);
  if (idx === -1) return sendErr(res, 'Seminar not found.', 404);
  db.seminars_events.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Seminar removed.', { id });
});

router.post('/admin/seminars/checkin', requireAuth, requireRole('ADMIN', 'FACULTY'), (req, res) => {
  const passCode = sanitizeText(req.body?.pass_code, 32).toUpperCase();
  const reg = (db.seminar_registrations || []).find((r) => r.pass_code.toUpperCase() === passCode);
  if (!reg) return sendErr(res, `Pass code "${passCode}" not found.`, 404);
  reg.checked_in = true;
  reg.checked_in_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `${reg.full_name} (${reg.pass_code}) checked in!`, reg);
});

router.patch('/admin/scholarships/:id', requireAdminPermission('scholarships', 'approve'), (req, res) => {
  const sa = (db.scholarship_applications || []).find((s) => s.id === Number(req.params.id));
  if (!sa) return sendErr(res, 'Scholarship application not found.', 404);
  const status = ['PENDING', 'APPROVED', 'REJECTED'].includes(req.body?.status) ? req.body.status : sa.status;
  sa.status = status;
  if (status === 'APPROVED') {
    sa.approved_pct = Math.min(100, Math.max(5, safePositiveInt(req.body?.approved_pct, sa.discount_requested_pct, 100)));
  } else if (status === 'REJECTED') {
    sa.approved_pct = 0;
  }
  if (typeof req.body?.admin_notes === 'string') sa.admin_notes = sanitizeText(req.body.admin_notes, 400);
  sa.reviewed_by = req.user.id;
  sa.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `Scholarship #${sa.id} marked ${status} (${sa.approved_pct}%).`, sa);
});

router.post('/admin/scholarships/:id/archive', requireAdminPermission('scholarships', 'edit'), (req, res) => {
  const sa = (db.scholarship_applications || []).find((s) => s.id === Number(req.params.id));
  if (!sa) return sendErr(res, 'Scholarship application not found.', 404);
  sa.is_archived = 1;
  persistCmsState();
  return sendOk(res, `Scholarship #${sa.id} archived.`, sa);
});

router.post('/admin/scholarships/:id/restore', requireAdminPermission('scholarships', 'restore'), (req, res) => {
  const sa = (db.scholarship_applications || []).find((s) => s.id === Number(req.params.id));
  if (!sa) return sendErr(res, 'Scholarship application not found.', 404);
  sa.is_archived = 0;
  persistCmsState();
  return sendOk(res, `Scholarship #${sa.id} restored.`, sa);
});

router.patch('/admin/leads/:id', requireAdminPermission('crm', 'edit'), (req, res) => {
  const lead = (db.marketing_leads || []).find((l) => l.id === Number(req.params.id));
  if (!lead) return sendErr(res, 'Marketing lead not found.', 404);
  if (['NEW', 'CONTACTED', 'COUNSELLED', 'ENROLLED', 'LOST'].includes(req.body?.stage)) {
    lead.stage = req.body.stage;
  }
  if (req.body?.assigned_to !== undefined) lead.assigned_to = sanitizeText(req.body.assigned_to, 100);
  if (req.body?.notes !== undefined) lead.notes = sanitizeText(req.body.notes, 400);
  if (req.body?.followup_at !== undefined) lead.followup_at = sanitizeText(req.body.followup_at, 40) || null;
  lead.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, `Lead #${lead.id} updated (${lead.stage}).`, lead);
});

router.post('/admin/leads/:id/archive', requireAdminPermission('crm', 'edit'), (req, res) => {
  const lead = (db.marketing_leads || []).find((l) => l.id === Number(req.params.id));
  if (!lead) return sendErr(res, 'Marketing lead not found.', 404);
  lead.is_archived = 1;
  persistCmsState();
  return sendOk(res, `Lead #${lead.id} archived.`, lead);
});

router.post('/admin/leads/:id/restore', requireAdminPermission('crm', 'restore'), (req, res) => {
  const lead = (db.marketing_leads || []).find((l) => l.id === Number(req.params.id));
  if (!lead) return sendErr(res, 'Marketing lead not found.', 404);
  lead.is_archived = 0;
  persistCmsState();
  return sendOk(res, `Lead #${lead.id} restored.`, lead);
});

router.post('/admin/partners', requireAdminPermission('agents', 'create'), (req, res) => {
  const name = sanitizeText(req.body?.name, 160);
  const city = sanitizeText(req.body?.city, 80) || 'Mian Channu';
  const contactName = sanitizeText(req.body?.contact_name, 120);
  const phone = sanitizeText(req.body?.phone, 32);
  const promoCode = sanitizeText(req.body?.promo_code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const discountPct = Math.min(50, Math.max(0, safePositiveInt(req.body?.discount_pct, 10, 50)));
  let commissionPct = Math.min(30, Math.max(0, safePositiveInt(req.body?.commission_pct, 0, 30)));
  const isGovTeacher = Boolean(req.body?.is_gov_teacher);
  const govPermissionConfirmed = Boolean(req.body?.gov_permission_confirmed);

  if (!name || !contactName || !isValidPhone(phone) || !promoCode) {
    return sendErr(res, 'Partner name, contact person, phone, and promo code are required.', 400);
  }
  if ((db.institutional_partners || []).some((p) => p.promo_code === promoCode)) {
    return sendErr(res, 'Promo code already exists for another partner.', 409);
  }
  let awarenessOnlyMode = false;
  if (isGovTeacher && !govPermissionConfirmed) {
    commissionPct = 0;
    awarenessOnlyMode = true;
  }

  const partner = {
    id: db.counters.partner++,
    name,
    city,
    contact_name: contactName,
    phone,
    promo_code: promoCode,
    discount_pct: discountPct,
    commission_pct: commissionPct,
    is_gov_teacher: isGovTeacher,
    gov_permission_confirmed: govPermissionConfirmed,
    awareness_only_mode: awarenessOnlyMode,
    status: 'ACTIVE',
    is_archived: 0,
    admissions_count: 0,
    created_at: new Date().toISOString()
  };
  db.institutional_partners.unshift(partner);
  appendAuditLog({
    actorId: req.user.id,
    action: 'INSTITUTIONAL_PARTNER_CREATED',
    targetTable: 'institutional_partners',
    targetId: partner.id,
    details: { promo_code: promoCode, is_gov_teacher: isGovTeacher, awareness_only_mode: awarenessOnlyMode },
    ipAddress: req.ip
  });
  persistCmsState();
  const msg = awarenessOnlyMode
    ? `Partner "${name}" added in Unpaid Awareness Mode (Gov Teacher permission unconfirmed; commission locked to 0%).`
    : `Partner "${name}" created with promo code ${promoCode}.`;
  return sendOk(res, msg, partner, 201);
});

router.patch('/admin/partners/:id', requireAdminPermission('agents', 'edit'), (req, res) => {
  const partner = (db.institutional_partners || []).find((p) => p.id === Number(req.params.id));
  if (!partner) return sendErr(res, 'Partner not found.', 404);
  if (['ACTIVE', 'PAUSED', 'SUSPENDED'].includes(req.body?.status)) partner.status = req.body.status;
  if (req.body?.gov_permission_confirmed !== undefined) {
    partner.gov_permission_confirmed = Boolean(req.body.gov_permission_confirmed);
  }
  if (partner.is_gov_teacher && !partner.gov_permission_confirmed) {
    partner.commission_pct = 0;
    partner.awareness_only_mode = true;
  } else if (req.body?.commission_pct !== undefined) {
    partner.commission_pct = Math.min(30, Math.max(0, safePositiveInt(req.body.commission_pct, partner.commission_pct, 30)));
    partner.awareness_only_mode = false;
  }
  persistCmsState();
  return sendOk(res, `Partner "${partner.name}" updated.`, partner);
});

router.patch('/admin/grievances/:id', requireAdminPermission('support', 'reply'), (req, res) => {
  const grievance = (db.grievances_appeals || []).find((g) => g.id === Number(req.params.id));
  if (!grievance) return sendErr(res, 'Grievance record not found.', 404);
  const nextStatus = ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED'].includes(req.body?.status) ? req.body.status : grievance.status;
  const goodwillCredits = Math.min(500, safePositiveInt(req.body?.goodwill_service_credits, 0, 500));
  const resolution = sanitizeText(req.body?.admin_resolution, 500);

  grievance.status = nextStatus;
  if (resolution) grievance.admin_resolution = resolution;

  if (goodwillCredits > 0 && grievance.goodwill_service_credits === 0) {
    const member = findUserById(grievance.user_id);
    if (member) {
      member.service_credits = Number(member.service_credits || 0) + goodwillCredits;
      grievance.goodwill_service_credits = goodwillCredits;
      atomicAdjustUserCredits({
        userId: member.id,
        delta: 0,
        txType: 'GOODWILL_SERVICE_CREDIT',
        amountPkr: goodwillCredits * getCreditRatePkr(),
        txReference: `GOODWILL-GRV-${grievance.id} (+${goodwillCredits} SCr non-cash)`,
        status: 'VERIFIED',
        reviewedBy: req.user.id
      });
      pushNotif({
        userId: member.id,
        notifType: 'ANNOUNCEMENT',
        title: `Grievance #${grievance.id} ${nextStatus} (+${goodwillCredits} Service Credits)`,
        message: `${resolution || 'Your case was reviewed.'} ${goodwillCredits} non-cash Service Credits added to your account.`,
        createdBy: req.user.id
      });
    }
  }
  appendAuditLog({
    actorId: req.user.id,
    action: 'GRIEVANCE_REVIEWED',
    targetTable: 'grievances_appeals',
    targetId: grievance.id,
    details: { status: nextStatus, goodwill_service_credits: grievance.goodwill_service_credits },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Grievance #${grievance.id} updated (${nextStatus}).`, grievance);
});

router.post('/admin/policies', requireAdminPermission('policies', 'create'), (req, res) => {
  const b = req.body || {};
  const code = sanitizeText(b.code, 20).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const title = sanitizeText(b.title, 200);
  if (!code || !title) return sendErr(res, 'Policy code and title are required.', 400);
  if ((db.policy_registry || []).some((p) => p.code.toUpperCase() === code)) {
    return sendErr(res, `Policy "${code}" already exists.`, 409);
  }
  const policy = {
    code,
    title,
    title_ur: sanitizeText(b.title_ur, 240),
    version: sanitizeText(b.version, 20) || '1.0',
    effective_date: sanitizeText(b.effective_date, 20) || new Date().toISOString().slice(0, 10),
    audience: sanitizeText(b.audience, 160) || 'All Portal Users',
    summary: sanitizeText(b.summary, 500) || '',
    body: sanitizeText(b.body, 4000) || '',
    is_published: b.is_published !== false,
    is_archived: 0,
    versions: []
  };
  db.policy_registry.push(policy);
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} created.`, policy, 201);
});

router.patch('/admin/policies/:code', requireAdminPermission('policies', 'edit'), (req, res) => {
  const code = sanitizeText(req.params.code, 20).toUpperCase();
  const policy = (db.policy_registry || []).find((p) => p.code.toUpperCase() === code);
  if (!policy) return sendErr(res, 'Policy code not found.', 404);
  if (!Array.isArray(policy.versions)) policy.versions = [];
  policy.versions.unshift({
    version: policy.version,
    title: policy.title,
    summary: policy.summary,
    body: policy.body,
    saved_at: new Date().toISOString(),
    saved_by: req.user.id
  });
  policy.versions = policy.versions.slice(0, 12);

  if (req.body?.title) policy.title = sanitizeText(req.body.title, 200);
  if (req.body?.title_ur !== undefined) policy.title_ur = sanitizeText(req.body.title_ur, 240);
  if (req.body?.version) policy.version = sanitizeText(req.body.version, 20);
  if (req.body?.effective_date) policy.effective_date = sanitizeText(req.body.effective_date, 20);
  if (req.body?.audience) policy.audience = sanitizeText(req.body.audience, 160);
  if (req.body?.summary) policy.summary = sanitizeText(req.body.summary, 500);
  if (req.body?.body) policy.body = sanitizeText(req.body.body, 4000);
  if (req.body?.is_published !== undefined) policy.is_published = Boolean(req.body.is_published);
  appendAuditLog({
    actorId: req.user.id,
    action: 'POLICY_UPDATED',
    targetTable: 'policy_registry',
    targetId: policy.code,
    details: { version: policy.version, is_published: policy.is_published },
    ipAddress: req.ip
  });
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} saved (v${policy.version}).`, policy);
});

router.post('/admin/policies/:code/archive', requireAdminPermission('policies', 'edit'), (req, res) => {
  const code = sanitizeText(req.params.code, 20).toUpperCase();
  const policy = (db.policy_registry || []).find((p) => p.code.toUpperCase() === code);
  if (!policy) return sendErr(res, 'Policy code not found.', 404);
  policy.is_archived = 1;
  policy.is_published = false;
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} archived.`, policy);
});

router.post('/admin/policies/:code/restore', requireAdminPermission('policies', 'restore'), (req, res) => {
  const code = sanitizeText(req.params.code, 20).toUpperCase();
  const policy = (db.policy_registry || []).find((p) => p.code.toUpperCase() === code);
  if (!policy) return sendErr(res, 'Policy code not found.', 404);
  policy.is_archived = 0;
  policy.is_published = true;
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} restored.`, policy);
});

router.post('/admin/policies/:code/restore-version', requireAdminPermission('policies', 'restore'), (req, res) => {
  const code = sanitizeText(req.params.code, 20).toUpperCase();
  const policy = (db.policy_registry || []).find((p) => p.code.toUpperCase() === code);
  if (!policy) return sendErr(res, 'Policy code not found.', 404);
  const idx = Number(req.body?.version_index || 0);
  const snap = (policy.versions || [])[idx];
  if (!snap) return sendErr(res, 'Policy version snapshot not found.', 404);
  policy.title = snap.title;
  policy.summary = snap.summary;
  policy.body = snap.body;
  policy.version = snap.version;
  persistCmsState();
  return sendOk(res, `Policy ${policy.code} restored to v${policy.version}.`, policy);
});

export default router;
