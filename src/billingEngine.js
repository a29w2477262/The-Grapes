import {
  db,
  findUserById,
  findCourseById,
  findPackageById,
  getCreditRatePkr,
  atomicAdjustUserCredits,
  atomicCreateEnrollment,
  appendAuditLog,
  recomputeWeeklyFeeSchedule,
  pushUnifiedNotification,
  recordWalletLedger,
  recordSystemActivity,
  getAgentVestingBreakdown,
  persistCmsState
} from './db.js';
import { broadcastToUser, broadcastToRole, emitWalletRefresh } from './realtimeHub.js';
import { sanitizeText } from './security.js';

let isBillingCycleRunning = false;
let schedulerTimer = null;

export function addDaysIso(dateStr, days) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))
    ? new Date(`${dateStr}T00:00:00Z`)
    : new Date();
  base.setUTCDate(base.getUTCDate() + Number(days || 0));
  return base.toISOString().slice(0, 10);
}

export function cycleDaysForBillingCycle(cycle) {
  switch (String(cycle || '').toUpperCase()) {
    case 'DAILY': return 1;
    case 'WEEKLY': return 7;
    case 'MONTHLY': return 30;
    default: return 0;
  }
}

export function parseWeeksFromPackage(pkg) {
  const raw = String(pkg?.duration_summary || '');
  const m = raw.match(/(\d+)\s*week/i);
  if (m) {
    return Math.min(52, Math.max(2, Number.parseInt(m[1], 10)));
  }
  return 10;
}

export function getTwoWeekAdvanceQuote({ courseId, packageId }) {
  const course = findCourseById(courseId);
  if (!course || !course.is_active) throw new Error('COURSE_NOT_FOUND');
  const pkg = findPackageById(packageId);
  if (!pkg || pkg.course_id !== course.id || !pkg.is_active) throw new Error('PACKAGE_NOT_FOUND');

  const totalFeePkr = Math.max(500, Number(pkg.fee_pkr || 10000));
  const weeksTotal = parseWeeksFromPackage(pkg);
  const weeklyInstallmentPkr = Math.max(100, Math.round(totalFeePkr / weeksTotal));
  const advanceWeeks = Math.min(2, weeksTotal);
  const advanceAmountPkr = Math.min(totalFeePkr, weeklyInstallmentPkr * advanceWeeks);
  const remainingAfterAdvancePkr = Math.max(0, totalFeePkr - advanceAmountPkr);
  const today = new Date().toISOString().slice(0, 10);
  const nextDueDate = remainingAfterAdvancePkr > 0 ? addDaysIso(today, advanceWeeks * 7) : today;

  return {
    course_id: course.id,
    course_title: course.title,
    package_id: pkg.id,
    tier_name: pkg.tier_name,
    total_fee_pkr: totalFeePkr,
    weeks_total: weeksTotal,
    weekly_installment_pkr: weeklyInstallmentPkr,
    advance_weeks: advanceWeeks,
    advance_amount_pkr: advanceAmountPkr,
    remaining_after_advance_pkr: remainingAfterAdvancePkr,
    next_due_date: nextDueDate
  };
}

export function getStudentWalletSummary(user) {
  if (!user) return null;
  const uid = Number(user.id);
  const ratePkr = getCreditRatePkr();
  const creditBalance = Math.max(0, Number(user.credit_balance || 0));
  const serviceCredits = Math.max(0, Number(user.service_credits || 0));
  const prepaidCoursePkr = Math.max(0, Number(user.prepaid_fee_pkr || 0));

  const userTxs = (db.transactions || []).filter((t) => t.user_id === uid);
  const pendingWithdrawals = userTxs.filter((t) => t.tx_type === 'WITHDRAWAL' && t.status === 'PENDING');
  const reservedWithdrawalCredits = pendingWithdrawals.reduce((sum, t) => sum + Math.abs(Number(t.credits_delta || 0)), 0);
  const reservedWithdrawalPkr = pendingWithdrawals.reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);

  const pendingDeposits = userTxs.filter((t) =>
    ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type) && t.status === 'PENDING'
  );
  const pendingDepositsPkr = pendingDeposits.reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);

  const verifiedDepositsPkr = userTxs
    .filter((t) => ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type) && t.status === 'VERIFIED')
    .reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);

  const verifiedCourseDeductionsPkr = userTxs
    .filter((t) => ['WEEKLY_TUITION_DEDUCTION', 'COURSE_TWO_WEEK_ADVANCE', 'COURSE_FEE'].includes(t.tx_type) && t.status === 'VERIFIED')
    .reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);

  const svcTxs = (db.service_billing_transactions || []).filter((s) => s.user_id === uid && s.status === 'VERIFIED');
  const totalServiceCreditsDeducted = svcTxs.reduce((sum, s) => sum + Number(s.credits_charged || 0), 0);
  const totalServicePkrDeducted = svcTxs.reduce((sum, s) => sum + Number(s.amount_pkr || 0), 0);

  const openObligations = (db.outstanding_obligations || []).filter((o) => o.user_id === uid && o.status === 'OPEN');
  const outstandingCoursePkr = openObligations
    .filter((o) => o.obligation_type === 'COURSE_WEEK')
    .reduce((sum, o) => sum + Number(o.amount_pkr || 0), 0);
  const outstandingServiceCredits = openObligations
    .filter((o) => o.obligation_type === 'SERVICE_RENEWAL')
    .reduce((sum, o) => sum + Number(o.credits_due || 0), 0);

  const weeklySchedules = (db.weekly_fee_schedules || [])
    .filter((w) => w.student_id === uid)
    .map((w) => ({
      ...recomputeWeeklyFeeSchedule(w, user),
      course_title: findCourseById(w.course_id)?.title || 'Course'
    }));

  const serviceSubscriptions = (db.service_subscriptions || [])
    .filter((s) => s.user_id === uid)
    .map((s) => ({
      ...s,
      service_code: (db.services_catalog || []).find((svc) => svc.id === s.service_id)?.service_code || ''
    }));

  const allLedger = (db.wallet_ledger || []).filter((l) => l.user_id === uid).slice(0, 100);
  const courseLedger = allLedger.filter((l) => l.account_bucket === 'COURSE_PREPAID');
  const serviceLedger = allLedger.filter((l) => l.account_bucket === 'SERVICE_WALLET');
  const commissionLedger = allLedger.filter((l) => l.account_bucket === 'COMMISSION_ACCOUNT' || l.account_bucket === 'CREDIT_WALLET');

  let withdrawableCredits = creditBalance;
  let agentVesting = null;
  if (user.role === 'AGENT') {
    agentVesting = getAgentVestingBreakdown(uid);
    withdrawableCredits = Math.min(creditBalance, Number(agentVesting.withdrawable || creditBalance));
  }
  if (user.hold_status === 'RISK_HOLD') {
    withdrawableCredits = 0;
  }

  return {
    user_id: uid,
    role: user.role,
    credit_rate_pkr: ratePkr,
    balances: {
      prepaid_course_pkr: prepaidCoursePkr,
      credit_balance: creditBalance,
      service_credits: serviceCredits,
      total_service_credits_available: creditBalance + serviceCredits,
      withdrawable_credits: withdrawableCredits,
      withdrawable_pkr: withdrawableCredits * ratePkr,
      reserved_credits: reservedWithdrawalCredits,
      pending_withdrawals_pkr: reservedWithdrawalPkr,
      pending_deposits_pkr: pendingDepositsPkr,
      total_deposits_pkr: verifiedDepositsPkr,
      total_course_deductions_pkr: verifiedCourseDeductionsPkr,
      total_service_credits_deducted: totalServiceCreditsDeducted,
      total_service_pkr_deducted: totalServicePkrDeducted,
      outstanding_course_pkr: outstandingCoursePkr,
      outstanding_service_credits: outstandingServiceCredits,
      billing_hold: openObligations.length > 0 || weeklySchedules.some((w) => w.billing_hold)
    },
    hold_status: user.hold_status || 'NONE',
    hold_reason: user.hold_reason || '',
    agent_vesting: agentVesting,
    weekly_schedules: weeklySchedules,
    service_subscriptions: serviceSubscriptions,
    service_transactions: svcTxs.slice(0, 40),
    open_obligations: openObligations,
    course_ledger: courseLedger,
    service_ledger: serviceLedger,
    commission_ledger: commissionLedger,
    all_ledger: allLedger
  };
}

