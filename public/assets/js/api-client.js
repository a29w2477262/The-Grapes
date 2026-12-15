(function () {
  const API_BASE = '/api/v1';

  async function apiRequest(path, { method = 'GET', body = null, timeoutMs = 20000 } = {}) {
    const upperMethod = String(method || 'GET').toUpperCase();
    const isIdempotentGet = upperMethod === 'GET' && body === null;
    const isMethodOverrideCandidate = upperMethod === 'PATCH' || upperMethod === 'PUT' || upperMethod === 'DELETE';
    const maxAttempts = isIdempotentGet ? 3 : (isMethodOverrideCandidate ? 2 : 1);
    const baseHeaders = { 'X-Requested-With': 'TGI-Portal' };
    if (body !== null) baseHeaders['Content-Type'] = 'application/json';

    let lastNetErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const usePostFallback = isMethodOverrideCandidate && attempt === 2;
      const effectiveMethod = usePostFallback ? 'POST' : upperMethod;
      const reqHeaders = usePostFallback
        ? { ...baseHeaders, 'X-HTTP-Method-Override': upperMethod }
        : baseHeaders;
      const requestPath = usePostFallback
        ? `${path}${path.includes('?') ? '&' : '?'}_method=${encodeURIComponent(upperMethod)}`
        : path;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const res = await fetch(`${API_BASE}${requestPath}`, {
          method: effectiveMethod,
          credentials: 'include',
          cache: effectiveMethod === 'GET' ? 'no-store' : undefined,
          headers: reqHeaders,
          body: body !== null ? JSON.stringify(body) : undefined,
          signal: controller ? controller.signal : undefined
        });
        if (timer) clearTimeout(timer);
        const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
        const isProxyBlockedMethod = !usePostFallback
          && isMethodOverrideCandidate
          && (res.status === 405 || res.status === 501 || (res.status === 403 && !contentType.includes('application/json')));
        if (isProxyBlockedMethod) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        const payload = await res.json().catch(() => ({
          success: false,
          message: res.status >= 500
            ? `Server error (${res.status}). Check Node.js logs or retry.`
            : `Unexpected server response (${res.status}).`,
          data: null,
          errors: []
        }));
        if (!res.ok || !payload.success) {
          const err = new Error(payload.message || `Request failed (${res.status})`);
          err.status = res.status;
          err.errors = payload.errors || [];
          err.data = payload.data || null;
          err.fieldErrors = payload.field_errors || payload.data?.field_errors || {};
          err.isAuthExpired = res.status === 401 && !String(path).startsWith('/auth/');
          err.isForbidden = res.status === 403;
          throw err;
        }
        return payload;
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (err && typeof err.status === 'number') {
          throw err;
        }
        lastNetErr = err;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, isMethodOverrideCandidate ? 200 : (attempt === 1 ? 350 : 900)));
          continue;
        }
      }
    }

    const isAbort = lastNetErr && lastNetErr.name === 'AbortError';
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const msg = isOffline
      ? 'Network offline: verify your internet connection and retry.'
      : isAbort
        ? `Request timed out after ${Math.round(timeoutMs / 1000)}s for ${API_BASE}${path}. Please retry.`
        : `Unable to connect to ${API_BASE}${path}. Confirm the Node.js server and HTTPS reverse proxy are active.`;
    const wrapped = new Error(msg);
    wrapped.status = 0;
    wrapped.isNetworkError = true;
    wrapped.cause = lastNetErr;
    throw wrapped;
  }

  window.TGIApi = {
    request: apiRequest,
    login: (identifier, password) => apiRequest('/auth/login', { method: 'POST', body: { identifier, password } }),
    verify2fa: (challenge_id, code) => apiRequest('/auth/verify-2fa', { method: 'POST', body: { challenge_id, code } }),
    sendSignupOtp: (data) => apiRequest('/auth/signup-otp/send', { method: 'POST', body: data }),
    verifySignupOtp: (data) => apiRequest('/auth/signup-otp/verify', { method: 'POST', body: data }),
    updateTwoFactor: (enabled, channel) => apiRequest('/auth/two-factor', { method: 'PATCH', body: { enabled, channel } }),
    logout: () => apiRequest('/auth/logout', { method: 'POST' }),
    me: () => apiRequest('/auth/me'),
    bootstrapStatus: () => apiRequest('/auth/bootstrap-status'),
    claimAccount: (identifier, password) => apiRequest('/auth/claim-account', { method: 'POST', body: { identifier, password } }),
    forgotPassword: (identifier) => apiRequest('/auth/forgot-password', { method: 'POST', body: { identifier } }),
    resetPassword: (identifier, code, new_password) =>
      apiRequest('/auth/reset-password', { method: 'POST', body: { identifier, code, new_password } }),
    getCourses: () => apiRequest('/courses'),
    validateReferral: (code, role) => apiRequest('/referrals/validate', { method: 'POST', body: { code, role } }),
    registerAdmission: (data) => apiRequest('/admissions/register', { method: 'POST', body: data }),
    verifyCertificate: (code) => apiRequest(`/certificates/verify?code=${encodeURIComponent(code)}`),
    submitNewsletter: (email) => apiRequest('/public/newsletter', { method: 'POST', body: { email } }),
    submitContact: (data) => apiRequest('/public/contact', { method: 'POST', body: data }),
    getPaymentMethods: () => apiRequest('/payments/methods'),
    checkoutFee: (data) => apiRequest('/payments/checkout', { method: 'POST', body: data }),
    getPublicSiteConfig: () => apiRequest('/public/site-config'),

    // Student
    studentDashboard: () => apiRequest('/student/dashboard'),
    studentUpdateProfile: (data) => apiRequest('/student/profile', { method: 'PATCH', body: data }),
    studentUploadFile: (file_name, content_base64) =>
      apiRequest('/student/uploads', { method: 'POST', body: { file_name, content_base64 } }),
    studentSubmitAssignment: (moduleId, data) =>
      apiRequest(`/student/assignments/${moduleId}/submit`, {
        method: 'POST',
        body: typeof data === 'string' ? { file_name: data } : (data || {})
      }),
    studentLectureProgress: (lectureId, watched_seconds) =>
      apiRequest(`/student/lectures/${lectureId}/progress`, { method: 'POST', body: { watched_seconds } }),
    studentPauseEnrollment: (id, reason) =>
      apiRequest(`/student/enrollments/${id}/pause`, { method: 'POST', body: { reason } }),
    studentResumeEnrollment: (id) =>
      apiRequest(`/student/enrollments/${id}/resume`, { method: 'POST', body: {} }),
    studentBookBatch: (batchId) =>
      apiRequest(`/student/upcoming/${batchId}/book`, { method: 'POST', body: {} }),
    studentApplyJob: (id, note) =>
      apiRequest(`/student/jobs/${id}/apply`, { method: 'POST', body: { note } }),
    submitReview: (data) => apiRequest('/student/reviews', { method: 'POST', body: data }),
    studentTopup: (data) => apiRequest('/student/wallet/topup', { method: 'POST', body: data }),
    studentRedeemCode: (code) => apiRequest('/student/redeem-code', { method: 'POST', body: { code } }),
    studentWithdraw: (credits, payout_details) =>
      apiRequest('/student/withdraw', { method: 'POST', body: { credits, payout_details } }),
    studentHourlyUsage: (data) => apiRequest('/student/credits/hourly-use', { method: 'POST', body: data }),
    studentShareCredits: (data) => apiRequest('/student/credits/transfer', { method: 'POST', body: data }),

    // Notifications (Students, Agents & Admin)
    getNotifications: () => apiRequest('/notifications'),
    markNotificationRead: (id) => apiRequest(`/notifications/${id}/read`, { method: 'POST', body: {} }),
    markAllNotificationsRead: () => apiRequest('/notifications/read-all', { method: 'POST', body: {} }),

    // Shared Tickets
    getTickets: () => apiRequest('/tickets'),
    createTicket: (data) => apiRequest('/tickets', { method: 'POST', body: data }),
    replyTicket: (id, message) => apiRequest(`/tickets/${id}/reply`, { method: 'POST', body: { message } }),
    adminUpdateTicketStatus: (id, status) => apiRequest(`/tickets/${id}/status`, { method: 'PATCH', body: { status } }),

    // Agent
    agentDashboard: () => apiRequest('/agent/dashboard'),
    agentActivatePkg: (package_id) => apiRequest('/agent/target-packages/activate', { method: 'POST', body: { package_id } }),
    agentTopup: (data) => apiRequest('/agent/wallet/topup', { method: 'POST', body: data }),
    agentUpdateBanking: (data) => apiRequest('/agent/banking', { method: 'PATCH', body: data }),
    agentUpdateProfile: (data) => apiRequest('/agent/profile', { method: 'PATCH', body: data }),
    agentWithdraw: (credits, payout_details) =>
      apiRequest('/agent/withdraw', { method: 'POST', body: { credits, payout_details } }),

    // Faculty
    facultyDashboard: () => apiRequest('/faculty/dashboard'),
    facultyCreateModule: (data) => apiRequest('/faculty/modules', { method: 'POST', body: data }),
    facultyDeleteModule: (id) => apiRequest(`/faculty/modules/${id}`, { method: 'DELETE' }),
    facultyGradeSubmission: (id, score) => apiRequest(`/faculty/submissions/${id}/grade`, { method: 'POST', body: { score } }),

    // Admin
    adminOverview: () => apiRequest('/admin/overview'),
    adminGetProfile: () => apiRequest('/admin/profile'),
    adminUpdateProfile: (data) => apiRequest('/admin/profile', { method: 'PATCH', body: data }),
    adminGetSiteConfig: () => apiRequest('/admin/site-config'),
    adminUpdateSiteConfig: (data) => apiRequest('/admin/site-config', { method: 'PATCH', body: data }),
    adminGetIntegrations: () => apiRequest('/admin/integrations'),
    adminUpdateIntegrations: (data) => apiRequest('/admin/integrations', { method: 'PATCH', body: data }),
    adminApproveUser: (id) => apiRequest(`/admin/verifications/${id}/approve`, { method: 'POST', body: {} }),
    adminRejectUser: (id) => apiRequest(`/admin/verifications/${id}/reject`, { method: 'POST', body: {} }),
    adminUpdateUser: (id, data) => apiRequest(`/admin/users/${id}`, { method: 'PATCH', body: data }),
    adminResetUserSecurity: (id, action) => apiRequest(`/admin/users/${id}/reset-security`, { method: 'POST', body: { action } }),
    adminIssueResetCode: (id) => apiRequest(`/admin/users/${id}/reset-code`, { method: 'POST', body: {} }),
    adminAdjustCredits: (id, delta, note) => apiRequest(`/admin/users/${id}/credits`, { method: 'POST', body: { delta, note } }),
    adminSetUserStatus: (id, status) => apiRequest(`/admin/users/${id}/status`, { method: 'PATCH', body: { status } }),
    adminMasterCreditAction: (data) => apiRequest('/admin/credits/master-action', { method: 'POST', body: data }),
    adminDownloadExport: async (dataset, format) => {
      const url = `${API_BASE}/admin/export/${encodeURIComponent(dataset)}?format=${encodeURIComponent(format)}`;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
      let res;
      try {
        res = await fetch(url, {
          credentials: 'include',
          headers: { 'X-Requested-With': 'TGI-Portal' },
          signal: controller ? controller.signal : undefined
        });
      } catch (err) {
        if (timer) clearTimeout(timer);
        throw new Error(err?.name === 'AbortError' ? 'Export download timed out. Please retry.' : `Unable to connect to ${url}. Confirm the Node.js server is active.`);
      }
      if (timer) clearTimeout(timer);
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.message || `Export failed (${res.status})`);
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const match = disp.match(/filename="?([^";]+)"?/i);
      const filename = match ? match[1] : `tgi_${dataset}.${format}`;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      return { filename };
    },
    adminUpdateEnrollment: (id, data) => apiRequest(`/admin/enrollments/${id}`, { method: 'PATCH', body: data }),
    adminCreateCourse: (data) => apiRequest('/admin/courses', { method: 'POST', body: data }),
    adminUpdateCourse: (id, data) => apiRequest(`/admin/courses/${id}`, { method: 'PATCH', body: data }),
    adminCreatePackage: (courseId, data) => apiRequest(`/admin/courses/${courseId}/packages`, { method: 'POST', body: data }),
    adminUpdatePackage: (id, data) => apiRequest(`/admin/packages/${id}`, { method: 'PATCH', body: data }),
    adminDeletePackage: (id) => apiRequest(`/admin/packages/${id}`, { method: 'DELETE' }),
    adminReviewModeration: (id, is_published) => apiRequest(`/admin/reviews/${id}`, { method: 'PATCH', body: { is_published } }),
    adminAddPaymentMethod: (data) => apiRequest('/admin/payment-methods', { method: 'POST', body: data }),
    adminUpdatePaymentMethod: (id, data) => apiRequest(`/admin/payment-methods/${id}`, { method: 'PATCH', body: data }),
    adminDeletePaymentMethod: (id, permanent = false) =>
      apiRequest(`/admin/payment-methods/${id}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' }),
    adminCreateLecture: (data) => apiRequest('/admin/lectures', { method: 'POST', body: data }),
    adminUpdateLecture: (id, data) => apiRequest(`/admin/lectures/${id}`, { method: 'PATCH', body: data }),
    adminDeleteLecture: (id) => apiRequest(`/admin/lectures/${id}`, { method: 'DELETE' }),
    adminUploadFile: (file_name, content_base64) => apiRequest('/admin/uploads', { method: 'POST', body: { file_name, content_base64 } }),
    adminListMedia: () => apiRequest('/admin/media'),
    adminCreateMedia: (data) => apiRequest('/admin/media', { method: 'POST', body: data }),
    adminUpdateMedia: (id, data) => apiRequest(`/admin/media/${id}`, { method: 'PATCH', body: data }),
    adminDeleteMedia: (id) => apiRequest(`/admin/media/${id}`, { method: 'DELETE' }),
    adminCreateBatch: (data) => apiRequest('/admin/upcoming-batches', { method: 'POST', body: data }),
    adminUpdateBatch: (id, data) => apiRequest(`/admin/upcoming-batches/${id}`, { method: 'PATCH', body: data }),
    adminDeleteBatch: (id) => apiRequest(`/admin/upcoming-batches/${id}`, { method: 'DELETE' }),
    adminCreateUpdate: (data) => apiRequest('/admin/updates', { method: 'POST', body: data }),
    adminUpdateAnnouncement: (id, data) => apiRequest(`/admin/updates/${id}`, { method: 'PATCH', body: data }),
    adminDeleteUpdate: (id) => apiRequest(`/admin/updates/${id}`, { method: 'DELETE' }),
    adminCreateTargetPackage: (data) => apiRequest('/admin/target-packages', { method: 'POST', body: data }),
    adminUpdateTargetPackage: (id, data) => apiRequest(`/admin/target-packages/${id}`, { method: 'PATCH', body: data }),
    adminDeleteTargetPackage: (id) => apiRequest(`/admin/target-packages/${id}`, { method: 'DELETE' }),
    adminUpdateAgentTerms: (id, data) => apiRequest(`/admin/agents/${id}/terms`, { method: 'PATCH', body: data }),
    adminPayoutAgentSalary: (id) => apiRequest(`/admin/agents/${id}/payout-salary`, { method: 'POST', body: {} }),
    adminSendNotification: (data) => apiRequest('/admin/notifications', { method: 'POST', body: data }),
    adminCreateJob: (data) => apiRequest('/admin/jobs', { method: 'POST', body: data }),
    adminUpdateJob: (id, data) => apiRequest(`/admin/jobs/${id}`, { method: 'PATCH', body: data }),
    adminDeleteJob: (id) => apiRequest(`/admin/jobs/${id}`, { method: 'DELETE' }),
    adminUpdateJobApplication: (id, status) => apiRequest(`/admin/job-applications/${id}`, { method: 'PATCH', body: { status } }),
    adminReviewTx: (id, approve) => apiRequest(`/admin/transactions/${id}/review`, { method: 'POST', body: { approve } }),
    adminUpdateSettings: (data) => apiRequest('/admin/settings', { method: 'PATCH', body: data }),
    adminCreateRefCode: (data) => apiRequest('/admin/referral-codes', { method: 'POST', body: data }),
    adminToggleRefCode: (id, is_active) => apiRequest(`/admin/referral-codes/${id}`, { method: 'PATCH', body: { is_active } }),
    adminDeleteRefCode: (id) => apiRequest(`/admin/referral-codes/${id}`, { method: 'DELETE' }),
    adminAddFaculty: (data) => apiRequest('/admin/faculty', { method: 'POST', body: data }),
    adminDeleteFaculty: (id) => apiRequest(`/admin/faculty/${id}`, { method: 'DELETE' }),
    adminIssueCertificate: (data) => apiRequest('/admin/certificates', { method: 'POST', body: data }),
    adminToggleCertificate: (id, status) => apiRequest(`/admin/certificates/${id}`, { method: 'PATCH', body: { status } }),

    // Separated Wallets, 2-Week Advance Course Enrollment & Credit Services
    getWalletSummary: (userId) => apiRequest(userId ? `/wallet/summary?user_id=${encodeURIComponent(userId)}` : '/wallet/summary'),
    getAdvanceCourseQuote: (courseId, packageId) =>
      apiRequest(`/courses/advance-quote?course_id=${encodeURIComponent(courseId)}&package_id=${encodeURIComponent(packageId || '')}`),
    advanceEnrollCourse: (data) => apiRequest('/student/courses/advance-enroll', { method: 'POST', body: data }),
    getServicesCatalog: (all = false) => apiRequest(`/services/catalog${all ? '?all=1' : ''}`),
    previewService: (id) => apiRequest(`/services/${encodeURIComponent(id)}/preview`),
    activateService: (id) => apiRequest(`/services/${encodeURIComponent(id)}/activate`, { method: 'POST', body: {} }),
    cancelServiceSubscription: (subId) => apiRequest(`/services/subscriptions/${encodeURIComponent(subId)}/cancel`, { method: 'POST', body: {} }),
    getMySubscriptions: (userId) => apiRequest(userId ? `/services/my-subscriptions?user_id=${encodeURIComponent(userId)}` : '/services/my-subscriptions'),
    adminListServices: () => apiRequest('/admin/services'),
    adminCreateService: (data) => apiRequest('/admin/services', { method: 'POST', body: data }),
    adminUpdateService: (id, data) => apiRequest(`/admin/services/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminDeleteService: (id) => apiRequest(`/admin/services/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    adminTriggerBillingRun: (asOfDate) => apiRequest('/admin/billing/run-now', { method: 'POST', body: asOfDate ? { as_of_date: asOfDate } : {} }),

    // Live Chat, Notifications Summary, WhatsApp Widget & Chatbot
    uploadChatAttachment: (file_name, file_base64) => apiRequest('/chat/uploads', { method: 'POST', body: { file_name, file_base64 } }),
    getChatConversations: (params = {}) => {
      const qs = new URLSearchParams();
      if (params.status) qs.set('status', params.status);
      if (params.role) qs.set('role', params.role);
      if (params.q) qs.set('q', params.q);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return apiRequest(`/chat/conversations${suffix}`);
    },
    createChatConversation: (data) => apiRequest('/chat/conversations', { method: 'POST', body: data }),
    getChatMessages: (convId) => apiRequest(`/chat/conversations/${encodeURIComponent(convId)}/messages`),
    sendChatMessage: (convId, data) => apiRequest(`/chat/conversations/${encodeURIComponent(convId)}/messages`, { method: 'POST', body: data }),
    markChatRead: (convId) => apiRequest(`/chat/conversations/${encodeURIComponent(convId)}/read`, { method: 'POST', body: {} }),
    updateChatConversation: (convId, data) => apiRequest(`/chat/conversations/${encodeURIComponent(convId)}`, { method: 'PATCH', body: data }),
    convertChatToTicket: (convId, data = {}) => apiRequest(`/chat/conversations/${encodeURIComponent(convId)}/convert-ticket`, { method: 'POST', body: data }),
    getNotificationSummary: (params = {}) => {
      const qs = new URLSearchParams();
      if (params.category) qs.set('category', params.category);
      if (params.unread_only) qs.set('unread_only', '1');
      return apiRequest(`/notifications/summary${qs.toString() ? `?${qs.toString()}` : ''}`);
    },
    getSupportWidgetConfig: () => apiRequest('/support/widget-config'),
    askChatbot: (data) => apiRequest('/support/chatbot', { method: 'POST', body: data }),
    adminGetChatbotFaqs: () => apiRequest('/admin/chatbot-faqs'),
    adminCreateChatbotFaq: (data) => apiRequest('/admin/chatbot-faqs', { method: 'POST', body: data }),
    adminUpdateChatbotFaq: (id, data) => apiRequest(`/admin/chatbot-faqs/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminDeleteChatbotFaq: (id) => apiRequest(`/admin/chatbot-faqs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    adminLiveOps: () => apiRequest('/admin/live-ops'),

    // Public Campaigns, Promotions & Feature Config
    getPublicCampaigns: (page = 'home') => apiRequest(`/public/campaigns?page=${encodeURIComponent(page)}`),
    evaluatePromo: (data) => apiRequest('/promotions/evaluate', { method: 'POST', body: data }),

    // Admin System Migrations & Schema Inspector
    adminGetSchemaHealth: () => apiRequest('/admin/system/schema'),
    adminRunMigrations: () => apiRequest('/admin/system/migrations/run', { method: 'POST', body: {} }),

    // Admin Backup & Restore Center
    adminListBackups: () => apiRequest('/admin/backups'),
    adminCreateBackup: (data) => apiRequest('/admin/backups', { method: 'POST', body: data }),
    adminVerifyBackup: (id) => apiRequest(`/admin/backups/${encodeURIComponent(id)}/verify`, { method: 'POST', body: {} }),
    adminRestoreBackup: (id, data) => apiRequest(`/admin/backups/${encodeURIComponent(id)}/restore`, { method: 'POST', body: data }),
    adminDeleteBackup: (id, confirm_delete = true) => apiRequest(`/admin/backups/${encodeURIComponent(id)}?confirm=${confirm_delete ? '1' : '0'}`, { method: 'DELETE', body: { confirm: Boolean(confirm_delete) } }),
    adminUpdateBackupSchedule: (data) => apiRequest('/admin/backups/schedule', { method: 'PATCH', body: data }),
    adminDownloadBackup: async (id) => {
      const url = `${API_BASE}/admin/backups/${encodeURIComponent(id)}/download`;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
      let res;
      try {
        res = await fetch(url, {
          credentials: 'include',
          headers: { 'X-Requested-With': 'TGI-Portal' },
          signal: controller ? controller.signal : undefined
        });
      } catch (err) {
        if (timer) clearTimeout(timer);
        throw new Error(err?.name === 'AbortError' ? 'Backup download timed out. Please retry.' : `Unable to connect to ${url}. Confirm the Node.js server is active.`);
      }
      if (timer) clearTimeout(timer);
      if (!res.ok) {
        const p = await res.json().catch(() => ({}));
        throw new Error(p.message || `Backup download failed (${res.status}).`);
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const m = disp.match(/filename="?([^";]+)"?/i);
      const filename = m ? m[1] : `tgi-backup-${id}.json`;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      return { filename };
    },

    // Admin 6-Stage Safe Website Update Center
    adminGetUpdateStatus: () => apiRequest('/admin/updates/status'),
    adminRunUpdatePrecheck: () => apiRequest('/admin/updates/precheck', { method: 'POST', body: {} }),
    adminCreatePreUpdateBackup: (target_version) => apiRequest('/admin/updates/pre-backup', { method: 'POST', body: { target_version } }),
    adminStageUpdate: (data) => apiRequest('/admin/updates/stage', { method: 'POST', body: data }),
    adminRunUpdateMigrate: (stage_id) => apiRequest('/admin/updates/migrate', { method: 'POST', body: { stage_id } }),
    adminRunUpdateHealthCheck: () => apiRequest('/admin/updates/health-check', { method: 'POST', body: {} }),
    adminActivateUpdate: (data = {}) => apiRequest('/admin/updates/activate', { method: 'POST', body: data }),
    adminRollbackUpdate: (confirm_rollback = true, reason = '') => apiRequest('/admin/updates/rollback', { method: 'POST', body: { confirm_rollback: Boolean(confirm_rollback), reason } }),
    adminToggleMaintenance: (data) => apiRequest('/admin/updates/maintenance', { method: 'PATCH', body: data }),

    // Admin Mobile App & API Management
    adminGetApiOverview: () => apiRequest('/admin/api/overview'),
    adminCreateApiKey: (data) => apiRequest('/admin/api/keys', { method: 'POST', body: data }),
    adminUpdateApiKey: (id, data) => apiRequest(`/admin/api/keys/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminRotateApiKey: (id) => apiRequest(`/admin/api/keys/${encodeURIComponent(id)}/rotate`, { method: 'POST', body: {} }),
    adminDeleteApiKey: (id) => apiRequest(`/admin/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    adminUpdateApiConfig: (data) => apiRequest('/admin/api/config', { method: 'PATCH', body: data }),
    adminRevokeDevice: (id) => apiRequest(`/admin/api/devices/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: {} }),
    getMobileApiDocs: () => apiRequest('/mobile/docs'),

    // Admin Email SMTP & OTP Configuration
    adminGetEmailSettings: () => apiRequest('/admin/email-settings'),
    adminGetEmailDiagnostics: () => apiRequest('/admin/email-settings/diagnostics'),
    adminUpdateEmailSettings: (data) => apiRequest('/admin/email-settings', { method: 'PATCH', body: data }),
    adminVerifySmtp: () => apiRequest('/admin/email-settings/test-connection', { method: 'POST', body: {} }),
    adminSendTestEmail: (to) => apiRequest('/admin/email-settings/test-send', { method: 'POST', body: { to } }),
    adminGetEmailLogs: () => apiRequest('/admin/email-logs'),
    adminGetOtpSettings: () => apiRequest('/admin/otp-settings'),
    adminUpdateOtpSettings: (data) => apiRequest('/admin/otp-settings', { method: 'PATCH', body: data }),
    adminSendTestOtp: (data) => apiRequest('/admin/otp-settings/test-send', { method: 'POST', body: data }),

    // Admin Announcement Bars, Promotions & Popups
    adminListAnnouncementBars: () => apiRequest('/admin/announcement-bars'),
    adminCreateAnnouncementBar: (data) => apiRequest('/admin/announcement-bars', { method: 'POST', body: data }),
    adminUpdateAnnouncementBar: (id, data) => apiRequest(`/admin/announcement-bars/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminDeleteAnnouncementBar: (id) => apiRequest(`/admin/announcement-bars/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    adminListPromotions: () => apiRequest('/admin/promotions'),
    adminCreatePromotion: (data) => apiRequest('/admin/promotions', { method: 'POST', body: data }),
    adminUpdatePromotion: (id, data) => apiRequest(`/admin/promotions/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminArchivePromotion: (id) => apiRequest(`/admin/promotions/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestorePromotion: (id) => apiRequest(`/admin/promotions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminDeletePromotion: (id) => apiRequest(`/admin/promotions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    adminListPopups: () => apiRequest('/admin/popups'),
    adminCreatePopup: (data) => apiRequest('/admin/popups', { method: 'POST', body: data }),
    adminUpdatePopup: (id, data) => apiRequest(`/admin/popups/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminDeletePopup: (id) => apiRequest(`/admin/popups/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Admin UI Preferences, Dashboard Configurator, RBAC, Security Audit & Demo Cleanup
    adminGetUiPreferences: () => apiRequest('/admin/ui-preferences'),
    adminUpdateUiPreferences: (data) => apiRequest('/admin/ui-preferences', { method: 'PATCH', body: data }),
    adminGetDashboardConfigs: () => apiRequest('/admin/dashboard-configs'),
    adminUpdateDashboardConfig: (role, data) => apiRequest(`/admin/dashboard-configs/${encodeURIComponent(role)}`, { method: 'PATCH', body: data }),
    adminGetRbacRoles: () => apiRequest('/admin/rbac/roles'),
    adminCreateRbacRole: (data) => apiRequest('/admin/rbac/roles', { method: 'POST', body: data }),
    adminUpdateRbacRole: (key, data) => apiRequest(`/admin/rbac/roles/${encodeURIComponent(key)}`, { method: 'PATCH', body: data }),
    adminAssignUserRole: (id, admin_role_key) => apiRequest(`/admin/rbac/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: { admin_role_key } }),
    adminGetSecurityAudit: () => apiRequest('/admin/security/audit'),
    adminPreviewDemoRecords: () => apiRequest('/admin/demo-records/preview'),
    adminCleanupDemoRecords: (data) => apiRequest('/admin/demo-records/cleanup', { method: 'POST', body: data }),

    // Hero Section CMS
    getPublicHero: () => apiRequest('/public/hero'),
    adminGetHero: () => apiRequest('/admin/hero'),
    adminUpdateHeroSettings: (data) => apiRequest('/admin/hero/settings', { method: 'PATCH', body: data }),
    adminCreateHeroSlide: (data) => apiRequest('/admin/hero/slides', { method: 'POST', body: data }),
    adminUpdateHeroSlide: (id, data) => apiRequest(`/admin/hero/slides/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminArchiveHeroSlide: (id) => apiRequest(`/admin/hero/slides/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreHeroSlide: (id) => apiRequest(`/admin/hero/slides/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminRestoreHeroVersion: (id) => apiRequest(`/admin/hero/versions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),

    // Private Media, Lectures, Permissions, Streaming, Ratings & Comments
    getAccessibleMediaLibrary: () => apiRequest('/media/library'),
    getMediaStreamUrl: (kind, id) => `${API_BASE}/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/stream`,
    getMediaDownloadUrl: (kind, id) => `${API_BASE}/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/download`,
    rateMediaItem: (kind, id, rating) => apiRequest(`/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/rating`, { method: 'POST', body: { rating } }),
    getMediaComments: (kind, id) => apiRequest(`/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/comments`),
    postMediaComment: (kind, id, body, parent_id = null) =>
      apiRequest(`/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/comments`, { method: 'POST', body: { body, parent_id } }),
    updateMediaComment: (kind, id, commentId, data) =>
      apiRequest(`/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: 'PATCH', body: data }),
    deleteMediaComment: (kind, id, commentId) =>
      apiRequest(`/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' }),
    adminListMediaLibrary: () => apiRequest('/admin/media-library'),
    adminCreatePrivateMedia: (data) => apiRequest('/admin/media-library', { method: 'POST', body: data }),
    adminUpdatePrivateMedia: (id, data) => apiRequest(`/admin/media-library/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminCreatePrivateLecture: (data) => apiRequest('/admin/lectures/create', { method: 'POST', body: data }),
    adminUpdatePrivateLecture: (id, data) => apiRequest(`/admin/lectures/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminGetMediaPermissions: (kind, id) => apiRequest(`/admin/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/permissions`),
    adminSaveMediaPermissions: (kind, id, data) => apiRequest(`/admin/media/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/permissions`, { method: 'POST', body: data }),
    adminDeleteMediaGrant: (grantId) => apiRequest(`/admin/media-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' }),
    adminGetMediaAccessLogs: () => apiRequest('/admin/media-access-logs'),

    // Courses & Packages Full Lifecycle
    adminUpdateCourseDetails: (id, data) => apiRequest(`/admin/courses/${encodeURIComponent(id)}/details`, { method: 'PATCH', body: data }),
    adminArchiveCourse: (id) => apiRequest(`/admin/courses/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreCourse: (id) => apiRequest(`/admin/courses/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminDeleteCourse: (id) => apiRequest(`/admin/courses/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    adminArchivePackage: (id) => apiRequest(`/admin/packages/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestorePackage: (id) => apiRequest(`/admin/packages/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),

    // Employers, Jobs, Eligibility & Interviews
    getPublicJobs: (q = '') => apiRequest(`/public/jobs${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    applyPublicOrStudentJob: (id, data) => apiRequest(`/public/jobs/${encodeURIComponent(id)}/apply`, { method: 'POST', body: data }),
    getStudentInterviews: () => apiRequest('/student/interviews'),
    adminGetRecruitmentOverview: () => apiRequest('/admin/recruitment/overview'),
    adminListEmployers: () => apiRequest('/admin/employers'),
    adminCreateEmployer: (data) => apiRequest('/admin/employers', { method: 'POST', body: data }),
    adminUpdateEmployer: (id, data) => apiRequest(`/admin/employers/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminUpdateRecruitmentApp: (id, data) => apiRequest(`/admin/jobs/applications/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminScheduleInterview: (data) => apiRequest('/admin/interviews', { method: 'POST', body: data }),
    adminUpdateInterview: (id, data) => apiRequest(`/admin/interviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),

    // Users, Services, Seminars, Scholarships, CRM, Policies, History & Audit
    adminUpdateUserProfile: (id, data) => apiRequest(`/admin/users/${encodeURIComponent(id)}/profile-update`, { method: 'PATCH', body: data }),
    adminArchiveUser: (id) => apiRequest(`/admin/users/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreUser: (id) => apiRequest(`/admin/users/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminArchiveService: (id) => apiRequest(`/admin/services/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreService: (id) => apiRequest(`/admin/services/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminUpdateSeminar: (id, data) => apiRequest(`/admin/seminars/${encodeURIComponent(id)}`, { method: 'PATCH', body: data }),
    adminArchiveSeminar: (id) => apiRequest(`/admin/seminars/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreSeminar: (id) => apiRequest(`/admin/seminars/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminArchiveScholarship: (id) => apiRequest(`/admin/scholarships/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreScholarship: (id) => apiRequest(`/admin/scholarships/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminArchiveLead: (id) => apiRequest(`/admin/leads/${encodeURIComponent(id)}/archive`, { method: 'POST', body: {} }),
    adminRestoreLead: (id) => apiRequest(`/admin/leads/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} }),
    adminCreatePolicy: (data) => apiRequest('/admin/policies', { method: 'POST', body: data }),
    adminArchivePolicy: (code) => apiRequest(`/admin/policies/${encodeURIComponent(code)}/archive`, { method: 'POST', body: {} }),
    adminRestorePolicy: (code) => apiRequest(`/admin/policies/${encodeURIComponent(code)}/restore`, { method: 'POST', body: {} }),
    adminRestorePolicyVersion: (code, version_index = 0) => apiRequest(`/admin/policies/${encodeURIComponent(code)}/restore-version`, { method: 'POST', body: { version_index } }),
    adminGetHistoryLogs: (params = {}) => {
      const qs = new URLSearchParams();
      if (params.q) qs.set('q', params.q);
      if (params.table) qs.set('table', params.table);
      return apiRequest(`/admin/history/logs${qs.toString() ? `?${qs.toString()}` : ''}`);
    },
    adminAnnotateHistoryLog: (id, note) => apiRequest(`/admin/history/logs/${encodeURIComponent(id)}/annotate`, { method: 'POST', body: { note } })
  };

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });
  }

  function trPhrase(text) {
    return window.TGI_I18N ? window.TGI_I18N.translatePhrase(text) : String(text || '');
  }

  function extractYoutubeId(url) {
    const raw = String(url || '').trim();
    const m = raw.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : '';
  }

  function renderTicketsList({ container, tickets, isAdmin, onReload }) {
    if (!container) return;
    container.textContent = '';
    if (!tickets || !tickets.length) {
      container.appendChild(el('div', 'p-4 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', trPhrase('No support tickets opened yet.')));
      return;
    }
    for (const t of tickets) {
      const card = el('div', 'p-4 rounded-md border border-light-outline-variant bg-light-surface-container-lowest flex flex-col gap-3');
      const head = el('div', 'flex flex-wrap items-center justify-between gap-2');
      const left = el('div');
      left.appendChild(el('div', 'font-title text-title-md text-light-on-surface', `${t.ticket_code} • ${t.subject}`));
      left.appendChild(el('div', 'text-label-sm text-light-on-surface-variant', `${t.category} • ${t.priority}${isAdmin ? ` • ${t.user_name} (${t.user_static_id})` : ''}`));
      const right = el('div', 'flex items-center gap-2');
      const badgeClass = t.status === 'RESOLVED' || t.status === 'CLOSED'
        ? 'bg-success-container text-on-success-container'
        : t.status === 'IN_PROGRESS'
          ? 'bg-warning-container text-on-warning-container'
          : 'bg-light-primary-container text-light-on-primary-container';
      right.appendChild(el('span', `px-2.5 py-0.5 rounded-full text-label-sm font-label ${badgeClass}`, trPhrase(t.status)));
      if (isAdmin) {
        const stSel = document.createElement('select');
        stSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';
        ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'WAITING_ADMIN', 'RESOLVED', 'CLOSED'].forEach((s) => {
          const opt = document.createElement('option');
          opt.value = s;
          opt.textContent = s;
          if (t.status === s) opt.selected = true;
          stSel.appendChild(opt);
        });
        stSel.addEventListener('change', async () => {
          await window.TGIApi.adminUpdateTicketStatus(t.id, stSel.value);
          if (onReload) await onReload();
        });
        right.appendChild(stSel);
      }
      head.append(left, right);
      card.appendChild(head);

      const thread = el('div', 'flex flex-col gap-1.5 pl-3 border-l-2 border-light-outline-variant');
      for (const m of (t.messages || [])) {
        const msgBox = el('div', 'p-2 rounded bg-light-surface-container-low text-body-md');
        msgBox.appendChild(el('div', 'font-label text-label-sm text-light-primary', `${m.sender_name} (${m.sender_role}) • ${new Date(m.created_at).toLocaleString()}`));
        msgBox.appendChild(el('div', 'text-light-on-surface', m.body));
        thread.appendChild(msgBox);
      }
      card.appendChild(thread);

      if (t.status !== 'CLOSED') {
        const repRow = el('div', 'flex gap-2');
        const repInput = document.createElement('input');
        repInput.type = 'text';
        repInput.placeholder = window.TGI_I18N?.getLang() === 'ur' ? 'جواب لکھیں...' : 'Write a reply...';
        repInput.className = 'flex-1 px-3 py-1.5 rounded bg-white border border-light-outline-variant text-body-md';
        const repBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm shrink-0', window.TGI_I18N?.t('btnSubmitReply', 'Send Reply') || 'Send Reply');
        repBtn.type = 'button';
        repBtn.addEventListener('click', async () => {
          const txt = repInput.value.trim();
          if (!txt) return;
          await window.TGIApi.replyTicket(t.id, txt);
          if (onReload) await onReload();
        });
        repRow.append(repInput, repBtn);
        card.appendChild(repRow);
      }
      container.appendChild(card);
    }
  }

  function renderNotificationsList({ container, badgeEl, notifications, onReload, onRespondTicket }) {
    const unread = (notifications || []).filter((n) => !n.is_read).length;
    if (badgeEl) {
      badgeEl.textContent = String(unread);
      badgeEl.classList.toggle('hidden', unread === 0);
    }
    if (!container) return;
    container.textContent = '';
    if (!notifications || !notifications.length) {
      container.appendChild(el('div', 'p-3 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No performance or inquiry notifications yet.'));
      return;
    }
    for (const n of notifications) {
      const card = el('div', `p-3.5 rounded-md border flex flex-col gap-1.5 ${n.is_read ? 'border-light-outline-variant bg-light-surface-container-low' : 'border-light-primary bg-light-primary/5'}`);
      const head = el('div', 'flex flex-wrap items-center justify-between gap-2');
      const pills = el('div', 'flex flex-wrap items-center gap-1.5');
      const typeCls = n.notif_type === 'INFO_REQUIRED' || n.notif_type === 'INQUIRY'
        ? 'bg-warning-container text-on-warning-container'
        : n.notif_type === 'PERFORMANCE'
          ? 'bg-success-container text-on-success-container'
          : 'bg-light-primary text-white';
      pills.appendChild(el('span', `px-2 py-0.5 rounded-full font-label text-[10px] ${typeCls}`, trPhrase(n.notif_type)));
      if (!n.is_read) pills.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-light-secondary text-white font-label text-[10px]', 'Unread'));
      head.appendChild(pills);
      head.appendChild(el('span', 'text-[11px] text-light-on-surface-variant', new Date(n.created_at).toLocaleString()));
      card.appendChild(head);
      card.appendChild(el('div', 'font-title text-title-md text-light-on-surface', n.title));
      card.appendChild(el('p', 'text-body-md text-light-on-surface-variant', n.message));
      const actions = el('div', 'flex flex-wrap gap-2 pt-1');
      if (!n.is_read) {
        const readBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-white font-label text-label-sm', 'Mark Read');
        readBtn.type = 'button';
        readBtn.addEventListener('click', async () => {
          await window.TGIApi.markNotificationRead(n.id);
          if (onReload) await onReload();
        });
        actions.appendChild(readBtn);
      }
      if ((n.requires_action || n.notif_type === 'INFO_REQUIRED' || n.notif_type === 'INQUIRY') && onRespondTicket) {
        const repBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white font-label text-label-sm', 'Respond via Ticket');
        repBtn.type = 'button';
        repBtn.addEventListener('click', () => onRespondTicket(n));
        actions.appendChild(repBtn);
      }
      if (actions.childNodes.length) card.appendChild(actions);
      container.appendChild(card);
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function applyPortalNavigation(role, portalNav) {
    if (!portalNav || typeof portalNav !== 'object') return;
    window.__TGI_PORTAL_NAV = { ...(window.__TGI_PORTAL_NAV || {}), ...portalNav };
    const lang = window.TGI_I18N?.getLang ? window.TGI_I18N.getLang() : 'en';

    if (role === 'STUDENT' && Array.isArray(portalNav.student_tabs)) {
      const byKey = new Map(portalNav.student_tabs.map((t) => [t.key, t]));
      let activeDisabled = false;
      let firstEnabledBtn = null;
      document.querySelectorAll('.tab-nav[data-tab]').forEach((btn) => {
        const key = btn.getAttribute('data-tab');
        const cfg = byKey.get(key);
        if (!cfg) return;
        const enabled = cfg.enabled !== false;
        btn.classList.toggle('hidden', !enabled);
        const spans = btn.querySelectorAll('span');
        const labelSpan = spans.length ? spans[spans.length - 1] : null;
        if (labelSpan) {
          labelSpan.textContent = (lang === 'ur' && cfg.label_ur) ? cfg.label_ur : (cfg.label || labelSpan.textContent);
        }
        if (enabled && !firstEnabledBtn) firstEnabledBtn = btn;
        const panel = document.getElementById(`panel-${key}`);
        if (!enabled && panel && !panel.classList.contains('hidden')) {
          panel.classList.add('hidden');
          activeDisabled = true;
        }
      });
      if (activeDisabled && firstEnabledBtn) firstEnabledBtn.click();
    }

    if (role === 'AGENT' && Array.isArray(portalNav.agent_tabs)) {
      const byKey = new Map(portalNav.agent_tabs.map((t) => [t.key, t]));
      let activeDisabled = false;
      let firstEnabledBtn = null;
      document.querySelectorAll('.agent-nav[data-agent-tab]').forEach((btn) => {
        const key = btn.getAttribute('data-agent-tab');
        const cfg = byKey.get(key);
        if (!cfg) return;
        const enabled = cfg.enabled !== false;
        btn.classList.toggle('hidden', !enabled);
        const spans = btn.querySelectorAll('span');
        const labelSpan = spans.length ? spans[spans.length - 1] : null;
        if (labelSpan) {
          labelSpan.textContent = (lang === 'ur' && cfg.label_ur) ? cfg.label_ur : (cfg.label || labelSpan.textContent);
        }
        if (enabled && !firstEnabledBtn) firstEnabledBtn = btn;
        const panel = document.getElementById(`agent-panel-${key}`);
        if (!enabled && panel && !panel.classList.contains('hidden')) {
          panel.classList.add('hidden');
          panel.classList.remove('flex');
          activeDisabled = true;
        }
      });
      if (activeDisabled && firstEnabledBtn) firstEnabledBtn.click();
    }

    if (role === 'FACULTY' && Array.isArray(portalNav.faculty_tabs)) {
      const byKey = new Map(portalNav.faculty_tabs.map((t) => [t.key, t]));
      const modCfg = byKey.get('modules');
      const healthCfg = byKey.get('health');
      const facModForm = document.getElementById('facultyModuleForm');
      if (facModForm && modCfg) facModForm.classList.toggle('hidden', modCfg.enabled === false);
      const healthMount = document.getElementById('teacherHealthFacultyMount');
      if (healthMount && healthCfg) healthMount.classList.toggle('hidden', healthCfg.enabled === false);
    }
  }

  function renderPaymentMethodInfoCard({ pm, boxId, titleId, holderId, numberId, instructionsId, copyBtnId, qrWrapId, qrImgId }) {
    const box = document.getElementById(boxId);
    if (!box || !pm) {
      if (box) box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    const typeLabel = [pm.method_type, pm.provider_name].filter(Boolean).join(' • ') || pm.title;
    setText(titleId, typeLabel);
    if (holderId) setText(holderId, pm.account_title ? `Account Title: ${pm.account_title}` : pm.title);
    const numStr = pm.account_number || pm.account_details || '';
    setText(numberId, numStr);
    const inst = pm.instructions || '';
    const instNode = document.getElementById(instructionsId);
    if (instNode) {
      instNode.textContent = inst;
      instNode.classList.toggle('hidden', !inst);
    }
    const copyBtn = document.getElementById(copyBtnId);
    if (copyBtn) {
      copyBtn.dataset.copyVal = numStr;
      if (!copyBtn.dataset.copyBound) {
        copyBtn.dataset.copyBound = '1';
        copyBtn.addEventListener('click', async () => {
          const val = copyBtn.dataset.copyVal || '';
          if (!val) return;
          try {
            await navigator.clipboard.writeText(val);
            portalToast(`Copied: ${val}`);
          } catch {
            portalToast(`Account: ${val}`);
          }
        });
      }
    }
    const qrWrap = document.getElementById(qrWrapId);
    const qrImg = document.getElementById(qrImgId);
    if (qrWrap && qrImg) {
      if (pm.qr_code_url && /^(\/uploads\/|https?:\/\/)/i.test(pm.qr_code_url)) {
        qrImg.src = pm.qr_code_url;
        qrWrap.classList.remove('hidden');
      } else {
        qrImg.removeAttribute('src');
        qrWrap.classList.add('hidden');
      }
    }
  }

  function showBanner(targetEl, msg, isError = false) {
    if (!targetEl) return;
    targetEl.classList.remove('hidden');
    targetEl.textContent = msg;
    if (isError) {
      targetEl.classList.remove('text-success', 'bg-success-container', 'text-on-success-container');
      targetEl.classList.add('text-light-error');
    } else {
      targetEl.classList.remove('text-light-error');
      targetEl.classList.add('text-success');
    }
  }

  function portalToast(msg, isError = false) {
    let toast = document.getElementById('tgiPortalToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'tgiPortalToast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.className = isError
      ? 'fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container shadow-lg text-body-md font-semibold'
      : 'fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-md border border-success bg-success-container text-on-success-container shadow-lg text-body-md font-semibold';
    toast.textContent = String(msg || '');
    toast.classList.remove('hidden');
    clearTimeout(portalToast._timer);
    portalToast._timer = setTimeout(() => toast.classList.add('hidden'), 5000);
  }

  function setText(id, val) {
    const node = document.getElementById(id);
    if (node && val !== undefined && val !== null) node.textContent = String(val);
  }

  function setVal(id, val) {
    const node = document.getElementById(id);
    if (node && val !== undefined && val !== null) node.value = String(val);
  }

  function setChk(id, val) {
    const node = document.getElementById(id);
    if (node) node.checked = Boolean(val);
  }

  function getVal(id) {
    return document.getElementById(id)?.value ?? '';
  }

  function getChk(id) {
    return Boolean(document.getElementById(id)?.checked);
  }

  function isMobilePath() {
    return window.location.pathname.toLowerCase().includes('-mobile');
  }

  function shouldPauseLiveSync() {
    if (document.hidden) return true;
    const ae = document.activeElement;
    if (ae && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ae.tagName)) return true;
    const stagedFiles = document.querySelectorAll('#stuModulesTbody input[type="file"], #stuModulesList input[type="file"]');
    for (const f of stagedFiles) {
      if (f.files && f.files.length > 0) return true;
    }
    return false;
  }

  function portalPathForRole(role, mobile = isMobilePath()) {
    if (role === 'ADMIN') return mobile ? '../admin-dashboard-mobile/AdminDashboardMobile.html' : '../admin-dashboard/AdminDashboard.html';
    if (role === 'AGENT') return mobile ? '../agent-dashboard-mobile/AgentDashboardMobile.html' : '../agent-dashboard/AgentDashboard.html';
    if (role === 'FACULTY') return mobile ? '../certificate-verification-mobile/CertificateVerificationMobile.html' : '../certificate-verification/CertificateVerification.html';
    return mobile ? '../student-dashboard-mobile/StudentDashboardMobile.html' : '../student-dashboard/StudentDashboard.html';
  }

  function wireSignOutButtons() {
    const loginDest = isMobilePath() ? '../login-mobile/LoginMobile.html' : '../login/Login.html';
    document.querySelectorAll('[data-logout], a[href*="Login"], a[href*="login"]').forEach((btn) => {
      const txt = (btn.textContent || '').toLowerCase();
      if (btn.hasAttribute('data-logout') || txt.includes('sign out') || txt.includes('logout')) {
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          await window.TGIApi.logout().catch(() => {});
          window.location.href = loginDest;
        });
      }
    });
  }

  // ── 1. LOGIN, PASSWORD RESET & FIRST-RUN CLAIM WIRING ──────────────────────
  function initLoginPage() {
    const mobile = isMobilePath();
    const form = document.getElementById('loginForm') || document.getElementById('mobLoginForm');
    if (!form) return;

    const cleanForm = form.cloneNode(true);
    form.parentNode.replaceChild(cleanForm, form);

    const idInput = cleanForm.querySelector('#loginIdInput, #mobLoginId') || cleanForm.querySelector('input[type="text"], input[type="email"]');
    const passInput = cleanForm.querySelector('#passwordInput, #mobPasswordInput') || cleanForm.querySelector('input[type="password"]');
    const feedback = cleanForm.querySelector('#roleFeedback, #mobFeedback');
    const toggleBtn = cleanForm.querySelector('#togglePassBtn');
    if (toggleBtn && passInput) {
      toggleBtn.addEventListener('click', () => {
        passInput.type = passInput.type === 'password' ? 'text' : 'password';
      });
    }

    // Mobile inline reset toggle button inside cleanForm
    const mobOpenResetBtn = cleanForm.querySelector('#mobOpenResetBtn');
    const mobResetBox = cleanForm.querySelector('#mobResetBox');
    if (mobOpenResetBtn && mobResetBox) {
      mobOpenResetBtn.addEventListener('click', () => mobResetBox.classList.toggle('hidden'));
    }

    // Host Security Banner + First-Login Admin Claim & Preview Account Claim
    window.TGIApi.bootstrapStatus().then((res) => {
      const security = res.data?.security;
      const secBanner = document.getElementById('securityModeBanner');
      if (secBanner && security) {
        secBanner.classList.remove('hidden');
        if (security.is_local_host) {
          secBanner.className = 'mt-1 px-3 py-1.5 rounded bg-success-container text-on-success-container text-label-sm font-label';
          secBanner.textContent = `Localhost / Local IP (${security.hostname}) — OTP & 2FA optional for local testing`;
        } else {
          secBanner.className = 'mt-1 px-3 py-1.5 rounded bg-warning-container text-on-warning-container text-label-sm font-label';
          secBanner.textContent = `Hosted Domain (${security.hostname}) — Full OTP & 2FA security active`;
        }
      }

      const adminSlot = document.getElementById('firstRunAdminSlot');
      const adminAcc = !res.data?.admin_claimed ? res.data?.admin_account : null;
      if (adminSlot && adminAcc) {
        adminSlot.textContent = '';
        adminSlot.className = 'p-4 rounded-md bg-warning-container/40 border-2 border-light-secondary flex flex-col gap-2.5';
        adminSlot.appendChild(el('div', 'font-title text-title-md text-light-primary', 'First-Login Admin Setup — Claim Principal Admin Account'));
        adminSlot.appendChild(el(
          'p',
          'text-body-md text-light-on-surface-variant',
          `Account: ${adminAcc.full_name} (${adminAcc.static_id} • ${adminAcc.email}). Set your Admin password once below—setup locks permanently after claiming.`
        ));

        const adminPass1 = document.createElement('input');
        adminPass1.id = 'adminClaimPasswordInput';
        adminPass1.type = 'password';
        adminPass1.minLength = 6;
        adminPass1.maxLength = 128;
        adminPass1.placeholder = 'New Admin Password (min 6 characters)';
        adminPass1.className = 'w-full px-3 py-2 rounded bg-white border border-light-outline-variant text-body-md';
        adminSlot.appendChild(adminPass1);

        const adminPass2 = document.createElement('input');
        adminPass2.type = 'password';
        adminPass2.minLength = 6;
        adminPass2.maxLength = 128;
        adminPass2.placeholder = 'Confirm Admin Password';
        adminPass2.className = 'w-full px-3 py-2 rounded bg-white border border-light-outline-variant text-body-md';
        adminSlot.appendChild(adminPass2);

        const adminClaimBtn = el('button', 'w-full py-2.5 rounded bg-light-secondary text-light-on-secondary font-label text-label-lg hover:opacity-95', 'Claim Admin Account & Sign In');
        adminClaimBtn.type = 'button';
        const adminClaimMsg = el('p', 'hidden text-body-md');
        adminSlot.appendChild(adminClaimBtn);
        adminSlot.appendChild(adminClaimMsg);

        adminClaimBtn.addEventListener('click', async () => {
          const p1 = adminPass1.value || '';
          const p2 = adminPass2.value || '';
          if (p1.length < 6 || p1.length > 128) {
            showBanner(adminClaimMsg, 'Admin password must be between 6 and 128 characters.', true);
            return;
          }
          if (p1 !== p2) {
            showBanner(adminClaimMsg, 'Passwords do not match. Please re-enter.', true);
            return;
          }
          try {
            const out = await window.TGIApi.claimAccount(adminAcc.static_id || 'ADMIN', p1);
            showBanner(adminClaimMsg, out.message, false);
            const role = out.data?.user?.role || 'ADMIN';
            window.location.href = portalPathForRole(role, mobile);
          } catch (err) {
            showBanner(adminClaimMsg, err.message, true);
          }
        });
      }

      const claimable = (res.data?.claimable_accounts || []).filter((a) => a.role !== 'ADMIN');
      if (!claimable.length) return;

      const box = el('div', 'mt-2 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
      box.id = 'firstRunClaimBox';
      box.appendChild(el('div', 'font-title text-title-md text-light-on-surface', 'Other Unclaimed Preview Accounts'));
      box.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Optional: activate an initial Student, Agent, or Faculty preview account once:'));

      const select = el('select', 'w-full px-3 py-2 rounded bg-white border border-light-outline-variant text-body-md');
      for (const acc of claimable) {
        const opt = document.createElement('option');
        opt.value = acc.static_id || acc.email;
        opt.textContent = `${acc.role}: ${acc.full_name} (${acc.static_id || acc.email})`;
        select.appendChild(opt);
      }
      box.appendChild(select);

      const claimPass = document.createElement('input');
      claimPass.type = 'password';
      claimPass.placeholder = 'Set password (min 6 characters)';
      claimPass.className = 'w-full px-3 py-2 rounded bg-white border border-light-outline-variant text-body-md';
      box.appendChild(claimPass);

      const claimBtn = el('button', 'w-full py-2 rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:opacity-95', 'Claim Password & Sign In');
      claimBtn.type = 'button';
      const claimMsg = el('p', 'hidden text-body-md');
      box.appendChild(claimBtn);
      box.appendChild(claimMsg);

      claimBtn.addEventListener('click', async () => {
        try {
          const out = await window.TGIApi.claimAccount(select.value, claimPass.value);
          showBanner(claimMsg, out.message, false);
          const role = out.data?.user?.role || 'STUDENT';
          window.location.href = portalPathForRole(role, mobile);
        } catch (err) {
          showBanner(claimMsg, err.message, true);
        }
      });

      cleanForm.parentNode.insertBefore(box, cleanForm.nextSibling);
    }).catch(() => {});

    let pending2faChallengeId = '';
    const twoFactorBox = document.getElementById('twoFactorStepBox');
    const twoFactorPrompt = document.getElementById('twoFactorPromptText');
    const twoFactorHint = document.getElementById('twoFactorSandboxHint');
    const twoFactorCodeInput = document.getElementById('twoFactorCodeInput');
    const twoFactorMsg = document.getElementById('twoFactorMsg');
    const verify2faBtn = document.getElementById('verify2faBtn');
    const cancel2faBtn = document.getElementById('cancel2faBtn');

    cleanForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await window.TGIApi.login(idInput?.value || '', passInput?.value || '');
        if (res.data?.requires_2fa) {
          pending2faChallengeId = res.data.challenge_id || '';
          if (twoFactorBox) twoFactorBox.classList.remove('hidden');
          if (twoFactorPrompt) twoFactorPrompt.textContent = res.message || `Enter the 6-digit code sent to ${res.data.masked_target || 'your device'}.`;
          if (twoFactorHint) {
            if (res.data.sandbox_code) {
              twoFactorHint.textContent = `Sandbox 2FA Code (${res.data.channel}): ${res.data.sandbox_code}`;
              twoFactorHint.classList.remove('hidden');
            } else {
              twoFactorHint.textContent = '';
              twoFactorHint.classList.add('hidden');
            }
          }
          if (twoFactorCodeInput) {
            twoFactorCodeInput.value = '';
            twoFactorCodeInput.focus();
          }
          if (twoFactorMsg) twoFactorMsg.classList.add('hidden');
          if (feedback) showBanner(feedback, res.message || 'Enter your 6-digit Two-Step Verification code below.', false);
          return;
        }
        if (feedback) showBanner(feedback, `${res.message} Redirecting...`, false);
        const dest = portalPathForRole(res.data?.user?.role, mobile);
        setTimeout(() => { window.location.href = dest; }, 300);
      } catch (err) {
        if (feedback) showBanner(feedback, err.message, true);
        if ((err.message || '').toLowerCase().includes('not yet activated')) {
          document.getElementById('adminClaimPasswordInput')?.focus();
        }
      }
    });

    verify2faBtn?.addEventListener('click', async () => {
      const code = (twoFactorCodeInput?.value || '').trim();
      if (!pending2faChallengeId || !code) {
        if (twoFactorMsg) showBanner(twoFactorMsg, 'Enter the 6-digit 2FA verification code.', true);
        return;
      }
      try {
        const out = await window.TGIApi.verify2fa(pending2faChallengeId, code);
        if (twoFactorMsg) showBanner(twoFactorMsg, `${out.message} Redirecting...`, false);
        const dest = portalPathForRole(out.data?.user?.role, mobile);
        setTimeout(() => { window.location.href = dest; }, 300);
      } catch (err) {
        if (twoFactorMsg) showBanner(twoFactorMsg, err.message, true);
      }
    });

    cancel2faBtn?.addEventListener('click', () => {
      pending2faChallengeId = '';
      twoFactorBox?.classList.add('hidden');
      if (twoFactorCodeInput) twoFactorCodeInput.value = '';
      if (twoFactorHint) {
        twoFactorHint.textContent = '';
        twoFactorHint.classList.add('hidden');
      }
      twoFactorMsg?.classList.add('hidden');
      idInput?.focus();
    });

    // Two-step Password Recovery (Desktop modal OR Mobile inline box)
    const sendBtn = document.getElementById('sendResetCodeBtn') || cleanForm.querySelector('#mobSendResetBtn');
    const confirmBtn = document.getElementById('confirmResetPassBtn') || cleanForm.querySelector('#mobConfirmResetBtn');
    const resetIdEl = document.getElementById('resetIdentifierInput') || cleanForm.querySelector('#mobResetIdentifier');
    const resetCodeEl = document.getElementById('resetCodeInput') || cleanForm.querySelector('#mobResetCodeInput');
    const resetPassEl = document.getElementById('resetNewPassInput') || cleanForm.querySelector('#mobResetNewPassInput');
    const resetMsgEl = document.getElementById('resetSentMsg') || cleanForm.querySelector('#mobResetMsg');

    sendBtn?.addEventListener('click', async () => {
      const ident = (resetIdEl?.value || idInput?.value || '').trim();
      try {
        const out = await window.TGIApi.forgotPassword(ident);
        showBanner(resetMsgEl, out.message, false);
      } catch (err) {
        showBanner(resetMsgEl, err.message, true);
      }
    });

    confirmBtn?.addEventListener('click', async () => {
      const ident = (resetIdEl?.value || idInput?.value || '').trim();
      const code = (resetCodeEl?.value || '').trim();
      const newPass = resetPassEl?.value || '';
      try {
        const out = await window.TGIApi.resetPassword(ident, code, newPass);
        showBanner(resetMsgEl, out.message, false);
        if (resetCodeEl) resetCodeEl.value = '';
        if (resetPassEl) resetPassEl.value = '';
      } catch (err) {
        showBanner(resetMsgEl, err.message, true);
      }
    });
  }

  // ── 2. ADMISSIONS, 3-CHANNEL OTP & SIGNUP CREDITS WIRING ───────────────────
  function initAdmissionsPage() {
    const regForm = document.getElementById('regForm');
    if (!regForm || regForm.dataset.tgiWired) return;
    regForm.dataset.tgiWired = '1';

    const mobile = isMobilePath();
    const qs = new URLSearchParams(window.location.search);
    const paramCourse = (qs.get('course') || '').trim();
    const paramPkg = (qs.get('pkg') || '').trim();
    const paramRef = (qs.get('ref') || '').trim();
    const paramRole = (qs.get('role') || '').trim().toUpperCase();

    let selectedRole = paramRole === 'AGENT' ? 'AGENT' : 'STUDENT';
    let selectedDocType = 'CNIC';
    let catalogCourses = [];
    let otpProofToken = '';
    let otpPolicy = { student_registration: false, agent_registration: false, otp_length: 6 };
    let otpRequired = false;
    let isSubmitting = false;

    const courseSel = document.getElementById('regCourseSelect');
    const pkgSel = document.getElementById('regPackageSelect');
    const submitBtn = document.getElementById('regSubmitBtn') || regForm.querySelector('button[type="submit"]');
    const errorsSummary = document.getElementById('regFormErrorsSummary');
    const termsChk = document.getElementById('regTermsChk') || regForm.querySelector('input[type="checkbox"][required]');

    if (window.TGIWorldGeo && typeof window.TGIWorldGeo.initSignupGeoPicker === 'function') {
      window.TGIWorldGeo.initSignupGeoPicker({
        countrySelId: 'regCountry',
        provinceSelId: 'regProvince',
        provinceCustomId: 'regProvinceCustom',
        citySelId: 'regCity',
        cityCustomId: 'regCityCustom'
      });
    }

    const FIELD_INPUT_MAP = {
      full_name: 'regFullName',
      father_name: 'regFatherName',
      dob: 'regDob',
      email: 'regEmail',
      phone: 'regPhone',
      whatsapp: 'regWhatsapp',
      address: 'regAddress',
      city: 'regCity',
      province: 'regProvince',
      country: 'regCountry',
      password: 'regPassword',
      confirm_password: 'regConfirmPassword',
      doc_number: 'regDocNumber',
      referral_code: 'refCodeInput',
      otp: 'signupOtpCodeInput'
    };

    function resolveFieldErrorInput(key) {
      const baseId = FIELD_INPUT_MAP[key];
      if (!baseId) return null;
      if (key === 'province') {
        const sel = document.getElementById('regProvince');
        const cust = document.getElementById('regProvinceCustom');
        if (sel && sel.value === '__OTHER__' && cust && !cust.classList.contains('hidden')) return cust;
      }
      if (key === 'city') {
        const sel = document.getElementById('regCity');
        const cust = document.getElementById('regCityCustom');
        if (sel && sel.value === '__OTHER__' && cust && !cust.classList.contains('hidden')) return cust;
      }
      return document.getElementById(baseId);
    }

    function clearFieldErrors() {
      for (const elId of [...Object.values(FIELD_INPUT_MAP), 'regProvinceCustom', 'regCityCustom']) {
        const inp = document.getElementById(elId);
        if (inp) inp.classList.remove('border-light-error', 'ring-2', 'ring-light-error/30');
        const oldNote = inp?.parentElement?.querySelector('.tgi-field-err');
        if (oldNote) oldNote.remove();
      }
      if (errorsSummary) {
        errorsSummary.classList.add('hidden');
        errorsSummary.textContent = '';
      }
    }

    function applyFieldErrors(fieldErrors) {
      clearFieldErrors();
      const entries = Object.entries(fieldErrors || {});
      if (!entries.length) return;
      let firstTarget = null;
      if (errorsSummary) {
        errorsSummary.classList.remove('hidden');
        const heading = el('div', 'font-title text-title-md', trPhrase('Please correct the highlighted fields before submitting:'));
        errorsSummary.appendChild(heading);
        const ul = el('ul', 'list-disc ps-5 text-body-md');
        for (const [key, msg] of entries) {
          ul.appendChild(el('li', '', trPhrase(msg)));
          const inp = resolveFieldErrorInput(key);
          if (inp) {
            inp.classList.add('border-light-error', 'ring-2', 'ring-light-error/30');
            if (!firstTarget) firstTarget = inp;
            const note = el('span', 'tgi-field-err text-[12px] text-light-error font-medium mt-0.5', trPhrase(msg));
            inp.parentElement?.appendChild(note);
          }
        }
        errorsSummary.appendChild(ul);
      }
      (firstTarget || errorsSummary)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (firstTarget && typeof firstTarget.focus === 'function') firstTarget.focus();
    }

    function refreshOtpRequirementBanner() {
      otpRequired = selectedRole === 'AGENT'
        ? Boolean(otpPolicy.agent_registration)
        : Boolean(otpPolicy.student_registration);
      const otpLen = Number(otpPolicy.otp_length || 6);
      const badge = document.getElementById('signupOtpModeBadge');
      const desc = document.getElementById('signupOtpDesc');
      const otpCodeInputEl = document.getElementById('signupOtpCodeInput');
      if (otpCodeInputEl) otpCodeInputEl.maxLength = otpLen;
      if (badge) {
        badge.textContent = otpRequired ? 'Required (OTP Policy Active)' : 'Optional on Localhost';
        badge.className = otpRequired
          ? 'px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm'
          : 'px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-label-sm';
      }
      if (desc) {
        desc.textContent = otpRequired
          ? `Verification active: choose 1 channel (Email, Phone SMS, or WhatsApp) and verify the ${otpLen}-digit OTP before submitting.`
          : `Localhost / Optional mode: verify a ${otpLen}-digit OTP via any 1 channel, or submit directly.`;
      }
    }

    const roleStudentBtn = document.getElementById('roleStudentBtn');
    const roleAgentBtn = document.getElementById('roleAgentBtn');
    roleStudentBtn?.addEventListener('click', () => {
      selectedRole = 'STUDENT';
      refreshOtpRequirementBanner();
    });
    roleAgentBtn?.addEventListener('click', () => {
      selectedRole = 'AGENT';
      refreshOtpRequirementBanner();
    });
    if (selectedRole === 'AGENT') roleAgentBtn?.click();

    document.getElementById('docCnicBtn')?.addEventListener('click', () => { selectedDocType = 'CNIC'; });
    document.getElementById('docBayFormBtn')?.addEventListener('click', () => { selectedDocType = 'BAY_FORM'; });

    function populateCoursePackages(courseId) {
      const course = catalogCourses.find((c) => String(c.id) === String(courseId)) || catalogCourses[0];
      if (!course) return;

      const pkgs = course.packages || [];
      if (pkgSel) {
        const prevPkg = pkgSel.value;
        pkgSel.textContent = '';
        if (!pkgs.length) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = `Standard — Rs. ${Number(course.base_fee_pkr || 15000).toLocaleString()} PKR`;
          pkgSel.appendChild(opt);
        } else {
          for (const pkg of pkgs) {
            const opt = document.createElement('option');
            opt.value = String(pkg.id);
            const tierName = window.TGI_I18N ? window.TGI_I18N.translatePkgField(pkg, 'tier_name') : pkg.tier_name;
            opt.textContent = `${tierName} — Rs. ${Number(pkg.fee_pkr).toLocaleString()} PKR (${pkg.duration_summary})`;
            pkgSel.appendChild(opt);
          }
          if (paramPkg && pkgs.some((p) => String(p.id) === paramPkg)) {
            pkgSel.value = paramPkg;
          } else if (prevPkg && pkgs.some((p) => String(p.id) === prevPkg)) {
            pkgSel.value = prevPkg;
          } else {
            const feat = pkgs.find((p) => p.is_featured) || pkgs[0];
            if (feat) pkgSel.value = String(feat.id);
          }
        }
      }

      const activePkg = pkgs.find((p) => String(p.id) === String(pkgSel?.value || '')) || pkgs[0];
      setText('regCourseMetaStars', `${Number(course.rating || 4.9).toFixed(1)} (${course.review_count || 0} reviews)`);
      if (activePkg) {
        setText('regCourseMetaFee', `Selected Fee: Rs. ${Number(activePkg.fee_pkr).toLocaleString()} PKR`);
      } else {
        setText('regCourseMetaFee', `Fee: Rs. ${Number(course.base_fee_pkr || 15000).toLocaleString()} PKR`);
      }
      const vidMount = document.getElementById('regCourseVideoMount');
      if (vidMount && window.TGICourseVideo && String(vidMount.dataset.courseId || '') !== String(course.id)) {
        vidMount.dataset.courseId = String(course.id);
        vidMount.textContent = '';
        const widget = window.TGICourseVideo.createInlineBriefingWidget(course, { compact: true });
        if (widget) {
          vidMount.appendChild(widget);
          vidMount.classList.remove('hidden');
        } else {
          vidMount.classList.add('hidden');
        }
      }
    }

    pkgSel?.addEventListener('change', () => populateCoursePackages(courseSel?.value));
    courseSel?.addEventListener('change', () => populateCoursePackages(courseSel.value));

    if (courseSel) {
      window.TGIApi.getCourses().then((res) => {
        catalogCourses = res.data?.courses || [];
        if (!catalogCourses.length) return;
        const prev = courseSel.value;
        courseSel.textContent = '';
        for (const c of catalogCourses) {
          const opt = document.createElement('option');
          opt.value = String(c.id);
          const title = window.TGI_I18N ? window.TGI_I18N.translateCourseField(c, 'title') : c.title;
          const cat = window.TGI_I18N ? window.TGI_I18N.translatePhrase(c.category_label) : c.category_label;
          opt.textContent = `${title} (${cat})`;
          courseSel.appendChild(opt);
        }
        const matched = catalogCourses.find((c) => String(c.id) === paramCourse || String(c.slug) === paramCourse);
        if (matched) courseSel.value = String(matched.id);
        else if (prev && catalogCourses.some((c) => String(c.id) === prev)) courseSel.value = prev;
        populateCoursePackages(courseSel.value);
      }).catch(() => {});
    }

    const targetSel = document.getElementById('regAgentTargetSelect');
    window.TGIApi.getPublicSiteConfig().then((res) => {
      const sec = res.data?.security;
      const pol = res.data?.otp_policy;
      if (pol) {
        otpPolicy = pol;
      } else if (sec) {
        otpPolicy = {
          student_registration: Boolean(sec.otp_required),
          agent_registration: Boolean(sec.otp_required),
          otp_length: 6
        };
      }
      refreshOtpRequirementBanner();
      const twoFaChk = document.getElementById('regEnable2faChk');
      if (twoFaChk && sec) {
        twoFaChk.checked = Boolean(sec.is_hosted_domain);
      }

      const tps = res.data?.target_packages || [];
      if (targetSel && tps.length) {
        targetSel.textContent = '';
        for (const tp of tps) {
          const opt = document.createElement('option');
          opt.value = String(tp.id);
          opt.textContent = `${tp.name} (${tp.min_admissions}+ admissions • ${tp.commission_pct}% comm • Rs. ${Number(tp.base_salary_pkr).toLocaleString()} salary)`;
          targetSel.appendChild(opt);
        }
      }
    }).catch(() => {});

    const refInput = regForm.querySelector('#refCodeInput');
    const refStatusEl = regForm.querySelector('#refCodeStatus');
    let refValidationState = { code: '', valid: true };

    async function applyReferralOrPromo(codeStr) {
      const clean = (codeStr || '').trim().toUpperCase();
      if (!clean) {
        refValidationState = { code: '', valid: true };
        refStatusEl?.classList.add('hidden');
        return true;
      }
      try {
        const out = await window.TGIApi.validateReferral(clean, selectedRole);
        refValidationState = { code: clean, valid: true };
        showBanner(refStatusEl, out.message, false);
        return true;
      } catch (err) {
        refValidationState = { code: clean, valid: false, message: err.message };
        showBanner(refStatusEl, err.message, true);
        return false;
      }
    }
    if (paramRef && refInput) {
      refInput.value = paramRef;
      applyReferralOrPromo(paramRef);
    }

    const refBtn = regForm.querySelector('#applyRefCodeBtn');
    refBtn?.addEventListener('click', () => applyReferralOrPromo(refInput?.value || ''));
    refInput?.addEventListener('input', () => {
      const val = (refInput.value || '').trim().toUpperCase();
      if (!val) {
        refValidationState = { code: '', valid: true };
        refStatusEl?.classList.add('hidden');
      } else if (refValidationState.code !== val) {
        refValidationState = { code: val, valid: true };
      }
    });

    // Single-Channel OTP Verification (Email OR Phone SMS OR WhatsApp)
    const emailInput = document.getElementById('regEmail');
    const phoneInput = document.getElementById('regPhone');
    const whatsappInput = document.getElementById('regWhatsapp');
    const otpChannelSelect = document.getElementById('signupOtpChannelSelect');
    const otpCodeInput = document.getElementById('signupOtpCodeInput');
    const otpInputLabel = document.getElementById('signupOtpInputLabel');
    const otpSandboxHint = document.getElementById('otpSandboxHint');
    const signupOtpStatus = document.getElementById('signupOtpStatus');

    const updateOtpChannelLabel = () => {
      const ch = (otpChannelSelect?.value || 'EMAIL').toUpperCase();
      const otpLen = Number(otpPolicy.otp_length || 6);
      if (otpInputLabel) {
        otpInputLabel.textContent = ch === 'PHONE'
          ? `${otpLen}-Digit Phone (SMS) OTP *`
          : ch === 'WHATSAPP'
            ? `${otpLen}-Digit WhatsApp OTP *`
            : `${otpLen}-Digit Email OTP *`;
      }
      if (otpCodeInput) {
        otpCodeInput.placeholder = ch === 'PHONE'
          ? `Enter ${otpLen}-digit SMS OTP`
          : ch === 'WHATSAPP'
            ? `Enter ${otpLen}-digit WhatsApp OTP`
            : `Enter ${otpLen}-digit Email OTP`;
      }
    };
    updateOtpChannelLabel();

    const invalidateOtpProof = () => {
      if (otpProofToken) {
        otpProofToken = '';
        if (signupOtpStatus) showBanner(signupOtpStatus, 'Selected channel or contact changed — please re-verify your OTP code.', true);
      }
    };
    otpChannelSelect?.addEventListener('change', () => {
      updateOtpChannelLabel();
      invalidateOtpProof();
      if (otpSandboxHint) {
        otpSandboxHint.textContent = '';
        otpSandboxHint.classList.add('hidden');
      }
    });
    [emailInput, phoneInput, whatsappInput].forEach((inp) => inp?.addEventListener('input', invalidateOtpProof));

    document.getElementById('sendSignupOtpBtn')?.addEventListener('click', async () => {
      otpProofToken = '';
      const channel = (otpChannelSelect?.value || 'EMAIL').toUpperCase();
      try {
        const out = await window.TGIApi.sendSignupOtp({
          channel,
          role: selectedRole,
          email: emailInput?.value || '',
          phone: phoneInput?.value || '',
          whatsapp: whatsappInput?.value || '',
          lang: window.TGI_I18N ? window.TGI_I18N.getLang() : 'en'
        });
        if (signupOtpStatus) showBanner(signupOtpStatus, out.message, false);
        if (otpSandboxHint) {
          const sc = out.data?.sandbox_code || '';
          if (sc) {
            otpSandboxHint.textContent = `Sandbox ${channel} OTP: ${sc}`;
            otpSandboxHint.classList.remove('hidden');
          } else {
            otpSandboxHint.textContent = '';
            otpSandboxHint.classList.add('hidden');
          }
        }
      } catch (err) {
        if (signupOtpStatus) showBanner(signupOtpStatus, err.message, true);
      }
    });

    document.getElementById('verifySignupOtpBtn')?.addEventListener('click', async () => {
      const channel = (otpChannelSelect?.value || 'EMAIL').toUpperCase();
      try {
        const out = await window.TGIApi.verifySignupOtp({
          channel,
          email: emailInput?.value || '',
          phone: phoneInput?.value || '',
          whatsapp: whatsappInput?.value || '',
          code: otpCodeInput?.value || ''
        });
        otpProofToken = out.data?.otp_proof_token || '';
        if (signupOtpStatus) showBanner(signupOtpStatus, `Verified: ${out.message}`, false);
      } catch (err) {
        otpProofToken = '';
        if (signupOtpStatus) showBanner(signupOtpStatus, err.message, true);
      }
    });

    regForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isSubmitting) return;
      clearFieldErrors();
      const banner = regForm.querySelector('#submitSuccessBanner');
      if (banner) banner.classList.add('hidden');

      const fullName = (regForm.querySelector('#regFullName')?.value || '').trim();
      const fatherName = (regForm.querySelector('#regFatherName')?.value || '').trim();
      const dob = (regForm.querySelector('#regDob')?.value || '').trim();
      const email = (emailInput?.value || '').trim();
      const phone = (phoneInput?.value || '').trim();
      const whatsapp = (whatsappInput?.value || '').trim();
      const address = (regForm.querySelector('#regAddress')?.value || '').trim();
      const geo = window.TGIWorldGeo?.getSelection?.() || {};
      const country = (geo.country || regForm.querySelector('#regCountry')?.value || '').trim();
      const rawProv = (regForm.querySelector('#regProvince')?.value || '').trim();
      const province = (geo.province || (rawProv === '__OTHER__' ? regForm.querySelector('#regProvinceCustom')?.value : rawProv) || '').trim();
      const rawCity = (regForm.querySelector('#regCity')?.value || '').trim();
      const city = (geo.city || (rawCity === '__OTHER__' ? regForm.querySelector('#regCityCustom')?.value : rawCity) || '').trim();
      const password = regForm.querySelector('#regPassword')?.value || '';
      const confirmPassEl = document.getElementById('regConfirmPassword');
      const confirmPassword = confirmPassEl ? confirmPassEl.value : password;
      const docNumber = (regForm.querySelector('#regDocNumber')?.value || '').trim();
      const refCodeVal = (refInput?.value || '').trim();

      const clientErrors = {};
      if (fullName.length < 2) clientErrors.full_name = 'Full name is required (minimum 2 characters).';
      if (fatherName.length < 2) clientErrors.father_name = 'Father / Guardian name is required.';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) clientErrors.dob = 'Valid Date of Birth is required.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) clientErrors.email = 'Please enter a valid email address.';
      if (phone.replace(/\D/g, '').length < 7) clientErrors.phone = 'Please enter a valid phone number.';
      if (whatsapp.replace(/\D/g, '').length < 7) clientErrors.whatsapp = 'Please enter a valid WhatsApp number.';
      if (address.length < 4) clientErrors.address = 'Street / Home address is required.';
      if (country.length < 2) clientErrors.country = 'Please select your country.';
      if (province.length < 1) clientErrors.province = 'Please select or enter your state / province.';
      if (city.length < 2) clientErrors.city = 'Please select or enter your city.';
      if (password.length < 6 || password.length > 128) clientErrors.password = 'Password must be 6–128 characters.';
      if (confirmPassEl && confirmPassword !== password) clientErrors.confirm_password = 'Password and Confirm Password do not match.';
      if (docNumber.replace(/[^0-9A-Za-z]/g, '').length < 7) clientErrors.doc_number = 'Valid CNIC or Bay-Form number is required.';
      if (!termsChk?.checked) clientErrors.terms_accepted = 'Please confirm identity authenticity and consent terms.';
      if (otpRequired && !otpProofToken) clientErrors.otp = 'Please select one OTP channel and verify the OTP code before submitting.';

      if (refCodeVal && refValidationState.code === refCodeVal.toUpperCase() && !refValidationState.valid) {
        clientErrors.referral_code = refValidationState.message || 'Entered referral or promo code is invalid.';
      }

      if (Object.keys(clientErrors).length > 0) {
        applyFieldErrors(clientErrors);
        return;
      }

      if (refCodeVal) {
        const refOk = await applyReferralOrPromo(refCodeVal);
        if (!refOk) {
          applyFieldErrors({ referral_code: refValidationState.message || 'Entered referral or promo code is invalid or expired.' });
          return;
        }
      }

      const schedVal = (document.getElementById('regScheduleSelect')?.value || 'ONLINE|DAY').toUpperCase();
      let studyMode = 'ONLINE';
      let shiftSlot = 'DAY';
      if (schedVal.includes('PHYSICAL')) studyMode = 'PHYSICAL';
      if (schedVal.includes('NIGHT')) shiftSlot = 'NIGHT';
      else if (schedVal.includes('EVENING')) shiftSlot = 'EVENING';

      const photoInput = regForm.querySelector('#regPhotoFile');
      const frontInput = regForm.querySelector('#regDocFrontFile');
      const backInput = regForm.querySelector('#regDocBackFile');
      const chosenCourseId = Number(courseSel?.value || 1);
      const chosenPkgId = pkgSel?.value ? Number(pkgSel.value) : null;

      const payload = {
        role: selectedRole,
        doc_type: selectedDocType,
        full_name: fullName,
        father_name: fatherName,
        gender: regForm.querySelector('#regGender')?.value || 'Male',
        dob,
        email,
        phone,
        whatsapp,
        otp_proof_token: otpProofToken,
        use_signup_credits: false,
        enable_two_factor: Boolean(document.getElementById('regEnable2faChk')?.checked),
        address,
        city,
        province,
        country,
        password,
        confirm_password: confirmPassword,
        terms_accepted: Boolean(termsChk?.checked),
        doc_number: docNumber,
        photo_name: photoInput?.files?.[0]?.name || 'applicant_photo.jpg',
        front_name: frontInput?.files?.[0]?.name || 'doc_front.jpg',
        back_name: selectedDocType === 'CNIC' ? (backInput?.files?.[0]?.name || 'doc_back.jpg') : '',
        course_id: chosenCourseId,
        package_id: chosenPkgId,
        target_package_id: targetSel?.value ? Number(targetSel.value) : undefined,
        study_mode: studyMode,
        shift_slot: shiftSlot,
        outreach_focus: document.getElementById('regAgentOutreach')?.value || '',
        iban_or_wallet: document.getElementById('regAgentWallet')?.value || '',
        referral_code: refCodeVal
      };

      isSubmitting = true;
      const origLabel = submitBtn?.textContent || '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add('opacity-60', 'cursor-not-allowed');
        submitBtn.textContent = trPhrase('Submitting Application...');
      }

      try {
        const out = await window.TGIApi.registerAdmission(payload);
        if (banner) {
          banner.className = 'p-gutter-md rounded-md bg-success-container text-on-success-container flex flex-wrap items-center justify-between gap-gutter-sm';
          banner.textContent = '';
          const msgWrap = el('div', 'flex flex-col gap-0.5');
          msgWrap.appendChild(el('span', 'text-body-md font-semibold', out.message));
          banner.appendChild(msgWrap);
          if (selectedRole === 'STUDENT') {
            const checkoutBase = mobile ? '../fee-checkout-mobile/FeeCheckoutMobile.html' : '../fee-checkout/FeeCheckout.html';
            const coUrl = `${checkoutBase}?course=${chosenCourseId}${chosenPkgId ? `&pkg=${chosenPkgId}` : ''}`;
            const cta = el('a', 'px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm shrink-0', 'Proceed to Fee Checkout');
            cta.href = coUrl;
            banner.appendChild(cta);
          }
          banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } catch (err) {
        if (err.fieldErrors && Object.keys(err.fieldErrors).length > 0) {
          applyFieldErrors(err.fieldErrors);
        } else if (banner) {
          banner.className = 'p-gutter-md rounded-md bg-light-error-container text-light-on-error-container flex items-center gap-gutter-sm';
          banner.textContent = trPhrase(err.message);
          banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } finally {
        isSubmitting = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.classList.remove('opacity-60', 'cursor-not-allowed');
          if (origLabel) submitBtn.textContent = origLabel;
        }
      }
    });
  }

  // ── 3. CERTIFICATE VERIFICATION & FACULTY PORTAL WORKSPACE ─────────────────
  async function initCertificatePage() {
    const form = document.getElementById('verifyForm');
    if (form) {
      const cleanForm = form.cloneNode(true);
      form.parentNode.replaceChild(cleanForm, form);

      async function runVerify(codeVal) {
        const resBox = document.getElementById('certResult');
        if (!resBox) return;
        resBox.textContent = '';
        try {
          const out = await window.TGIApi.verifyCertificate(codeVal || '');
          const c = out.data;
          resBox.className = 'p-gutter-md rounded-md bg-success-container text-on-success-container flex flex-col gap-gutter-xs';
          resBox.appendChild(el('div', 'font-title text-title-md', `Valid Institute Certificate (${c.cert_code})`));
          resBox.appendChild(el('div', 'text-body-md', `Holder: ${c.holder_name} (${c.static_id})`));
          resBox.appendChild(el('div', 'text-body-md', `Program: ${c.course_title}`));
        } catch (err) {
          resBox.className = 'p-gutter-md rounded-md bg-light-error-container text-light-on-error-container flex flex-col gap-gutter-xs';
          resBox.appendChild(el('div', 'font-title text-title-md', 'Certificate Not Found or Revoked'));
          resBox.appendChild(el('div', 'text-body-md', err.message));
        }
      }

      cleanForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = cleanForm.querySelector('#certCodeInput');
        await runVerify(input?.value || '');
      });

      const urlCode = new URLSearchParams(window.location.search).get('code');
      if (urlCode) {
        const input = cleanForm.querySelector('#certCodeInput');
        if (input) input.value = urlCode;
        runVerify(urlCode);
      }
    }

    // Faculty / Instructor Workspace (authenticated as FACULTY or ADMIN)
    const loginPrompt = document.getElementById('facultyLoginPrompt');
    const workspace = document.getElementById('facultyWorkspace');
    const roleBadge = document.getElementById('facultyPortalRoleBadge');
    const signOutBtn = document.getElementById('facultySignOutBtn');

    if (!workspace) return;
    try {
      const me = await window.TGIApi.me();
      const user = me.data?.user;
      if (!user || !['FACULTY', 'ADMIN'].includes(user.role)) return;

      loginPrompt?.classList.add('hidden');
      workspace.classList.remove('hidden');
      workspace.classList.add('flex');
      signOutBtn?.classList.remove('hidden');
      if (roleBadge) roleBadge.textContent = `${user.role}: ${user.full_name} (${user.static_id || 'STAFF'})`;
      wireSignOutButtons();

      async function loadFacultyWorkspace() {
        const dash = await window.TGIApi.facultyDashboard();
        if (dash.data?.dashboard_config?.tabs) {
          applyPortalNavigation('FACULTY', { faculty_tabs: dash.data.dashboard_config.tabs });
        }
        const courses = dash.data?.courses || [];
        const modules = dash.data?.modules || [];
        const subs = dash.data?.submissions || [];
        const facNotifs = dash.data?.notifications || [];

        const facNotifBox = document.getElementById('facNotificationsList');
        if (facNotifBox) {
          renderNotificationsList({
            container: facNotifBox,
            badgeEl: null,
            notifications: facNotifs,
            onReload: loadFacultyWorkspace
          });
        }

        const statsRow = document.getElementById('facultyStatsRow');
        if (statsRow) {
          statsRow.textContent = '';
          [
            ['Active Courses', String(courses.length)],
            ['Published Modules', String(modules.length)],
            ['Pending Grading', String(subs.filter((s) => s.status !== 'GRADED').length)]
          ].forEach(([lbl, val]) => {
            const box = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
            box.appendChild(el('div', 'font-label text-label-sm text-light-on-surface-variant', lbl));
            box.appendChild(el('div', 'font-headline text-title-lg text-light-primary tabular-nums', val));
            statsRow.appendChild(box);
          });
        }

        const cSel = document.getElementById('facModCourseSelect');
        if (cSel && cSel.options.length === 0) {
          for (const c of courses) {
            const opt = document.createElement('option');
            opt.value = String(c.id);
            opt.textContent = c.title;
            cSel.appendChild(opt);
          }
        }

        const gradeMsgEl = document.getElementById('facGradeMsg');
        const subTbody = document.getElementById('facultySubmissionsTbody');
        if (subTbody) {
          subTbody.textContent = '';
          if (!subs.length) {
            const tr = document.createElement('tr');
            const td = el('td', 'px-4 py-3 text-body-md text-light-on-surface-variant', 'No student assignment submissions yet.');
            td.colSpan = 3;
            tr.appendChild(td);
            subTbody.appendChild(tr);
          } else {
            for (const s of subs) {
              const tr = document.createElement('tr');
              const td1 = el('td', 'px-4 py-3');
              td1.appendChild(el('div', 'font-semibold text-body-md', `${s.student_name} (${s.student_static_id})`));
              td1.appendChild(el('div', 'text-label-sm text-light-on-surface-variant', `${s.course_title} • ${s.module_title}`));
              const td2 = el('td', 'px-4 py-3 text-body-md');
              if (s.file_url && /^(\/uploads\/|https?:\/\/)/i.test(s.file_url)) {
                const fileLink = el('a', 'font-mono text-[12px] text-light-primary underline block', `Download: ${s.file_path}`);
                fileLink.href = `${s.file_url}?download=1`;
                fileLink.target = '_blank';
                fileLink.rel = 'noopener noreferrer';
                td2.appendChild(fileLink);
              } else {
                td2.appendChild(el('div', 'font-mono text-[12px] text-light-primary', s.file_path));
              }
              if (s.submission_note) {
                td2.appendChild(el('div', 'text-[12px] text-light-on-surface-variant mt-0.5', `Note: ${s.submission_note}`));
              }
              td2.appendChild(el('span', 'inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-label ' + (s.status === 'GRADED' ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'), s.status === 'GRADED' ? `Graded (${s.score}%)` : 'Awaiting Grade'));
              const td3 = el('td', 'px-4 py-3');
              const wrap = el('div', 'flex items-center gap-2');
              const scoreInput = document.createElement('input');
              scoreInput.type = 'number';
              scoreInput.min = '0';
              scoreInput.max = '100';
              scoreInput.value = s.score !== null && s.score !== undefined ? String(s.score) : '90';
              scoreInput.className = 'w-20 px-2 py-1 rounded border border-light-outline-variant text-body-md tabular-nums';
              const gradeBtn = el('button', 'px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm', s.status === 'GRADED' ? 'Update' : 'Grade');
              gradeBtn.type = 'button';
              gradeBtn.addEventListener('click', async () => {
                try {
                  const out = await window.TGIApi.facultyGradeSubmission(s.id, Number(scoreInput.value));
                  showBanner(gradeMsgEl, out.message, false);
                  portalToast(out.message);
                  await loadFacultyWorkspace();
                } catch (err) {
                  showBanner(gradeMsgEl, err.message, true);
                  portalToast(err.message, true);
                }
              });
              wrap.append(scoreInput, gradeBtn);
              td3.appendChild(wrap);
              tr.append(td1, td2, td3);
              subTbody.appendChild(tr);
            }
          }
        }

        const subMobileList = document.getElementById('facultySubmissionsList');
        if (subMobileList) {
          subMobileList.textContent = '';
          for (const s of subs) {
            const card = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-1.5');
            card.appendChild(el('div', 'font-title text-title-md', `${s.student_name} (${s.student_static_id})`));
            card.appendChild(el('div', 'text-body-md text-light-on-surface-variant', `${s.module_title} • File: ${s.file_path}`));
            if (s.file_url && /^(\/uploads\/|https?:\/\/)/i.test(s.file_url)) {
              const fileLink = el('a', 'text-[12px] font-mono text-light-primary underline', `Open Uploaded File (${s.file_path})`);
              fileLink.href = `${s.file_url}?download=1`;
              fileLink.target = '_blank';
              fileLink.rel = 'noopener noreferrer';
              card.appendChild(fileLink);
            }
            if (s.submission_note) {
              card.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Note: ${s.submission_note}`));
            }
            const row = el('div', 'flex items-center gap-2');
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.min = '0';
            inp.max = '100';
            inp.value = s.score !== null && s.score !== undefined ? String(s.score) : '90';
            inp.className = 'w-20 px-2 py-1 rounded bg-white border border-light-outline-variant text-body-md';
            const btn = el('button', 'px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm', s.status === 'GRADED' ? `Graded ${s.score}%` : 'Save Grade');
            btn.type = 'button';
            btn.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.facultyGradeSubmission(s.id, Number(inp.value));
                showBanner(gradeMsgEl, out.message, false);
                portalToast(out.message);
                await loadFacultyWorkspace();
              } catch (err) {
                showBanner(gradeMsgEl, err.message, true);
                portalToast(err.message, true);
              }
            });
            row.append(inp, btn);
            card.appendChild(row);
            subMobileList.appendChild(card);
          }
        }

        const modList = document.getElementById('facultyModulesList');
        if (modList) {
          modList.textContent = '';
          for (const m of modules) {
            const card = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-1');
            const top = el('div', 'flex items-center justify-between gap-2');
            top.appendChild(el('div', 'font-label text-label-sm text-light-secondary', m.course_title));
            const delModBtn = el('button', 'px-2 py-0.5 rounded bg-light-error-container text-light-on-error-container font-label text-[11px]', 'Remove');
            delModBtn.type = 'button';
            delModBtn.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.facultyDeleteModule(m.id);
                portalToast(out.message);
                await loadFacultyWorkspace();
              } catch (err) {
                portalToast(err.message, true);
              }
            });
            top.appendChild(delModBtn);
            card.appendChild(top);
            card.appendChild(el('div', 'font-title text-title-md text-light-on-surface', m.module_title));
            card.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Notes: ${m.notes_file_path} • Due: ${String(m.due_date || '').slice(0, 10)}`));
            modList.appendChild(card);
          }
        }

        const facTicketsBox = document.getElementById('facTicketsContainer');
        if (facTicketsBox) {
          renderTicketsList({
            container: facTicketsBox,
            tickets: dash.data?.tickets || [],
            isAdmin: false,
            onReload: loadFacultyWorkspace
          });
        }
      }

      document.getElementById('facTicketForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msgEl = document.getElementById('facTicketMsg');
        try {
          const out = await window.TGIApi.createTicket({
            subject: getVal('facTicketSubject'),
            category: getVal('facTicketCategory') || 'GENERAL',
            priority: getVal('facTicketPriority') || 'NORMAL',
            message: getVal('facTicketBody')
          });
          document.getElementById('facTicketForm').reset();
          showBanner(msgEl, out.message, false);
          await loadFacultyWorkspace();
        } catch (err) {
          showBanner(msgEl, err.message, true);
        }
      });

      document.getElementById('facultyModuleForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const msgEl = document.getElementById('facModMsg');
        try {
          const title = getVal('facModTitle');
          const notes = getVal('facModNotes') || getVal('facModDesc') || 'module_notes.pdf';
          const out = await window.TGIApi.facultyCreateModule({
            course_id: Number(getVal('facModCourseSelect') || 1),
            module_title: title,
            notes_file_path: notes,
            due_date: getVal('facModDueDate')
          });
          document.getElementById('facultyModuleForm').reset();
          showBanner(msgEl, out.message, false);
          await loadFacultyWorkspace();
        } catch (err) {
          showBanner(msgEl, err.message, true);
        }
      });

      await loadFacultyWorkspace();
    } catch { /* guest viewer on public verify page */ }
  }

  // ── 4. FEE CHECKOUT WIRING ─────────────────────────────────────────────────
  async function initFeeCheckoutPage() {
    const form = document.getElementById('checkoutForm');
    if (!form) return;

    const cleanForm = form.cloneNode(true);
    form.parentNode.replaceChild(cleanForm, form);

    const qs = new URLSearchParams(window.location.search);
    const paramCourse = (qs.get('course') || '').trim();
    const paramPkg = (qs.get('pkg') || '').trim();

    let courses = [];
    let paymentMethods = [];
    let selectedCourse = null;
    let selectedPkg = null;
    let selectedPmId = 1;
    let creditRate = 10;
    let userBalance = 0;
    let signedInUser = null;

    const courseSel = document.getElementById('checkoutCourseSelect');
    const schedSel = document.getElementById('checkoutScheduleSelect');
    const pkgGrid = document.getElementById('checkoutPackagesGrid');
    const pmGrid = document.getElementById('checkoutPayMethodsGrid');
    const pmMobSelect = document.getElementById('checkoutPayMethodSelect');
    const applyChk = document.getElementById('applyCreditsChk');

    let appliedPromoCode = '';
    let promoDiscountPkr = 0;
    const promoInput = document.getElementById('checkoutPromoCodeInput');
    const promoBtn = document.getElementById('applyCheckoutPromoBtn');
    const promoMsg = document.getElementById('checkoutPromoMsg');
    const discountRow = document.getElementById('summaryDiscountRow');

    function updateSummary() {
      const fee = selectedPkg ? Number(selectedPkg.fee_pkr) : Number(selectedCourse?.base_fee_pkr || 18000);
      const afterPromo = Math.max(0, fee - Math.min(fee, promoDiscountPkr));
      const offsetMax = signedInUser && userBalance > 0 ? Math.min(afterPromo, userBalance * creditRate) : 0;
      const useOffset = Boolean(applyChk?.checked && signedInUser);
      const net = Math.max(0, afterPromo - (useOffset ? offsetMax : 0));

      if (selectedCourse && selectedPkg) {
        setText('summaryPkg', `${selectedCourse.title} (${selectedPkg.tier_name})`);
      } else if (selectedCourse) {
        setText('summaryPkg', selectedCourse.title);
      }
      setText('summaryFee', `Rs. ${fee.toLocaleString()} PKR`);
      if (discountRow) {
        discountRow.classList.toggle('hidden', promoDiscountPkr <= 0);
        setText('summaryDiscountAmt', `- Rs. ${promoDiscountPkr.toLocaleString()} PKR`);
      }
      setText('summaryTotal', `Rs. ${net.toLocaleString()} PKR`);
    }

    promoBtn?.addEventListener('click', async () => {
      const code = (promoInput?.value || '').trim().toUpperCase();
      if (!code) {
        appliedPromoCode = '';
        promoDiscountPkr = 0;
        promoMsg?.classList.add('hidden');
        updateSummary();
        return;
      }
      const fee = selectedPkg ? Number(selectedPkg.fee_pkr) : Number(selectedCourse?.base_fee_pkr || 18000);
      try {
        const out = await window.TGIApi.evaluatePromo({
          code,
          amount_pkr: fee,
          course_id: selectedCourse ? Number(selectedCourse.id) : undefined
        });
        appliedPromoCode = out.data?.code || code;
        promoDiscountPkr = Number(out.data?.discount_pkr || 0);
        if (promoMsg) showBanner(promoMsg, out.message, false);
        updateSummary();
      } catch (err) {
        appliedPromoCode = '';
        promoDiscountPkr = 0;
        if (promoMsg) showBanner(promoMsg, err.message, true);
        updateSummary();
      }
    });

    function renderPackages() {
      if (!pkgGrid || !selectedCourse) return;
      pkgGrid.textContent = '';
      const pkgs = selectedCourse.packages || [];
      if (!pkgs.length) return;
      if (!selectedPkg || !pkgs.some((p) => p.id === selectedPkg.id)) {
        const byParam = paramPkg ? pkgs.find((p) => String(p.id) === paramPkg) : null;
        selectedPkg = byParam || pkgs.find((p) => p.is_featured) || pkgs[0];
      }
      for (const pkg of pkgs) {
        const active = selectedPkg && pkg.id === selectedPkg.id;
        const btn = el(
          'button',
          active
            ? 'pkg-card text-left p-gutter-md rounded-md border-2 border-light-primary bg-light-primary/5 flex flex-col gap-1'
            : 'pkg-card text-left p-gutter-md rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-1'
        );
        btn.type = 'button';
        btn.appendChild(el('span', 'font-label text-label-sm ' + (active ? 'text-light-primary' : 'text-light-on-surface-variant'), pkg.tier_name));
        btn.appendChild(el('span', 'font-headline text-title-lg text-light-on-surface tabular-nums', `Rs. ${Number(pkg.fee_pkr).toLocaleString()}`));
        btn.appendChild(el('span', 'text-body-md text-light-on-surface-variant', pkg.duration_summary));
        btn.addEventListener('click', () => {
          selectedPkg = pkg;
          renderPackages();
          updateSummary();
        });
        pkgGrid.appendChild(btn);
      }
      const chkVidMount = document.getElementById('checkoutCourseVideoMount');
      if (chkVidMount && window.TGICourseVideo && String(chkVidMount.dataset.courseId || '') !== String(selectedCourse.id)) {
        chkVidMount.dataset.courseId = String(selectedCourse.id);
        chkVidMount.textContent = '';
        const chkWidget = window.TGICourseVideo.createInlineBriefingWidget(selectedCourse, { compact: true });
        if (chkWidget) {
          chkVidMount.appendChild(chkWidget);
          chkVidMount.classList.remove('hidden');
        } else {
          chkVidMount.classList.add('hidden');
        }
      }
      updateSummary();
    }

    try {
      const [cRes, pmRes] = await Promise.all([
        window.TGIApi.getCourses(),
        window.TGIApi.getPaymentMethods()
      ]);
      courses = cRes.data?.courses || [];
      const allMethods = pmRes.data?.payment_methods || [];
      const feeMethods = allMethods.filter((pm) => !pm.supported_for || pm.supported_for === 'ALL' || pm.supported_for === 'FEES');
      paymentMethods = feeMethods.length ? feeMethods : allMethods;
      creditRate = Number(pmRes.data?.credit_rate_pkr || 10);

      if (courseSel && courses.length) {
        courseSel.textContent = '';
        for (const c of courses) {
          const opt = document.createElement('option');
          opt.value = String(c.id);
          opt.textContent = c.title;
          courseSel.appendChild(opt);
        }
        const matched = courses.find((c) => String(c.id) === paramCourse || String(c.slug) === paramCourse);
        selectedCourse = matched || courses[0];
        courseSel.value = String(selectedCourse.id);
        courseSel.addEventListener('change', () => {
          selectedCourse = courses.find((c) => String(c.id) === courseSel.value) || courses[0];
          selectedPkg = null;
          renderPackages();
        });
        renderPackages();
      }

      const updateSelectedPmDisplay = (pm) => {
        if (!pm) return;
        setText('selectedAccountText', `${pm.title} — ${pm.account_details}`);
        renderPaymentMethodInfoCard({
          pm,
          boxId: 'selectedPaymentDetailsBox',
          titleId: 'selectedPmProviderText',
          holderId: 'selectedPmHolderText',
          numberId: 'selectedPmNumberText',
          instructionsId: 'selectedPmInstructionsText',
          copyBtnId: 'copySelectedPmBtn',
          qrWrapId: 'selectedPmQrWrap',
          qrImgId: 'selectedPmQrImg'
        });
      };

      if (paymentMethods.length) {
        selectedPmId = paymentMethods[0].id;
        updateSelectedPmDisplay(paymentMethods[0]);
        if (pmGrid) {
          pmGrid.textContent = '';
          const renderPmGrid = () => {
            pmGrid.textContent = '';
            for (const pm of paymentMethods) {
              const active = pm.id === selectedPmId;
              const b = el(
                'button',
                active
                  ? 'pay-method p-gutter-md rounded-md border-2 border-light-primary bg-light-primary/5 text-left flex flex-col gap-1'
                  : 'pay-method p-gutter-md rounded-md border border-light-outline-variant bg-light-surface-container-low text-left flex flex-col gap-1'
              );
              b.type = 'button';
              const topLine = el('div', 'flex items-center justify-between gap-2 w-full');
              topLine.appendChild(el('span', 'font-title text-title-md text-light-on-surface', pm.title));
              if (pm.qr_code_url) {
                topLine.appendChild(el('span', 'px-1.5 py-0.5 rounded bg-light-secondary text-white font-label text-[10px] shrink-0', 'QR'));
              }
              b.appendChild(topLine);
              b.appendChild(el('span', 'font-mono text-mono-md text-light-on-surface-variant break-all', pm.account_number || pm.account_details));
              b.addEventListener('click', () => {
                selectedPmId = pm.id;
                updateSelectedPmDisplay(pm);
                renderPmGrid();
              });
              pmGrid.appendChild(b);
            }
          };
          renderPmGrid();
        }
        if (pmMobSelect) {
          pmMobSelect.textContent = '';
          for (const pm of paymentMethods) {
            const opt = document.createElement('option');
            opt.value = String(pm.id);
            opt.textContent = `${pm.title} — ${pm.account_details}`;
            pmMobSelect.appendChild(opt);
          }
          pmMobSelect.addEventListener('change', () => {
            selectedPmId = Number(pmMobSelect.value || paymentMethods[0].id);
            const cur = paymentMethods.find((p) => p.id === selectedPmId) || paymentMethods[0];
            updateSelectedPmDisplay(cur);
          });
        }
      }
    } catch { /* fallback */ }

    try {
      const me = await window.TGIApi.me();
      signedInUser = me.data?.user || null;
      creditRate = Number(me.data?.credit_rate_pkr || creditRate);
      if (signedInUser) {
        userBalance = Number(signedInUser.credit_balance || 0);
        setText('checkoutStudentIdHeader', `${signedInUser.full_name} • ${signedInUser.static_id || signedInUser.email}`);
        const idField = cleanForm.querySelector('#checkoutStudentIdentifier');
        if (idField) idField.value = signedInUser.static_id || signedInUser.email;
        setText('creditsOffsetTitle', `Apply Referral Credits (${userBalance} Cr available)`);
        setText('creditsOffsetSub', `Up to Rs. ${(userBalance * creditRate).toLocaleString()} PKR discount (1 Cr = Rs. ${creditRate})`);
        if (applyChk) applyChk.disabled = userBalance <= 0;
      }
    } catch {
      setText('checkoutStudentIdHeader', 'Guest Checkout (Sign in to use wallet credits)');
      if (applyChk) {
        applyChk.checked = false;
        applyChk.disabled = true;
      }
      setText('creditsOffsetSub', 'Sign in first to apply verified referral wallet credits.');
    }

    applyChk?.addEventListener('change', updateSummary);

    cleanForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fee = selectedPkg ? Number(selectedPkg.fee_pkr) : Number(selectedCourse?.base_fee_pkr || 18000);
      const txRef = (cleanForm.querySelector('#checkoutTidInput')?.value || '').trim();
      const receiptName = cleanForm.querySelector('#checkoutReceiptInput')?.files?.[0]?.name || 'receipt_upload.jpg';
      const studentIdentifier = (cleanForm.querySelector('#checkoutStudentIdentifier')?.value || signedInUser?.static_id || '').trim();
      const schedRaw = (schedSel?.value || 'ONLINE|NIGHT').toUpperCase();
      const studyMode = schedRaw.includes('PHYSICAL') ? 'PHYSICAL' : 'ONLINE';
      const shiftSlot = schedRaw.includes('NIGHT') ? 'NIGHT' : schedRaw.includes('EVENING') ? 'EVENING' : 'DAY';
      const msg = document.getElementById('checkoutSuccess');

      try {
        const out = await window.TGIApi.checkoutFee({
          student_identifier: studentIdentifier,
          course_id: selectedCourse ? Number(selectedCourse.id) : undefined,
          package_id: selectedPkg ? Number(selectedPkg.id) : undefined,
          study_mode: studyMode,
          shift_slot: shiftSlot,
          payment_method_id: pmMobSelect ? Number(pmMobSelect.value || selectedPmId) : selectedPmId,
          amount_pkr: fee,
          promo_code: appliedPromoCode || (promoInput?.value || '').trim().toUpperCase() || undefined,
          tx_reference: txRef,
          receipt_name: receiptName,
          apply_credits: Boolean(applyChk?.checked)
        });
        showBanner(msg, `${out.message} Reference: ${out.data.tx_code}`, false);
      } catch (err) {
        showBanner(msg, err.message, true);
      }
    });
  }

  // ── 5. RESOURCES, ANNOUNCEMENTS, CONTACT & NEWSLETTER ─────────────────────
  function initResourcesPage() {
    const annGrid = document.getElementById('publicAnnouncementsList');
    if (annGrid) {
      window.TGIApi.getCourses().then((res) => {
        const list = res.data?.announcements || [];
        if (!list.length) return;
        annGrid.textContent = '';
        for (const a of list) {
          const card = el('article', 'h-full bg-light-surface-container-low border border-light-outline-variant rounded-md p-gutter-md flex flex-col justify-between gap-gutter-xs');
          const top = el('div');
          top.appendChild(el('span', 'px-2.5 py-0.5 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm', a.category || 'Notice'));
          top.appendChild(el('h2', 'font-title text-title-md text-light-on-surface mt-2', a.title));
          top.appendChild(el('p', 'text-body-md text-light-on-surface-variant mt-1', a.body));
          card.appendChild(top);
          card.appendChild(el('span', 'font-label text-label-sm text-light-on-surface-variant', new Date(a.created_at).toLocaleDateString()));
          annGrid.appendChild(card);
        }
      }).catch(() => {});
    }

    const newsForm = document.getElementById('newsletterForm');
    if (newsForm) {
      const cleanNews = newsForm.cloneNode(true);
      newsForm.parentNode.replaceChild(cleanNews, newsForm);
      cleanNews.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = cleanNews.querySelector('#newsletterEmail, input[type="email"]')?.value || '';
        const msg = document.getElementById('newsSuccess');
        try {
          const out = await window.TGIApi.submitNewsletter(email);
          showBanner(msg, out.message, false);
          cleanNews.reset();
        } catch (err) {
          showBanner(msg, err.message, true);
        }
      });
    }

    const contactForm = document.getElementById('contactInquiryForm');
    if (contactForm) {
      contactForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = (document.getElementById('contactName')?.value || '').trim();
        const email = (document.getElementById('contactEmail')?.value || '').trim();
        const phone = (document.getElementById('contactPhone')?.value || '').trim();
        const subj = (document.getElementById('contactSubject')?.value || '').trim();
        const bodyText = (document.getElementById('contactMessage')?.value || '').trim();
        const statusEl = document.getElementById('contactStatus');
        try {
          const out = await window.TGIApi.submitContact({
            name,
            contact: phone ? `${email} / ${phone}` : email,
            message: subj ? `[${subj}] ${bodyText}` : bodyText
          });
          showBanner(statusEl, out.message, false);
          contactForm.reset();
        } catch (err) {
          showBanner(statusEl, err.message, true);
        }
      });
    }
  }

  // ── 6. ABOUT & FACULTY LIVE HYDRATION ──────────────────────────────────────
  function initAboutFacultyPage() {
    const facGrid = document.getElementById('facultyDirectoryGrid');
    const revGrid = document.getElementById('publicCourseReviewsGrid');
    if (!facGrid && !revGrid) return;

    window.TGIApi.getCourses().then((res) => {
      const faculty = res.data?.faculty || [];
      if (facGrid && faculty.length) {
        facGrid.textContent = '';
        for (const f of faculty) {
          const card = el('article', 'h-full bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-sm');
          const top = el('div', 'flex flex-col gap-gutter-xs');
          top.appendChild(el('span', 'font-label text-label-sm text-light-secondary', f.specialty));
          top.appendChild(el('h3', 'font-title text-title-lg text-light-on-surface', f.full_name));
          top.appendChild(el('span', 'self-start px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm font-semibold tabular-nums', `★ ${Number(f.rating || 4.9).toFixed(1)} (${f.review_count || 120} reviews)`));
          top.appendChild(el('p', 'text-body-md text-light-on-surface-variant', f.bio));
          card.appendChild(top);
          card.appendChild(el('div', 'pt-gutter-sm border-t border-light-outline-variant font-mono text-mono-md text-light-primary tabular-nums', `Contact: ${f.contact_phone || '03309996272'}`));
          facGrid.appendChild(card);
        }
      }

      if (revGrid) {
        const allReviews = [];
        for (const c of (res.data?.courses || [])) {
          for (const r of (c.reviews || [])) {
            allReviews.push({ ...r, course_title: c.title });
          }
        }
        if (allReviews.length) {
          revGrid.textContent = '';
          for (const r of allReviews.slice(0, 6)) {
            const box = el('div', 'bg-light-surface-container-low border border-light-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-xs');
            const head = el('div', 'flex items-center justify-between gap-2');
            head.appendChild(el('span', 'font-title text-title-md text-light-primary', r.student_name));
            head.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-warning-container text-on-warning-container font-label text-label-sm font-semibold', `${r.rating}.0 ★ • ${r.course_title}`));
            box.appendChild(head);
            box.appendChild(el('p', 'text-body-md text-light-on-surface', `"${r.review_text}"`));
            revGrid.appendChild(box);
          }
        }
      }
    }).catch(() => {});
  }

  // ── 7. PORTAL SESSION GUARD & PORTALS ──────────────────────────────────────
  async function guardPortal(requiredRole) {
    try {
      const out = await window.TGIApi.me();
      const user = out.data.user;
      if (requiredRole && user.role !== requiredRole && user.role !== 'ADMIN') {
        throw new Error(`Signed in as ${user.role}. Please sign in with a ${requiredRole} account.`);
      }
      wireSignOutButtons();
      return user;
    } catch (err) {
      const main = document.querySelector('main') || document.body;
      const notice = el('div', 'mb-4 p-4 rounded-md bg-warning-container text-on-warning-container border border-light-outline-variant flex flex-wrap items-center justify-between gap-3');
      notice.appendChild(el('span', 'text-body-md font-semibold', `Session Required: ${err.message}`));
      const loginLink = el('a', 'px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm', 'Sign In to Portal');
      loginLink.href = isMobilePath() ? '../login-mobile/LoginMobile.html' : '../login/Login.html';
      notice.appendChild(loginLink);
      main.prepend(notice);
      return null;
    }
  }

  function openPrintableCertificate(cert, studentName, studentStaticId) {
    let modal = document.getElementById('certPrintModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'certPrintModal';
      modal.className = 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4';
      document.body.appendChild(modal);
    }
    modal.textContent = '';

    const dialog = el('div', 'bg-white border-4 border-double border-light-primary rounded-lg max-w-2xl w-full p-8 text-center flex flex-col items-center gap-3 shadow-2xl');
    dialog.appendChild(el('div', 'font-label text-label-sm uppercase tracking-widest text-light-secondary', 'The Grapes Institute • Verified Official Transcript'));
    dialog.appendChild(el('h2', 'font-headline text-headline-md text-light-primary', 'THE GRAPES INSTITUTE OF IT & E-COMMERCE'));
    dialog.appendChild(el('p', 'text-body-md text-light-on-surface-variant mt-2', 'This certifies that'));
    dialog.appendChild(el('div', 'font-headline text-headline-md text-light-secondary', `${studentName} (${studentStaticId || 'STUDENT'})`));
    dialog.appendChild(el('p', 'text-title-md text-light-on-surface', `has successfully completed the program: ${cert.course_title}`));
    dialog.appendChild(el('div', 'font-mono text-mono-md text-light-primary mt-2', `Verification Code: ${cert.cert_code} • Issued: ${String(cert.issued_at || '').slice(0, 10)}`));

    const actions = el('div', 'flex flex-wrap items-center justify-center gap-3 mt-4 print:hidden');
    const printBtn = el('button', 'px-5 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm', 'Print / Save PDF');
    printBtn.type = 'button';
    printBtn.addEventListener('click', () => window.print());
    const closeBtn = el('button', 'px-4 py-2 rounded border border-light-outline-variant font-label text-label-sm', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => modal.remove());
    actions.append(printBtn, closeBtn);

    dialog.appendChild(actions);
    modal.appendChild(dialog);
  }

  async function initStudentPortal() {
    const user = await guardPortal('STUDENT');
    if (!user) return;

    let studentLiveRate = 10;
    let selectedRating = 5;
    document.querySelectorAll('#stuStarGroup button, .mob-star-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedRating = Number(btn.getAttribute('data-star') || 5);
      });
    });

    function updateStuWithdrawPreview() {
      const cr = Math.max(0, Number(getVal('stuWithdrawCreditsInput') || 0));
      const pkr = Math.round(cr * studentLiveRate);
      setText('stuWithdrawPkrPreview', `= Rs. ${pkr.toLocaleString()} PKR at live rate (1 Cr = Rs. ${studentLiveRate})`);
    }
    document.getElementById('stuWithdrawCreditsInput')?.addEventListener('input', updateStuWithdrawPreview);

    let studentCatalogCourses = [];
    async function loadStudentData() {
      const [dash, catRes] = await Promise.all([
        window.TGIApi.studentDashboard(),
        window.TGIApi.getCourses().catch(() => ({ data: { courses: [] } }))
      ]);
      const d = dash.data;
      studentCatalogCourses = Array.isArray(catRes?.data?.courses) ? catRes.data.courses : [];
      const p = d.profile;
      const rate = Number(d.credit_rate_pkr || 10);
      studentLiveRate = rate;
      const minWdr = Number(d.min_withdrawal_credits || 500);
      const enrollments = d.enrollments || [];
      const modules = d.modules || [];
      const lectures = d.lectures || [];
      const batches = d.upcoming_batches || [];
      const mediaAssets = d.media_assets || [];
      const jobs = d.jobs || [];
      const tickets = d.tickets || [];
      const notifications = d.notifications || [];
      const hourlyRate = Number(d.hourly_credit_rate || 5);
      const resumeCreditFee = Number(d.course_resume_credit_fee || 50);
      const certs = d.certificates || [];
      const anns = d.announcements || [];
      const txs = d.transactions || [];
      const rawMethods = d.payment_methods || [];
      const topupMethods = rawMethods.filter((pm) => !pm.supported_for || pm.supported_for === 'ALL' || pm.supported_for === 'TOPUP');
      const methods = topupMethods.length ? topupMethods : rawMethods;

      if (d.portal_navigation) applyPortalNavigation('STUDENT', d.portal_navigation);

      const heading = document.querySelector('[data-i18n="portalHeading"]');
      if (heading) heading.textContent = window.TGI_I18N?.getLang() === 'ur' ? `خوش آمدید، ${p.full_name}` : `Welcome, ${p.full_name}`;
      setText('stuSidebarId', p.static_id || 'PENDING ID');
      setText('stuHeaderName', p.full_name);
      setText('stuHeaderId', `${p.static_id || 'PENDING'} • Verified`);

      setText('stuMetricCourses', String(enrollments.length));
      setText('stuMetricCoursesSub', enrollments[0] ? `${trPhrase(enrollments[0].course?.title || '')} (${enrollments[0].study_mode})` : trPhrase('No active batch'));
      const gradedCount = modules.filter((m) => m.submission?.status === 'GRADED').length;
      setText('stuMetricAssignments', String(modules.length));
      setText('stuMetricAssignmentsSub', `${gradedCount} graded • ${modules.length - gradedCount} active`);
      setText('stuMetricCredits', `${p.credit_balance} Cr`);
      setText('stuMetricCreditsSub', `Rs. ${Number(d.pkr_equivalent || 0).toLocaleString()} PKR (1 Cr = Rs. ${rate} • ${hourlyRate} Cr/hr)`);
      setText('stuMetricCerts', String(certs.length));
      setText('stuHourlyRateText', `${hourlyRate} Credits / Hour (Balance: ${p.credit_balance} Cr)`);
      setText('stuMinWithdrawBadge', `Min Withdraw: ${minWdr} Cr`);

      const hrCourseSel = document.getElementById('stuHourlyCourseSelect');
      if (hrCourseSel && enrollments.length) {
        const prev = hrCourseSel.value;
        hrCourseSel.textContent = '';
        for (const e of enrollments) {
          const opt = document.createElement('option');
          opt.value = String(e.course_id);
          opt.textContent = trPhrase(e.course?.title || 'Program');
          hrCourseSel.appendChild(opt);
        }
        if (prev) hrCourseSel.value = prev;
      }

      renderNotificationsList({
        container: document.getElementById('stuNotificationsList'),
        badgeEl: document.getElementById('stuNotifBadge'),
        notifications,
        onReload: loadStudentData,
        onRespondTicket: (notif) => {
          document.querySelector('[data-tab="tickets"], [data-student-tab="tickets"], [data-mob-tab="tickets"]')?.click();
          setVal('stuTicketCategory', 'GENERAL');
          setVal('stuTicketSubject', `Re: ${notif.title}`.slice(0, 140));
          document.getElementById('stuTicketBody')?.focus();
        }
      });

      // Enrolled Batches with Pause / Resume (Credit Fee)
      const enrList = document.getElementById('stuEnrolledBatchesList');
      if (enrList) {
        enrList.textContent = '';
        if (!enrollments.length) {
          enrList.appendChild(el('div', 'p-gutter-sm rounded bg-light-surface-container-low text-body-md', 'No active enrollments yet.'));
        } else {
          for (const e of enrollments) {
            const card = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex flex-wrap items-center justify-between gap-3');
            const fullCourse = studentCatalogCourses.find((c) => Number(c.id) === Number(e.course_id)) || e.course;
            const left = el('div');
            const titleNode = el('div', 'font-title text-title-md text-light-on-surface', trPhrase(e.course?.title || 'Program'));
            if (fullCourse && window.TGICourseVideo) {
              titleNode.classList.add('cursor-pointer', 'hover:text-light-primary', 'hover:underline');
              titleNode.setAttribute('role', 'button');
              titleNode.setAttribute('tabindex', '0');
              const openEnrCourse = () => window.TGICourseVideo.openCoursePackageViewer(fullCourse, 'STUDENT', { creditRatePkr: rate });
              titleNode.addEventListener('click', openEnrCourse);
              titleNode.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  openEnrCourse();
                }
              });
            }
            left.appendChild(titleNode);
            left.appendChild(el('div', 'text-body-md text-light-on-surface-variant', `${trPhrase(e.package?.tier_name || 'Standard')} • ${e.study_mode} (${e.shift_slot})`));
            const right = el('div', 'flex flex-wrap items-center gap-2');
            const stBadgeClass = e.status === 'ACTIVE'
              ? 'bg-success-container text-on-success-container'
              : e.status === 'PAUSED'
                ? 'bg-warning-container text-on-warning-container'
                : 'bg-light-primary-container text-light-on-primary-container';
            right.appendChild(el('span', `px-2.5 py-0.5 rounded-full font-label text-label-sm ${stBadgeClass}`, trPhrase(e.status)));

            if (e.status === 'ACTIVE') {
              const pBtn = el('button', 'px-3 py-1 rounded border border-light-outline-variant bg-white text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-high', window.TGI_I18N?.t('btnPauseCourse', 'Pause Course') || 'Pause Course');
              pBtn.type = 'button';
              pBtn.addEventListener('click', async () => {
                try {
                  const out = await window.TGIApi.studentPauseEnrollment(e.id, 'Temporary student pause');
                  portalToast(out.message);
                  await loadStudentData();
                } catch (err) { portalToast(err.message, true); }
              });
              right.appendChild(pBtn);
            } else if (e.status === 'PAUSED') {
              const rBtn = el('button', 'px-3 py-1 rounded bg-light-secondary text-light-on-secondary font-label text-label-sm hover:opacity-95', `${window.TGI_I18N?.t('btnResumeCourse', 'Resume Course') || 'Resume Course'} (${resumeCreditFee} Cr)`);
              rBtn.type = 'button';
              rBtn.addEventListener('click', async () => {
                try {
                  const out = await window.TGIApi.studentResumeEnrollment(e.id);
                  portalToast(out.message);
                  await loadStudentData();
                } catch (err) { portalToast(err.message, true); }
              });
              right.appendChild(rBtn);
            }
            if (fullCourse && window.TGICourseVideo) {
              if (window.TGICourseVideo.hasAnyVideo(fullCourse)) {
                const pvBtn = el('button', 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap hover:opacity-95', window.TGI_I18N?.t('btnPlayVideo', 'Play Video') || 'Play Video');
                pvBtn.type = 'button';
                pvBtn.addEventListener('click', () => window.TGICourseVideo.openCourseVideoModal(fullCourse, fullCourse.feature_video_url ? 'feature' : 'policy'));
                right.appendChild(pvBtn);
              }
              const vpBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-white text-light-primary font-label text-label-sm whitespace-nowrap hover:bg-light-surface-container', window.TGI_I18N?.t('viewPackages', 'View Packages') || 'View Packages');
              vpBtn.type = 'button';
              vpBtn.addEventListener('click', () => window.TGICourseVideo.openCoursePackageViewer(fullCourse, 'STUDENT', { creditRatePkr: rate }));
              right.appendChild(vpBtn);
            }
            card.append(left, right);
            enrList.appendChild(card);
          }
        }
      }

      const stuCatMount = document.getElementById('stuCourseCatalogueMount');
      if (stuCatMount && window.TGICourseVideo && studentCatalogCourses.length) {
        window.TGICourseVideo.renderPortalCourseCatalogue(stuCatMount, studentCatalogCourses, 'STUDENT', { creditRatePkr: rate });
      }

      // Announcements
      const annBox = document.getElementById('stuAnnouncementsList');
      if (annBox) {
        annBox.textContent = '';
        for (const a of anns.slice(0, 4)) {
          const item = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant');
          item.appendChild(el('div', 'font-title text-title-md text-light-on-surface', `[${a.category}] ${a.title}`));
          item.appendChild(el('div', 'text-body-md text-light-on-surface-variant', a.body));
          annBox.appendChild(item);
        }
      }

      // Rating Course Selector
      const rateSel = document.getElementById('stuRateCourseSelect');
      if (rateSel && enrollments.length) {
        const prev = rateSel.value;
        rateSel.textContent = '';
        for (const e of enrollments) {
          const opt = document.createElement('option');
          opt.value = String(e.course_id);
          opt.textContent = `${e.course?.title || 'Course'} — ${e.package?.tier_name || ''}`;
          rateSel.appendChild(opt);
        }
        if (prev) rateSel.value = prev;
      }

      // Assignments & Modules Table (Desktop) & Cards (Mobile) with File Upload
      const modTbody = document.getElementById('stuModulesTbody');
      if (modTbody) {
        modTbody.textContent = '';
        for (const m of modules) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-4 py-3');
          td1.appendChild(el('div', 'font-semibold text-body-md text-light-on-surface', m.module_title));
          const notesDetail = el('div', 'text-label-sm text-light-on-surface-variant', `${m.course_title} • Notes: ${m.notes_file_path}`);
          const notesBox = el('div', 'hidden mt-1.5 p-2 rounded bg-light-surface-container-low border border-light-outline-variant text-[12px] text-light-on-surface', `Study Notes Resource: ${m.notes_file_path} (Due: ${String(m.due_date || '').slice(0, 10)})`);
          td1.append(notesDetail, notesBox);

          const td2 = el('td', 'px-4 py-3 text-body-md tabular-nums', String(m.due_date || '').slice(0, 10));

          const td3 = el('td', 'px-4 py-3');
          const stTxt = m.submission ? (m.submission.status === 'GRADED' ? `Graded (${m.submission.score}%)` : `Submitted (${m.submission.file_path})`) : 'Pending Upload';
          td3.appendChild(el('span', 'px-2.5 py-0.5 rounded-full text-label-sm font-label ' + (m.submission?.status === 'GRADED' ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'), stTxt));
          if (m.submission?.file_url && /^(\/uploads\/|https?:\/\/)/i.test(m.submission.file_url)) {
            const dlA = el('a', 'block mt-1 text-[11px] font-mono text-light-primary underline', `View: ${m.submission.file_path}`);
            dlA.href = m.submission.file_url;
            dlA.target = '_blank';
            dlA.rel = 'noopener noreferrer';
            td3.appendChild(dlA);
          }

          const td4 = el('td', 'px-4 py-3 flex flex-wrap items-center gap-2');
          const notesBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-label-sm font-label', 'Notes');
          notesBtn.type = 'button';
          notesBtn.addEventListener('click', () => notesBox.classList.toggle('hidden'));

          const fileIn = document.createElement('input');
          fileIn.type = 'file';
          fileIn.accept = '.pdf,.doc,.docx,.ppt,.pptx,.zip,.png,.jpg,.jpeg,.webp,.txt,.csv,.xls,.xlsx';
          fileIn.title = 'Upload assignment file';
          fileIn.className = 'w-44 text-[11px] text-light-on-surface-variant';

          const noteIn = document.createElement('input');
          noteIn.type = 'text';
          noteIn.value = m.submission?.submission_note || '';
          noteIn.placeholder = 'Optional note / link';
          noteIn.className = 'w-36 px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';

          const subBtn = el('button', 'px-3 py-1 rounded bg-light-primary text-light-on-primary text-label-sm font-label', m.submission ? 'Upload / Resubmit' : 'Upload & Submit');
          subBtn.type = 'button';
          subBtn.addEventListener('click', async () => {
            const file = fileIn.files?.[0];
            const noteVal = noteIn.value.trim();
            if (!file && !noteVal && !m.submission?.file_path) {
              return portalToast('Choose an assignment file to upload first.', true);
            }
            subBtn.disabled = true;
            try {
              let fileName = m.submission?.file_path || `assignment_${m.id}.pdf`;
              let fileUrl = m.submission?.file_url || '';
              if (file) {
                const b64 = await readFileAsBase64(file);
                const up = await window.TGIApi.studentUploadFile(file.name, b64);
                fileName = up.data.file_name;
                fileUrl = up.data.file_url;
              }
              const out = await window.TGIApi.studentSubmitAssignment(m.id, {
                file_name: fileName,
                file_url: fileUrl,
                note: noteVal
              });
              fileIn.value = '';
              portalToast(out.message);
              await loadStudentData();
            } catch (err) {
              portalToast(err.message, true);
              subBtn.disabled = false;
            }
          });
          td4.append(notesBtn, fileIn, noteIn, subBtn);
          tr.append(td1, td2, td3, td4);
          modTbody.appendChild(tr);
        }
      }

      const modMobList = document.getElementById('stuModulesList');
      if (modMobList) {
        modMobList.textContent = '';
        if (!modules.length) {
          modMobList.appendChild(el('div', 'p-3 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No course modules assigned yet.'));
        } else {
          for (const m of modules) {
            const card = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
            card.appendChild(el('div', 'font-title text-title-md text-light-on-surface', m.module_title));
            card.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `${m.course_title} • Notes: ${m.notes_file_path} • Due: ${String(m.due_date || '').slice(0, 10)}`));
            const stTxt = m.submission ? (m.submission.status === 'GRADED' ? `Graded (${m.submission.score}%)` : `Submitted: ${m.submission.file_path}`) : 'Pending Upload';
            card.appendChild(el('span', 'self-start px-2 py-0.5 rounded-full text-[11px] font-label ' + (m.submission?.status === 'GRADED' ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'), stTxt));
            if (m.submission?.file_url && /^(\/uploads\/|https?:\/\/)/i.test(m.submission.file_url)) {
              const dlA = el('a', 'text-[12px] font-mono text-light-primary underline', `View File: ${m.submission.file_path}`);
              dlA.href = m.submission.file_url;
              dlA.target = '_blank';
              dlA.rel = 'noopener noreferrer';
              card.appendChild(dlA);
            }
            const fileIn = document.createElement('input');
            fileIn.type = 'file';
            fileIn.accept = '.pdf,.doc,.docx,.ppt,.pptx,.zip,.png,.jpg,.jpeg,.webp,.txt,.csv,.xls,.xlsx';
            fileIn.className = 'w-full text-[12px] bg-white p-1 rounded border border-light-outline-variant';
            const row = el('div', 'flex gap-2');
            const noteIn = document.createElement('input');
            noteIn.type = 'text';
            noteIn.value = m.submission?.submission_note || '';
            noteIn.placeholder = 'Optional note';
            noteIn.className = 'flex-1 px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';
            const subBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm shrink-0', m.submission ? 'Upload / Resubmit' : 'Upload & Submit');
            subBtn.type = 'button';
            subBtn.addEventListener('click', async () => {
              const file = fileIn.files?.[0];
              const noteVal = noteIn.value.trim();
              if (!file && !noteVal && !m.submission?.file_path) {
                return portalToast('Select an assignment file first.', true);
              }
              subBtn.disabled = true;
              try {
                let fileName = m.submission?.file_path || `assignment_${m.id}.pdf`;
                let fileUrl = m.submission?.file_url || '';
                if (file) {
                  const b64 = await readFileAsBase64(file);
                  const up = await window.TGIApi.studentUploadFile(file.name, b64);
                  fileName = up.data.file_name;
                  fileUrl = up.data.file_url;
                }
                const out = await window.TGIApi.studentSubmitAssignment(m.id, {
                  file_name: fileName,
                  file_url: fileUrl,
                  note: noteVal
                });
                fileIn.value = '';
                portalToast(out.message);
                await loadStudentData();
              } catch (err) {
                portalToast(err.message, true);
                subBtn.disabled = false;
              }
            });
            row.append(noteIn, subBtn);
            card.append(fileIn, row);
            modMobList.appendChild(card);
          }
        }
      }

      // Featured Lecture + Lectures Table & Mobile List
      if (lectures.length) {
        const feat = lectures[0];
        setText('stuFeatLecTitle', `${feat.course_title} • ${feat.title}`);
        setText('stuFeatLecSub', `${feat.batch_label} • Progress: ${Math.round((feat.watched_seconds || 0) / Math.max(1, feat.duration_seconds || 3600) * 100)}%`);
        const featBtn = document.getElementById('stuFeatWatchBtn');
        if (featBtn) {
          featBtn.onclick = async () => {
            try {
              const nextSec = Math.min(feat.duration_seconds || 3600, (feat.watched_seconds || 0) + 600);
              const out = await window.TGIApi.studentLectureProgress(feat.id, nextSec);
              portalToast(`${out.message} Status: ${out.data.status}`);
              await loadStudentData();
            } catch (err) { portalToast(err.message, true); }
          };
        }
      }

      const lecTbody = document.getElementById('stuLecturesTbody');
      if (lecTbody) {
        lecTbody.textContent = '';
        for (const l of lectures) {
          const pct = Math.min(100, Math.round(((l.watched_seconds || 0) / Math.max(1, l.duration_seconds || 3600)) * 100));
          const tr = document.createElement('tr');
          tr.appendChild(el('td', 'px-4 py-3 text-body-md font-semibold', l.title));
          tr.appendChild(el('td', 'px-4 py-3 text-body-md text-light-on-surface-variant', `${l.course_title} (${l.batch_label}) • ${pct}% (${l.progress_status})`));
          const td3 = el('td', 'px-4 py-3 flex flex-wrap gap-2');
          if (l.watch_enabled) {
            const wBtn = el('button', 'px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm', 'Watch +10m');
            wBtn.type = 'button';
            wBtn.addEventListener('click', async () => {
              try {
                const nextSec = Math.min(l.duration_seconds || 3600, (l.watched_seconds || 0) + 600);
                await window.TGIApi.studentLectureProgress(l.id, nextSec);
                portalToast('Lecture progress saved (+10m).');
                await loadStudentData();
              } catch (err) { portalToast(err.message, true); }
            });
            td3.appendChild(wBtn);
          } else {
            td3.appendChild(el('span', 'px-2.5 py-1 rounded-full bg-light-error-container text-light-on-error-container font-label text-label-sm', 'Watch Locked'));
          }
          if (l.download_enabled) {
            const dBtn = el('button', 'px-3 py-1 rounded border border-light-outline-variant font-label text-label-sm', 'Download');
            dBtn.type = 'button';
            dBtn.addEventListener('click', () => portalToast(`Lecture resource ready: ${l.video_path}`));
            td3.appendChild(dBtn);
          }
          tr.appendChild(td3);
          lecTbody.appendChild(tr);
        }
      }

      const mobLecList = document.getElementById('stuMobileLecturesList');
      if (mobLecList) {
        mobLecList.textContent = '';
        for (const l of lectures) {
          const pct = Math.min(100, Math.round(((l.watched_seconds || 0) / Math.max(1, l.duration_seconds || 3600)) * 100));
          const card = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2');
          const left = el('div');
          left.appendChild(el('div', 'font-title text-title-md text-light-on-surface', l.title));
          left.appendChild(el('div', 'text-label-sm text-light-on-surface-variant', `${l.course_title} • ${pct}% watched`));
          card.appendChild(left);
          if (l.watch_enabled) {
            const wBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm shrink-0', '+10m');
            wBtn.type = 'button';
            wBtn.addEventListener('click', async () => {
              const nextSec = Math.min(l.duration_seconds || 3600, (l.watched_seconds || 0) + 600);
              await window.TGIApi.studentLectureProgress(l.id, nextSec);
              portalToast('Lecture progress saved.');
              await loadStudentData();
            });
            card.appendChild(wBtn);
          }
          mobLecList.appendChild(card);
        }
      }

      // Upcoming Batches with Advance Enrollment Booking
      const upGrid = document.getElementById('stuUpcomingBatchesGrid');
      if (upGrid) {
        upGrid.textContent = '';
        for (const b of batches) {
          const card = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col justify-between gap-2');
          const top = el('div');
          top.appendChild(el('div', 'font-title text-title-md text-light-on-surface', trPhrase(b.course_title)));
          top.appendChild(el('div', 'text-body-md text-light-on-surface-variant', `${trPhrase(b.schedule_mode)} • ${b.start_date} (${b.seats_available} seats)`));
          card.appendChild(top);
          if (b.already_booked) {
            card.appendChild(el('span', 'self-start px-2.5 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-sm', trPhrase('ADVANCE_BOOKED')));
          } else if (b.seats_available > 0) {
            const bookBtn = el('button', 'self-start px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:opacity-95', window.TGI_I18N?.t('btnAdvanceBook', 'Advance Book Seat') || 'Advance Book Seat');
            bookBtn.type = 'button';
            bookBtn.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.studentBookBatch(b.id);
                portalToast(out.message);
                await loadStudentData();
              } catch (err) { portalToast(err.message, true); }
            });
            card.appendChild(bookBtn);
          } else {
            card.appendChild(el('span', 'self-start px-2.5 py-1 rounded-full bg-light-error-container text-light-on-error-container font-label text-label-sm', 'Seats Full'));
          }
          upGrid.appendChild(card);
        }
      }

      // Course Media Library (Videos, Photos, PDFs, Documents)
      const stuMediaGrid = document.getElementById('stuMediaLibraryGrid');
      if (stuMediaGrid) {
        stuMediaGrid.textContent = '';
        if (!mediaAssets.length) {
          stuMediaGrid.appendChild(el('div', 'p-3 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No extra media files uploaded for your courses yet.'));
        } else {
          for (const m of mediaAssets) {
            const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col justify-between gap-2');
            const top = el('div', 'flex flex-col gap-1');
            top.appendChild(el('span', 'self-start px-2 py-0.5 rounded bg-light-primary text-white font-label text-[10px]', `${m.media_type} • ${trPhrase(m.course_title)}`));
            top.appendChild(el('div', 'font-title text-title-md text-light-on-surface', m.title));
            if (m.description) top.appendChild(el('div', 'text-body-md text-light-on-surface-variant', m.description));
            if (m.media_type === 'PHOTO' && m.watch_enabled && m.file_url) {
              const img = document.createElement('img');
              img.src = m.file_url;
              img.alt = m.title;
              img.className = 'w-full h-36 object-cover rounded border border-light-outline-variant mt-1';
              top.appendChild(img);
            }
            const actions = el('div', 'flex flex-wrap gap-2 pt-1');
            if (m.watch_enabled && m.file_url) {
              const openLink = el('a', 'px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm', m.media_type === 'VIDEO' ? 'Watch / Open' : 'View File');
              openLink.href = m.file_url;
              openLink.target = '_blank';
              openLink.rel = 'noopener noreferrer';
              actions.appendChild(openLink);
            }
            if (m.download_enabled && m.file_url) {
              const dlLink = el('a', 'px-3 py-1 rounded border border-light-outline-variant bg-white font-label text-label-sm', 'Download');
              dlLink.href = `${m.file_url}?download=1`;
              dlLink.setAttribute('download', m.file_name || 'resource');
              actions.appendChild(dlLink);
            }
            card.append(top, actions);
            stuMediaGrid.appendChild(card);
          }
        }
      }

      // Course-Matched Job Opportunities
      const stuJobsList = document.getElementById('stuJobsList');
      if (stuJobsList) {
        stuJobsList.textContent = '';
        if (!jobs.length) {
          stuJobsList.appendChild(el('div', 'p-3 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No active job openings posted yet.'));
        } else {
          for (const j of jobs) {
            const card = el('div', `p-4 rounded-md border flex flex-col justify-between gap-2 ${j.is_matched ? 'border-light-primary bg-light-primary/5' : 'border-light-outline-variant bg-light-surface-container-low'}`);
            const top = el('div', 'flex flex-col gap-1');
            const badgeRow = el('div', 'flex flex-wrap items-center gap-1.5');
            if (j.is_matched) {
              badgeRow.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-success-container text-on-success-container font-label text-[11px]', 'Matched to Your Course'));
            }
            badgeRow.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-light-surface-container-high text-light-on-surface font-label text-[11px]', trPhrase(j.course_title)));
            top.appendChild(badgeRow);
            top.appendChild(el('div', 'font-title text-title-md text-light-on-surface mt-1', j.title));
            top.appendChild(el('div', 'text-label-sm font-semibold text-light-secondary', `${j.company} • ${trPhrase(j.location)} • ${trPhrase(j.job_type)}`));
            top.appendChild(el('div', 'font-mono text-mono-md text-light-primary tabular-nums', j.salary_pkr));
            if (j.description) top.appendChild(el('p', 'text-body-md text-light-on-surface-variant', j.description));
            const foot = el('div', 'flex flex-wrap items-center gap-2 pt-2');
            if (j.applied) {
              foot.appendChild(el('span', 'px-3 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-sm', `Applied (${trPhrase(j.application_status || 'APPLIED')})`));
            } else {
              const appBtn = el('button', 'px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:opacity-95', window.TGI_I18N?.t('btnApplyNow', 'Apply Now') || 'Apply Now');
              appBtn.type = 'button';
              appBtn.addEventListener('click', async () => {
                try {
                  const out = await window.TGIApi.studentApplyJob(j.id, `Applying as enrolled student (${p.static_id || 'Student'})`);
                  portalToast(out.message);
                  await loadStudentData();
                } catch (err) { portalToast(err.message, true); }
              });
              foot.appendChild(appBtn);
            }
            if (j.apply_url && /^https?:\/\//i.test(j.apply_url)) {
              const extA = el('a', 'px-3 py-1.5 rounded border border-light-outline-variant bg-white font-label text-label-sm', 'External Link');
              extA.href = j.apply_url;
              extA.target = '_blank';
              extA.rel = 'noopener noreferrer';
              foot.appendChild(extA);
            }
            card.append(top, foot);
            stuJobsList.appendChild(card);
          }
        }
      }

      // Student Support Tickets
      renderTicketsList({
        container: document.getElementById('stuTicketsList'),
        tickets,
        isAdmin: false,
        onReload: loadStudentData
      });

      // Certificates
      const certBox = document.getElementById('stuCertificatesList');
      if (certBox) {
        certBox.textContent = '';
        if (!certs.length) {
          certBox.appendChild(el('div', 'text-body-md text-light-on-surface-variant', 'No verified certificates issued yet.'));
        } else {
          for (const c of certs) {
            const card = el('div', 'p-gutter-sm rounded bg-success-container text-on-success-container flex flex-wrap items-center justify-between gap-2');
            const info = el('div');
            info.appendChild(el('div', 'font-title text-title-md', `${c.course_title} (${c.cert_code})`));
            info.appendChild(el('div', 'text-label-sm', `Issued: ${String(c.issued_at || '').slice(0, 10)} • Status: ${c.status}`));
            const pBtn = el('button', 'px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm', 'Print / View');
            pBtn.type = 'button';
            pBtn.addEventListener('click', () => openPrintableCertificate(c, p.full_name, p.static_id));
            card.append(info, pBtn);
            certBox.appendChild(card);
          }
        }
      }

      // Wallet & Top-up
      setText('stuRefSummaryText', `Active Credits: ${p.credit_balance} Cr (Rs. ${Number(d.pkr_equivalent || 0).toLocaleString()} PKR). Share Static ID ${p.static_id || ''} • Minimum withdrawal: ${minWdr} Cr.`);
      const pmSel = document.getElementById('stuTopupMethodSelect');
      if (pmSel && methods.length) {
        const prevPm = pmSel.value;
        pmSel.textContent = '';
        for (const pm of methods) {
          const opt = document.createElement('option');
          opt.value = String(pm.id);
          opt.textContent = `${pm.title} (${pm.account_details})`;
          pmSel.appendChild(opt);
        }
        if (prevPm && methods.some((m) => String(m.id) === prevPm)) pmSel.value = prevPm;
        const syncStuTopupPreview = () => {
          const activePm = methods.find((m) => String(m.id) === String(pmSel.value)) || methods[0];
          renderPaymentMethodInfoCard({
            pm: activePm,
            boxId: 'stuTopupMethodInfoCard',
            titleId: 'stuTopupPmTitle',
            numberId: 'stuTopupPmNumber',
            instructionsId: 'stuTopupPmInstructions',
            copyBtnId: 'stuTopupCopyBtn',
            qrWrapId: 'stuTopupQrWrap',
            qrImgId: 'stuTopupQrImg'
          });
        };
        if (!pmSel.dataset.qrBound) {
          pmSel.dataset.qrBound = '1';
          pmSel.addEventListener('change', syncStuTopupPreview);
        }
        syncStuTopupPreview();
      }

      const finTbody = document.getElementById('stuFinanceTbody');
      if (finTbody) {
        finTbody.textContent = '';
        for (const tx of txs) {
          const tr = document.createElement('tr');
          tr.append(
            el('td', 'px-4 py-2 font-mono text-[12px]', tx.tx_code),
            el('td', 'px-4 py-2 text-body-md', `${trPhrase(tx.tx_type)} • ${tx.tx_reference}`),
            el('td', 'px-4 py-2 text-body-md tabular-nums', `${tx.credits_delta} Cr`),
            el('td', 'px-4 py-2 text-body-md tabular-nums', `Rs. ${Number(tx.amount_pkr || 0).toLocaleString()}`),
            el('td', 'px-4 py-2 font-label text-label-sm', trPhrase(tx.status))
          );
          finTbody.appendChild(tr);
        }
      }
      const finMobList = document.getElementById('stuMobFinanceList');
      if (finMobList) {
        finMobList.textContent = '';
        for (const tx of txs.slice(0, 8)) {
          const row = el('div', 'px-2.5 py-2 rounded bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
          row.appendChild(el('span', 'truncate', `${tx.tx_code} • ${trPhrase(tx.tx_type)}`));
          row.appendChild(el('span', 'font-mono shrink-0', `${tx.credits_delta} Cr (${trPhrase(tx.status)})`));
          finMobList.appendChild(row);
        }
      }
      setText('stuMobFinanceSummary', `${txs.length} transactions recorded • Balance: ${p.credit_balance} Cr`);

      // Profile & Two-Step Verification (2FA) fields
      setText('stuProfileStaticId', p.static_id || 'PENDING');
      setVal('stuProfileFullName', p.full_name);
      setVal('stuProfilePhone', p.phone);
      setVal('stuProfileCity', p.city);
      setVal('stuProfileAddress', p.address);
      const tfaBadge = document.getElementById('twoFactorStatusBadge');
      if (tfaBadge) {
        const on = Boolean(p.two_factor_enabled);
        tfaBadge.textContent = on ? `2FA: ON (${p.two_factor_channel || 'EMAIL'})` : '2FA: OFF';
        tfaBadge.className = on
          ? 'px-3 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-sm'
          : 'px-3 py-1 rounded-full bg-light-surface-container-high font-label text-label-sm';
      }
      setChk('twoFactorToggleChk', Boolean(p.two_factor_enabled));
      setVal('twoFactorChannelSelect', p.two_factor_channel || 'EMAIL');
      updateStuWithdrawPreview();
    }

    document.getElementById('saveTwoFactorBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('twoFactorMsg');
      try {
        const out = await window.TGIApi.updateTwoFactor(getChk('twoFactorToggleChk'), getVal('twoFactorChannelSelect') || 'EMAIL');
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuApplyCreditsBtn')?.addEventListener('click', () => {
      window.location.href = isMobilePath() ? '../fee-checkout-mobile/FeeCheckoutMobile.html' : '../fee-checkout/FeeCheckout.html';
    });

    document.getElementById('stuWithdrawBtn')?.addEventListener('click', async () => {
      const crStr = (document.getElementById('stuWithdrawCreditsInput')?.value || '').trim();
      const details = (document.getElementById('stuWithdrawDetailsInput')?.value || '').trim();
      const wMsg = document.getElementById('stuWithdrawMsg');
      if (!crStr || Number(crStr) <= 0) {
        const msg = 'Enter the number of credits to withdraw.';
        if (wMsg) showBanner(wMsg, msg, true);
        return portalToast(msg, true);
      }
      if (!details) {
        const msg = 'Enter your JazzCash, EasyPaisa, or Bank IBAN receiving details.';
        if (wMsg) showBanner(wMsg, msg, true);
        return portalToast(msg, true);
      }
      try {
        const out = await window.TGIApi.studentWithdraw(Number(crStr), details);
        if (wMsg) showBanner(wMsg, out.message, false);
        portalToast(out.message);
        setVal('stuWithdrawCreditsInput', '');
        updateStuWithdrawPreview();
        await loadStudentData();
      } catch (err) {
        if (wMsg) showBanner(wMsg, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuHourlyUseBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('stuHourlyMsg');
      try {
        const out = await window.TGIApi.studentHourlyUsage({
          hours: Number(getVal('stuHourlyHoursInput') || 1),
          course_id: Number(getVal('stuHourlyCourseSelect') || 0),
          note: getVal('stuHourlyNoteInput')
        });
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        setVal('stuHourlyNoteInput', '');
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuShareCreditsForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msgEl = document.getElementById('stuShareMsg');
      try {
        const out = await window.TGIApi.studentShareCredits({
          recipient_identifier: getVal('stuShareRecipientInput'),
          credits: Number(getVal('stuShareCreditsInput') || 0),
          note: getVal('stuShareNoteInput')
        });
        document.getElementById('stuShareCreditsForm').reset();
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuMarkAllReadBtn')?.addEventListener('click', async () => {
      await window.TGIApi.markAllNotificationsRead().catch(() => {});
      await loadStudentData();
    });

    document.getElementById('stuTopupBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('stuTopupMsg');
      try {
        const out = await window.TGIApi.studentTopup({
          amount_pkr: Number(getVal('stuTopupAmountSelect') || 2000),
          payment_method_id: Number(getVal('stuTopupMethodSelect') || 1),
          tx_reference: getVal('stuTopupTidInput')
        });
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        setVal('stuTopupTidInput', '');
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuRedeemBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('stuRedeemMsg');
      try {
        const out = await window.TGIApi.studentRedeemCode(getVal('stuRedeemCodeInput'));
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        setVal('stuRedeemCodeInput', '');
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('submitRatingBtn')?.addEventListener('click', async () => {
      const reviewText = getVal('stuReviewInput');
      const courseId = Number(getVal('stuRateCourseSelect') || 1);
      const msg = document.getElementById('ratingSubmittedMsg');
      try {
        const out = await window.TGIApi.submitReview({ course_id: courseId, rating: selectedRating, review_text: reviewText });
        showBanner(msg, out.message, false);
        setVal('stuReviewInput', '');
      } catch (err) {
        showBanner(msg, err.message, true);
      }
    });

    document.getElementById('stuSaveProfileBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('stuProfileMsg');
      try {
        const out = await window.TGIApi.studentUpdateProfile({
          full_name: getVal('stuProfileFullName'),
          phone: getVal('stuProfilePhone'),
          city: getVal('stuProfileCity'),
          address: getVal('stuProfileAddress')
        });
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        await loadStudentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('stuTicketForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msgEl = document.getElementById('stuTicketMsg');
      try {
        const out = await window.TGIApi.createTicket({
          subject: getVal('stuTicketSubject'),
          category: getVal('stuTicketCategory') || 'GENERAL',
          priority: getVal('stuTicketPriority') || 'NORMAL',
          message: getVal('stuTicketBody')
        });
        document.getElementById('stuTicketForm').reset();
        showBanner(msgEl, out.message, false);
        await loadStudentData();
      } catch (err) {
        showBanner(msgEl, err.message, true);
      }
    });

    window.addEventListener('tgi:langchange', () => {
      loadStudentData().catch(() => {});
    });

    window.__TGI_PORTAL_REFRESH = () => {
      if (!shouldPauseLiveSync()) loadStudentData().catch(() => {});
    };

    await loadStudentData();
    setInterval(() => {
      if (!shouldPauseLiveSync()) loadStudentData().catch(() => {});
    }, 15000);
  }

  // ── 8. AGENT PORTAL HYDRATION ──────────────────────────────────────────────
  async function initAgentPortal() {
    const user = await guardPortal('AGENT');
    if (!user) return;

    let agentStaticId = user.static_id || 'TGI-AGT';
    let minWdr = 500;
    let currentCredits = 0;
    let agentLiveRate = 10;

    function updateAgtWithdrawPreview() {
      const cr = Math.max(0, Number(getVal('agtWithdrawCreditsInput') || 0));
      const pkr = Math.round(cr * agentLiveRate);
      setText('agtWithdrawPkrPreview', `= Rs. ${pkr.toLocaleString()} PKR at live rate (1 Cr = Rs. ${agentLiveRate})`);
    }
    document.getElementById('agtWithdrawCreditsInput')?.addEventListener('input', updateAgtWithdrawPreview);

    let agentCatalogCourses = [];
    async function loadAgentData() {
      const [dash, catRes] = await Promise.all([
        window.TGIApi.agentDashboard(),
        window.TGIApi.getCourses().catch(() => ({ data: { courses: [] } }))
      ]);
      const d = dash.data;
      agentCatalogCourses = Array.isArray(catRes?.data?.courses) ? catRes.data.courses : [];
      const p = d.profile;
      const ext = d.agent_profile || {};
      const subs = d.subscriptions || [];
      const activeSub = subs[0] || null;
      const refs = d.referrals || [];
      const pkgs = d.target_packages || [];
      const rawMethods = d.payment_methods || [];
      const topupMethods = rawMethods.filter((pm) => !pm.supported_for || pm.supported_for === 'ALL' || pm.supported_for === 'TOPUP');
      const methods = topupMethods.length ? topupMethods : rawMethods;
      const updates = d.updates || [];
      const rate = Number(d.credit_rate_pkr || 10);
      agentLiveRate = rate;

      if (d.portal_navigation) applyPortalNavigation('AGENT', d.portal_navigation);

      agentStaticId = p.static_id || 'PENDING';
      currentCredits = Number(p.credit_balance || 0);
      minWdr = Number(d.min_withdrawal_credits || 500);

      const heading = document.querySelector('[data-i18n="agentHeading"]');
      if (heading) heading.textContent = `Agent Dashboard — ${p.full_name}`;
      setText('agtSidebarId', agentStaticId);
      setText('agtHeaderName', p.full_name);
      setText('agtHeaderId', `${agentStaticId} • Active`);

      const targetPkg = activeSub?.package;
      const terms = d.effective_terms || {};
      const targetMin = terms.monthly_target || targetPkg?.min_admissions || 4;
      const commPct = terms.commission_pct ?? targetPkg?.commission_pct ?? 5;
      const firstMonthPct = Number(terms.commission_pct ?? d.first_month_fee_pct ?? commPct ?? 5);
      const perAdmCr = Number(d.per_admission_credits ?? 50);
      const salaryPkr = terms.base_salary_pkr ?? targetPkg?.base_salary_pkr ?? 10000;
      const validCount = activeSub?.valid_admissions_count || 0;
      const pctBar = Math.min(100, Math.round((validCount / Math.max(1, targetMin)) * 100));
      setText('agtTargetHeading', `${validCount} / ${targetMin} Valid Admissions`);
      setText('agtTargetBadge', terms.is_custom ? `${trPhrase(targetPkg ? targetPkg.name : 'Custom')} • Custom Terms` : (targetPkg ? trPhrase(targetPkg.name) : 'Startup Offer'));
      const bar = document.getElementById('agtTargetBar');
      if (bar) bar.style.width = `${pctBar}%`;

      setText('agtCommissionPct', `${firstMonthPct}%`);
      setText('agtPerAdmBonusText', `+${perAdmCr} Cr per approved student • First-month fee ${firstMonthPct}%`);
      setText('agtSalaryPkr', `Rs. ${Number(salaryPkr).toLocaleString()}`);
      setText('agtSalaryStatus', activeSub ? `${activeSub.month_key} • ${activeSub.status}` : 'Activate a monthly target package');
      setText('agtWalletText', `${currentCredits} Cr (Rs. ${Number(d.pkr_equivalent || 0).toLocaleString()} PKR)`);
      setText('agtCreditRateText', `1 Credit = Rs. ${rate} PKR`);
      setText('agtMinWithdrawBadge', `Min Withdraw: ${minWdr} Cr`);
      const refLink = `${window.location.origin}/admissions-registration/AdmissionsRegistration.html?ref=${agentStaticId}`;
      setVal('agtReferralLinkInput', refLink);
      updateAgtWithdrawPreview();

      renderNotificationsList({
        container: document.getElementById('agtNotificationsList'),
        badgeEl: document.getElementById('agtNotifBadge'),
        notifications: d.notifications || [],
        onReload: loadAgentData,
        onRespondTicket: (notif) => {
          document.querySelector('[data-agent-tab="tickets"], [data-mob-tab="tickets"]')?.click();
          setVal('agtTicketCategory', 'GENERAL');
          setVal('agtTicketSubject', `Re: ${notif.title}`.slice(0, 140));
          document.getElementById('agtTicketBody')?.focus();
        }
      });

      // Referred Students Network
      const netTbody = document.getElementById('agtNetworkTbody');
      if (netTbody) {
        netTbody.textContent = '';
        if (!refs.length) {
          const tr = document.createElement('tr');
          const td = el('td', 'px-4 py-3 text-body-md text-light-on-surface-variant', 'No student admissions attributed to your Static ID yet.');
          td.colSpan = 4;
          tr.appendChild(td);
          netTbody.appendChild(tr);
        } else {
          for (const r of refs) {
            const tr = document.createElement('tr');
            tr.append(
              el('td', 'px-4 py-3 font-semibold text-body-md', r.full_name),
              el('td', 'px-4 py-3 font-mono text-mono-md text-light-primary', r.static_id || 'PENDING'),
              el('td', 'px-4 py-3 text-body-md', r.role),
              el('td', 'px-4 py-3 font-label text-label-sm', r.status)
            );
            netTbody.appendChild(tr);
          }
        }
      }

      const mobNet = document.getElementById('agtMobNetworkList');
      if (mobNet) {
        mobNet.textContent = '';
        for (const r of refs) {
          const row = el('div', 'p-gutter-sm rounded bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2');
          row.appendChild(el('span', 'text-body-md font-semibold', `${r.full_name} (${r.static_id || 'PENDING'})`));
          row.appendChild(el('span', 'font-label text-label-sm text-success', r.status));
          mobNet.appendChild(row);
        }
      }

      // Target Packages Grid (Desktop) & Select (Mobile)
      setText('activePkgBadge', activeSub ? `${targetPkg?.name || 'Active'} (${activeSub.month_key})` : 'None Active');
      const pkgGrid = document.getElementById('agtTargetPackagesGrid');
      if (pkgGrid) {
        pkgGrid.textContent = '';
        for (const tp of pkgs) {
          const isCurrent = activeSub && activeSub.package_id === tp.id;
          const card = el('div', 'p-gutter-md rounded-md border flex flex-col justify-between gap-2 ' + (isCurrent ? 'border-2 border-light-secondary bg-light-secondary/5' : 'border-light-outline-variant bg-light-surface-container-low'));
          const top = el('div');
          top.appendChild(el('div', 'font-title text-title-md text-light-on-surface', tp.name));
          top.appendChild(el('div', 'font-mono text-mono-md text-light-primary', `${tp.credit_cost} Credits • Target ${tp.min_admissions}+`));
          top.appendChild(el('div', 'text-body-md text-light-on-surface-variant', `${tp.commission_pct}% Commission • Rs. ${Number(tp.base_salary_pkr).toLocaleString()} Salary`));
          const btn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-light-on-secondary font-label text-label-sm', isCurrent ? 'Active This Month' : 'Activate Package');
          btn.type = 'button';
          btn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.agentActivatePkg(tp.id);
              portalToast(out.message);
              await loadAgentData();
            } catch (err) { portalToast(err.message, true); }
          });
          card.append(top, btn);
          pkgGrid.appendChild(card);
        }
      }

      const mobPkgSel = document.getElementById('agtMobPkgSelect');
      if (mobPkgSel && pkgs.length) {
        mobPkgSel.textContent = '';
        for (const tp of pkgs) {
          const opt = document.createElement('option');
          opt.value = String(tp.id);
          opt.textContent = `${tp.name} — ${tp.credit_cost} Cr (${tp.min_admissions}+ admissions)`;
          mobPkgSel.appendChild(opt);
        }
      }

      // Top-up methods
      const topPm = document.getElementById('agtTopupMethodSelect');
      if (topPm && methods.length) {
        const prevPm = topPm.value;
        topPm.textContent = '';
        for (const pm of methods) {
          const opt = document.createElement('option');
          opt.value = String(pm.id);
          opt.textContent = `${pm.title} (${pm.account_details})`;
          topPm.appendChild(opt);
        }
        if (prevPm && methods.some((m) => String(m.id) === prevPm)) topPm.value = prevPm;
        const syncAgtTopupPreview = () => {
          const activePm = methods.find((m) => String(m.id) === String(topPm.value)) || methods[0];
          renderPaymentMethodInfoCard({
            pm: activePm,
            boxId: 'agtTopupMethodInfoCard',
            titleId: 'agtTopupPmTitle',
            numberId: 'agtTopupPmNumber',
            instructionsId: 'agtTopupPmInstructions',
            copyBtnId: 'agtTopupCopyBtn',
            qrWrapId: 'agtTopupQrWrap',
            qrImgId: 'agtTopupQrImg'
          });
        };
        if (!topPm.dataset.qrBound) {
          topPm.dataset.qrBound = '1';
          topPm.addEventListener('change', syncAgtTopupPreview);
        }
        syncAgtTopupPreview();
      }

      // Banking & Profile fields
      setText('agtBankStatusBadge', ext.bank_verified ? 'Verified Account' : 'Verification Pending');
      setVal('agtBankProvider', ext.bank_provider || '');
      setVal('agtAccountTitle', ext.account_title || p.full_name);
      setVal('agtIban', ext.iban_or_wallet || '');
      setVal('agtBranchCity', ext.branch_city || p.city);

      setText('agtProfileStaticId', agentStaticId);
      setVal('agtFullName', p.full_name);
      setVal('agtPhone', p.phone);
      setVal('agtCity', p.city);
      setVal('agtOutreachFocus', ext.outreach_focus || '');
      setVal('agtBio', ext.bio || '');
      const tfaBadge = document.getElementById('twoFactorStatusBadge');
      if (tfaBadge) {
        const on = Boolean(p.two_factor_enabled);
        tfaBadge.textContent = on ? `2FA: ON (${p.two_factor_channel || 'EMAIL'})` : '2FA: OFF';
        tfaBadge.className = on
          ? 'px-3 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-sm'
          : 'px-3 py-1 rounded-full bg-light-surface-container-high font-label text-label-sm';
      }
      setChk('twoFactorToggleChk', Boolean(p.two_factor_enabled));
      setVal('twoFactorChannelSelect', p.two_factor_channel || 'EMAIL');

      // Updates
      const updGrid = document.getElementById('agtUpdatesGrid');
      if (updGrid) {
        updGrid.textContent = '';
        for (const u of updates) {
          const card = el('article', 'p-gutter-md rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-1');
          card.appendChild(el('span', 'self-start px-2 py-0.5 rounded-full bg-light-secondary text-light-on-secondary font-label text-label-sm', u.category));
          card.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', u.title));
          card.appendChild(el('p', 'text-body-md text-light-on-surface-variant', u.body));
          updGrid.appendChild(card);
        }
      }

      renderTicketsList({
        container: document.getElementById('agtTicketsList'),
        tickets: d.tickets || [],
        isAdmin: false,
        onReload: loadAgentData
      });

      const agtCatMount = document.getElementById('agtCourseCatalogueMount');
      if (agtCatMount && window.TGICourseVideo && agentCatalogCourses.length) {
        window.TGICourseVideo.renderPortalCourseCatalogue(agtCatMount, agentCatalogCourses, 'AGENT', {
          creditRatePkr: rate,
          firstMonthPct,
          perAdmissionCredits: perAdmCr,
          agentStaticId
        });
      }

      renderAgentCourseCommissions(
        document.getElementById('agtCourseCommissionsMount'),
        d,
        agentCatalogCourses,
        agentStaticId
      );
    }

    function renderAgentCourseCommissions(mountEl, d, catalogCourses, staticId) {
      if (!mountEl) return;
      mountEl.textContent = '';

      const rate = Number(d.credit_rate_pkr || 10);
      const terms = d.effective_terms || {};
      const firstMonthPct = Number(terms.commission_pct ?? d.first_month_fee_pct ?? 5);
      const perAdmCr = Number(d.per_admission_credits ?? 50);
      const list = Array.isArray(d.course_package_commissions) && d.course_package_commissions.length
        ? d.course_package_commissions
        : (catalogCourses || []).map((c) => ({
            course_id: c.id,
            slug: c.slug || '',
            title: c.title,
            title_ur: c.title_ur || '',
            category: c.category,
            category_label: c.category_label,
            thumbnail_url: c.thumbnail_url || '',
            packages: (c.packages || []).map((p) => {
              const fee = Number(p.fee_pkr || 0);
              const feePkr = Math.round(fee * (firstMonthPct / 100));
              const feeCr = Math.round(feePkr / Math.max(1, rate));
              const bonusPkr = perAdmCr * rate;
              return {
                id: p.id,
                tier_name: p.tier_name,
                tier_name_ur: p.tier_name_ur || '',
                fee_pkr: fee,
                duration_summary: p.duration_summary || '',
                is_featured: Boolean(p.is_featured),
                agent_commission: {
                  commission_pct: firstMonthPct,
                  fee_commission_credits: feeCr,
                  fee_commission_pkr: feePkr,
                  admission_bonus_credits: perAdmCr,
                  admission_bonus_pkr: bonusPkr,
                  total_est_credits: feeCr + perAdmCr,
                  total_est_pkr: feePkr + bonusPkr
                }
              };
            })
          }));

      const summaryCard = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-sm');
      const sumTop = el('div', 'flex flex-wrap items-center justify-between gap-2');
      const sumText = el('div');
      sumText.appendChild(el('h2', 'font-headline text-headline-sm text-light-on-surface', 'Course Package Commissions Schedule'));
      sumText.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'See exact commission and admission bonus you earn per student enrollment across every active course package.'));
      sumTop.appendChild(sumText);

      const termsBadge = el(
        'span',
        'px-3 py-1 rounded-full bg-success-container text-on-success-container font-label text-label-sm tabular-nums',
        `${firstMonthPct}% 1st-Month Fee + ${perAdmCr} Cr Bonus (1 Cr = Rs. ${rate})`
      );
      sumTop.appendChild(termsBadge);
      summaryCard.appendChild(sumTop);

      const filterBar = el('div', 'flex flex-wrap items-center gap-2 pt-2 border-t border-light-outline-variant');
      const searchInp = document.createElement('input');
      searchInp.type = 'search';
      searchInp.placeholder = 'Search course or package...';
      searchInp.className = 'px-3 py-1.5 rounded border border-light-outline-variant bg-white text-body-md flex-1 min-w-[200px]';
      const catSel = document.createElement('select');
      catSel.className = 'px-3 py-1.5 rounded border border-light-outline-variant bg-white text-body-md';
      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = 'All Categories';
      catSel.appendChild(allOpt);
      const seenCats = new Map();
      for (const c of list) {
        if (c.category && !seenCats.has(c.category)) seenCats.set(c.category, c.category_label || c.category);
      }
      for (const [k, label] of seenCats.entries()) {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = label;
        catSel.appendChild(opt);
      }
      filterBar.append(searchInp, catSel);
      summaryCard.appendChild(filterBar);
      mountEl.appendChild(summaryCard);

      const listMount = el('div', 'flex flex-col gap-gutter-md');
      mountEl.appendChild(listMount);

      const drawList = () => {
        listMount.textContent = '';
        const q = (searchInp.value || '').trim().toLowerCase();
        const cat = catSel.value || 'all';
        const filtered = list.filter((c) => {
          if (cat !== 'all' && c.category !== cat) return false;
          if (!q) return true;
          const pkgMatch = (c.packages || []).some((p) => (p.tier_name || '').toLowerCase().includes(q));
          return (c.title || '').toLowerCase().includes(q) || (c.category_label || '').toLowerCase().includes(q) || pkgMatch;
        });

        if (!filtered.length) {
          listMount.appendChild(el('div', 'p-gutter-md rounded bg-light-surface-container-low border border-light-outline-variant text-body-md text-light-on-surface-variant', 'No matching courses found for the active filter.'));
          return;
        }

        const refBase = isMobilePath() ? '../admissions-registration-mobile/AdmissionsRegistrationMobile.html' : '../admissions-registration/AdmissionsRegistration.html';
        for (const c of filtered) {
          const fullCourse = (catalogCourses || []).find((x) => Number(x.id) === Number(c.course_id)) || null;
          const card = el('article', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm');

          const head = el('div', 'flex flex-wrap items-center justify-between gap-3 pb-gutter-xs border-b border-light-outline-variant');
          const headLeft = el('div', 'flex items-center gap-3 min-w-0');
          if (c.thumbnail_url) {
            const thumb = document.createElement('img');
            thumb.src = c.thumbnail_url;
            thumb.alt = c.title;
            thumb.className = 'w-14 h-10 rounded object-cover border border-light-outline-variant shrink-0';
            if (fullCourse && window.TGICourseVideo) {
              thumb.classList.add('cursor-pointer');
              thumb.addEventListener('click', () => window.TGICourseVideo.openCoursePackageViewer(fullCourse, 'AGENT', {
                creditRatePkr: rate,
                firstMonthPct,
                perAdmissionCredits: perAdmCr,
                agentStaticId: staticId
              }));
            }
            headLeft.appendChild(thumb);
          }
          const titleBox = el('div', 'min-w-0');
          if (c.category_label) {
            titleBox.appendChild(el('span', 'text-[11px] font-label uppercase tracking-wider text-light-secondary block', c.category_label));
          }
          const h3 = el('h3', 'font-title text-title-md text-light-on-surface', c.title);
          if (fullCourse && window.TGICourseVideo) {
            h3.classList.add('cursor-pointer', 'hover:text-light-primary', 'hover:underline');
            h3.setAttribute('role', 'button');
            h3.setAttribute('tabindex', '0');
            const openViewer = () => window.TGICourseVideo.openCoursePackageViewer(fullCourse, 'AGENT', {
              creditRatePkr: rate,
              firstMonthPct,
              perAdmissionCredits: perAdmCr,
              agentStaticId: staticId
            });
            h3.addEventListener('click', openViewer);
            h3.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openViewer(); }
            });
          }
          titleBox.appendChild(h3);
          headLeft.appendChild(titleBox);
          head.appendChild(headLeft);

          if (fullCourse && window.TGICourseVideo) {
            const viewCourseBtn = el('button', 'px-3 py-1 rounded border border-light-outline-variant bg-white text-light-primary font-label text-label-sm hover:bg-light-surface-container', 'View Course Details');
            viewCourseBtn.type = 'button';
            viewCourseBtn.addEventListener('click', () => window.TGICourseVideo.openCoursePackageViewer(fullCourse, 'AGENT', {
              creditRatePkr: rate,
              firstMonthPct,
              perAdmissionCredits: perAdmCr,
              agentStaticId: staticId
            }));
            head.appendChild(viewCourseBtn);
          }
          card.appendChild(head);

          const pkgs = Array.isArray(c.packages) ? c.packages : [];
          if (!pkgs.length) {
            card.appendChild(el('div', 'text-body-md text-light-on-surface-variant', 'No packages configured for this course yet.'));
          } else {
            const tableWrap = el('div', 'overflow-x-auto border border-light-outline-variant rounded-md');
            const tbl = el('table', 'w-full text-left border-collapse');
            const thead = el('thead', 'bg-light-surface-container-low border-b border-light-outline-variant');
            const thr = document.createElement('tr');
            for (const col of ['Package Tier', 'Fee (PKR)', '1st-Month Comm', 'Admission Bonus', 'Total Est. Earning', 'Referral']) {
              thr.appendChild(el('th', 'px-3 py-2 font-label text-label-sm uppercase text-light-on-surface-variant whitespace-nowrap', col));
            }
            thead.appendChild(thr);
            const tbody = el('tbody', 'divide-y divide-light-outline-variant');
            for (const p of pkgs) {
              const ac = p.agent_commission || {};
              const tr = document.createElement('tr');
              const tierTd = el('td', 'px-3 py-2.5');
              tierTd.appendChild(el('div', 'font-title text-[14px] text-light-on-surface', p.tier_name));
              if (p.duration_summary) {
                tierTd.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', p.duration_summary));
              }
              const feeTd = el('td', 'px-3 py-2.5 font-mono text-[13px] tabular-nums whitespace-nowrap', `Rs. ${Number(p.fee_pkr || 0).toLocaleString()}`);
              const commTd = el('td', 'px-3 py-2.5 font-mono text-[13px] text-light-primary tabular-nums whitespace-nowrap', `${ac.commission_pct ?? firstMonthPct}% • Rs. ${Number(ac.fee_commission_pkr || 0).toLocaleString()} (${ac.fee_commission_credits || 0} Cr)`);
              const bonusTd = el('td', 'px-3 py-2.5 font-mono text-[13px] text-light-secondary tabular-nums whitespace-nowrap', `+${ac.admission_bonus_credits ?? perAdmCr} Cr (Rs. ${Number(ac.admission_bonus_pkr || 0).toLocaleString()})`);
              const totalTd = el('td', 'px-3 py-2.5 font-mono text-[13px] font-bold text-success tabular-nums whitespace-nowrap', `Rs. ${Number(ac.total_est_pkr || 0).toLocaleString()} (${ac.total_est_credits || 0} Cr)`);
              const refTd = el('td', 'px-3 py-2.5 whitespace-nowrap');
              const copyPkgBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-[11px] hover:opacity-95', 'Copy Referral Link');
              copyPkgBtn.type = 'button';
              copyPkgBtn.addEventListener('click', async () => {
                const url = new URL(`${refBase}?ref=${encodeURIComponent(staticId)}&course=${encodeURIComponent(c.course_id)}&pkg=${encodeURIComponent(p.id)}`, window.location.href).href;
                try {
                  await navigator.clipboard.writeText(url);
                  portalToast(`Copied referral link for ${c.title} (${p.tier_name})`);
                } catch {
                  portalToast(`Referral Link: ${url}`);
                }
              });
              refTd.appendChild(copyPkgBtn);
              tr.append(tierTd, feeTd, commTd, bonusTd, totalTd, refTd);
              tbody.appendChild(tr);
            }
            tbl.append(thead, tbody);
            tableWrap.appendChild(tbl);
            card.appendChild(tableWrap);
          }

          listMount.appendChild(card);
        }
      };

      searchInp.addEventListener('input', drawList);
      catSel.addEventListener('change', drawList);
      drawList();
    }

    document.getElementById('copyCodeBtn')?.addEventListener('click', async () => {
      const shareText = `${window.location.origin}/admissions-registration/AdmissionsRegistration.html?ref=${agentStaticId}`;
      const statusEl = document.getElementById('agtCopyStatus');
      const refBox = document.getElementById('agtReferralLinkInput');
      if (refBox) {
        refBox.value = shareText;
        refBox.select?.();
      }
      try {
        await navigator.clipboard.writeText(shareText);
        if (statusEl) showBanner(statusEl, `Copied referral link with Static ID ${agentStaticId}`, false);
        portalToast(`Copied referral link (${agentStaticId})`);
      } catch {
        if (statusEl) showBanner(statusEl, `Copy your link from the box above: ${shareText}`, false);
        portalToast(`Select & copy your referral link (${agentStaticId})`);
      }
    });

    document.getElementById('agtMobActivatePkgBtn')?.addEventListener('click', async () => {
      const pkgMsg = document.getElementById('agtPkgMsg');
      try {
        const out = await window.TGIApi.agentActivatePkg(Number(getVal('agtMobPkgSelect') || 1));
        if (pkgMsg) showBanner(pkgMsg, out.message, false);
        portalToast(out.message);
        await loadAgentData();
      } catch (err) {
        if (pkgMsg) showBanner(pkgMsg, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('topupBtn')?.addEventListener('click', async () => {
      const msg = document.getElementById('topupMsg');
      try {
        const out = await window.TGIApi.agentTopup({
          amount_pkr: Number(getVal('agtTopupAmountSelect') || 5000),
          payment_method_id: Number(getVal('agtTopupMethodSelect') || 1),
          tx_reference: getVal('topupTxInput')
        });
        showBanner(msg, out.message, false);
        setVal('topupTxInput', '');
        await loadAgentData();
      } catch (err) {
        showBanner(msg, err.message, true);
      }
    });

    document.getElementById('agtWithdrawBtn')?.addEventListener('click', async () => {
      const crVal = Number(getVal('agtWithdrawCreditsInput') || 0);
      const detailsVal = getVal('agtWithdrawDetailsInput').trim();
      const wMsg = document.getElementById('agtWithdrawMsg');
      if (!Number.isFinite(crVal) || crVal <= 0) {
        const msg = `Enter credits to withdraw (minimum ${minWdr} Cr).`;
        if (wMsg) showBanner(wMsg, msg, true);
        return portalToast(msg, true);
      }
      try {
        const out = await window.TGIApi.agentWithdraw(crVal, detailsVal);
        if (wMsg) showBanner(wMsg, out.message, false);
        portalToast(out.message);
        setVal('agtWithdrawCreditsInput', '');
        await loadAgentData();
      } catch (err) {
        if (wMsg) showBanner(wMsg, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('bankingForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('bankSavedMsg');
      try {
        const out = await window.TGIApi.agentUpdateBanking({
          bank_provider: getVal('agtBankProvider'),
          account_title: getVal('agtAccountTitle'),
          iban_or_wallet: getVal('agtIban'),
          branch_city: getVal('agtBranchCity')
        });
        showBanner(msg, out.message, false);
        await loadAgentData();
      } catch (err) {
        showBanner(msg, err.message, true);
      }
    });

    document.getElementById('profileForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = document.getElementById('profileSavedMsg');
      try {
        const out = await window.TGIApi.agentUpdateProfile({
          full_name: getVal('agtFullName'),
          phone: getVal('agtPhone'),
          city: getVal('agtCity'),
          outreach_focus: getVal('agtOutreachFocus'),
          bio: getVal('agtBio')
        });
        showBanner(msg, out.message, false);
        await loadAgentData();
      } catch (err) {
        showBanner(msg, err.message, true);
      }
    });

    document.getElementById('agtTicketForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msgEl = document.getElementById('agtTicketMsg');
      try {
        const out = await window.TGIApi.createTicket({
          subject: getVal('agtTicketSubject'),
          category: getVal('agtTicketCategory') || 'GENERAL',
          priority: getVal('agtTicketPriority') || 'NORMAL',
          message: getVal('agtTicketBody')
        });
        document.getElementById('agtTicketForm').reset();
        showBanner(msgEl, out.message, false);
        await loadAgentData();
      } catch (err) {
        showBanner(msgEl, err.message, true);
      }
    });

    document.getElementById('saveTwoFactorBtn')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('twoFactorMsg');
      try {
        const out = await window.TGIApi.updateTwoFactor(getChk('twoFactorToggleChk'), getVal('twoFactorChannelSelect') || 'EMAIL');
        if (msgEl) showBanner(msgEl, out.message, false);
        portalToast(out.message);
        await loadAgentData();
      } catch (err) {
        if (msgEl) showBanner(msgEl, err.message, true);
        portalToast(err.message, true);
      }
    });

    document.getElementById('agtMarkAllReadBtn')?.addEventListener('click', async () => {
      await window.TGIApi.markAllNotificationsRead().catch(() => {});
      await loadAgentData();
    });

    window.addEventListener('tgi:langchange', () => {
      loadAgentData().catch(() => {});
    });

    window.__TGI_PORTAL_REFRESH = () => {
      if (!shouldPauseLiveSync()) loadAgentData().catch(() => {});
    };

    await loadAgentData();
    setInterval(() => {
      if (!shouldPauseLiveSync()) loadAgentData().catch(() => {});
    }, 15000);
  }

  // ── 9. PUBLIC CMS & TOP BAR HYDRATION ─────────────────────────────────────
  async function hydratePublicSiteConfig() {
    try {
      const res = await window.TGIApi.getPublicSiteConfig();
      const cfg = res.data?.site_config;
      const conn = res.data?.public_connectivity || {};
      if (!cfg) return;

      const bar = document.getElementById('topUtilityBar');
      if (bar) {
        if (!cfg.topbar_enabled) {
          bar.classList.add('hidden');
        } else {
          bar.classList.remove('hidden');
          if (/^#[0-9A-Fa-f]{6}$/.test(cfg.topbar_bg_color || '')) bar.style.backgroundColor = cfg.topbar_bg_color;
          if (/^#[0-9A-Fa-f]{6}$/.test(cfg.topbar_text_color || '')) bar.style.color = cfg.topbar_text_color;
        }
      }

      const setIf = (id, val) => {
        const node = document.getElementById(id);
        if (node && typeof val === 'string' && val.trim()) {
          if (node.hasAttribute('data-i18n')) node.dataset.i18nEn = val;
          if (document.documentElement.lang !== 'ur' || !node.hasAttribute('data-i18n')) {
            node.textContent = val;
          }
        }
      };
      const setI18nEn = (key, val) => {
        if (typeof val !== 'string' || !val.trim()) return;
        document.querySelectorAll(`[data-i18n="${key}"]`).forEach((node) => {
          node.dataset.i18nEn = val;
          if (document.documentElement.lang !== 'ur') node.textContent = val;
        });
      };

      setIf('topbarAddressText', cfg.topbar_address);
      setIf('topbarPhonePrimary', cfg.topbar_phone_primary);
      setIf('topbarPhoneSecondary', cfg.topbar_phone_secondary);
      setIf('topbarEmailText', cfg.topbar_email);
      setIf('topbarScheduleText', cfg.topbar_schedule_text);

      const emailLink = document.getElementById('topbarEmailLink');
      if (emailLink && cfg.topbar_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cfg.topbar_email)) {
        emailLink.setAttribute('href', `mailto:${cfg.topbar_email}`);
      }

      const noticeLink = document.getElementById('topbarNoticeLink');
      const noticeWrap = document.getElementById('topbarNoticeWrap');
      if (noticeLink) {
        if (cfg.topbar_notice_text && cfg.topbar_notice_text.trim()) {
          noticeLink.textContent = cfg.topbar_notice_text;
          const u = (cfg.topbar_notice_url || '').trim();
          if (/^(https?:\/\/|\.\.\/|\/|#)/.test(u)) noticeLink.setAttribute('href', u);
          noticeLink.classList.remove('hidden');
          noticeWrap?.classList.remove('hidden');
        } else {
          noticeLink.classList.add('hidden');
          noticeWrap?.classList.add('hidden');
        }
      }

      const waLink = document.getElementById('topbarWhatsappLink');
      if (waLink) {
        if (conn.whatsapp_enabled && /^[0-9]{10,15}$/.test(conn.whatsapp_number || '')) {
          waLink.setAttribute('href', `https://wa.me/${conn.whatsapp_number}`);
          waLink.classList.remove('hidden');
        } else if (conn.whatsapp_enabled === false) {
          waLink.classList.add('hidden');
        }
      }

      setI18nEn('brandTitle', cfg.brand_title);
      setI18nEn('brandSub', cfg.brand_subtitle);
      setI18nEn('heroBadge', cfg.hero_badge);
      setI18nEn('heroTitle', cfg.hero_title);
      setI18nEn('heroSubtitle', cfg.hero_subtitle);
      setI18nEn('heroPrimaryCta', cfg.hero_primary_cta);
      setI18nEn('heroSecondaryCta', cfg.hero_secondary_cta);
      setI18nEn('heroCaption', cfg.hero_caption);
      setI18nEn('admissionsOpenBadge', cfg.admissions_badge_text);
      setI18nEn('onlineModeTitle', cfg.online_mode_title);
      setI18nEn('onlineModeDesc', cfg.online_mode_desc);
      setI18nEn('physicalModeTitle', cfg.physical_mode_title);
      setI18nEn('physicalModeDesc', cfg.physical_mode_desc);
      setI18nEn('catalogueTitle', cfg.catalogue_title);
      setI18nEn('catalogueSub', cfg.catalogue_subtitle);

      setIf('footerBrandTitle', cfg.brand_title);
      setIf('footerAboutText', cfg.footer_about_text);
      setIf('footerPhone1', cfg.topbar_phone_primary);
      setIf('footerPhone2', cfg.topbar_phone_secondary);
      setIf('footerEmailText', cfg.topbar_email);
      setIf('footerScheduleText', cfg.topbar_schedule_text);
      setIf('footerAddressText', cfg.topbar_address);
      setIf('footerCopyrightText', cfg.footer_copyright_text);

      // Dynamic Website Logo across public & portal headers
      if (cfg.logo_url) {
        document.querySelectorAll('[data-site-logo-wrap]').forEach((wrap) => {
          wrap.textContent = '';
          const img = document.createElement('img');
          img.src = cfg.logo_url;
          img.alt = cfg.brand_title || 'The Grapes Institute';
          img.className = 'w-9 h-9 rounded-md object-cover bg-white';
          wrap.appendChild(img);
        });
      }

      // Social Media & YouTube Links
      const socialLinks = [
        ['YouTube', cfg.social_youtube],
        ['Facebook', cfg.social_facebook],
        ['Instagram', cfg.social_instagram],
        ['TikTok', cfg.social_tiktok],
        ['LinkedIn', cfg.social_linkedin],
        ['X', cfg.social_x]
      ].filter(([, url]) => url && /^https?:\/\//i.test(url));

      document.querySelectorAll('[data-social-links]').forEach((box) => {
        box.textContent = '';
        for (const [label, url] of socialLinks) {
          const a = el('a', 'px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low hover:bg-light-primary hover:text-white font-label text-label-sm transition-colors', label);
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          box.appendChild(a);
        }
      });

      const ytBox = document.getElementById('publicYoutubeShowcase');
      if (ytBox) {
        const ytId = extractYoutubeId(cfg.social_youtube_video);
        if (ytId) {
          ytBox.textContent = '';
          ytBox.classList.remove('hidden');
          const iframe = document.createElement('iframe');
          iframe.src = `https://www.youtube-nocookie.com/embed/${ytId}`;
          iframe.title = 'The Grapes Institute Featured YouTube Video';
          iframe.className = 'w-full aspect-video rounded-md border border-light-outline-variant';
          iframe.setAttribute('allowfullscreen', '');
          iframe.setAttribute('loading', 'lazy');
          ytBox.appendChild(iframe);
        }
      }

      // Ad Placement Areas (public editorial pages only; never login/checkout/dashboards)
      const pLower = window.location.pathname.toLowerCase();
      const isPublicEditorial = !pLower.includes('-dashboard') && !pLower.includes('/login') && !pLower.includes('/fee-checkout') && !pLower.includes('/admissions-registration');
      if (isPublicEditorial && cfg.ad_placements) {
        const slotMap = [
          ['adSlotHeader', cfg.ad_placements.header],
          ['adSlotInfeed', cfg.ad_placements.infeed],
          ['adSlotFooter', cfg.ad_placements.footer]
        ];
        for (const [elId, slotCfg] of slotMap) {
          const box = document.getElementById(elId);
          if (!box) continue;
          box.textContent = '';
          if (slotCfg?.enabled && (slotCfg.banner_text || slotCfg.slot_id)) {
            box.classList.remove('hidden');
            const wrap = el('div', 'rounded-md border border-dashed border-light-outline bg-light-surface-container-low px-4 py-3 flex flex-wrap items-center justify-between gap-3');
            const left = el('div', 'flex flex-col gap-0.5');
            left.appendChild(el('span', 'font-label text-[11px] uppercase tracking-wider text-light-on-surface-variant', `${slotCfg.label || 'Sponsored'}${slotCfg.slot_id ? ` • Slot ${slotCfg.slot_id}` : ''}`));
            left.appendChild(el('span', 'font-title text-title-md text-light-on-surface', slotCfg.banner_text || 'Featured Institute Highlight'));
            wrap.appendChild(left);
            if (slotCfg.link_url && /^(https?:\/\/|\.\.\/|\/|#)/.test(slotCfg.link_url)) {
              const cta = el('a', 'px-3.5 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm shrink-0', 'Learn More');
              cta.href = slotCfg.link_url;
              if (/^https?:\/\//i.test(slotCfg.link_url)) {
                cta.target = '_blank';
                cta.rel = 'noopener noreferrer';
              }
              wrap.appendChild(cta);
            }
            box.appendChild(wrap);
          } else {
            box.classList.add('hidden');
          }
        }
      }

      // Customizable Admission Help Desk ("Need Help with Admission?") on Signup Pages
      const helpCard = document.getElementById('regHelpDeskCard');
      if (helpCard && cfg.admission_help_desk) {
        const desk = cfg.admission_help_desk;
        const hdTitle = typeof desk.title === 'string' ? desk.title.trim() : '';
        const hdSub = typeof desk.subtitle === 'string' ? desk.subtitle.trim() : '';
        const hdItems = Array.isArray(desk.items)
          ? desk.items.filter((it) => it && (String(it.label || '').trim() || String(it.value || '').trim()))
          : [];

        if (desk.enabled === false || (!hdTitle && !hdSub && !hdItems.length)) {
          helpCard.classList.add('hidden');
        } else {
          helpCard.classList.remove('hidden');
          const titleEl = document.getElementById('regHelpDeskTitle');
          const subEl = document.getElementById('regHelpDeskSubtitle');
          const itemsEl = document.getElementById('regHelpDeskItems');

          if (titleEl) {
            titleEl.textContent = hdTitle;
            titleEl.classList.toggle('hidden', !hdTitle);
          }
          if (subEl) {
            subEl.textContent = hdSub;
            subEl.classList.toggle('hidden', !hdSub);
          }
          if (itemsEl) {
            itemsEl.textContent = '';
            itemsEl.classList.toggle('hidden', !hdItems.length);
            for (const it of hdItems) {
              const row = el('div', 'flex flex-col gap-0.5 py-1 border-b border-light-outline-variant/50 last:border-0');
              const lbl = String(it.label || '').trim();
              const val = String(it.value || '').trim();
              const note = String(it.note || '').trim();
              if (lbl) row.appendChild(el('span', 'font-label text-label-sm text-light-on-surface', lbl));
              if (val) {
                if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val)) {
                  const a = el('a', 'font-mono text-mono-md text-light-primary hover:underline break-all', val);
                  a.href = `mailto:${val}`;
                  row.appendChild(a);
                } else if (/^https?:\/\//i.test(val)) {
                  const a = el('a', 'font-mono text-mono-md text-light-primary hover:underline break-all', val);
                  a.href = val;
                  a.target = '_blank';
                  a.rel = 'noopener noreferrer';
                  row.appendChild(a);
                } else if (/^\+?[0-9][0-9\s-]{6,}$/.test(val)) {
                  const a = el('a', 'font-mono text-mono-md text-light-primary tabular-nums hover:underline', val);
                  a.href = `tel:${val.replace(/[^+\d]/g, '')}`;
                  row.appendChild(a);
                } else {
                  row.appendChild(el('span', 'font-mono text-mono-md text-light-primary tabular-nums', val));
                }
              }
              if (note) row.appendChild(el('span', 'text-[12px] text-light-on-surface-variant', note));
              itemsEl.appendChild(row);
            }
          }
        }
      }

      // Public Media Library Showcase (Home / Resources)
      const pubMediaGrid = document.getElementById('publicMediaShowcaseGrid');
      const pubMedia = res.data?.public_media || [];
      if (pubMediaGrid) {
        pubMediaGrid.textContent = '';
        if (!pubMedia.length) {
          pubMediaGrid.appendChild(el('div', 'p-4 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No public brochures or demo videos published yet.'));
        } else {
          for (const m of pubMedia) {
            const card = el('div', 'p-4 rounded-md border border-light-outline-variant bg-light-surface-container-lowest flex flex-col justify-between gap-2');
            const top = el('div', 'flex flex-col gap-1');
            if (m.media_type) {
              top.appendChild(el('span', 'self-start px-2 py-0.5 rounded-full bg-light-secondary text-white font-label text-[10px]', m.media_type));
            }
            const canOpenMedia = Boolean(m.watch_enabled && m.file_url);
            const openMedia = () => {
              if (canOpenMedia) window.open(m.file_url, '_blank', 'noopener,noreferrer');
            };
            const h3 = el('h3', 'font-title text-title-md text-light-on-surface', m.title);
            if (canOpenMedia) {
              h3.classList.add('cursor-pointer', 'hover:text-light-primary', 'hover:underline');
              h3.setAttribute('role', 'button');
              h3.setAttribute('tabindex', '0');
              h3.addEventListener('click', openMedia);
              h3.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openMedia(); }
              });
            }
            top.appendChild(h3);
            if (m.description) top.appendChild(el('p', 'text-body-md text-light-on-surface-variant', m.description));
            if (m.media_type === 'PHOTO' && m.file_url) {
              const img = document.createElement('img');
              img.src = m.file_url;
              img.alt = m.title;
              img.className = 'w-full h-36 object-cover rounded border border-light-outline-variant mt-1' + (canOpenMedia ? ' cursor-pointer' : '');
              if (canOpenMedia) img.addEventListener('click', openMedia);
              top.appendChild(img);
            }
            card.appendChild(top);
            const foot = el('div', 'flex gap-2 pt-1');
            if (m.watch_enabled && m.file_url) {
              const viewA = el('a', 'px-3 py-1 rounded bg-light-primary text-white font-label text-label-sm', m.media_type === 'VIDEO' ? 'Watch' : 'View');
              viewA.href = m.file_url;
              viewA.target = '_blank';
              viewA.rel = 'noopener noreferrer';
              foot.appendChild(viewA);
            }
            if (m.download_enabled && m.file_url) {
              const dlA = el('a', 'px-3 py-1 rounded border border-light-outline-variant font-label text-label-sm', 'Download');
              dlA.href = `${m.file_url}?download=1`;
              dlA.setAttribute('download', m.file_name || 'file');
              foot.appendChild(dlA);
            }
            if (foot.childNodes.length) card.appendChild(foot);
            pubMediaGrid.appendChild(card);
          }
        }
      }
    } catch { /* fallback to static defaults */ }
  }

  // ── 10. WORDPRESS-STYLE ADMIN DASHBOARD CONTROLLER ─────────────────────────
  async function initAdminPortal() {
    const user = await guardPortal('ADMIN');
    if (!user) return;

    const identityEl = document.getElementById('wpAdminIdentity');
    if (identityEl) identityEl.textContent = `Howdy, ${user.full_name || 'SuperAdmin'}`;

    const toastEl = document.getElementById('wpAdminToast');
    function adminToast(msg, isError = false) {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.className = isError
        ? 'px-4 py-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container text-body-md font-semibold'
        : 'px-4 py-3 rounded-md border border-success bg-success-container text-on-success-container text-body-md font-semibold';
      toastEl.classList.remove('hidden');
      clearTimeout(adminToast._t);
      adminToast._t = setTimeout(() => toastEl.classList.add('hidden'), 6000);
    }

    let state = null;
    let lastAdminEditAt = 0;

    document.querySelector('main')?.addEventListener('input', (e) => {
      const id = e.target?.id || '';
      if (id === 'adminUsersSearch' || id === 'adminUsersRoleFilter' || id === 'exportDatasetSelect') return;
      lastAdminEditAt = Date.now();
    });

    function updateTopbarPreview() {
      const prev = document.getElementById('cmsTopbarPreview');
      const left = document.getElementById('cmsPreviewLeft');
      const right = document.getElementById('cmsPreviewRight');
      if (!prev) return;
      if (!getChk('cmsTopbarEnabled')) prev.classList.add('opacity-40');
      else prev.classList.remove('opacity-40');
      prev.style.backgroundColor = getVal('cmsTopbarBg') || '#14213D';
      prev.style.color = getVal('cmsTopbarText') || '#FFFFFF';
      if (left) left.textContent = `${getVal('cmsTopbarAddress')} • ${getVal('cmsTopbarPhone1')} | ${getVal('cmsTopbarPhone2')}`;
      if (right) {
        const notice = getVal('cmsTopbarNoticeText').trim();
        right.textContent = notice ? `${getVal('cmsTopbarSchedule')} • [${notice}]` : getVal('cmsTopbarSchedule');
      }
    }

    ['cmsTopbarEnabled', 'cmsTopbarAddress', 'cmsTopbarPhone1', 'cmsTopbarPhone2', 'cmsTopbarSchedule', 'cmsTopbarNoticeText', 'cmsTopbarBg', 'cmsTopbarText'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', updateTopbarPreview);
      document.getElementById(id)?.addEventListener('change', updateTopbarPreview);
    });

    function updatePreviewImage(imgId, urlVal) {
      const img = document.getElementById(imgId);
      if (!img) return;
      const u = String(urlVal || '').trim();
      if (u && /^(\/uploads\/|https?:\/\/)/i.test(u)) {
        img.src = u;
        img.classList.remove('hidden');
      } else {
        img.removeAttribute('src');
        img.classList.add('hidden');
      }
    }

    function renderCourseEditor(courseId) {
      if (!state?.courses?.length) return;
      const course = state.courses.find((c) => c.id === Number(courseId)) || state.courses[0];
      if (!course) return;
      setVal('adminCourseSelect', course.id);
      setVal('editCourseTitle', course.title);
      setVal('editCourseTitleUr', course.title_ur || '');
      setVal('editCourseDesc', course.description);
      setVal('editCourseDescUr', course.description_ur || '');
      setVal('editCourseTargetAudience', course.target_audience || '');
      setVal('editCourseTargetAudienceUr', course.target_audience_ur || '');
      setVal('editCourseBenefits', Array.isArray(course.benefits) ? course.benefits.join('\n') : '');
      setVal('editCourseBenefitsUr', Array.isArray(course.benefits_ur) ? course.benefits_ur.join('\n') : '');
      setVal('editCourseSeoTitle', course.seo_title || '');
      setVal('editCourseSeoDesc', course.seo_description || '');
      setVal('editCourseSeoKeywords', course.seo_keywords || '');
      setVal('editCourseThumbUrl', course.thumbnail_url || '');
      updatePreviewImage('editCourseThumbPreview', course.thumbnail_url || '');
      setVal('editCourseFeatureVideoUrl', course.feature_video_url || '');
      setVal('editCoursePolicyVideoUrl', course.policy_video_url || '');
      setVal('editCourseRating', course.rating);
      setChk('editCourseShowStars', course.show_stars);
      setChk('flagOnlineDay', course.online_day);
      setChk('flagOnlineNight', course.online_night);
      setChk('flagPhysicalDay', course.physical_day);
      setChk('flagPhysicalEvening', course.physical_evening);
      setChk('flagCourseActive', course.is_active);

      const pkgGrid = document.getElementById('editPackagesGrid');
      if (!pkgGrid) return;
      pkgGrid.textContent = '';
      for (const pkg of (course.packages || [])) {
        const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-2');
        card.dataset.pkgId = String(pkg.id);

        const headRow = el('div', 'flex items-center justify-between gap-2');
        headRow.appendChild(el('span', 'font-label text-label-sm text-light-on-surface-variant', `Tier #${pkg.id}`));
        const delPkgBtn = el('button', 'px-2 py-0.5 rounded bg-light-error-container text-light-on-error-container text-[11px] font-label', 'Remove Tier');
        delPkgBtn.type = 'button';
        delPkgBtn.addEventListener('click', async () => {
          try {
            const out = await window.TGIApi.adminDeletePackage(pkg.id);
            adminToast(out.message);
            await loadOverview();
          } catch (err) { adminToast(err.message, true); }
        });
        headRow.appendChild(delPkgBtn);

        const tierInput = document.createElement('input');
        tierInput.type = 'text';
        tierInput.placeholder = 'Tier Name (EN)';
        tierInput.value = pkg.tier_name;
        tierInput.className = 'pkg-tier px-2.5 py-1.5 rounded bg-white border border-light-outline-variant font-title text-[14px]';

        const tierUrInput = document.createElement('input');
        tierUrInput.type = 'text';
        tierUrInput.placeholder = 'Tier Name (Urdu optional)';
        tierUrInput.value = pkg.tier_name_ur || '';
        tierUrInput.className = 'pkg-tier-ur px-2.5 py-1 rounded bg-white border border-light-outline-variant text-[12px]';

        const feeInput = document.createElement('input');
        feeInput.type = 'number';
        feeInput.min = '0';
        feeInput.value = String(pkg.fee_pkr);
        feeInput.className = 'pkg-fee px-2.5 py-1.5 rounded bg-white border border-light-outline-variant font-mono text-mono-md';

        const durInput = document.createElement('input');
        durInput.type = 'text';
        durInput.value = pkg.duration_summary;
        durInput.className = 'pkg-dur px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[13px]';

        const descInput = document.createElement('input');
        descInput.type = 'text';
        descInput.value = pkg.description;
        descInput.className = 'pkg-desc px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[13px]';

        const featInput = document.createElement('textarea');
        featInput.rows = 3;
        featInput.placeholder = 'Single-line comparison features (1 per line)';
        featInput.value = Array.isArray(pkg.features) ? pkg.features.join('\n') : '';
        featInput.className = 'pkg-features px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';

        const featUrInput = document.createElement('textarea');
        featUrInput.rows = 2;
        featUrInput.placeholder = 'Urdu features (1 per line, optional)';
        featUrInput.value = Array.isArray(pkg.features_ur) ? pkg.features_ur.join('\n') : '';
        featUrInput.className = 'pkg-features-ur px-2.5 py-1 rounded bg-white border border-light-outline-variant text-[12px]';

        card.append(headRow, tierInput, tierUrInput, feeInput, durInput, descInput, featInput, featUrInput);
        pkgGrid.appendChild(card);
      }
    }

    function renderOverview(data) {
      state = data;
      const pendingUsers = (data.verifications || []).filter((v) => v.status === 'PENDING_REVIEW');
      const pendingTx = (data.transactions || []).filter((t) => t.status === 'PENDING');

      setText('wpTopPendingCount', pendingUsers.length);
      setText('wpPendingBadge', pendingUsers.length);
      setText('wpInquiriesBadge', (data.inquiries || []).length);
      setText('kpiPendingIds', pendingUsers.length);
      setText('kpiCourses', (data.courses || []).filter((c) => c.is_active).length);
      setText('kpiUsers', (data.students?.length || 0) + (data.agents?.length || 0));
      setText('kpiPendingTx', pendingTx.length);

      const skBadge = document.getElementById('wpSiteKitBadge');
      if (skBadge) {
        const connected = Boolean(data.integrations?.site_kit_connected);
        skBadge.textContent = connected ? 'Connected' : 'Setup';
        skBadge.className = connected ? 'px-1.5 py-0.5 rounded bg-success text-white text-[10px]' : 'px-1.5 py-0.5 rounded bg-warning text-white text-[10px]';
      }

      const glance = document.getElementById('wpAtAGlanceList');
      if (glance) {
        glance.textContent = '';
        const items = [
          `Courses Active: ${(data.courses || []).filter((c) => c.is_active).length} / ${(data.courses || []).length}`,
          `Students: ${(data.students || []).length} • Agents: ${(data.agents || []).length} • Faculty: ${(data.faculty || []).length}`,
          `Certificates Issued: ${(data.certificates || []).length} • Inquiries: ${(data.inquiries || []).length}`,
          `Top Address Bar: ${data.site_config?.topbar_enabled ? 'Visible' : 'Hidden'}`,
          `Google Analytics 4: ${data.integrations?.ga4_enabled && data.integrations?.ga4_measurement_id ? data.integrations.ga4_measurement_id : 'Not configured'}`,
          `Google AdSense: ${data.integrations?.adsense_publisher_id || 'Not configured'}`,
          `Credit Rate: 1 Credit = Rs. ${data.settings?.credit_rate_pkr || 10} PKR`
        ];
        for (const text of items) {
          glance.appendChild(el('div', 'flex items-center gap-2 py-0.5 border-b border-light-outline-variant/50 last:border-0', text));
        }
      }

      const auditFeed = document.getElementById('wpAuditFeed');
      if (auditFeed) {
        auditFeed.textContent = '';
        for (const log of (data.audit_logs || []).slice(0, 12)) {
          const li = el('li', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-0.5');
          li.appendChild(el('span', 'font-mono text-[12px] text-light-primary font-semibold', log.action));
          li.appendChild(el('span', 'text-[11px] text-light-on-surface-variant', `${log.target_table} #${log.target_id} • ${new Date(log.created_at).toLocaleString()}`));
          auditFeed.appendChild(li);
        }
      }

      // Admin Profile Card in Sidebar & Profile Editor
      const adm = data.admin_profile || user;
      if (identityEl) identityEl.textContent = `Howdy, ${adm.full_name || 'SuperAdmin'}`;
      setText('adminSidebarName', adm.full_name || 'Principal Admin');
      setText('adminSidebarBio', adm.short_bio || 'Institute CMS & Operations Director');
      const sbDpImg = document.getElementById('adminSidebarDpImg');
      const sbDpFallback = document.getElementById('adminSidebarDpFallback');
      if (sbDpImg && sbDpFallback) {
        if (adm.dp_url) {
          sbDpImg.src = adm.dp_url;
          sbDpImg.classList.remove('hidden');
          sbDpFallback.classList.add('hidden');
        } else {
          sbDpImg.classList.add('hidden');
          sbDpFallback.classList.remove('hidden');
        }
      }
      setVal('admProfName', adm.full_name || '');
      setVal('admProfEmail', adm.email || '');
      setVal('admProfPhone', adm.phone || '');
      setVal('admProfBio', adm.short_bio || '');
      setVal('admProfDpUrl', adm.dp_url || '');

      const cfg = data.site_config || {};
      setChk('cmsTopbarEnabled', cfg.topbar_enabled);
      setVal('cmsTopbarAddress', cfg.topbar_address);
      setVal('cmsTopbarPhone1', cfg.topbar_phone_primary);
      setVal('cmsTopbarPhone2', cfg.topbar_phone_secondary);
      setVal('cmsTopbarEmail', cfg.topbar_email);
      setVal('cmsTopbarSchedule', cfg.topbar_schedule_text);
      setVal('cmsTopbarBg', cfg.topbar_bg_color || '#14213D');
      setVal('cmsTopbarText', cfg.topbar_text_color || '#FFFFFF');
      setVal('cmsTopbarNoticeText', cfg.topbar_notice_text || '');
      setVal('cmsTopbarNoticeUrl', cfg.topbar_notice_url || '');
      setVal('cmsBrandTitle', cfg.brand_title);
      setVal('cmsBrandSubtitle', cfg.brand_subtitle);
      setVal('cmsLogoUrl', cfg.logo_url || '');
      const logoPrev = document.getElementById('cmsLogoPreview');
      if (logoPrev) {
        if (cfg.logo_url) {
          logoPrev.src = cfg.logo_url;
          logoPrev.classList.remove('hidden');
        } else {
          logoPrev.classList.add('hidden');
        }
      }
      setVal('cmsHeroBadge', cfg.hero_badge);
      setVal('cmsAdmissionsBadge', cfg.admissions_badge_text);
      setVal('cmsHeroTitle', cfg.hero_title);
      setVal('cmsHeroSubtitle', cfg.hero_subtitle);
      setVal('cmsHeroPrimaryCta', cfg.hero_primary_cta);
      setVal('cmsHeroSecondaryCta', cfg.hero_secondary_cta);
      setVal('cmsHeroCaption', cfg.hero_caption);
      setVal('cmsOnlineTitle', cfg.online_mode_title);
      setVal('cmsOnlineDesc', cfg.online_mode_desc);
      setVal('cmsPhysicalTitle', cfg.physical_mode_title);
      setVal('cmsPhysicalDesc', cfg.physical_mode_desc);
      setVal('cmsCatalogueTitle', cfg.catalogue_title);
      setVal('cmsCatalogueSubtitle', cfg.catalogue_subtitle);
      setVal('cmsFooterAbout', cfg.footer_about_text);
      setVal('cmsFooterCopyright', cfg.footer_copyright_text);

      renderAdminHelpDeskEditor(cfg.admission_help_desk);

      // SEO, Custom CSS, Head Meta, Social & Ads
      setVal('cmsSeoTitle', cfg.seo_meta_title || '');
      setVal('cmsSeoDesc', cfg.seo_meta_description || '');
      setVal('cmsSeoKeywords', cfg.seo_meta_keywords || '');
      setVal('cmsSeoRobots', cfg.seo_robots || '');
      setVal('cmsSeoOgImage', cfg.seo_og_image || '');
      setVal('cmsSeoCanonicalBase', cfg.seo_canonical_base || '');
      setVal('cmsCustomCss', cfg.custom_css || '');
      setVal('cmsCustomHeadMeta', cfg.custom_head_meta || '');
      setVal('cmsSocialYoutube', cfg.social_youtube || '');
      setVal('cmsSocialYoutubeVideo', cfg.social_youtube_video || '');
      setVal('cmsSocialFacebook', cfg.social_facebook || '');
      setVal('cmsSocialInstagram', cfg.social_instagram || '');
      setVal('cmsSocialTiktok', cfg.social_tiktok || '');
      setVal('cmsSocialLinkedin', cfg.social_linkedin || '');
      setVal('cmsSocialX', cfg.social_x || '');

      const ads = cfg.ad_placements || {};
      setChk('adHeaderEnabled', ads.header?.enabled);
      setVal('adHeaderLabel', ads.header?.label || '');
      setVal('adHeaderSlotId', ads.header?.slot_id || '');
      setVal('adHeaderBanner', ads.header?.banner_text || '');
      setVal('adHeaderLink', ads.header?.link_url || '');
      setChk('adInfeedEnabled', ads.infeed?.enabled);
      setVal('adInfeedLabel', ads.infeed?.label || '');
      setVal('adInfeedSlotId', ads.infeed?.slot_id || '');
      setVal('adInfeedBanner', ads.infeed?.banner_text || '');
      setVal('adInfeedLink', ads.infeed?.link_url || '');
      setChk('adFooterEnabled', ads.footer?.enabled);
      setVal('adFooterLabel', ads.footer?.label || '');
      setVal('adFooterSlotId', ads.footer?.slot_id || '');
      setVal('adFooterBanner', ads.footer?.banner_text || '');
      setVal('adFooterLink', ads.footer?.link_url || '');

      updateTopbarPreview();

      const integ = data.integrations || {};
      setChk('intSiteKitConnected', integ.site_kit_connected);
      setChk('intGa4Enabled', integ.ga4_enabled);
      setVal('intGa4Id', integ.ga4_measurement_id || '');
      setChk('intGtmEnabled', integ.gtm_enabled);
      setVal('intGtmId', integ.gtm_container_id || '');
      setVal('intGscToken', integ.google_site_verification || '');
      setVal('intAdsenseId', integ.adsense_publisher_id || '');
      setChk('intAdsenseAuto', integ.adsense_auto_ads);
      setChk('intAdsenseInfeed', integ.adsense_infeed_enabled);
      setChk('intAdsenseFooter', integ.adsense_footer_enabled);
      setVal('intBingToken', integ.bing_site_verification || '');
      setVal('intIndexNowKey', integ.indexnow_key || '');
      setVal('intMetaPixel', integ.meta_pixel_id || '');
      setVal('intGbpPlaceId', integ.google_business_place_id || '');
      setVal('intGbpHours', integ.google_business_hours || '');
      setChk('intWhatsappEnabled', integ.whatsapp_enabled);
      setVal('intWhatsappNumber', integ.whatsapp_number || '');

      const verTbody = document.getElementById('verificationsTbody');
      if (verTbody) {
        verTbody.textContent = '';
        for (const u of (data.verifications || [])) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-4 py-3');
          td1.appendChild(el('div', 'font-semibold text-light-on-surface', u.full_name));
          td1.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', u.email));
          const td2 = el('td', 'px-4 py-3 text-[13px]', `${u.role} • ${u.phone}`);
          const td3 = el('td', 'px-4 py-3 text-[13px]');
          const doc = u.identity_document;
          td3.appendChild(el('span', 'px-2 py-0.5 rounded-full text-[11px] font-label ' + (doc?.duplicate_flag ? 'bg-light-error-container text-light-on-error-container' : 'bg-success-container text-on-success-container'), doc ? `${doc.doc_type}${doc.duplicate_flag ? ' • DUPLICATE' : ' • Unique'}` : 'No Doc'));
          const td4 = el('td', 'px-4 py-3 text-[13px]');
          td4.appendChild(el('span', 'font-mono text-[12px] ' + (u.status === 'ACTIVE' ? 'text-success' : 'text-warning'), u.static_id ? `${u.static_id} (${u.status})` : u.status));
          const td5 = el('td', 'px-4 py-3 flex flex-wrap gap-1.5');
          if (u.status === 'PENDING_REVIEW' || !u.static_id) {
            const appBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[12px] font-label', 'Approve & Issue ID');
            appBtn.type = 'button';
            appBtn.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.adminApproveUser(u.id);
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            td5.appendChild(appBtn);
          }
          if (u.status === 'PENDING_REVIEW') {
            const rejBtn = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Reject');
            rejBtn.type = 'button';
            rejBtn.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.adminRejectUser(u.id);
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            td5.appendChild(rejBtn);
          }
          tr.append(td1, td2, td3, td4, td5);
          verTbody.appendChild(tr);
        }
      }

      ['adminCourseSelect', 'newLecCourseId', 'newBatchCourseId', 'certCourseSelect', 'newMediaCourseId', 'newJobCourseId'].forEach((selId) => {
        const sel = document.getElementById(selId);
        if (!sel) return;
        const prev = sel.value;
        sel.textContent = '';
        if (selId === 'newMediaCourseId') {
          const genOpt = document.createElement('option');
          genOpt.value = '0';
          genOpt.textContent = 'General / All Visitors (Institute-Wide)';
          sel.appendChild(genOpt);
        }
        for (const c of (data.courses || [])) {
          const opt = document.createElement('option');
          opt.value = String(c.id);
          opt.textContent = `${c.title} (${c.category_label})`;
          sel.appendChild(opt);
        }
        if (prev && ((selId === 'newMediaCourseId' && prev === '0') || (data.courses || []).some((c) => String(c.id) === prev))) sel.value = prev;
      });
      renderCourseEditor(document.getElementById('adminCourseSelect')?.value || data.courses?.[0]?.id);

      const certStuSel = document.getElementById('certStudentSelect');
      if (certStuSel) {
        certStuSel.textContent = '';
        for (const s of (data.students || []).filter((x) => x.status === 'ACTIVE')) {
          const opt = document.createElement('option');
          opt.value = String(s.id);
          opt.textContent = `${s.full_name} (${s.static_id || 'PENDING'})`;
          certStuSel.appendChild(opt);
        }
      }

      function renderManageUsersTable() {
        const usersTbody = document.getElementById('adminUsersTbody');
        if (!usersTbody || !state) return;
        const q = getVal('adminUsersSearch').trim().toLowerCase();
        const roleFilter = getVal('adminUsersRoleFilter') || 'ALL';
        const filtered = (state.users || []).filter((u) => {
          if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
          if (!q) return true;
          return [u.full_name, u.email, u.phone, u.whatsapp, u.static_id, u.city]
            .some((v) => String(v || '').toLowerCase().includes(q));
        });
        usersTbody.textContent = '';
        if (!filtered.length) {
          const tr = document.createElement('tr');
          const td = el('td', 'px-4 py-3 text-[13px] text-light-on-surface-variant', 'No matching portal user accounts.');
          td.colSpan = 6;
          tr.appendChild(td);
          usersTbody.appendChild(tr);
          return;
        }
        for (const u of filtered) {
          const tr = document.createElement('tr');

          const td1 = el('td', 'px-3 py-2.5 align-top');
          const nameIn = document.createElement('input');
          nameIn.type = 'text';
          nameIn.value = u.full_name || '';
          nameIn.className = 'w-40 px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-semibold';
          const sidDiv = el('div', 'font-mono text-[11px] text-light-primary mt-1', `${u.static_id || 'Pending ID'} • #${u.id}`);
          td1.append(nameIn, sidDiv);

          const td2 = el('td', 'px-3 py-2.5 align-top');
          const contactGrid = el('div', 'flex flex-col gap-1');
          const emailIn = document.createElement('input');
          emailIn.type = 'email';
          emailIn.value = u.email || '';
          emailIn.placeholder = 'Email';
          emailIn.className = 'w-44 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px]';
          const phoneIn = document.createElement('input');
          phoneIn.type = 'text';
          phoneIn.value = u.phone || '';
          phoneIn.placeholder = 'Phone';
          phoneIn.className = 'w-44 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px] font-mono';
          const waIn = document.createElement('input');
          waIn.type = 'text';
          waIn.value = u.whatsapp || u.phone || '';
          waIn.placeholder = 'WhatsApp';
          waIn.className = 'w-44 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px] font-mono';
          const cityIn = document.createElement('input');
          cityIn.type = 'text';
          cityIn.value = u.city || '';
          cityIn.placeholder = 'City';
          cityIn.className = 'w-44 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px]';
          contactGrid.append(emailIn, phoneIn, waIn, cityIn);
          td2.appendChild(contactGrid);

          const td3 = el('td', 'px-3 py-2.5 align-top');
          const rsCol = el('div', 'flex flex-col gap-1.5');
          const roleSel = document.createElement('select');
          roleSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px]';
          roleSel.disabled = u.role === 'ADMIN';
          ['STUDENT', 'AGENT', 'FACULTY', 'ADMIN'].forEach((r) => {
            const o = document.createElement('option');
            o.value = r;
            o.textContent = r;
            if (u.role === r) o.selected = true;
            roleSel.appendChild(o);
          });
          const statusSel = document.createElement('select');
          statusSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px]';
          statusSel.disabled = u.role === 'ADMIN';
          ['ACTIVE', 'PENDING_REVIEW', 'SUSPENDED', 'REJECTED'].forEach((s) => {
            const o = document.createElement('option');
            o.value = s;
            o.textContent = s;
            if (u.status === s) o.selected = true;
            statusSel.appendChild(o);
          });
          rsCol.append(roleSel, statusSel);
          td3.appendChild(rsCol);

          const td4 = el('td', 'px-3 py-2.5 align-top');
          const secCol = el('div', 'flex flex-col gap-1.5');
          const tfaLbl = el('label', 'inline-flex items-center gap-1.5 text-[11px] font-label cursor-pointer');
          const tfaChk = document.createElement('input');
          tfaChk.type = 'checkbox';
          tfaChk.checked = Boolean(u.two_factor_enabled);
          tfaChk.className = 'rounded';
          tfaLbl.append(tfaChk, document.createTextNode('2FA Enabled'));
          const chanSel = document.createElement('select');
          chanSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px]';
          ['EMAIL', 'PHONE', 'WHATSAPP'].forEach((ch) => {
            const o = document.createElement('option');
            o.value = ch;
            o.textContent = ch;
            if ((u.two_factor_channel || 'EMAIL') === ch) o.selected = true;
            chanSel.appendChild(o);
          });
          const secResetRow = el('div', 'flex flex-wrap gap-1');
          const rst2fa = el('button', 'px-2 py-0.5 rounded bg-warning-container text-on-warning-container text-[10px] font-label', 'Reset 2FA');
          rst2fa.type = 'button';
          rst2fa.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminResetUserSecurity(u.id, 'reset_2fa');
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const rstOtp = el('button', 'px-2 py-0.5 rounded border border-light-outline-variant bg-white text-[10px] font-label', 'Reset OTP');
          rstOtp.type = 'button';
          rstOtp.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminResetUserSecurity(u.id, 'reset_otp');
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          secResetRow.append(rst2fa, rstOtp);
          secCol.append(tfaLbl, chanSel, secResetRow);
          td4.appendChild(secCol);

          const td5 = el('td', 'px-3 py-2.5 align-top');
          td5.appendChild(el('div', 'font-mono text-[13px] font-semibold tabular-nums', `${u.credit_balance || 0} Cr`));
          const crRow = el('div', 'flex items-center gap-1 mt-1');
          const crDeltaIn = document.createElement('input');
          crDeltaIn.type = 'number';
          crDeltaIn.step = '1';
          crDeltaIn.placeholder = '+/-';
          crDeltaIn.className = 'w-14 px-1.5 py-0.5 rounded border border-light-outline-variant bg-white text-[11px] font-mono tabular-nums';
          const crApplyBtn = el('button', 'px-2 py-0.5 rounded bg-success-container text-on-success-container text-[10px] font-label', 'Apply');
          crApplyBtn.type = 'button';
          crApplyBtn.addEventListener('click', async () => {
            const dVal = Number.parseInt(crDeltaIn.value.trim(), 10);
            if (!Number.isFinite(dVal) || dVal === 0 || Math.abs(dVal) > 100000) {
              return adminToast('Enter a non-zero credit adjustment.', true);
            }
            try {
              await window.TGIApi.adminAdjustCredits(u.id, dVal, dVal > 0 ? 'ADMIN-USER-CREDIT' : 'ADMIN-USER-DEDUCT');
              adminToast(`${dVal > 0 ? 'Added +' : 'Deducted '}${dVal} Cr for ${u.full_name}`);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          crRow.append(crDeltaIn, crApplyBtn);
          td5.appendChild(crRow);

          const td6 = el('td', 'px-3 py-2.5 align-top');
          const actCol = el('div', 'flex flex-wrap gap-1');
          const saveU = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[11px] font-label', 'Save User');
          saveU.type = 'button';
          saveU.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdateUser(u.id, {
                full_name: nameIn.value,
                email: emailIn.value,
                phone: phoneIn.value,
                whatsapp: waIn.value,
                city: cityIn.value,
                role: roleSel.value,
                status: statusSel.value,
                two_factor_enabled: tfaChk.checked,
                two_factor_channel: chanSel.value
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const codeBtn = el('button', 'px-2 py-1 rounded bg-warning-container text-on-warning-container text-[11px] font-label', 'Reset Code');
          codeBtn.type = 'button';
          codeBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminIssueResetCode(u.id);
              adminToast(`Recovery Code for ${out.data.static_id || out.data.email}: ${out.data.recovery_code}`);
            } catch (err) { adminToast(err.message, true); }
          });
          actCol.append(saveU, codeBtn);
          if (u.role !== 'ADMIN') {
            const rstAccBtn = el('button', 'px-2 py-1 rounded bg-light-error-container text-light-on-error-container text-[11px] font-label', 'Reset Account');
            rstAccBtn.type = 'button';
            rstAccBtn.addEventListener('click', async () => {
              if (rstAccBtn.dataset.confirmed !== '1') {
                rstAccBtn.dataset.confirmed = '1';
                rstAccBtn.textContent = 'Confirm Reset';
                setTimeout(() => {
                  if (rstAccBtn.isConnected) {
                    rstAccBtn.dataset.confirmed = '0';
                    rstAccBtn.textContent = 'Reset Account';
                  }
                }, 4000);
                return;
              }
              try {
                const out = await window.TGIApi.adminResetUserSecurity(u.id, 'reset_account');
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            actCol.appendChild(rstAccBtn);
          }
          td6.appendChild(actCol);

          tr.append(td1, td2, td3, td4, td5, td6);
          usersTbody.appendChild(tr);
        }
      }

      const searchEl = document.getElementById('adminUsersSearch');
      const roleFilterEl = document.getElementById('adminUsersRoleFilter');
      if (searchEl && !searchEl.dataset.bound) {
        searchEl.dataset.bound = '1';
        searchEl.addEventListener('input', renderManageUsersTable);
      }
      if (roleFilterEl && !roleFilterEl.dataset.bound) {
        roleFilterEl.dataset.bound = '1';
        roleFilterEl.addEventListener('change', renderManageUsersTable);
      }
      renderManageUsersTable();

      const stuTbody = document.getElementById('studentsTbody');
      if (stuTbody) {
        stuTbody.textContent = '';
        for (const s of (data.students || [])) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-4 py-3');
          td1.appendChild(el('div', 'font-semibold', s.full_name));
          td1.appendChild(el('div', 'font-mono text-[12px] text-light-primary', s.static_id || 'Pending ID'));
          const enr = (s.enrollments || [])[0];
          const td2 = el('td', 'px-4 py-3 text-[13px]', enr ? `${enr.course_title} • ${enr.study_mode}` : 'Unenrolled');
          const td3 = el('td', 'px-4 py-3 font-mono text-[13px] tabular-nums', `${s.credit_balance} Cr`);
          const td4 = el('td', 'px-4 py-3 text-[12px]', s.status);
          const td5 = el('td', 'px-4 py-3 flex flex-wrap items-center gap-1.5');
          const crWrap = el('span', 'inline-flex items-center gap-1');
          const crInput = document.createElement('input');
          crInput.type = 'number';
          crInput.step = '1';
          crInput.min = '-100000';
          crInput.max = '100000';
          crInput.placeholder = '+/- Cr';
          crInput.title = 'Enter custom credits (+ to add, - to deduct)';
          crInput.setAttribute('aria-label', `Custom credits for ${s.full_name}`);
          crInput.className = 'w-16 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px] font-mono tabular-nums';
          const addCr = el('button', 'px-2 py-1 rounded bg-success-container text-on-success-container text-[11px] font-label', 'Apply Cr');
          addCr.type = 'button';
          addCr.addEventListener('click', async () => {
            const delta = Number.parseInt(crInput.value.trim(), 10);
            if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100000) {
              adminToast('Enter a non-zero custom credit amount (e.g., 25 or -10).', true);
              crInput.focus();
              return;
            }
            addCr.disabled = true;
            try {
              await window.TGIApi.adminAdjustCredits(s.id, delta, delta > 0 ? 'ADMIN-CUSTOM-CREDIT' : 'ADMIN-CUSTOM-DEBIT');
              adminToast(`${delta > 0 ? 'Credited +' : 'Debited '}${delta} Cr ${delta > 0 ? 'to' : 'from'} ${s.full_name}`);
              await loadOverview();
            } catch (err) {
              adminToast(err.message, true);
              addCr.disabled = false;
            }
          });
          crInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCr.click();
            }
          });
          crWrap.append(crInput, addCr);
          const toggleSt = el('button', 'px-2 py-1 rounded border border-light-outline-variant text-[11px] font-label', s.status === 'ACTIVE' ? 'Suspend' : 'Activate');
          toggleSt.type = 'button';
          toggleSt.addEventListener('click', async () => {
            try {
              const nextSt = s.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
              await window.TGIApi.adminSetUserStatus(s.id, nextSt);
              adminToast(`${s.full_name} set to ${nextSt}`);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const resetBtn = el('button', 'px-2 py-1 rounded bg-warning-container text-on-warning-container text-[11px] font-label', 'Reset Code');
          resetBtn.type = 'button';
          resetBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminIssueResetCode(s.id);
              adminToast(`Recovery Code for ${out.data.static_id || out.data.email}: ${out.data.recovery_code}`);
            } catch (err) { adminToast(err.message, true); }
          });
          td5.append(crWrap, toggleSt, resetBtn);
          tr.append(td1, td2, td3, td4, td5);
          stuTbody.appendChild(tr);
        }
      }

      const agTbody = document.getElementById('agentsTbody');
      if (agTbody) {
        agTbody.textContent = '';
        for (const a of (data.agents || [])) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-4 py-3');
          td1.appendChild(el('div', 'font-semibold', a.full_name));
          td1.appendChild(el('div', 'font-mono text-[12px] text-light-secondary', a.static_id || 'Pending ID'));
          const prof = a.agent_profile || {};
          const td2 = el('td', 'px-4 py-3 text-[13px]', prof?.bank_provider ? `${prof.bank_provider} • ${prof.iban_or_wallet || ''}` : 'Not set');
          const td3 = el('td', 'px-4 py-3 font-mono text-[13px] tabular-nums', `${a.credit_balance} Cr`);

          const td4 = el('td', 'px-4 py-3 text-[12px]');
          td4.appendChild(el('div', 'font-semibold mb-1', `${a.referral_count} Admissions`));
          const termsWrap = el('div', 'flex flex-wrap items-center gap-1');
          const commIn = document.createElement('input');
          commIn.type = 'number';
          commIn.step = '0.5';
          commIn.min = '0';
          commIn.max = '50';
          commIn.placeholder = 'Comm%';
          commIn.title = 'Custom Commission % (blank = package default)';
          commIn.value = prof.custom_commission_pct != null ? String(prof.custom_commission_pct) : '';
          commIn.className = 'w-16 px-1.5 py-1 rounded border border-light-outline-variant bg-white text-[11px] tabular-nums';

          const tgtIn = document.createElement('input');
          tgtIn.type = 'number';
          tgtIn.min = '1';
          tgtIn.placeholder = 'Target';
          tgtIn.title = 'Custom Monthly Target Admissions (blank = package default)';
          tgtIn.value = prof.custom_monthly_target != null ? String(prof.custom_monthly_target) : '';
          tgtIn.className = 'w-16 px-1.5 py-1 rounded border border-light-outline-variant bg-white text-[11px] tabular-nums';

          const salIn = document.createElement('input');
          salIn.type = 'number';
          salIn.min = '0';
          salIn.placeholder = 'Salary';
          salIn.title = 'Custom Base Salary PKR (blank = package default)';
          salIn.value = prof.custom_base_salary_pkr != null ? String(prof.custom_base_salary_pkr) : '';
          salIn.className = 'w-20 px-1.5 py-1 rounded border border-light-outline-variant bg-white text-[11px] tabular-nums';

          const saveTermsBtn = el('button', 'px-2 py-1 rounded bg-light-primary text-white text-[11px] font-label', 'Save Terms');
          saveTermsBtn.type = 'button';
          saveTermsBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdateAgentTerms(a.id, {
                custom_commission_pct: commIn.value.trim() === '' ? null : Number(commIn.value),
                custom_monthly_target: tgtIn.value.trim() === '' ? null : Number(tgtIn.value),
                custom_base_salary_pkr: salIn.value.trim() === '' ? null : Number(salIn.value)
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          termsWrap.append(commIn, tgtIn, salIn, saveTermsBtn);
          td4.appendChild(termsWrap);

          const td5 = el('td', 'px-4 py-3 flex flex-wrap items-center gap-1.5');
          const crWrap = el('span', 'inline-flex items-center gap-1');
          const agCrInput = document.createElement('input');
          agCrInput.type = 'number';
          agCrInput.step = '1';
          agCrInput.min = '-100000';
          agCrInput.max = '100000';
          agCrInput.placeholder = '+/- Cr';
          agCrInput.title = 'Enter custom credits (+ to add, - to deduct)';
          agCrInput.setAttribute('aria-label', `Custom credits for ${a.full_name}`);
          agCrInput.className = 'w-16 px-2 py-1 rounded border border-light-outline-variant bg-white text-[11px] font-mono tabular-nums';
          const bonusBtn = el('button', 'px-2 py-1 rounded bg-success-container text-on-success-container text-[11px] font-label', 'Apply Cr');
          bonusBtn.type = 'button';
          bonusBtn.addEventListener('click', async () => {
            const delta = Number.parseInt(agCrInput.value.trim(), 10);
            if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100000) {
              adminToast('Enter a non-zero custom credit amount (e.g., 100 or -25).', true);
              agCrInput.focus();
              return;
            }
            bonusBtn.disabled = true;
            try {
              await window.TGIApi.adminAdjustCredits(a.id, delta, delta > 0 ? 'AGENT-CUSTOM-CREDIT' : 'AGENT-CUSTOM-DEBIT');
              adminToast(`${delta > 0 ? 'Credited +' : 'Debited '}${delta} Cr ${delta > 0 ? 'to' : 'from'} ${a.full_name}`);
              await loadOverview();
            } catch (err) {
              adminToast(err.message, true);
              bonusBtn.disabled = false;
            }
          });
          agCrInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              bonusBtn.click();
            }
          });
          crWrap.append(agCrInput, bonusBtn);
          const resetBtn = el('button', 'px-2 py-1 rounded bg-warning-container text-on-warning-container text-[11px] font-label', 'Reset Code');
          resetBtn.type = 'button';
          resetBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminIssueResetCode(a.id);
              adminToast(`Recovery Code for ${out.data.static_id || out.data.email}: ${out.data.recovery_code}`);
            } catch (err) { adminToast(err.message, true); }
          });
          const paySalBtn = el('button', 'px-2 py-1 rounded bg-light-primary text-white text-[11px] font-label', 'Pay Salary');
          paySalBtn.type = 'button';
          paySalBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminPayoutAgentSalary(a.id);
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          td5.append(crWrap, paySalBtn, resetBtn);
          tr.append(td1, td2, td3, td4, td5);
          agTbody.appendChild(tr);
        }
      }

      // Agent Monthly Target Offers & Commissions CRUD
      const tpList = document.getElementById('adminTargetPackagesList');
      if (tpList) {
        tpList.textContent = '';
        for (const tp of (data.target_packages || [])) {
          const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-2');
          const nameIn = document.createElement('input');
          nameIn.type = 'text';
          nameIn.value = tp.name;
          nameIn.placeholder = 'Offer Name';
          nameIn.className = 'px-2.5 py-1.5 rounded bg-white border border-light-outline-variant font-title text-[14px]';

          const grid = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2');
          const admIn = document.createElement('input');
          admIn.type = 'number';
          admIn.min = '1';
          admIn.value = String(tp.min_admissions);
          admIn.title = 'Min Admissions Target';
          admIn.className = 'px-2 py-1 rounded bg-white border border-light-outline-variant text-[12px] tabular-nums';

          const costIn = document.createElement('input');
          costIn.type = 'number';
          costIn.min = '0';
          costIn.value = String(tp.credit_cost);
          costIn.title = 'Activation Cost (Credits)';
          costIn.className = 'px-2 py-1 rounded bg-white border border-light-outline-variant text-[12px] tabular-nums';

          const salIn = document.createElement('input');
          salIn.type = 'number';
          salIn.min = '0';
          salIn.value = String(tp.base_salary_pkr);
          salIn.title = 'Base Salary (PKR)';
          salIn.className = 'px-2 py-1 rounded bg-white border border-light-outline-variant text-[12px] tabular-nums';

          const commIn = document.createElement('input');
          commIn.type = 'number';
          commIn.step = '0.5';
          commIn.min = '0';
          commIn.max = '50';
          commIn.value = String(tp.commission_pct);
          commIn.title = 'Commission %';
          commIn.className = 'px-2 py-1 rounded bg-white border border-light-outline-variant text-[12px] tabular-nums';

          grid.append(admIn, costIn, salIn, commIn);

          const foot = el('div', 'flex flex-wrap items-center justify-between gap-2 pt-1');
          foot.appendChild(el('span', 'text-[11px] text-light-on-surface-variant', 'Fields: Min Adm | Cost Cr | Salary PKR | Comm %'));
          const btns = el('div', 'flex gap-1.5');
          const saveTp = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[11px] font-label', 'Save Offer');
          saveTp.type = 'button';
          saveTp.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdateTargetPackage(tp.id, {
                name: nameIn.value,
                min_admissions: Number(admIn.value),
                credit_cost: Number(costIn.value),
                base_salary_pkr: Number(salIn.value),
                commission_pct: Number(commIn.value)
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const delTp = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[11px] font-label', 'Delete');
          delTp.type = 'button';
          delTp.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminDeleteTargetPackage(tp.id);
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          btns.append(saveTp, delTp);
          foot.appendChild(btns);
          card.append(nameIn, grid, foot);
          tpList.appendChild(card);
        }
      }

      // Notification Target User Selector & Recent Sent Alerts
      const notifUserSel = document.getElementById('notifTargetUserSelect');
      if (notifUserSel) {
        const prev = notifUserSel.value;
        notifUserSel.textContent = '';
        for (const s of (data.students || []).filter((x) => x.status === 'ACTIVE')) {
          const opt = document.createElement('option');
          opt.value = String(s.id);
          opt.textContent = `STUDENT: ${s.full_name} (${s.static_id || s.email})`;
          notifUserSel.appendChild(opt);
        }
        for (const a of (data.agents || []).filter((x) => x.status === 'ACTIVE')) {
          const opt = document.createElement('option');
          opt.value = String(a.id);
          opt.textContent = `AGENT: ${a.full_name} (${a.static_id || a.email})`;
          notifUserSel.appendChild(opt);
        }
        if (prev) notifUserSel.value = prev;
      }

      const sentNotifsList = document.getElementById('adminSentNotifsList');
      if (sentNotifsList) {
        sentNotifsList.textContent = '';
        for (const n of (data.notifications || []).slice(0, 12)) {
          const row = el('div', 'px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]');
          const left = el('div');
          left.appendChild(el('div', 'font-semibold', `[${n.notif_type}] ${n.title} → ${n.user_name} (${n.user_static_id})`));
          left.appendChild(el('div', 'text-light-on-surface-variant', n.message));
          row.appendChild(left);
          row.appendChild(el('span', 'font-label text-[11px] text-light-on-surface-variant', n.is_read ? 'Read' : 'Unread'));
          sentNotifsList.appendChild(row);
        }
      }

      // Faculty Directory List
      const facList = document.getElementById('adminFacultyList');
      if (facList) {
        facList.textContent = '';
        for (const f of (data.faculty || [])) {
          const row = el('div', 'px-3 py-2.5 flex items-center justify-between gap-2 text-[13px]');
          const info = el('div');
          info.appendChild(el('div', 'font-semibold', `${f.full_name} — ${f.specialty}`));
          info.appendChild(el('div', 'text-light-on-surface-variant', `${f.contact_phone || ''} • ${f.bio}`));
          const delF = el('button', 'text-light-error text-[12px] font-label shrink-0', 'Remove');
          delF.type = 'button';
          delF.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteFaculty(f.id);
            adminToast(`Removed instructor ${f.full_name}`);
            await loadOverview();
          });
          row.append(info, delF);
          facList.appendChild(row);
        }
      }

      // Certificates Table
      const certTbody = document.getElementById('adminCertificatesTbody');
      if (certTbody) {
        certTbody.textContent = '';
        for (const c of (data.certificates || [])) {
          const tr = document.createElement('tr');
          tr.append(
            el('td', 'px-4 py-2 font-mono text-[12px] text-light-primary', `${c.cert_code} (${String(c.issued_at || '').slice(0, 10)})`),
            el('td', 'px-4 py-2 text-[13px]', `${c.student_name} (${c.student_static_id})`),
            el('td', 'px-4 py-2 text-[13px]', c.course_title)
          );
          const tdAct = el('td', 'px-4 py-2');
          const tog = el('button', 'px-2.5 py-1 rounded-full text-[11px] font-label ' + (c.status === 'VERIFIED' ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), c.status === 'VERIFIED' ? 'VERIFIED (Revoke)' : 'REVOKED (Restore)');
          tog.type = 'button';
          tog.addEventListener('click', async () => {
            const nextStatus = c.status === 'VERIFIED' ? 'REVOKED' : 'VERIFIED';
            await window.TGIApi.adminToggleCertificate(c.id, nextStatus);
            adminToast(`Certificate ${c.cert_code} marked ${nextStatus}.`);
            await loadOverview();
          });
          tdAct.appendChild(tog);
          tr.appendChild(tdAct);
          certTbody.appendChild(tr);
        }
      }

      // Inquiries & Subscribers
      const inqTbody = document.getElementById('adminInquiriesTbody');
      if (inqTbody) {
        inqTbody.textContent = '';
        if (!(data.inquiries || []).length) {
          const tr = document.createElement('tr');
          const td = el('td', 'px-4 py-3 text-[13px] text-light-on-surface-variant', 'No contact inquiries submitted yet.');
          td.colSpan = 3;
          tr.appendChild(td);
          inqTbody.appendChild(tr);
        } else {
          for (const inq of data.inquiries) {
            const tr = document.createElement('tr');
            tr.append(
              el('td', 'px-4 py-2 text-[13px]', `${inq.name} (${inq.contact})`),
              el('td', 'px-4 py-2 text-[13px]', inq.message),
              el('td', 'px-4 py-2 text-[12px] text-light-on-surface-variant', new Date(inq.created_at).toLocaleString())
            );
            inqTbody.appendChild(tr);
          }
        }
      }

      const subList = document.getElementById('adminSubscribersList');
      if (subList) {
        subList.textContent = '';
        for (const sub of (data.newsletter_subscribers || [])) {
          const row = el('div', 'px-3 py-2 flex items-center justify-between text-[13px]');
          row.appendChild(el('span', 'font-mono', sub.email));
          row.appendChild(el('span', 'text-light-on-surface-variant text-[12px]', new Date(sub.created_at).toLocaleDateString()));
          subList.appendChild(row);
        }
      }

      const pTxList = document.getElementById('pendingTxList');
      if (pTxList) {
        pTxList.textContent = '';
        if (!pendingTx.length) {
          pTxList.appendChild(el('div', 'p-3 text-[13px] text-light-on-surface-variant', 'No pending top-ups, fee receipts, or withdrawal requests.'));
        } else {
          for (const tx of pendingTx) {
            const row = el('div', 'px-3 py-2.5 flex flex-wrap items-center justify-between gap-2');
            row.appendChild(el('div', 'text-[13px]', `${tx.tx_code} • ${tx.user_name} (${tx.user_static_id || 'Pending'}) • ${tx.tx_type} • Rs. ${tx.amount_pkr} (${tx.credits_delta} Cr) • Ref: ${tx.tx_reference}`));
            const btns = el('div', 'flex gap-1.5');
            const okB = el('button', 'px-2.5 py-1 rounded bg-success text-white text-[12px] font-label', 'Approve');
            okB.type = 'button';
            okB.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.adminReviewTx(tx.id, true);
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            const noB = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Reject');
            noB.type = 'button';
            noB.addEventListener('click', async () => {
              try {
                const out = await window.TGIApi.adminReviewTx(tx.id, false);
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            btns.append(okB, noB);
            row.appendChild(btns);
            pTxList.appendChild(row);
          }
        }
      }

      const pmGrid = document.getElementById('paymentMethodsGrid');
      if (pmGrid) {
        pmGrid.textContent = '';
        const pmList = [...(data.payment_methods || [])].sort(
          (a, b) => (Number(a.sort_order || 99) - Number(b.sort_order || 99)) || (Number(a.id) - Number(b.id))
        );
        if (!pmList.length) {
          pmGrid.appendChild(el('div', 'p-4 rounded bg-light-surface-container-low text-body-md text-light-on-surface-variant', 'No payment methods configured yet.'));
        }
        for (const pm of pmList) {
          const isActive = Boolean(pm.is_active);
          const card = el('div', `p-4 rounded-md border flex flex-col gap-3 ${isActive ? 'border-light-outline-variant bg-light-surface-container-low' : 'border-light-error/40 bg-light-error-container/20 opacity-90'}`);

          // Header row
          const head = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
          const badges = el('div', 'flex flex-wrap items-center gap-1.5');
          badges.appendChild(el('span', 'font-title text-[14px] font-semibold text-light-on-surface', pm.title));
          badges.appendChild(el('span', `px-2 py-0.5 rounded-full text-[10px] font-label ${isActive ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'}`, isActive ? 'ACTIVE' : 'DISABLED'));
          badges.appendChild(el('span', 'px-2 py-0.5 rounded bg-white border border-light-outline-variant text-[10px] font-mono', `${pm.method_type || 'BANK'} • ${pm.supported_for || 'ALL'}`));
          head.appendChild(badges);
          head.appendChild(el('span', 'font-mono text-[11px] text-light-on-surface-variant', `#${pm.id} • Order ${pm.sort_order || 1}`));
          card.appendChild(head);

          // Editable fields
          const fieldsGrid = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-2');
          const mkField = (labelTxt, val, type = 'text', extraCls = '') => {
            const wrap = el('label', `flex flex-col gap-0.5 ${extraCls}`);
            wrap.appendChild(el('span', 'text-[11px] font-label text-light-on-surface-variant', labelTxt));
            const inp = document.createElement('input');
            inp.type = type;
            inp.value = val ?? '';
            inp.className = 'px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';
            wrap.appendChild(inp);
            return { wrap, inp };
          };
          const mkSelect = (labelTxt, opts, val) => {
            const wrap = el('label', 'flex flex-col gap-0.5');
            wrap.appendChild(el('span', 'text-[11px] font-label text-light-on-surface-variant', labelTxt));
            const sel = document.createElement('select');
            sel.className = 'px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';
            opts.forEach(([v, lbl]) => {
              const o = document.createElement('option');
              o.value = v;
              o.textContent = lbl;
              if (v === val) o.selected = true;
              sel.appendChild(o);
            });
            wrap.appendChild(sel);
            return { wrap, sel };
          };

          const titleFld = mkField('Method Title', pm.title);
          const typeFld = mkSelect('Method Type', [
            ['BANK', 'Bank / IBAN'],
            ['MOBILE_WALLET', 'Mobile Wallet'],
            ['RAAST', 'Raast ID / QR'],
            ['CARD', 'Card / Gateway'],
            ['OTHER', 'Other']
          ], pm.method_type || 'BANK');
          const provFld = mkField('Provider / Bank & Branch', pm.provider_name || '');
          const holderFld = mkField('Account Holder Title', pm.account_title || '');
          const numFld = mkField('Account # / IBAN / Till', pm.account_number || pm.account_details || '');
          numFld.inp.classList.add('font-mono');
          const scopeFld = mkSelect('Show On', [
            ['ALL', 'All (Fees + Top-Up)'],
            ['FEES', 'Fees Only'],
            ['TOPUP', 'Top-Up Only']
          ], pm.supported_for || 'ALL');
          const orderFld = mkField('Display Order', String(pm.sort_order || 1), 'number');
          const instFld = mkField('Payment Instructions', pm.instructions || '', 'text', 'sm:col-span-2');

          fieldsGrid.append(
            titleFld.wrap,
            typeFld.wrap,
            provFld.wrap,
            holderFld.wrap,
            numFld.wrap,
            scopeFld.wrap,
            orderFld.wrap,
            instFld.wrap
          );
          card.appendChild(fieldsGrid);

          // QR Code Upload & Preview row
          const qrBox = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center gap-2.5');
          const qrImg = document.createElement('img');
          qrImg.alt = `${pm.title} QR`;
          qrImg.className = 'w-14 h-14 rounded object-contain border border-light-outline-variant bg-white shrink-0';
          const qrPlaceholder = el('div', 'w-14 h-14 rounded border border-dashed border-light-outline-variant flex items-center justify-center text-[10px] text-light-on-surface-variant shrink-0', 'No QR');
          const syncCardQr = (urlStr) => {
            const clean = String(urlStr || '').trim();
            if (clean && /^(\/uploads\/|https?:\/\/)/i.test(clean)) {
              qrImg.src = clean;
              qrImg.classList.remove('hidden');
              qrPlaceholder.classList.add('hidden');
            } else {
              qrImg.removeAttribute('src');
              qrImg.classList.add('hidden');
              qrPlaceholder.classList.remove('hidden');
            }
          };
          syncCardQr(pm.qr_code_url || '');

          const qrRight = el('div', 'flex-1 min-w-[180px] flex flex-col gap-1.5');
          const qrUrlInput = document.createElement('input');
          qrUrlInput.type = 'text';
          qrUrlInput.placeholder = 'QR Image URL (/uploads/... or https://...)';
          qrUrlInput.value = pm.qr_code_url || '';
          qrUrlInput.className = 'w-full px-2 py-1 rounded border border-light-outline-variant text-[12px] font-mono';
          qrUrlInput.addEventListener('input', () => syncCardQr(qrUrlInput.value));

          const qrUploadRow = el('div', 'flex flex-wrap items-center gap-1.5');
          const qrFileInp = document.createElement('input');
          qrFileInp.type = 'file';
          qrFileInp.accept = 'image/png,image/jpeg,image/webp';
          qrFileInp.className = 'text-[11px] max-w-[180px]';
          const qrUpBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white font-label text-[11px]', 'Upload QR');
          qrUpBtn.type = 'button';
          qrUpBtn.addEventListener('click', async () => {
            const file = qrFileInp.files?.[0];
            if (!file) return adminToast('Choose a QR image file first.', true);
            try {
              const b64 = await readFileAsBase64(file);
              const up = await window.TGIApi.adminUploadFile(file.name, b64);
              qrUrlInput.value = up.data.file_url;
              syncCardQr(up.data.file_url);
              adminToast('QR uploaded. Click "Save Changes" to publish.');
            } catch (err) { adminToast(err.message, true); }
          });
          const qrClrBtn = el('button', 'px-2 py-1 rounded border border-light-outline-variant bg-light-surface-container-low font-label text-[11px]', 'Clear QR');
          qrClrBtn.type = 'button';
          qrClrBtn.addEventListener('click', () => {
            qrUrlInput.value = '';
            syncCardQr('');
          });
          qrUploadRow.append(qrFileInp, qrUpBtn, qrClrBtn);
          qrRight.append(qrUrlInput, qrUploadRow);
          qrBox.append(qrImg, qrPlaceholder, qrRight);
          card.appendChild(qrBox);

          // Action buttons
          const actRow = el('div', 'flex flex-wrap items-center justify-between gap-2 pt-1');
          const saveBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white font-label text-[12px]', 'Save Changes');
          saveBtn.type = 'button';
          saveBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdatePaymentMethod(pm.id, {
                title: titleFld.inp.value,
                method_type: typeFld.sel.value,
                provider_name: provFld.inp.value,
                account_title: holderFld.inp.value,
                account_number: numFld.inp.value,
                supported_for: scopeFld.sel.value,
                sort_order: Number(orderFld.inp.value || 1),
                instructions: instFld.inp.value,
                qr_code_url: qrUrlInput.value.trim(),
                is_active: isActive
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });

          const rightBtns = el('div', 'flex items-center gap-1.5');
          const togBtn = el('button', `px-2.5 py-1.5 rounded font-label text-[12px] ${isActive ? 'bg-warning-container text-on-warning-container' : 'bg-success-container text-on-success-container'}`, isActive ? 'Disable' : 'Enable');
          togBtn.type = 'button';
          togBtn.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdatePaymentMethod(pm.id, { is_active: !isActive });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });

          const delBtn = el('button', 'px-2.5 py-1.5 rounded bg-light-error-container text-light-on-error-container font-label text-[12px]', 'Delete');
          delBtn.type = 'button';
          delBtn.addEventListener('click', async () => {
            if (delBtn.dataset.confirmed !== '1') {
              delBtn.dataset.confirmed = '1';
              delBtn.textContent = 'Confirm Delete';
              setTimeout(() => {
                if (delBtn.isConnected) {
                  delBtn.dataset.confirmed = '0';
                  delBtn.textContent = 'Delete';
                }
              }, 4000);
              return;
            }
            try {
              const out = await window.TGIApi.adminDeletePaymentMethod(pm.id, true);
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });

          rightBtns.append(togBtn, delBtn);
          actRow.append(saveBtn, rightBtns);
          card.appendChild(actRow);
          pmGrid.appendChild(card);
        }
      }

      const txTbody = document.getElementById('transactionsLedgerTbody');
      if (txTbody) {
        txTbody.textContent = '';
        for (const tx of (data.transactions || []).slice(0, 30)) {
          const tr = document.createElement('tr');
          tr.append(
            el('td', 'px-4 py-2 font-mono text-[12px] text-light-primary', tx.tx_code),
            el('td', 'px-4 py-2 text-[13px]', `${tx.user_name} (${tx.user_static_id || 'Pending'})`),
            el('td', 'px-4 py-2 text-[13px]', `${tx.tx_type} • ${tx.tx_reference}`),
            el('td', 'px-4 py-2 text-[13px] tabular-nums', `Rs. ${tx.amount_pkr} (${tx.credits_delta} Cr)`),
            el('td', 'px-4 py-2 text-[12px] font-semibold', tx.status)
          );
          txTbody.appendChild(tr);
        }
      }

      const lecTbody = document.getElementById('lecturesTbody');
      if (lecTbody) {
        lecTbody.textContent = '';
        for (const l of (data.lectures || [])) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-4 py-2 text-[13px]');
          td1.appendChild(el('div', 'font-semibold', l.title));
          td1.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${l.course_title} • ${l.batch_label}`));
          const td2 = el('td', 'px-4 py-2');
          const wBtn = el('button', 'px-2.5 py-1 rounded-full text-[11px] font-label ' + (l.watch_enabled ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), l.watch_enabled ? 'Watch: On' : 'Watch: Off');
          wBtn.type = 'button';
          wBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateLecture(l.id, { watch_enabled: !l.watch_enabled });
            await loadOverview();
          });
          td2.appendChild(wBtn);
          const td3 = el('td', 'px-4 py-2');
          const dBtn = el('button', 'px-2.5 py-1 rounded-full text-[11px] font-label ' + (l.download_enabled ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), l.download_enabled ? 'Download: On' : 'Download: Off');
          dBtn.type = 'button';
          dBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateLecture(l.id, { download_enabled: !l.download_enabled });
            await loadOverview();
          });
          td3.appendChild(dBtn);
          const td4 = el('td', 'px-4 py-2');
          const delL = el('button', 'text-light-error text-[12px] font-label', 'Delete');
          delL.type = 'button';
          delL.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteLecture(l.id);
            adminToast('Lecture deleted.');
            await loadOverview();
          });
          td4.appendChild(delL);
          tr.append(td1, td2, td3, td4);
          lecTbody.appendChild(tr);
        }
      }

      const batchesList = document.getElementById('batchesList');
      if (batchesList) {
        batchesList.textContent = '';
        for (const b of (data.upcoming_batches || [])) {
          const row = el('div', 'px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]');
          row.appendChild(el('span', 'font-semibold', `${b.course_title} • ${b.schedule_mode}`));
          const controls = el('div', 'flex flex-wrap items-center gap-1.5');
          const dateIn = document.createElement('input');
          dateIn.type = 'text';
          dateIn.value = b.start_date;
          dateIn.className = 'w-28 px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';
          const seatsIn = document.createElement('input');
          seatsIn.type = 'number';
          seatsIn.min = '0';
          seatsIn.value = String(b.seats_available);
          seatsIn.className = 'w-16 px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px] tabular-nums';
          const saveB = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[11px] font-label', 'Save');
          saveB.type = 'button';
          saveB.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdateBatch(b.id, {
                start_date: dateIn.value,
                seats_available: Number(seatsIn.value)
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const delB = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[11px] font-label', 'Remove');
          delB.type = 'button';
          delB.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteBatch(b.id);
            adminToast('Batch removed.');
            await loadOverview();
          });
          controls.append(dateIn, seatsIn, saveB, delB);
          row.appendChild(controls);
          batchesList.appendChild(row);
        }
      }

      const annList = document.getElementById('announcementsList');
      if (annList) {
        annList.textContent = '';
        for (const a of (data.announcements || [])) {
          const row = el('div', 'p-3 flex flex-col gap-2 text-[13px]');
          const topBar = el('div', 'flex flex-wrap items-center gap-2');
          const catSel = document.createElement('select');
          catSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';
          ['OFFER', 'NEWS', 'NOTICE', 'POLICY'].forEach((c) => {
            const opt = document.createElement('option');
            opt.value = c;
            opt.textContent = c;
            if (a.category === c) opt.selected = true;
            catSel.appendChild(opt);
          });
          const audSel = document.createElement('select');
          audSel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';
          ['ALL', 'STUDENT', 'AGENT'].forEach((aud) => {
            const opt = document.createElement('option');
            opt.value = aud;
            opt.textContent = aud;
            if (a.audience === aud) opt.selected = true;
            audSel.appendChild(opt);
          });
          const titleIn = document.createElement('input');
          titleIn.type = 'text';
          titleIn.value = a.title;
          titleIn.className = 'flex-1 min-w-[200px] px-2.5 py-1 rounded border border-light-outline-variant bg-white font-semibold';
          topBar.append(catSel, audSel, titleIn);

          const bodyIn = document.createElement('textarea');
          bodyIn.rows = 2;
          bodyIn.value = a.body;
          bodyIn.className = 'w-full px-2.5 py-1 rounded border border-light-outline-variant bg-white text-[12px]';

          const btns = el('div', 'flex justify-end gap-2');
          const saveA = el('button', 'px-3 py-1 rounded bg-light-primary text-white text-[12px] font-label', 'Save Changes');
          saveA.type = 'button';
          saveA.addEventListener('click', async () => {
            try {
              const out = await window.TGIApi.adminUpdateAnnouncement(a.id, {
                category: catSel.value,
                audience: audSel.value,
                title: titleIn.value,
                body: bodyIn.value
              });
              adminToast(out.message);
              await loadOverview();
            } catch (err) { adminToast(err.message, true); }
          });
          const delA = el('button', 'px-3 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Delete');
          delA.type = 'button';
          delA.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteUpdate(a.id);
            adminToast('Announcement deleted.');
            await loadOverview();
          });
          btns.append(saveA, delA);
          row.append(topBar, bodyIn, btns);
          annList.appendChild(row);
        }
      }

      const revList = document.getElementById('reviewsModList');
      if (revList) {
        revList.textContent = '';
        for (const r of (data.reviews || [])) {
          const row = el('div', 'px-3 py-2 flex items-center justify-between gap-2 text-[13px]');
          row.appendChild(el('span', '', `${r.course_title} • ${r.student_name}: "${r.review_text}" (${r.rating} ★)`));
          const modB = el('button', 'px-2.5 py-1 rounded-full text-[11px] font-label ' + (r.is_published ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'), r.is_published ? 'Published' : 'Hidden (Approve)');
          modB.type = 'button';
          modB.addEventListener('click', async () => {
            await window.TGIApi.adminReviewModeration(r.id, !r.is_published);
            adminToast('Review moderation updated.');
            await loadOverview();
          });
          row.appendChild(modB);
          revList.appendChild(row);
        }
      }

      const st = data.settings || {};
      setVal('creditRateInput', st.credit_rate_pkr || 10);
      setVal('setStuMinWithdrawal', st.student_min_withdrawal_credits || st.min_withdrawal_credits || 500);
      setVal('setStuPerRefCredits', st.student_per_referral_credits ?? 25);
      setVal('setStuFirstMonthPct', st.student_first_month_fee_pct ?? 5);
      setVal('setHourlyCreditRate', st.hourly_credit_rate || 5);
      setVal('setResumeCreditFee', st.course_resume_credit_fee || 50);
      setVal('setStudentFee', st.student_signup_fee_pkr || 0);

      setVal('setAgtMinWithdrawal', st.agent_min_withdrawal_credits || st.min_withdrawal_credits || 500);
      setVal('setAgtPerAdmCredits', st.agent_per_admission_credits ?? 50);
      setVal('setAgtFirstMonthPct', st.agent_first_month_fee_pct ?? 10);
      setVal('setMonthlyTarget', st.default_monthly_target || 4);
      setVal('setCommissionPct', st.default_commission_pct || 5);
      setVal('setBaseSalary', st.default_base_salary_pkr || 10000);
      setVal('setAgentFee', st.agent_signup_fee_pkr || 0);

      // Media Library Table
      const mediaTbody = document.getElementById('adminMediaTbody');
      if (mediaTbody) {
        mediaTbody.textContent = '';
        for (const m of (data.media_library || [])) {
          const tr = document.createElement('tr');
          const td1 = el('td', 'px-3 py-2 text-[13px]');
          td1.appendChild(el('div', 'font-semibold', `${m.title} [${m.media_type}]`));
          td1.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${m.course_title} • ${m.file_name || m.file_url}`));
          const td2 = el('td', 'px-3 py-2');
          const pubBtn = el('button', 'px-2 py-0.5 rounded-full text-[11px] font-label ' + (m.is_public ? 'bg-success-container text-on-success-container' : 'bg-light-surface-container-high text-light-on-surface'), m.is_public ? 'Public: Yes' : 'Enrolled Only');
          pubBtn.type = 'button';
          pubBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateMedia(m.id, { is_public: !m.is_public });
            await loadOverview();
          });
          td2.appendChild(pubBtn);
          const td3 = el('td', 'px-3 py-2 flex gap-1.5');
          const wBtn = el('button', 'px-2 py-0.5 rounded-full text-[11px] font-label ' + (m.watch_enabled ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), m.watch_enabled ? 'View: On' : 'View: Off');
          wBtn.type = 'button';
          wBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateMedia(m.id, { watch_enabled: !m.watch_enabled });
            await loadOverview();
          });
          const dBtn = el('button', 'px-2 py-0.5 rounded-full text-[11px] font-label ' + (m.download_enabled ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), m.download_enabled ? 'DL: On' : 'DL: Off');
          dBtn.type = 'button';
          dBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateMedia(m.id, { download_enabled: !m.download_enabled });
            await loadOverview();
          });
          td3.append(wBtn, dBtn);
          const td4 = el('td', 'px-3 py-2');
          const delM = el('button', 'text-light-error text-[12px] font-label', 'Delete');
          delM.type = 'button';
          delM.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteMedia(m.id);
            adminToast('Media deleted.');
            await loadOverview();
          });
          td4.appendChild(delM);
          tr.append(td1, td2, td3, td4);
          mediaTbody.appendChild(tr);
        }
      }

      // Job Opportunities List
      const jobsList = document.getElementById('adminJobsList');
      if (jobsList) {
        jobsList.textContent = '';
        for (const j of (data.jobs || [])) {
          const row = el('div', 'px-3 py-2.5 flex items-center justify-between gap-2 text-[13px]');
          const info = el('div');
          info.appendChild(el('div', 'font-semibold', `${j.title} — ${j.company} (${j.course_title})`));
          info.appendChild(el('div', 'text-light-on-surface-variant text-[12px]', `${j.location} • ${j.salary_pkr} • Applicants: ${j.applicant_count || 0}`));
          const delJ = el('button', 'text-light-error text-[12px] font-label shrink-0', 'Delete');
          delJ.type = 'button';
          delJ.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteJob(j.id);
            adminToast('Job removed.');
            await loadOverview();
          });
          row.append(info, delJ);
          jobsList.appendChild(row);
        }
      }

      // Student Job Applications Moderation
      const jobAppsTbody = document.getElementById('adminJobAppsTbody');
      if (jobAppsTbody) {
        jobAppsTbody.textContent = '';
        const apps = data.job_applications || [];
        if (!apps.length) {
          const tr = document.createElement('tr');
          const td = el('td', 'px-3 py-3 text-[13px] text-light-on-surface-variant', 'No student job applications received yet.');
          td.colSpan = 4;
          tr.appendChild(td);
          jobAppsTbody.appendChild(tr);
        } else {
          for (const app of apps) {
            const tr = document.createElement('tr');
            tr.append(
              el('td', 'px-3 py-2 text-[13px]', `${app.student_name} (${app.student_static_id || ''})`),
              el('td', 'px-3 py-2 text-[13px]', `${app.job_title} • ${app.company}`),
              el('td', 'px-3 py-2 text-[12px] text-light-on-surface-variant', app.cover_note || '—')
            );
            const tdSt = el('td', 'px-3 py-2');
            const sel = document.createElement('select');
            sel.className = 'px-2 py-1 rounded border border-light-outline-variant bg-white text-[12px]';
            ['APPLIED', 'SHORTLISTED', 'HIRED', 'REJECTED'].forEach((s) => {
              const opt = document.createElement('option');
              opt.value = s;
              opt.textContent = s;
              if (app.status === s) opt.selected = true;
              sel.appendChild(opt);
            });
            sel.addEventListener('change', async () => {
              try {
                const out = await window.TGIApi.adminUpdateJobApplication(app.id, sel.value);
                adminToast(out.message);
                await loadOverview();
              } catch (err) { adminToast(err.message, true); }
            });
            tdSt.appendChild(sel);
            tr.appendChild(tdSt);
            jobAppsTbody.appendChild(tr);
          }
        }
      }

      // Admin Support Tickets Queue
      const openTickets = (data.tickets || []).filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').length;
      setText('wpTicketsBadge', openTickets);
      renderTicketsList({
        container: document.getElementById('adminTicketsList'),
        tickets: data.tickets || [],
        isAdmin: true,
        onReload: loadOverview
      });

      const refList = document.getElementById('referralCodesList');
      if (refList) {
        refList.textContent = '';
        for (const rc of (data.referral_codes || [])) {
          const row = el('div', 'px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px]');
          row.appendChild(el('span', 'font-mono', `${rc.code} (${rc.eligible_role}) • ${rc.used_count}/${rc.max_uses} used`));
          const btns = el('div', 'flex gap-2');
          const tog = el('button', 'px-2 py-0.5 rounded-full text-[11px] font-label ' + (rc.is_active ? 'bg-success-container text-on-success-container' : 'bg-light-error-container text-light-on-error-container'), rc.is_active ? 'Active' : 'Disabled');
          tog.type = 'button';
          tog.addEventListener('click', async () => {
            await window.TGIApi.adminToggleRefCode(rc.id, !rc.is_active);
            await loadOverview();
          });
          const del = el('button', 'text-light-error text-[12px] font-label', 'Delete');
          del.type = 'button';
          del.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteRefCode(rc.id);
            adminToast(`Deleted referral code ${rc.code}`);
            await loadOverview();
          });
          btns.append(tog, del);
          row.appendChild(btns);
          refList.appendChild(row);
        }
      }

      // Student & Agent Portal Sidebar Options Managers
      const renderSidebarEditor = (containerId, tabs) => {
        const box = document.getElementById(containerId);
        if (!box) return;
        box.textContent = '';
        for (const tab of (tabs || [])) {
          const card = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
          card.dataset.navKey = tab.key;
          const top = el('div', 'flex items-center justify-between gap-2');
          const chkLabel = el('label', 'inline-flex items-center gap-2 font-label text-[13px] cursor-pointer');
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.checked = tab.enabled !== false;
          chk.className = 'portal-nav-enabled rounded text-light-primary';
          chkLabel.append(chk, el('span', 'font-semibold', `Show "${tab.key}" tab`));
          top.appendChild(chkLabel);
          top.appendChild(el('span', 'font-mono text-[11px] text-light-on-surface-variant', tab.key));
          const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 gap-2');
          const enInp = document.createElement('input');
          enInp.type = 'text';
          enInp.placeholder = 'English Label';
          enInp.value = tab.label || '';
          enInp.className = 'portal-nav-label px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';
          const urInp = document.createElement('input');
          urInp.type = 'text';
          urInp.dir = 'rtl';
          urInp.placeholder = 'اردو عنوان';
          urInp.value = tab.label_ur || '';
          urInp.className = 'portal-nav-label-ur px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';
          grid.append(enInp, urInp);
          card.append(top, grid);
          box.appendChild(card);
        }
      };
      const portalNav = cfg.portal_navigation || {};
      renderSidebarEditor('adminStudentSidebarList', portalNav.student_tabs || []);
      renderSidebarEditor('adminAgentSidebarList', portalNav.agent_tabs || []);
    }

    async function loadOverview() {
      try {
        const res = await window.TGIApi.adminOverview();
        lastAdminEditAt = 0;
        renderOverview(res.data);
      } catch (err) {
        adminToast(err.message, true);
      }
    }

    document.getElementById('wpRefreshAllBtn')?.addEventListener('click', loadOverview);
    document.getElementById('adminCourseSelect')?.addEventListener('change', (e) => renderCourseEditor(e.target.value));

    document.getElementById('wpQuickDraftForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateUpdate({
          category: getVal('quickDraftCategory') || 'NEWS',
          audience: getVal('quickDraftAudience'),
          title: getVal('quickDraftTitle'),
          body: getVal('quickDraftBody')
        });
        document.getElementById('wpQuickDraftForm').reset();
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('createTargetPkgForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateTargetPackage({
          name: getVal('newTpName'),
          min_admissions: Number(getVal('newTpMinAdm') || 4),
          credit_cost: Number(getVal('newTpCostCr') || 500),
          base_salary_pkr: Number(getVal('newTpSalaryPkr') || 10000),
          commission_pct: Number(getVal('newTpCommPct') || 5)
        });
        document.getElementById('createTargetPkgForm').reset();
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('adminSendNotifForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminSendNotification({
          target_scope: getVal('notifTargetScope') || 'USER',
          target_user_id: Number(getVal('notifTargetUserSelect') || 0),
          notif_type: getVal('notifTypeSelect') || 'PERFORMANCE',
          title: getVal('notifTitleInput'),
          message: getVal('notifBodyInput'),
          requires_action: getChk('notifRequiresActionChk')
        });
        document.getElementById('adminSendNotifForm').reset();
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    function appendAdminHelpDeskRow(item = {}) {
      const listEl = document.getElementById('cmsHelpDeskItemsList');
      if (!listEl) return;
      const row = el('div', 'help-desk-item-row p-2.5 rounded bg-light-surface-container-low border border-light-outline-variant grid grid-cols-1 sm:grid-cols-12 gap-2 items-center');
      row.dataset.helpId = item.id || `help-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

      const lblInp = document.createElement('input');
      lblInp.type = 'text';
      lblInp.placeholder = 'Label (e.g., Admissions Advisor)';
      lblInp.value = item.label || '';
      lblInp.className = 'hd-label sm:col-span-4 px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[13px]';

      const valInp = document.createElement('input');
      valInp.type = 'text';
      valInp.placeholder = 'Phone / Email / URL';
      valInp.value = item.value || '';
      valInp.className = 'hd-value sm:col-span-4 px-2.5 py-1.5 rounded bg-white border border-light-outline-variant font-mono text-[13px]';

      const noteInp = document.createElement('input');
      noteInp.type = 'text';
      noteInp.placeholder = 'Note (optional)';
      noteInp.value = item.note || '';
      noteInp.className = 'hd-note sm:col-span-3 px-2.5 py-1.5 rounded bg-white border border-light-outline-variant text-[12px]';

      const delBtn = el('button', 'sm:col-span-1 px-2.5 py-1.5 rounded bg-light-error-container text-light-on-error-container font-label text-[11px]', 'Remove');
      delBtn.type = 'button';
      delBtn.addEventListener('click', () => {
        lastAdminEditAt = Date.now();
        row.remove();
      });

      [lblInp, valInp, noteInp].forEach((inp) => inp.addEventListener('input', () => {
        lastAdminEditAt = Date.now();
      }));

      row.append(lblInp, valInp, noteInp, delBtn);
      listEl.appendChild(row);
    }

    function renderAdminHelpDeskEditor(helpDeskCfg) {
      const desk = helpDeskCfg || { enabled: true, title: '', subtitle: '', items: [] };
      setChk('cmsHelpDeskEnabled', desk.enabled !== false);
      setVal('cmsHelpDeskTitle', desk.title ?? '');
      setVal('cmsHelpDeskSubtitle', desk.subtitle ?? '');
      const listEl = document.getElementById('cmsHelpDeskItemsList');
      if (!listEl) return;
      listEl.textContent = '';
      for (const item of (Array.isArray(desk.items) ? desk.items : [])) {
        appendAdminHelpDeskRow(item);
      }
    }

    function collectAdminHelpDeskPayload() {
      const rows = Array.from(document.querySelectorAll('#cmsHelpDeskItemsList .help-desk-item-row'));
      const items = rows.map((row, idx) => ({
        id: row.dataset.helpId || `help-${idx + 1}`,
        label: (row.querySelector('.hd-label')?.value || '').trim(),
        value: (row.querySelector('.hd-value')?.value || '').trim(),
        note: (row.querySelector('.hd-note')?.value || '').trim()
      })).filter((it) => it.label || it.value);
      return {
        enabled: getChk('cmsHelpDeskEnabled'),
        title: getVal('cmsHelpDeskTitle').trim(),
        subtitle: getVal('cmsHelpDeskSubtitle').trim(),
        items
      };
    }

    document.getElementById('cmsAddHelpItemBtn')?.addEventListener('click', () => {
      lastAdminEditAt = Date.now();
      appendAdminHelpDeskRow({ label: '', value: '', note: '' });
    });

    document.getElementById('saveSiteConfigBtn')?.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateSiteConfig({
          topbar_enabled: getChk('cmsTopbarEnabled'),
          topbar_address: getVal('cmsTopbarAddress'),
          topbar_phone_primary: getVal('cmsTopbarPhone1'),
          topbar_phone_secondary: getVal('cmsTopbarPhone2'),
          topbar_email: getVal('cmsTopbarEmail'),
          topbar_schedule_text: getVal('cmsTopbarSchedule'),
          topbar_bg_color: getVal('cmsTopbarBg'),
          topbar_text_color: getVal('cmsTopbarText'),
          topbar_notice_text: getVal('cmsTopbarNoticeText'),
          topbar_notice_url: getVal('cmsTopbarNoticeUrl'),
          brand_title: getVal('cmsBrandTitle') || state?.site_config?.brand_title,
          brand_subtitle: getVal('cmsBrandSubtitle') || state?.site_config?.brand_subtitle,
          hero_badge: getVal('cmsHeroBadge') || state?.site_config?.hero_badge,
          admissions_badge_text: getVal('cmsAdmissionsBadge') || state?.site_config?.admissions_badge_text,
          hero_title: getVal('cmsHeroTitle'),
          hero_subtitle: getVal('cmsHeroSubtitle') || state?.site_config?.hero_subtitle,
          hero_primary_cta: getVal('cmsHeroPrimaryCta') || state?.site_config?.hero_primary_cta,
          hero_secondary_cta: getVal('cmsHeroSecondaryCta') || state?.site_config?.hero_secondary_cta,
          hero_caption: getVal('cmsHeroCaption') || state?.site_config?.hero_caption,
          online_mode_title: getVal('cmsOnlineTitle') || state?.site_config?.online_mode_title,
          online_mode_desc: getVal('cmsOnlineDesc') || state?.site_config?.online_mode_desc,
          physical_mode_title: getVal('cmsPhysicalTitle') || state?.site_config?.physical_mode_title,
          physical_mode_desc: getVal('cmsPhysicalDesc') || state?.site_config?.physical_mode_desc,
          catalogue_title: getVal('cmsCatalogueTitle') || state?.site_config?.catalogue_title,
          catalogue_subtitle: getVal('cmsCatalogueSubtitle') || state?.site_config?.catalogue_subtitle,
          footer_about_text: getVal('cmsFooterAbout') || state?.site_config?.footer_about_text,
          footer_copyright_text: getVal('cmsFooterCopyright') || state?.site_config?.footer_copyright_text,
          admission_help_desk: collectAdminHelpDeskPayload()
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    // Save SEO, Logo, Custom CSS, Head Meta, Social & Ad Placements
    async function saveAdvancedSiteConfig() {
      try {
        const out = await window.TGIApi.adminUpdateSiteConfig({
          logo_url: getVal('cmsLogoUrl'),
          seo_meta_title: getVal('cmsSeoTitle'),
          seo_meta_description: getVal('cmsSeoDesc'),
          seo_meta_keywords: getVal('cmsSeoKeywords'),
          seo_robots: getVal('cmsSeoRobots'),
          seo_og_image: getVal('cmsSeoOgImage'),
          seo_canonical_base: getVal('cmsSeoCanonicalBase'),
          custom_css: getVal('cmsCustomCss'),
          custom_head_meta: getVal('cmsCustomHeadMeta'),
          social_youtube: getVal('cmsSocialYoutube'),
          social_youtube_video: getVal('cmsSocialYoutubeVideo'),
          social_facebook: getVal('cmsSocialFacebook'),
          social_instagram: getVal('cmsSocialInstagram'),
          social_tiktok: getVal('cmsSocialTiktok'),
          social_linkedin: getVal('cmsSocialLinkedin'),
          social_x: getVal('cmsSocialX'),
          ad_placements: {
            header: {
              enabled: getChk('adHeaderEnabled'),
              label: getVal('adHeaderLabel'),
              slot_id: getVal('adHeaderSlotId'),
              banner_text: getVal('adHeaderBanner'),
              link_url: getVal('adHeaderLink')
            },
            infeed: {
              enabled: getChk('adInfeedEnabled'),
              label: getVal('adInfeedLabel'),
              slot_id: getVal('adInfeedSlotId'),
              banner_text: getVal('adInfeedBanner'),
              link_url: getVal('adInfeedLink')
            },
            footer: {
              enabled: getChk('adFooterEnabled'),
              label: getVal('adFooterLabel'),
              slot_id: getVal('adFooterSlotId'),
              banner_text: getVal('adFooterBanner'),
              link_url: getVal('adFooterLink')
            }
          }
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    }

    document.getElementById('saveSeoAdsSocialBtn')?.addEventListener('click', saveAdvancedSiteConfig);

    document.getElementById('uploadLogoBtn')?.addEventListener('click', async () => {
      const file = document.getElementById('cmsLogoFile')?.files?.[0];
      if (!file) return adminToast('Please select a logo image file (PNG/JPG/WebP) first.', true);
      try {
        const b64 = await readFileAsBase64(file);
        const up = await window.TGIApi.adminUploadFile(file.name, b64);
        setVal('cmsLogoUrl', up.data.file_url);
        await saveAdvancedSiteConfig();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('uploadAdminDpBtn')?.addEventListener('click', async () => {
      const file = document.getElementById('admProfDpFile')?.files?.[0];
      if (!file) return adminToast('Select a profile picture (PNG/JPG/WebP) first.', true);
      try {
        const b64 = await readFileAsBase64(file);
        const up = await window.TGIApi.adminUploadFile(file.name, b64);
        setVal('admProfDpUrl', up.data.file_url);
        adminToast('Profile picture uploaded. Click "Save Admin Profile" to apply.');
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('saveAdminProfileBtn')?.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateProfile({
          full_name: getVal('admProfName'),
          email: getVal('admProfEmail'),
          phone: getVal('admProfPhone'),
          short_bio: getVal('admProfBio'),
          dp_url: getVal('admProfDpUrl'),
          current_password: getVal('admProfCurPass'),
          new_password: getVal('admProfNewPass')
        });
        setVal('admProfCurPass', '');
        setVal('admProfNewPass', '');
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('uploadPublishMediaForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const file = document.getElementById('newMediaFile')?.files?.[0];
        let fileUrl = getVal('newMediaUrl').trim();
        let fileName = '';
        let mimeType = '';
        let sizeBytes = 0;
        let detectedType = getVal('newMediaType') || 'OTHER';
        if (file) {
          const b64 = await readFileAsBase64(file);
          const up = await window.TGIApi.adminUploadFile(file.name, b64);
          fileUrl = up.data.file_url;
          fileName = up.data.file_name;
          mimeType = up.data.mime_type;
          sizeBytes = up.data.size_bytes;
          if (!getVal('newMediaType')) detectedType = up.data.media_type;
        }
        if (!fileUrl) return adminToast('Choose a file to upload or provide a valid https URL.', true);
        const out = await window.TGIApi.adminCreateMedia({
          course_id: Number(getVal('newMediaCourseId') || 0),
          media_type: detectedType,
          title: getVal('newMediaTitle'),
          description: getVal('newMediaDesc'),
          file_url: fileUrl,
          file_name: fileName,
          mime_type: mimeType,
          size_bytes: sizeBytes,
          is_public: getChk('newMediaIsPublic'),
          watch_enabled: getChk('newMediaWatchEnabled'),
          download_enabled: getChk('newMediaDownloadEnabled')
        });
        document.getElementById('uploadPublishMediaForm').reset();
        setChk('newMediaWatchEnabled', true);
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('saveIntegrationsBtn')?.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateIntegrations({
          site_kit_connected: getChk('intSiteKitConnected'),
          ga4_enabled: getChk('intGa4Enabled'),
          ga4_measurement_id: getVal('intGa4Id'),
          gtm_enabled: getChk('intGtmEnabled'),
          gtm_container_id: getVal('intGtmId'),
          google_site_verification: getVal('intGscToken'),
          adsense_publisher_id: getVal('intAdsenseId'),
          adsense_auto_ads: getChk('intAdsenseAuto'),
          adsense_infeed_enabled: getChk('intAdsenseInfeed'),
          adsense_footer_enabled: getChk('intAdsenseFooter'),
          bing_site_verification: getVal('intBingToken'),
          indexnow_key: getVal('intIndexNowKey'),
          meta_pixel_id: getVal('intMetaPixel'),
          google_business_place_id: getVal('intGbpPlaceId'),
          google_business_hours: getVal('intGbpHours'),
          whatsapp_enabled: getChk('intWhatsappEnabled'),
          whatsapp_number: getVal('intWhatsappNumber')
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('testEndpointsBtn')?.addEventListener('click', async () => {
      const box = document.getElementById('endpointCheckResult');
      if (!box) return;
      box.textContent = '';
      box.classList.remove('hidden');
      const endpoints = ['/robots.txt', '/sitemap.xml', '/ads.txt', '/BingSiteAuth.xml', '/llms.txt', '/business-profile.json', '/.well-known/ai-business-hub.json'];
      if (state?.integrations?.indexnow_key) endpoints.push(`/${state.integrations.indexnow_key}.txt`);
      for (const ep of endpoints) {
        try {
          const r = await fetch(ep);
          const card = el('div', 'p-2.5 rounded border border-light-outline-variant flex items-center justify-between ' + (r.ok ? 'bg-success-container text-on-success-container' : 'bg-warning-container text-on-warning-container'));
          card.appendChild(el('span', 'font-mono', ep));
          card.appendChild(el('span', 'font-semibold', `HTTP ${r.status}`));
          box.appendChild(card);
        } catch {
          box.appendChild(el('div', 'p-2.5 rounded bg-light-error-container text-light-on-error-container font-mono', `${ep} — Error`));
        }
      }
    });

    document.getElementById('uploadNewCourseThumbBtn')?.addEventListener('click', async () => {
      const file = document.getElementById('newCourseThumbFile')?.files?.[0];
      if (!file) return adminToast('Select a thumbnail image (PNG/JPG/WebP) first.', true);
      try {
        const b64 = await readFileAsBase64(file);
        const up = await window.TGIApi.adminUploadFile(file.name, b64);
        setVal('newCourseThumbUrl', up.data.file_url);
        updatePreviewImage('newCourseThumbPreview', up.data.file_url);
        adminToast('Course thumbnail uploaded.');
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('newCourseThumbUrl')?.addEventListener('input', (e) => {
      updatePreviewImage('newCourseThumbPreview', e.target.value);
    });

    document.getElementById('uploadCourseThumbBtn')?.addEventListener('click', async () => {
      const file = document.getElementById('editCourseThumbFile')?.files?.[0];
      if (!file) return adminToast('Select a thumbnail image (PNG/JPG/WebP) first.', true);
      try {
        const b64 = await readFileAsBase64(file);
        const up = await window.TGIApi.adminUploadFile(file.name, b64);
        setVal('editCourseThumbUrl', up.data.file_url);
        updatePreviewImage('editCourseThumbPreview', up.data.file_url);
        adminToast('Thumbnail uploaded. Click "Save Course & All Tiers" to save.');
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('editCourseThumbUrl')?.addEventListener('input', (e) => {
      updatePreviewImage('editCourseThumbPreview', e.target.value);
    });

    document.getElementById('resetCourseThumbBtn')?.addEventListener('click', () => {
      setVal('editCourseThumbUrl', '');
      updatePreviewImage('editCourseThumbPreview', '');
    });

    function wireAdminVideoUpload(btnId, fileInputId, targetUrlId, successMsg) {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const file = document.getElementById(fileInputId)?.files?.[0];
        if (!file) return adminToast('Select an MP4 or WebM video file first.', true);
        const origText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Uploading...';
        try {
          const b64 = await readFileAsBase64(file);
          const up = await window.TGIApi.adminUploadFile(file.name, b64);
          setVal(targetUrlId, up.data.file_url);
          adminToast(successMsg);
        } catch (err) {
          adminToast(err.message, true);
        } finally {
          btn.disabled = false;
          btn.textContent = origText;
        }
      });
    }

    wireAdminVideoUpload('uploadNewCourseFeatureVideoBtn', 'newCourseFeatureVideoFile', 'newCourseFeatureVideoUrl', 'Course Feature Video uploaded.');
    wireAdminVideoUpload('uploadNewCoursePolicyVideoBtn', 'newCoursePolicyVideoFile', 'newCoursePolicyVideoUrl', 'Course Policy Video uploaded.');
    wireAdminVideoUpload('uploadCourseFeatureVideoBtn', 'editCourseFeatureVideoFile', 'editCourseFeatureVideoUrl', 'Feature Video uploaded. Click "Save Course & All Tiers" to publish.');
    wireAdminVideoUpload('uploadCoursePolicyVideoBtn', 'editCoursePolicyVideoFile', 'editCoursePolicyVideoUrl', 'Policy Video uploaded. Click "Save Course & All Tiers" to publish.');

    document.getElementById('clearCourseFeatureVideoBtn')?.addEventListener('click', () => setVal('editCourseFeatureVideoUrl', ''));
    document.getElementById('clearCoursePolicyVideoBtn')?.addEventListener('click', () => setVal('editCoursePolicyVideoUrl', ''));

    document.getElementById('previewCourseFeatureVideoBtn')?.addEventListener('click', () => {
      const course = state?.courses?.find((c) => c.id === Number(getVal('adminCourseSelect'))) || { id: 0, title: getVal('editCourseTitle') || 'Course' };
      if (window.TGICourseVideo) {
        window.TGICourseVideo.openCourseVideoModal({
          ...course,
          feature_video_url: getVal('editCourseFeatureVideoUrl').trim(),
          policy_video_url: getVal('editCoursePolicyVideoUrl').trim()
        }, 'feature');
      }
    });
    document.getElementById('previewCoursePolicyVideoBtn')?.addEventListener('click', () => {
      const course = state?.courses?.find((c) => c.id === Number(getVal('adminCourseSelect'))) || { id: 0, title: getVal('editCourseTitle') || 'Course' };
      if (window.TGICourseVideo) {
        window.TGICourseVideo.openCourseVideoModal({
          ...course,
          feature_video_url: getVal('editCourseFeatureVideoUrl').trim(),
          policy_video_url: getVal('editCoursePolicyVideoUrl').trim()
        }, 'policy');
      }
    });

    document.getElementById('createCourseForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateCourse({
          title: getVal('newCourseTitle'),
          category: getVal('newCourseCategory'),
          base_fee_pkr: getVal('newCourseFee'),
          description: getVal('newCourseDesc'),
          target_audience: getVal('newCourseAudience'),
          benefits: getVal('newCourseBenefits'),
          thumbnail_url: getVal('newCourseThumbUrl').trim(),
          feature_video_url: getVal('newCourseFeatureVideoUrl').trim(),
          policy_video_url: getVal('newCoursePolicyVideoUrl').trim()
        });
        document.getElementById('createCourseForm').reset();
        updatePreviewImage('newCourseThumbPreview', '');
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('addCourseTierBtn')?.addEventListener('click', async () => {
      const courseId = getVal('adminCourseSelect');
      if (!courseId) return;
      try {
        const out = await window.TGIApi.adminCreatePackage(courseId, {
          tier_name: getVal('addTierName'),
          fee_pkr: getVal('addTierFee'),
          duration_summary: getVal('addTierDuration'),
          description: getVal('addTierDesc'),
          features: getVal('addTierFeatures')
        });
        setVal('addTierName', '');
        setVal('addTierFeatures', '');
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('saveCourseAndPackagesBtn')?.addEventListener('click', async () => {
      const courseId = getVal('adminCourseSelect');
      if (!courseId) return;
      try {
        await window.TGIApi.adminUpdateCourse(courseId, {
          title: getVal('editCourseTitle'),
          title_ur: getVal('editCourseTitleUr'),
          description: getVal('editCourseDesc'),
          description_ur: getVal('editCourseDescUr'),
          target_audience: getVal('editCourseTargetAudience'),
          target_audience_ur: getVal('editCourseTargetAudienceUr'),
          benefits: getVal('editCourseBenefits'),
          benefits_ur: getVal('editCourseBenefitsUr'),
          seo_title: getVal('editCourseSeoTitle'),
          seo_description: getVal('editCourseSeoDesc'),
          seo_keywords: getVal('editCourseSeoKeywords'),
          thumbnail_url: getVal('editCourseThumbUrl').trim(),
          feature_video_url: getVal('editCourseFeatureVideoUrl').trim(),
          policy_video_url: getVal('editCoursePolicyVideoUrl').trim(),
          rating: getVal('editCourseRating'),
          show_stars: getChk('editCourseShowStars'),
          online_day: document.getElementById('flagOnlineDay') ? getChk('flagOnlineDay') : true,
          online_night: document.getElementById('flagOnlineNight') ? getChk('flagOnlineNight') : true,
          physical_day: document.getElementById('flagPhysicalDay') ? getChk('flagPhysicalDay') : true,
          physical_evening: document.getElementById('flagPhysicalEvening') ? getChk('flagPhysicalEvening') : false,
          is_active: document.getElementById('flagCourseActive') ? getChk('flagCourseActive') : true
        });
        const cards = document.querySelectorAll('#editPackagesGrid [data-pkg-id]');
        for (const card of cards) {
          const pkgId = card.dataset.pkgId;
          await window.TGIApi.adminUpdatePackage(pkgId, {
            tier_name: card.querySelector('.pkg-tier')?.value,
            tier_name_ur: card.querySelector('.pkg-tier-ur')?.value,
            fee_pkr: card.querySelector('.pkg-fee')?.value,
            duration_summary: card.querySelector('.pkg-dur')?.value,
            description: card.querySelector('.pkg-desc')?.value,
            features: card.querySelector('.pkg-features')?.value,
            features_ur: card.querySelector('.pkg-features-ur')?.value
          });
        }
        adminToast('Course details, thumbnail, benefits, audience, SEO & pricing tiers updated live.');
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    async function savePortalNavOptions() {
      const readTabs = (containerId) => Array.from(document.querySelectorAll(`#${containerId} [data-nav-key]`)).map((card) => ({
        key: card.dataset.navKey,
        label: card.querySelector('.portal-nav-label')?.value?.trim() || card.dataset.navKey,
        label_ur: card.querySelector('.portal-nav-label-ur')?.value?.trim() || '',
        enabled: Boolean(card.querySelector('.portal-nav-enabled')?.checked)
      }));
      try {
        const studentTabs = readTabs('adminStudentSidebarList');
        const agentTabs = readTabs('adminAgentSidebarList');
        const out = await window.TGIApi.adminUpdateSiteConfig({
          portal_navigation: {
            student_tabs: studentTabs.length ? studentTabs : undefined,
            agent_tabs: agentTabs.length ? agentTabs : undefined
          }
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    }
    document.getElementById('savePortalNavBtn')?.addEventListener('click', savePortalNavOptions);
    document.getElementById('saveAgentPortalNavBtn')?.addEventListener('click', savePortalNavOptions);

    document.getElementById('uploadNewPmQrBtn')?.addEventListener('click', async () => {
      const file = document.getElementById('newPmQrFile')?.files?.[0];
      if (!file) return adminToast('Please select a QR code image (PNG/JPG/WebP) first.', true);
      try {
        const b64 = await readFileAsBase64(file);
        const up = await window.TGIApi.adminUploadFile(file.name, b64);
        setVal('newPmQrUrl', up.data.file_url);
        updatePreviewImage('newPmQrPreview', up.data.file_url);
        adminToast('QR code image uploaded.');
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('newPmQrUrl')?.addEventListener('input', (e) => {
      updatePreviewImage('newPmQrPreview', e.target.value);
    });

    document.getElementById('addPaymentMethodForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminAddPaymentMethod({
          title: getVal('newPmTitle'),
          method_type: getVal('newPmType') || 'BANK',
          provider_name: getVal('newPmProvider'),
          account_title: getVal('newPmAccountTitle'),
          account_number: getVal('newPmAccountNumber'),
          supported_for: getVal('newPmSupportedFor') || 'ALL',
          sort_order: Number(getVal('newPmSortOrder') || 4),
          instructions: getVal('newPmInstructions'),
          qr_code_url: getVal('newPmQrUrl').trim(),
          is_active: document.getElementById('newPmIsActive') ? getChk('newPmIsActive') : true
        });
        document.getElementById('addPaymentMethodForm').reset();
        setChk('newPmIsActive', true);
        updatePreviewImage('newPmQrPreview', '');
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('publishLectureForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateLecture({
          course_id: getVal('newLecCourseId'),
          batch_label: getVal('newLecBatch'),
          title: getVal('newLecTitle')
        });
        document.getElementById('newLecTitle').value = '';
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('publishBatchForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateBatch({
          course_id: getVal('newBatchCourseId'),
          schedule_mode: getVal('newBatchMode'),
          start_date: getVal('newBatchDate')
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('createJobForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateJob({
          course_id: getVal('newJobCourseId'),
          title: getVal('newJobTitle'),
          company: getVal('newJobCompany'),
          location: getVal('newJobLocation'),
          job_type: getVal('newJobType'),
          salary_pkr: getVal('newJobSalary'),
          description: getVal('newJobDesc'),
          apply_url: getVal('newJobApplyUrl')
        });
        document.getElementById('createJobForm').reset();
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('adminFacultyForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminAddFaculty({
          full_name: getVal('newFacName'),
          specialty: getVal('newFacRole'),
          contact_phone: getVal('newFacPhone'),
          bio: getVal('newFacBio') || 'Senior Instructor at The Grapes Institute.'
        });
        document.getElementById('adminFacultyForm').reset();
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('issueCertificateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminIssueCertificate({
          student_id: Number(getVal('certStudentSelect')),
          course_id: Number(getVal('certCourseSelect'))
        });
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('saveStudentRulesBtn')?.addEventListener('click', async () => {
      const msg = document.getElementById('stuRulesSavedMsg');
      try {
        await window.TGIApi.adminUpdateSettings({
          student_min_withdrawal_credits: getVal('setStuMinWithdrawal') || '500',
          student_per_referral_credits: getVal('setStuPerRefCredits') || '25',
          student_first_month_fee_pct: getVal('setStuFirstMonthPct') || '5',
          hourly_credit_rate: getVal('setHourlyCreditRate') || '5',
          course_resume_credit_fee: getVal('setResumeCreditFee') || '50',
          student_signup_fee_pkr: getVal('setStudentFee') || '0'
        });
        msg?.classList.remove('hidden');
        adminToast('Student commission, withdrawal & usage rules updated live.');
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('saveAgentRulesBtn')?.addEventListener('click', async () => {
      const msg = document.getElementById('agtRulesSavedMsg');
      try {
        await window.TGIApi.adminUpdateSettings({
          agent_min_withdrawal_credits: getVal('setAgtMinWithdrawal') || '500',
          agent_per_admission_credits: getVal('setAgtPerAdmCredits') || '50',
          agent_first_month_fee_pct: getVal('setAgtFirstMonthPct') || '10',
          default_monthly_target: getVal('setMonthlyTarget') || '4',
          default_commission_pct: getVal('setCommissionPct') || '5',
          default_base_salary_pkr: getVal('setBaseSalary') || '10000',
          agent_signup_fee_pkr: getVal('setAgentFee') || '0'
        });
        msg?.classList.remove('hidden');
        adminToast('Agent commission, per-admission credit & payout rules updated live.');
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('applyMasterCreditsBtn')?.addEventListener('click', async () => {
      const rate = getVal('creditRateInput') || '10';
      const bulkDelta = Number.parseInt(getVal('masterBulkDelta') || '0', 10) || 0;
      const msg = document.getElementById('policySavedMsg');
      try {
        const out = await window.TGIApi.adminMasterCreditAction({
          credit_rate_pkr: rate,
          bulk_delta: bulkDelta,
          target_role: getVal('masterBulkRole') || 'ALL',
          note: getVal('masterBulkNote')
        });
        setVal('masterBulkDelta', '0');
        setVal('masterBulkNote', '');
        const rateSpan = document.getElementById('savedRateVal');
        if (rateSpan) rateSpan.textContent = String(out.data?.credit_rate_pkr || rate);
        msg?.classList.remove('hidden');
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    document.getElementById('savePolicyBtn')?.addEventListener('click', async () => {
      const rate = getVal('creditRateInput') || '10';
      const msg = document.getElementById('policySavedMsg');
      try {
        const out = await window.TGIApi.adminMasterCreditAction({ credit_rate_pkr: rate });
        const rateSpan = document.getElementById('savedRateVal');
        if (rateSpan) rateSpan.textContent = String(out.data?.credit_rate_pkr || rate);
        msg?.classList.remove('hidden');
        adminToast(out.message);
        await loadOverview();
      } catch (err) {
        adminToast(err.message, true);
      }
    });

    async function runAdminExport(dataset, format) {
      const statusEl = document.getElementById('exportStatusMsg');
      try {
        const out = await window.TGIApi.adminDownloadExport(dataset, format);
        if (statusEl) showBanner(statusEl, `Exported ${out.filename}`, false);
        adminToast(`Downloaded ${out.filename}`);
      } catch (err) {
        if (statusEl) showBanner(statusEl, err.message, true);
        adminToast(err.message, true);
      }
    }

    document.getElementById('exportXlsBtn')?.addEventListener('click', () => runAdminExport(getVal('exportDatasetSelect') || 'transactions', 'xls'));
    document.getElementById('exportCsvBtn')?.addEventListener('click', () => runAdminExport(getVal('exportDatasetSelect') || 'transactions', 'csv'));
    document.getElementById('exportTxtBtn')?.addEventListener('click', () => runAdminExport(getVal('exportDatasetSelect') || 'transactions', 'txt'));
    document.querySelectorAll('[data-quick-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAdminExport(btn.getAttribute('data-quick-export') || 'transactions', btn.getAttribute('data-format') || 'csv');
      });
    });

    document.getElementById('createRefCodeForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateRefCode({
          code: getVal('newRefCode'),
          eligible_role: getVal('newRefRole'),
          max_uses: getVal('newRefMaxUses')
        });
        document.getElementById('newRefCode').value = '';
        adminToast(out.message);
        await loadOverview();
      } catch (err) { adminToast(err.message, true); }
    });

    window.__TGI_PORTAL_REFRESH = () => {
      if (!shouldPauseLiveSync() && (Date.now() - lastAdminEditAt > 6000)) {
        loadOverview().catch(() => {});
      }
    };

    await loadOverview();
    setInterval(() => {
      if (!shouldPauseLiveSync() && (Date.now() - lastAdminEditAt > 12000)) {
        loadOverview().catch(() => {});
      }
    }, 15000);
  }

  window.addEventListener('tgi:langchange', () => {
    const p = window.location.pathname.toLowerCase();
    if (window.__TGI_PORTAL_NAV) {
      if (p.includes('/student-dashboard')) applyPortalNavigation('STUDENT', window.__TGI_PORTAL_NAV);
      else if (p.includes('/agent-dashboard')) applyPortalNavigation('AGENT', window.__TGI_PORTAL_NAV);
    }
  });

  window.addEventListener('tgi:siteconfig-updated', () => {
    const p = window.location.pathname.toLowerCase();
    if (!p.includes('/admin-dashboard')) hydratePublicSiteConfig();
  });

  window.addEventListener('DOMContentLoaded', () => {
    const p = window.location.pathname.toLowerCase();
    if (!p.includes('/admin-dashboard')) hydratePublicSiteConfig();
    if (p.includes('/login')) initLoginPage();
    else if (p.includes('/admissions-registration')) initAdmissionsPage();
    else if (p.includes('/certificate-verification')) initCertificatePage();
    else if (p.includes('/fee-checkout')) initFeeCheckoutPage();
    else if (p.includes('/resources-faq-contact')) initResourcesPage();
    else if (p.includes('/about-faculty')) initAboutFacultyPage();
    else if (p.includes('/student-dashboard')) initStudentPortal();
    else if (p.includes('/agent-dashboard')) initAgentPortal();
    else if (p.includes('/admin-dashboard')) initAdminPortal();
  });
})();