export function enrollCourseTwoWeekAdvance({
  studentId,
  courseId,
  packageId,
  studyMode = 'ONLINE',
  shiftSlot = 'DAY',
  actorId = null
}) {
  const student = findUserById(studentId);
  if (!student || student.status !== 'ACTIVE') {
    const err = new Error('Only active verified student accounts can complete instant wallet enrollment.');
    err.status = 403;
    throw err;
  }

  const existing = (db.enrollments || []).find(
    (e) => e.student_id === student.id && e.course_id === Number(courseId) && e.status !== 'DROPPED'
  );
  if (existing) {
    const err = new Error('You are already enrolled or have a pending enrollment in this course.');
    err.status = 409;
    throw err;
  }

  const quote = getTwoWeekAdvanceQuote({ courseId, packageId });
  const availablePkr = Number(student.prepaid_fee_pkr || 0);
  if (availablePkr < quote.advance_amount_pkr) {
    const err = new Error(
      `Insufficient Prepaid Course Wallet balance. Need Rs. ${quote.advance_amount_pkr.toLocaleString()} for ${quote.advance_weeks}-week advance, available Rs. ${availablePkr.toLocaleString()}.`
    );
    err.status = 400;
    err.code = 'INSUFFICIENT_COURSE_BALANCE';
    err.details = {
      required_pkr: quote.advance_amount_pkr,
      available_pkr: availablePkr,
      shortfall_pkr: quote.advance_amount_pkr - availablePkr
    };
    throw err;
  }

  // Atomic wallet deduction + enrollment + schedule + ledger creation
  student.prepaid_fee_pkr = availablePkr - quote.advance_amount_pkr;
  student.updated_at = new Date().toISOString();

  const enr = atomicCreateEnrollment({
    studentId: student.id,
    courseId: quote.course_id,
    packageId: quote.package_id,
    studyMode,
    shiftSlot,
    status: 'ACTIVE'
  });

  const periodKey = `ENR-${enr.id}-ADV-W1-W${quote.advance_weeks}`;
  const schedule = {
    id: db.counters.weeklyFee++,
    enrollment_id: enr.id,
    student_id: student.id,
    course_id: quote.course_id,
    total_fee_pkr: quote.total_fee_pkr,
    paid_pkr: quote.advance_amount_pkr,
    weekly_installment_pkr: quote.weekly_installment_pkr,
    weeks_total: quote.weeks_total,
    weeks_paid: quote.advance_weeks,
    prepaid_weeks: quote.advance_weeks,
    billing_hold: false,
    outstanding_pkr: 0,
    grace_period_days: 3,
    partial_collection_enabled: true,
    last_billed_period_key: periodKey,
    next_due_date: quote.next_due_date,
    low_balance_alert: false,
    frozen_on_pause: false,
    status: quote.remaining_after_advance_pkr === 0 ? 'PAID_IN_FULL' : 'ACTIVE',
    updated_at: new Date().toISOString()
  };
  recomputeWeeklyFeeSchedule(schedule, student);
  db.weekly_fee_schedules.push(schedule);

  const { tx } = atomicAdjustUserCredits({
    userId: student.id,
    delta: 0,
    txType: 'COURSE_TWO_WEEK_ADVANCE',
    amountPkr: quote.advance_amount_pkr,
    courseId: quote.course_id,
    packageId: quote.package_id,
    enrollmentId: enr.id,
    txReference: periodKey,
    status: 'VERIFIED',
    reviewedBy: actorId || student.id
  });

  const ledger = recordWalletLedger({
    userId: student.id,
    accountBucket: 'COURSE_PREPAID',
    direction: 'DEBIT',
    amountPkr: quote.advance_amount_pkr,
    creditsDelta: 0,
    category: 'COURSE_TWO_WEEK_ADVANCE',
    referenceKey: periodKey,
    note: `${quote.course_title} (${quote.tier_name}) — ${quote.advance_weeks}-week advance paid; next due ${quote.next_due_date}.`
  });

  appendAuditLog({
    actorId: actorId || student.id,
    action: 'COURSE_TWO_WEEK_ADVANCE_ENROLL',
    targetTable: 'enrollments',
    targetId: enr.id,
    details: { quote, remaining_prepaid_pkr: student.prepaid_fee_pkr },
    ipAddress: 'portal'
  });

  pushUnifiedNotification({
    userId: student.id,
    notifType: 'PAYMENT_APPROVAL',
    title: `Enrolled: ${quote.course_title} (${quote.advance_weeks}-Week Advance Paid)`,
    titleUr: `کورس داخلہ فعال: ${quote.course_title}`,
    message: `Rs. ${quote.advance_amount_pkr.toLocaleString()} deducted for Weeks 1–${quote.advance_weeks}. Next weekly installment (Rs. ${quote.weekly_installment_pkr.toLocaleString()}) starts on ${quote.next_due_date}.`,
    actionTab: 'learning',
    createdBy: actorId || 1
  });

  recordSystemActivity({
    actorId: student.id,
    actorName: student.full_name,
    actorRole: student.role,
    eventType: 'COURSE_ENROLLED_ADVANCE',
    summary: `${student.full_name} enrolled in ${quote.course_title} via ${quote.advance_weeks}-week advance (Rs. ${quote.advance_amount_pkr.toLocaleString()}).`,
    metadata: { enrollment_id: enr.id, course_id: quote.course_id, advance_pkr: quote.advance_amount_pkr }
  });

  persistCmsState();

  emitWalletRefresh(student.id, { tx_code: tx.tx_code });
  broadcastToUser(student.id, 'enrollment:updated', { enrollment: enr, schedule });
  broadcastToUser(student.id, 'tx:updated', { transaction: tx, ledger });
  broadcastToRole('ADMIN', 'enrollment:updated', { enrollment: enr, schedule });

  return {
    enrollment: enr,
    schedule,
    transaction: tx,
    ledger,
    quote,
    prepaid_fee_pkr: student.prepaid_fee_pkr
  };
}

// ─── CREDIT-BASED SERVICES (7-STEP PREVIEW & ATOMIC ACTIVATION) ──────────────

export function previewServiceActivation(user, serviceId) {
  const svc = (db.services_catalog || []).find((s) => s.id === Number(serviceId) && s.is_active);
  if (!svc) {
    const err = new Error('Selected service does not exist or is currently disabled.');
    err.status = 404;
    throw err;
  }

  const existingActive = (db.service_subscriptions || []).find(
    (sub) => sub.user_id === user.id && sub.service_id === svc.id && ['ACTIVE', 'PAYMENT_REQUIRED'].includes(sub.status)
  );
  const creditCost = Math.max(1, Number(svc.credit_cost || 0));
  const svcCredits = Math.max(0, Number(user.service_credits || 0));
  const walletCredits = Math.max(0, Number(user.credit_balance || 0));
  const totalAvailableCredits = svcCredits + walletCredits;
  const minRequired = Math.max(creditCost, Number(svc.min_balance_required || 0));
  const eligible = !existingActive && totalAvailableCredits >= minRequired;

  const fromServiceCredits = Math.min(svcCredits, creditCost);
  const fromCreditWallet = Math.max(0, creditCost - fromServiceCredits);

  const cycleDays = cycleDaysForBillingCycle(svc.billing_cycle);
  const today = new Date().toISOString().slice(0, 10);
  const nextRenewalDate = cycleDays > 0 ? addDaysIso(today, cycleDays) : null;

  return {
    service: svc,
    already_active: Boolean(existingActive),
    existing_subscription: existingActive || null,
    eligible,
    reason: existingActive
      ? 'You already have an active subscription for this service.'
      : totalAvailableCredits < minRequired
        ? `Minimum ${minRequired} credits required (available: ${totalAvailableCredits} credits). Course prepaid PKR cannot be used for credit services.`
        : 'Ready for instant activation.',
    charges_pkr: Number(svc.price_pkr || creditCost * getCreditRatePkr()),
    credits_required: creditCost,
    available_credits: totalAvailableCredits,
    deduction_breakdown: {
      from_service_credits: fromServiceCredits,
      from_credit_balance: fromCreditWallet
    },
    remaining_credits_after: Math.max(0, totalAvailableCredits - creditCost),
    next_renewal_date: nextRenewalDate,
    billing_cycle: svc.billing_cycle
  };
}

export function activateServiceSubscription(user, serviceId, actorId = null) {
  const preview = previewServiceActivation(user, serviceId);
  if (preview.already_active) {
    const err = new Error('Duplicate activation prevented: you already have an active subscription for this service.');
    err.status = 409;
    throw err;
  }
  if (!preview.eligible) {
    const err = new Error(preview.reason);
    err.status = 400;
    err.code = 'INSUFFICIENT_SERVICE_CREDITS';
    throw err;
  }

  const svc = preview.service;
  const { from_service_credits: fromSvc, from_credit_balance: fromWallet } = preview.deduction_breakdown;
  const today = new Date().toISOString().slice(0, 10);
  const periodKey = `SVC-${svc.id}-U${user.id}-${Date.now()}`;

  // Atomic credit balance deduction (never touches prepaid_fee_pkr)
  user.service_credits = Math.max(0, Number(user.service_credits || 0) - fromSvc);
  user.credit_balance = Math.max(0, Number(user.credit_balance || 0) - fromWallet);
  user.updated_at = new Date().toISOString();

  const sub = {
    id: db.counters.serviceSub++,
    subscription_code: `SUB-${1000 + db.counters.serviceSub}`,
    user_id: user.id,
    service_id: svc.id,
    service_name: svc.name,
    billing_cycle: svc.billing_cycle,
    credit_cost: Number(svc.credit_cost),
    price_pkr: Number(svc.price_pkr || Number(svc.credit_cost) * getCreditRatePkr()),
    status: 'ACTIVE',
    auto_renew: svc.billing_cycle !== 'ONE_TIME' && Boolean(svc.auto_renew_default !== false),
    started_at: new Date().toISOString(),
    next_billing_date: preview.next_renewal_date,
    last_billed_period_key: periodKey,
    last_low_balance_alert_date: '',
    grace_until_date: '',
    cancelled_at: null,
    updated_at: new Date().toISOString()
  };
  db.service_subscriptions.unshift(sub);

  const svcTx = {
    id: db.counters.serviceTx++,
    tx_code: `SVTX-${1000 + db.counters.serviceTx}`,
    subscription_id: sub.id,
    user_id: user.id,
    service_id: svc.id,
    billing_period_key: periodKey,
    tx_type: 'SERVICE_ACTIVATION',
    credits_charged: Number(svc.credit_cost),
    from_service_credits: fromSvc,
    from_credit_balance: fromWallet,
    amount_pkr: Number(svc.price_pkr || Number(svc.credit_cost) * getCreditRatePkr()),
    status: 'VERIFIED',
    note: `Activated ${svc.name} (${svc.billing_cycle}) on ${today}.`,
    created_at: new Date().toISOString()
  };
  db.service_billing_transactions.unshift(svcTx);

  const ledger = recordWalletLedger({
    userId: user.id,
    accountBucket: 'SERVICE_WALLET',
    direction: 'DEBIT',
    amountPkr: svcTx.amount_pkr,
    creditsDelta: -Number(svc.credit_cost),
    category: 'SERVICE_ACTIVATION',
    referenceKey: periodKey,
    note: `Service activated: ${svc.name} (${svc.billing_cycle}, ${svc.credit_cost} Cr).`
  });

  appendAuditLog({
    actorId: actorId || user.id,
    action: 'SERVICE_SUBSCRIPTION_ACTIVATED',
    targetTable: 'service_subscriptions',
    targetId: sub.id,
    details: { service_id: svc.id, credits_charged: svc.credit_cost, remaining_credits: user.credit_balance + user.service_credits },
    ipAddress: 'portal'
  });

  pushUnifiedNotification({
    userId: user.id,
    notifType: 'SERVICE_ACTIVATED',
    title: `Service Activated: ${svc.name}`,
    titleUr: `سروس فعال ہو گئی: ${svc.name_ur || svc.name}`,
    message: `${svc.credit_cost} credits deducted. ${sub.next_billing_date ? `Next renewal: ${sub.next_billing_date}.` : 'One-time pass active immediately.'}`,
    actionTab: 'services',
    createdBy: actorId || 1
  });

  recordSystemActivity({
    actorId: user.id,
    actorName: user.full_name,
    actorRole: user.role,
    eventType: 'SERVICE_ACTIVATED',
    summary: `${user.full_name} activated "${svc.name}" (${svc.credit_cost} credits).`,
    metadata: { subscription_id: sub.id, service_id: svc.id, credits_charged: svc.credit_cost }
  });

  persistCmsState();

  emitWalletRefresh(user.id, { service_tx_code: svcTx.tx_code });
  broadcastToUser(user.id, 'service:updated', { subscription: sub, service_tx: svcTx });
  broadcastToUser(user.id, 'tx:updated', { service_tx: svcTx, ledger });
  broadcastToRole('ADMIN', 'service:updated', { subscription: sub, service_tx: svcTx });

  return { subscription: sub, service_tx: svcTx, ledger, wallet: getStudentWalletSummary(user).balances };
}

export function cancelServiceSubscription(user, subId, actorId = null) {
  const sub = (db.service_subscriptions || []).find((s) => s.id === Number(subId));
  if (!sub || (user.role !== 'ADMIN' && sub.user_id !== user.id)) {
    const err = new Error('Service subscription not found.');
    err.status = 404;
    throw err;
  }
  sub.status = 'CANCELLED';
  sub.auto_renew = false;
  sub.cancelled_at = new Date().toISOString();
  sub.updated_at = new Date().toISOString();

  // Close open renewal obligations tied to this cancelled subscription
  for (const ob of db.outstanding_obligations || []) {
    if (ob.obligation_type === 'SERVICE_RENEWAL' && ob.target_id === sub.id && ob.status === 'OPEN') {
      ob.status = 'CANCELLED';
      ob.updated_at = new Date().toISOString();
    }
  }

  pushUnifiedNotification({
    userId: sub.user_id,
    notifType: 'SERVICE_CANCELLED',
    title: `Service Cancelled: ${sub.service_name}`,
    message: 'Auto-renewal has been stopped and no future cycle deductions will occur.',
    actionTab: 'services',
    createdBy: actorId || user.id
  });

  recordSystemActivity({
    actorId: actorId || user.id,
    actorName: user.full_name,
    actorRole: user.role,
    eventType: 'SERVICE_CANCELLED',
    summary: `Subscription ${sub.subscription_code} (${sub.service_name}) cancelled.`,
    metadata: { subscription_id: sub.id }
  });

  persistCmsState();
  broadcastToUser(sub.user_id, 'service:updated', { subscription: sub });
  broadcastToRole('ADMIN', 'service:updated', { subscription: sub });
  return sub;
}

// ─── AUTO-SETTLEMENT OF OUTSTANDING BALANCES UPON DEPOSIT APPROVAL ────────────

export function settleOutstandingObligationsForUser(userId, actorId = 1) {
  const user = findUserById(userId);
  if (!user) return { settled: [] };

  const openList = (db.outstanding_obligations || [])
    .filter((o) => o.user_id === user.id && o.status === 'OPEN')
    .sort((a, b) => a.id - b.id);

  const settled = [];

  for (const ob of openList) {
    if (ob.obligation_type === 'COURSE_WEEK') {
      const sched = (db.weekly_fee_schedules || []).find((w) => w.id === Number(ob.target_id));
      const duePkr = Math.max(0, Number(ob.amount_pkr || 0));
      if (!sched || duePkr <= 0) {
        ob.status = 'SETTLED';
        ob.settled_at = new Date().toISOString();
        continue;
      }
      if (Number(user.prepaid_fee_pkr || 0) >= duePkr) {
        user.prepaid_fee_pkr -= duePkr;
        sched.paid_pkr = Math.min(sched.total_fee_pkr, Number(sched.paid_pkr || 0) + duePkr);
        sched.weeks_paid = Math.min(sched.weeks_total, Number(sched.weeks_paid || 0) + (ob.is_partial_remainder ? 0 : 1));
        sched.billing_hold = false;
        sched.outstanding_pkr = 0;
        sched.next_due_date = addDaysIso(sched.next_due_date || new Date().toISOString().slice(0, 10), 7);
        recomputeWeeklyFeeSchedule(sched, user);

        const enr = db.enrollments.find((e) => e.id === Number(sched.enrollment_id));
        if (enr && enr.status === 'BILLING_HOLD') {
          enr.status = 'ACTIVE';
        }

        ob.status = 'SETTLED';
        ob.settled_at = new Date().toISOString();
        ob.updated_at = ob.settled_at;

        atomicAdjustUserCredits({
          userId: user.id,
          delta: 0,
          txType: 'WEEKLY_TUITION_DEDUCTION',
          amountPkr: duePkr,
          courseId: sched.course_id,
          enrollmentId: sched.enrollment_id,
          txReference: `${ob.reference_key}-SETTLED`,
          status: 'VERIFIED',
          reviewedBy: actorId
        });

        recordWalletLedger({
          userId: user.id,
          accountBucket: 'COURSE_PREPAID',
          direction: 'DEBIT',
          amountPkr: duePkr,
          creditsDelta: 0,
          category: 'OUTSTANDING_COURSE_SETTLED',
          referenceKey: `${ob.reference_key}-SETTLED`,
          note: `Auto-settled held course weekly fee (Rs. ${duePkr.toLocaleString()}) after verified deposit; access restored.`
        });

        pushUnifiedNotification({
          userId: user.id,
          notifType: 'PAYMENT_APPROVAL',
          title: 'Course Access Restored After Deposit',
          message: `Outstanding weekly fee (Rs. ${duePkr.toLocaleString()}) was settled automatically and your course enrollment is ACTIVE again.`,
          actionTab: 'learning',
          createdBy: actorId
        });

        broadcastToUser(user.id, 'enrollment:updated', { enrollment: enr, schedule: sched });
        settled.push(ob);
      }
    } else if (ob.obligation_type === 'SERVICE_RENEWAL') {
      const sub = (db.service_subscriptions || []).find((s) => s.id === Number(ob.target_id));
      const creditsDue = Math.max(1, Number(ob.credits_due || 0));
      const totalAvail = Number(user.service_credits || 0) + Number(user.credit_balance || 0);
      if (!sub || sub.status === 'CANCELLED') {
        ob.status = 'CANCELLED';
        continue;
      }
      if (totalAvail >= creditsDue) {
        const fromSvc = Math.min(Number(user.service_credits || 0), creditsDue);
        const fromWallet = creditsDue - fromSvc;
        user.service_credits = Number(user.service_credits || 0) - fromSvc;
        user.credit_balance = Number(user.credit_balance || 0) - fromWallet;
        user.updated_at = new Date().toISOString();

        const days = cycleDaysForBillingCycle(sub.billing_cycle) || 7;
        sub.status = 'ACTIVE';
        sub.next_billing_date = addDaysIso(new Date().toISOString().slice(0, 10), days);
        sub.last_billed_period_key = ob.reference_key;
        sub.updated_at = new Date().toISOString();

        ob.status = 'SETTLED';
        ob.settled_at = new Date().toISOString();
        ob.updated_at = ob.settled_at;

        const svcTx = {
          id: db.counters.serviceTx++,
          tx_code: `SVTX-${1000 + db.counters.serviceTx}`,
          subscription_id: sub.id,
          user_id: user.id,
          service_id: sub.service_id,
          billing_period_key: `${ob.reference_key}-SETTLED`,
          tx_type: 'SERVICE_RENEWAL_SETTLED',
          credits_charged: creditsDue,
          from_service_credits: fromSvc,
          from_credit_balance: fromWallet,
          amount_pkr: creditsDue * getCreditRatePkr(),
          status: 'VERIFIED',
          note: `Auto-settled outstanding renewal for ${sub.service_name}.`,
          created_at: new Date().toISOString()
        };
        db.service_billing_transactions.unshift(svcTx);

        recordWalletLedger({
          userId: user.id,
          accountBucket: 'SERVICE_WALLET',
          direction: 'DEBIT',
          amountPkr: svcTx.amount_pkr,
          creditsDelta: -creditsDue,
          category: 'SERVICE_RENEWAL_SETTLED',
          referenceKey: svcTx.billing_period_key,
          note: `Service "${sub.service_name}" auto-restored upon credit top-up (${creditsDue} Cr).`
        });

        pushUnifiedNotification({
          userId: user.id,
          notifType: 'SERVICE_RESTORED',
          title: `Service Restored: ${sub.service_name}`,
          message: `${creditsDue} credits deducted to settle your overdue renewal. Service status is ACTIVE until ${sub.next_billing_date}.`,
          actionTab: 'services',
          createdBy: actorId
        });

        broadcastToUser(user.id, 'service:updated', { subscription: sub, service_tx: svcTx });
        settled.push(ob);
      }
    }
  }

  if (settled.length > 0) {
    emitWalletRefresh(user.id, { settled_count: settled.length });
    persistCmsState();
  }
  return { settled };
}

// ─── AUTOMATED SCHEDULED BILLING CYCLE (IDEMPOTENT) ──────────────────────────

export function runBillingCycle({ triggerSource = 'SCHEDULER', asOfDate = null, actorId = null } = {}) {
  if (isBillingCycleRunning) {
    return { skipped: true, reason: 'BILLING_CYCLE_ALREADY_IN_PROGRESS' };
  }
  isBillingCycleRunning = true;
  const startedAt = new Date().toISOString();
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || ''))
    ? String(asOfDate)
    : startedAt.slice(0, 10);

  const summary = {
    trigger_source: String(triggerSource),
    as_of_date: today,
    course_deductions: 0,
    course_holds: 0,
    service_renewals: 0,
    service_holds: 0,
    low_balance_alerts: 0,
    errors: []
  };

  try {
    // 1. Course Weekly Tuition Auto-Deduction (Week 3+)
    for (const sched of db.weekly_fee_schedules || []) {
      const student = findUserById(sched.student_id);
      const enr = db.enrollments.find((e) => e.id === Number(sched.enrollment_id));
      if (!student || !enr || ['PAUSED', 'DROPPED', 'PENDING_FEE'].includes(enr.status)) continue;

      const remaining = Math.max(0, Number(sched.total_fee_pkr || 0) - Number(sched.paid_pkr || 0));
      if (remaining <= 0) {
        recomputeWeeklyFeeSchedule(sched, student);
        continue;
      }

      if (!sched.next_due_date || sched.next_due_date > today || sched.billing_hold) {
        continue;
      }

      const nextWeekNum = Number(sched.weeks_paid || 0) + 1;
      const periodKey = `ENR-${sched.enrollment_id}-W${nextWeekNum}`;
      const alreadyBilled =
        sched.last_billed_period_key === periodKey ||
        (db.wallet_ledger || []).some((l) => l.reference_key === periodKey) ||
        (db.outstanding_obligations || []).some((o) => o.reference_key === periodKey);

      if (alreadyBilled) continue;

      const dueAmount = Math.min(remaining, Math.max(100, Number(sched.weekly_installment_pkr || 0)));
      const prepaid = Math.max(0, Number(student.prepaid_fee_pkr || 0));

      if (prepaid >= dueAmount) {
        student.prepaid_fee_pkr = prepaid - dueAmount;
        student.updated_at = new Date().toISOString();
        sched.paid_pkr = Math.min(sched.total_fee_pkr, Number(sched.paid_pkr || 0) + dueAmount);
        sched.weeks_paid = Math.min(sched.weeks_total, nextWeekNum);
        sched.billing_hold = false;
        sched.outstanding_pkr = 0;
        sched.last_billed_period_key = periodKey;
        sched.next_due_date = addDaysIso(sched.next_due_date, 7);
        recomputeWeeklyFeeSchedule(sched, student);

        atomicAdjustUserCredits({
          userId: student.id,
          delta: 0,
          txType: 'WEEKLY_TUITION_DEDUCTION',
          amountPkr: dueAmount,
          courseId: sched.course_id,
          enrollmentId: sched.enrollment_id,
          txReference: periodKey,
          status: 'VERIFIED',
          reviewedBy: actorId || 1
        });

        recordWalletLedger({
          userId: student.id,
          accountBucket: 'COURSE_PREPAID',
          direction: 'DEBIT',
          amountPkr: dueAmount,
          creditsDelta: 0,
          category: 'COURSE_WEEK_AUTO',
          referenceKey: periodKey,
          note: `Auto-deducted Week ${nextWeekNum} fee (Rs. ${dueAmount.toLocaleString()}) for ${findCourseById(sched.course_id)?.title || 'Course'}.`
        });

        pushUnifiedNotification({
          userId: student.id,
          notifType: 'COURSE_WEEKLY_BILLED',
          title: `Week ${nextWeekNum} Course Fee Deducted`,
          message: `Rs. ${dueAmount.toLocaleString()} deducted automatically for ${findCourseById(sched.course_id)?.title || 'your course'}. Remaining prepaid wallet: Rs. ${student.prepaid_fee_pkr.toLocaleString()}.`,
          actionTab: 'finance',
          createdBy: 1
        });

        emitWalletRefresh(student.id, { period_key: periodKey });
        broadcastToUser(student.id, 'enrollment:updated', { enrollment: enr, schedule: sched });
        summary.course_deductions += 1;
      } else {
        // Insufficient Prepaid Course Balance -> partial collection (if enabled) + billing hold
        let collectedPartial = 0;
        if (sched.partial_collection_enabled !== false && prepaid > 0) {
          collectedPartial = prepaid;
          student.prepaid_fee_pkr = 0;
          sched.paid_pkr = Math.min(sched.total_fee_pkr, Number(sched.paid_pkr || 0) + collectedPartial);
          recordWalletLedger({
            userId: student.id,
            accountBucket: 'COURSE_PREPAID',
            direction: 'DEBIT',
            amountPkr: collectedPartial,
            creditsDelta: 0,
            category: 'COURSE_WEEK_PARTIAL',
            referenceKey: `${periodKey}-PARTIAL`,
            note: `Partial Week ${nextWeekNum} fee collected (Rs. ${collectedPartial.toLocaleString()}); remainder on billing hold.`
          });
        }
        const shortfall = Math.max(0, dueAmount - collectedPartial);
        sched.billing_hold = true;
        sched.outstanding_pkr = shortfall;
        sched.last_billed_period_key = periodKey;
        recomputeWeeklyFeeSchedule(sched, student);
        enr.status = 'BILLING_HOLD';

        db.outstanding_obligations.unshift({
          id: db.counters.obligation++,
          user_id: student.id,
          obligation_type: 'COURSE_WEEK',
          target_id: sched.id,
          reference_key: periodKey,
          amount_pkr: shortfall,
          credits_due: 0,
          is_partial_remainder: collectedPartial > 0,
          status: 'OPEN',
          due_date: sched.next_due_date,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        });

        pushUnifiedNotification({
          userId: student.id,
          notifType: 'BILLING_HOLD',
          title: `Action Required: Weekly Course Fee Due (Rs. ${shortfall.toLocaleString()})`,
          message: `Insufficient prepaid balance for ${findCourseById(sched.course_id)?.title || 'your course'}. Deposit Rs. ${shortfall.toLocaleString()} or more to automatically restore course access.`,
          actionTab: 'finance',
          requiresAction: true,
          createdBy: 1
        });

        emitWalletRefresh(student.id, { billing_hold: true });
        broadcastToUser(student.id, 'enrollment:updated', { enrollment: enr, schedule: sched });
        summary.course_holds += 1;
      }
    }

    // 2. Automated Credit-Based Service Renewals & Daily Low-Balance Reminders
    for (const sub of db.service_subscriptions || []) {
      const user = findUserById(sub.user_id);
      if (!user || sub.status === 'CANCELLED' || sub.billing_cycle === 'ONE_TIME') continue;
      if (!sub.auto_renew || !sub.next_billing_date) continue;

      const svc = (db.services_catalog || []).find((s) => s.id === sub.service_id);
      const creditCost = Math.max(1, Number(svc?.credit_cost ?? sub.credit_cost ?? 10));
      const totalAvail = Math.max(0, Number(user.service_credits || 0)) + Math.max(0, Number(user.credit_balance || 0));

      // Due for renewal?
      if (sub.status === 'ACTIVE' && sub.next_billing_date <= today) {
        const periodKey = `SUB-${sub.id}-${sub.next_billing_date}`;
        const alreadyRenewed =
          sub.last_billed_period_key === periodKey ||
          (db.service_billing_transactions || []).some((t) => t.billing_period_key === periodKey);
        if (alreadyRenewed) continue;

        if (totalAvail >= creditCost) {
          const fromSvc = Math.min(Number(user.service_credits || 0), creditCost);
          const fromWallet = creditCost - fromSvc;
          user.service_credits = Math.max(0, Number(user.service_credits || 0) - fromSvc);
          user.credit_balance = Math.max(0, Number(user.credit_balance || 0) - fromWallet);
          user.updated_at = new Date().toISOString();

          const cycleDays = cycleDaysForBillingCycle(sub.billing_cycle) || 7;
          sub.last_billed_period_key = periodKey;
          sub.next_billing_date = addDaysIso(sub.next_billing_date, cycleDays);
          sub.updated_at = new Date().toISOString();

          const svcTx = {
            id: db.counters.serviceTx++,
            tx_code: `SVTX-${1000 + db.counters.serviceTx}`,
            subscription_id: sub.id,
            user_id: user.id,
            service_id: sub.service_id,
            billing_period_key: periodKey,
            tx_type: 'SERVICE_RENEWAL',
            credits_charged: creditCost,
            from_service_credits: fromSvc,
            from_credit_balance: fromWallet,
            amount_pkr: creditCost * getCreditRatePkr(),
            status: 'VERIFIED',
            note: `Auto-renewed ${sub.service_name} (${sub.billing_cycle}). Next due ${sub.next_billing_date}.`,
            created_at: new Date().toISOString()
          };
          db.service_billing_transactions.unshift(svcTx);

          recordWalletLedger({
            userId: user.id,
            accountBucket: 'SERVICE_WALLET',
            direction: 'DEBIT',
            amountPkr: svcTx.amount_pkr,
            creditsDelta: -creditCost,
            category: 'SERVICE_RENEWAL',
            referenceKey: periodKey,
            note: `Auto-renewed "${sub.service_name}" (-${creditCost} Cr).`
          });

          pushUnifiedNotification({
            userId: user.id,
            notifType: 'SERVICE_RENEWAL',
            title: `Service Renewed: ${sub.service_name}`,
            message: `${creditCost} credits deducted for your ${sub.billing_cycle.toLowerCase()} renewal. Next renewal date: ${sub.next_billing_date}.`,
            actionTab: 'services',
            createdBy: 1
          });

          emitWalletRefresh(user.id, { service_tx_code: svcTx.tx_code });
          broadcastToUser(user.id, 'service:updated', { subscription: sub, service_tx: svcTx });
          summary.service_renewals += 1;
        } else {
          // Insufficient service credits -> PAYMENT_REQUIRED hold + open obligation (no duplicate renewal charge)
          const policy = svc?.suspension_policy || 'SUSPEND_ON_DUE';
          sub.status = policy === 'IMMEDIATE_CANCEL' ? 'SUSPENDED' : 'PAYMENT_REQUIRED';
          sub.last_billed_period_key = periodKey;
          sub.grace_until_date = addDaysIso(today, Number(svc?.grace_period_days || 2));
          sub.updated_at = new Date().toISOString();

          const existingOb = (db.outstanding_obligations || []).find(
            (o) => o.obligation_type === 'SERVICE_RENEWAL' && o.reference_key === periodKey
          );
          if (!existingOb) {
            db.outstanding_obligations.unshift({
              id: db.counters.obligation++,
              user_id: user.id,
              obligation_type: 'SERVICE_RENEWAL',
              target_id: sub.id,
              reference_key: periodKey,
              amount_pkr: creditCost * getCreditRatePkr(),
              credits_due: creditCost,
              is_partial_remainder: false,
              status: 'OPEN',
              due_date: today,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            });
          }

          pushUnifiedNotification({
            userId: user.id,
            notifType: 'SERVICE_PAYMENT_REQUIRED',
            title: `Service On Hold: ${sub.service_name}`,
            message: `Renewal requires ${creditCost} credits (available: ${totalAvail}). Top up credits to automatically settle and reactivate this service.`,
            actionTab: 'services',
            requiresAction: true,
            createdBy: 1
          });

          broadcastToUser(user.id, 'service:updated', { subscription: sub });
          emitWalletRefresh(user.id, { service_hold: true });
          summary.service_holds += 1;
        }
        continue;
      }

      // Daily Low-Balance Reminder (max once per calendar date)
      const reminderHorizon = addDaysIso(today, 2);
      if (
        sub.status === 'ACTIVE' &&
        sub.next_billing_date <= reminderHorizon &&
        totalAvail < creditCost &&
        sub.last_low_balance_alert_date !== today
      ) {
        sub.last_low_balance_alert_date = today;
        sub.updated_at = new Date().toISOString();
        pushUnifiedNotification({
          userId: user.id,
          notifType: 'LOW_BALANCE_WARNING',
          title: `Low Credit Alert for ${sub.service_name}`,
          message: `Your service renews on ${sub.next_billing_date} (${creditCost} credits needed), and your balance is currently ${totalAvail} credits. Top up to avoid interruption.`,
          actionTab: 'services',
          requiresAction: true,
          createdBy: 1
        });
        summary.low_balance_alerts += 1;
      }
    }

    const runLog = {
      id: db.counters.billingRun++,
      run_code: `BRUN-${1000 + db.counters.billingRun}`,
      trigger_source: summary.trigger_source,
      status: 'COMPLETED',
      summary_json: summary,
      started_at: startedAt,
      completed_at: new Date().toISOString()
    };
    db.billing_job_runs.unshift(runLog);
    if (db.billing_job_runs.length > 100) db.billing_job_runs.length = 100;

    if (
      summary.course_deductions > 0 ||
      summary.course_holds > 0 ||
      summary.service_renewals > 0 ||
      summary.service_holds > 0 ||
      summary.low_balance_alerts > 0 ||
      triggerSource !== 'SCHEDULER'
    ) {
      recordSystemActivity({
        actorId: actorId || null,
        actorName: actorId ? (findUserById(actorId)?.full_name || 'Admin') : 'Billing Scheduler',
        actorRole: actorId ? 'ADMIN' : 'SYSTEM',
        eventType: 'BILLING_CYCLE_COMPLETED',
        summary: `Billing run (${triggerSource}): ${summary.course_deductions} course fees, ${summary.service_renewals} service renewals, ${summary.course_holds + summary.service_holds} holds.`,
        metadata: summary
      });
    }

    persistCmsState();
    broadcastToRole('ADMIN', 'admin:billing_run', { run: runLog });
    return { skipped: false, run: runLog, summary };
  } finally {
    isBillingCycleRunning = false;
  }
}

export function startBackgroundBillingScheduler() {
  if (schedulerTimer) return;
  const intervalMs = Math.max(60_000, Number(process.env.BILLING_INTERVAL_MS || 5 * 60 * 1000));
  schedulerTimer = setInterval(() => {
    try {
      runBillingCycle({ triggerSource: 'SCHEDULER' });
    } catch (err) {
      console.error('[TGI Billing Scheduler] Non-fatal cycle error:', err.message);
    }
  }, intervalMs);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

export function sanitizeServiceCatalogInput(body, existing = null) {
  const name = sanitizeText(body?.name ?? existing?.name, 160);
  const creditCost = Number.parseInt(String(body?.credit_cost ?? existing?.credit_cost ?? 0), 10);
  const pricePkrInput = Number.parseInt(String(body?.price_pkr ?? existing?.price_pkr ?? 0), 10);
  const cycle = ['DAILY', 'WEEKLY', 'MONTHLY', 'ONE_TIME'].includes(String(body?.billing_cycle || existing?.billing_cycle || '').toUpperCase())
    ? String(body?.billing_cycle || existing?.billing_cycle).toUpperCase()
    : 'MONTHLY';
  const suspensionPolicy = ['SUSPEND_ON_DUE', 'GRACE_THEN_SUSPEND', 'IMMEDIATE_CANCEL'].includes(body?.suspension_policy)
    ? body.suspension_policy
    : (existing?.suspension_policy || 'SUSPEND_ON_DUE');

  if (!name) throw new Error('Service name is required.');
  if (!Number.isFinite(creditCost) || creditCost < 1 || creditCost > 100000) {
    throw new Error('Credit cost must be between 1 and 100,000 credits.');
  }

  return {
    name,
    name_ur: sanitizeText(body?.name_ur ?? existing?.name_ur ?? '', 180),
    category: sanitizeText(body?.category ?? existing?.category ?? 'GENERAL', 60).toUpperCase() || 'GENERAL',
    description: sanitizeText(body?.description ?? existing?.description ?? '', 500),
    description_ur: sanitizeText(body?.description_ur ?? existing?.description_ur ?? '', 500),
    billing_cycle: cycle,
    credit_cost: creditCost,
    price_pkr: Number.isFinite(pricePkrInput) && pricePkrInput > 0 ? pricePkrInput : creditCost * getCreditRatePkr(),
    trial_days: Math.min(30, Math.max(0, Number.parseInt(String(body?.trial_days ?? existing?.trial_days ?? 0), 10) || 0)),
    grace_period_days: Math.min(14, Math.max(0, Number.parseInt(String(body?.grace_period_days ?? existing?.grace_period_days ?? 2), 10) || 0)),
    partial_collection_enabled: body?.partial_collection_enabled !== undefined ? Boolean(body.partial_collection_enabled) : Boolean(existing?.partial_collection_enabled),
    suspension_policy: suspensionPolicy,
    min_balance_required: Math.max(creditCost, Number.parseInt(String(body?.min_balance_required ?? existing?.min_balance_required ?? creditCost), 10) || creditCost),
    auto_renew_default: body?.auto_renew_default !== undefined ? Boolean(body.auto_renew_default) : (existing ? Boolean(existing.auto_renew_default) : cycle !== 'ONE_TIME'),
    is_active: body?.is_active !== undefined ? (body.is_active ? 1 : 0) : (existing ? existing.is_active : 1)
  };
}
