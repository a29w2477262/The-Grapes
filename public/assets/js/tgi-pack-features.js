(function () {
  const API_BASE = '/api/v1';

  async function api(path, { method = 'GET', body = null } = {}) {
    if (window.TGIApi && typeof window.TGIApi.request === 'function') {
      return window.TGIApi.request(path, { method, body });
    }
    const upperMethod = String(method || 'GET').toUpperCase();
    const isOverride = upperMethod === 'PATCH' || upperMethod === 'PUT' || upperMethod === 'DELETE';
    const baseHeaders = { 'X-Requested-With': 'TGI-Portal' };
    if (body !== null) baseHeaders['Content-Type'] = 'application/json';
    for (let attempt = 1; attempt <= (isOverride ? 2 : 1); attempt++) {
      const useFallback = isOverride && attempt === 2;
      const reqHeaders = useFallback ? { ...baseHeaders, 'X-HTTP-Method-Override': upperMethod } : baseHeaders;
      const reqPath = useFallback ? `${path}${path.includes('?') ? '&' : '?'}_method=${encodeURIComponent(upperMethod)}` : path;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 20000) : null;
      try {
        const res = await fetch(`${API_BASE}${reqPath}`, {
          method: useFallback ? 'POST' : upperMethod,
          credentials: 'include',
          headers: reqHeaders,
          body: body !== null ? JSON.stringify(body) : undefined,
          signal: controller ? controller.signal : undefined
        });
        if (timer) clearTimeout(timer);
        if (!useFallback && isOverride && (res.status === 405 || res.status === 501)) continue;
        const payload = await res.json().catch(() => ({ success: false, message: `Server error (${res.status})` }));
        if (!res.ok || !payload.success) {
          const err = new Error(payload.message || `Request failed (${res.status})`);
          err.status = res.status;
          err.errors = payload.errors || [];
          throw err;
        }
        return payload;
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (err && typeof err.status === 'number') throw err;
        if (attempt >= (isOverride ? 2 : 1)) {
          throw new Error(`Unable to connect to ${API_BASE}${path}. Confirm the Node.js server is active.`);
        }
      }
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function showMsg(target, msg, isErr) {
    if (!target) return;
    target.textContent = String(msg || '');
    target.className = isErr
      ? 'text-[13px] font-semibold text-light-error bg-light-error-container border border-light-error/30 rounded px-3 py-2'
      : 'text-[13px] font-semibold text-success bg-success-container border border-success/30 rounded px-3 py-2';
  }

  function statusBadge(text, tone) {
    const map = {
      ok: 'bg-success-container text-on-success-container',
      warn: 'bg-warning-container text-on-warning-container',
      err: 'bg-light-error-container text-light-on-error-container',
      neutral: 'bg-light-surface-container-high text-light-on-surface'
    };
    return el('span', `inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-label font-semibold ${map[tone] || map.neutral}`, text);
  }

  function labeledInput(labelText, type, placeholder, value) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', labelText));
    const input = document.createElement(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type || 'text';
    else input.rows = 3;
    input.className = 'px-3 py-2 rounded bg-white border border-[#E4E2DC] text-[13px]';
    if (placeholder) input.placeholder = placeholder;
    if (value !== undefined && value !== null) input.value = String(value);
    wrap.appendChild(input);
    return { wrap, input };
  }

  function labeledSelect(labelText, options) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', labelText));
    const sel = document.createElement('select');
    sel.className = 'px-3 py-2 rounded bg-white border border-[#E4E2DC] text-[13px]';
    for (const opt of options || []) {
      const o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = String(opt.label);
      sel.appendChild(o);
    }
    wrap.appendChild(sel);
    return { wrap, sel };
  }

  // ── 1. POLICIES CENTRE (POL-01 .. POL-10) ────────────────────────────────
  async function initPoliciesCentre() {
    const container = document.getElementById('policiesCentreContainer');
    if (!container) return;

    const renderPolicies = async () => {
      try {
        const res = await api('/public/policies');
        const policies = res.data?.policies || [];
        const lang = window.TGI_I18N?.getLang?.() === 'ur' ? 'ur' : 'en';
        clear(container);
        if (!policies.length) {
          container.appendChild(el('div', 'p-6 bg-white border border-[#E4E2DC] rounded-xl text-sm text-[#52525B]', 'No published policies found.'));
          return;
        }
        policies.forEach((pol) => {
          const card = el('article', 'bg-white border border-[#E4E2DC] rounded-xl p-6 flex flex-col gap-3 shadow-sm');
          const top = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E2DC] pb-3');
          const titleBox = el('div', 'flex flex-wrap items-center gap-2');
          titleBox.appendChild(el('span', 'px-2.5 py-0.5 rounded bg-[#14213D] text-white font-mono text-xs font-semibold', pol.code));
          titleBox.appendChild(el('h2', 'font-["Archivo",sans-serif] text-lg font-bold text-[#14213D]', lang === 'ur' && pol.title_ur ? pol.title_ur : pol.title));
          top.appendChild(titleBox);

          const meta = el('div', 'flex flex-wrap items-center gap-2 text-xs text-[#52525B]');
          meta.appendChild(el('span', 'px-2 py-0.5 rounded bg-[#F3F1EC] font-mono', `v${pol.version || '1.0'}`));
          meta.appendChild(el('span', '', `Effective: ${pol.effective_date || '2026-01-01'}`));
          top.appendChild(meta);
          card.appendChild(top);

          card.appendChild(el('div', 'text-xs font-semibold text-[#5C244E]', `Applies To: ${pol.audience || 'All Members'}`));
          card.appendChild(el('p', 'text-sm font-medium text-[#18181B]', pol.summary || ''));

          const det = document.createElement('details');
          det.className = 'rounded-lg bg-[#FAF9F6] border border-[#E4E2DC] p-3';
          det.appendChild(el('summary', 'cursor-pointer text-xs font-semibold text-[#14213D]', lang === 'ur' ? 'مکمل پالیسی متن پڑھیں' : 'Read Full Policy Clauses'));
          det.appendChild(el('p', 'mt-2 text-sm text-[#52525B] whitespace-pre-line leading-relaxed', pol.body || ''));
          card.appendChild(det);

          const foot = el('div', 'flex flex-wrap items-center justify-between gap-3 pt-1');
          const msg = el('span', 'text-xs font-semibold text-green-700');
          const btn = el('button', 'px-4 py-1.5 rounded bg-[#14213D] hover:bg-[#1F335C] text-white text-xs font-semibold', lang === 'ur' ? 'پالیسی کی تصدیق کریں' : 'Acknowledge Policy');
          btn.type = 'button';
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
              const ackRes = await api(`/public/policies/${encodeURIComponent(pol.code)}/accept`, { method: 'POST', body: {} });
              msg.textContent = ackRes.message || `Acknowledged ${pol.code}`;
              msg.className = 'text-xs font-semibold text-green-700';
            } catch (err) {
              msg.textContent = err.message;
              msg.className = 'text-xs font-semibold text-red-700';
            } finally {
              btn.disabled = false;
            }
          });
          foot.appendChild(btn);
          foot.appendChild(msg);
          card.appendChild(foot);
          container.appendChild(card);
        });
      } catch (err) {
        clear(container);
        container.appendChild(el('div', 'p-5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800', err.message));
      }
    };

    await renderPolicies();
    window.addEventListener('tgi:langchange', renderPolicies);
  }

  // ── 2. PUBLIC SEMINARS, SCHOLARSHIPS & MARKETING LEADS ───────────────────
  async function initPublicShowcase() {
    const mount = document.getElementById('packPublicShowcase');
    if (!mount) return;
    clear(mount);

    const grid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-6');

    // Card A: Grand Seminars & Webinars
    const semCard = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex flex-col gap-3');
    semCard.appendChild(el('span', 'font-label text-[11px] uppercase tracking-wider text-light-secondary font-semibold', 'Live Campus & Online Events'));
    semCard.appendChild(el('h2', 'font-headline text-title-lg text-light-on-surface', 'Grand Seminars & Webinars'));
    const semList = el('div', 'flex flex-col gap-2');
    semCard.appendChild(semList);

    const semForm = el('form', 'flex flex-col gap-2 pt-2 border-t border-light-outline-variant');
    const semSelect = document.createElement('select');
    semSelect.className = 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    const semName = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    semName.placeholder = 'Full Name *';
    semName.required = true;
    const semPhone = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    semPhone.placeholder = 'WhatsApp / Phone *';
    semPhone.required = true;
    const semEmail = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    semEmail.type = 'email';
    semEmail.placeholder = 'Email Address *';
    semEmail.required = true;
    const semRow = el('div', 'grid grid-cols-2 gap-2');
    const semMode = document.createElement('select');
    semMode.className = 'px-2.5 py-2 rounded border border-light-outline-variant bg-white text-[12px]';
    ['PHYSICAL', 'ONLINE'].forEach((m) => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m === 'PHYSICAL' ? 'Campus Seat' : 'Online Stream';
      semMode.appendChild(o);
    });
    const semGender = document.createElement('select');
    semGender.className = 'px-2.5 py-2 rounded border border-light-outline-variant bg-white text-[12px]';
    ['Male', 'Female'].forEach((g) => {
      const o = document.createElement('option');
      o.value = g;
      o.textContent = `${g} Section`;
      semGender.appendChild(o);
    });
    semRow.appendChild(semMode);
    semRow.appendChild(semGender);
    const semBtn = el('button', 'py-2 rounded bg-light-primary text-white font-label text-[13px] font-semibold', 'Reserve Free Seminar Pass');
    semBtn.type = 'submit';
    const semMsg = el('div', 'hidden');
    semForm.append(semSelect, semName, semPhone, semEmail, semRow, semBtn, semMsg);
    semCard.appendChild(semForm);

    semForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!semSelect.value) return showMsg(semMsg, 'Select an upcoming seminar first.', true);
      semBtn.disabled = true;
      try {
        const res = await api(`/public/seminars/${encodeURIComponent(semSelect.value)}/register`, {
          method: 'POST',
          body: {
            full_name: semName.value.trim(),
            phone: semPhone.value.trim(),
            email: semEmail.value.trim(),
            attendance_mode: semMode.value,
            gender_section: semGender.value
          }
        });
        showMsg(semMsg, res.message, false);
        semForm.reset();
        loadSeminars();
      } catch (err) {
        showMsg(semMsg, err.message, true);
      } finally {
        semBtn.disabled = false;
      }
    });

    async function loadSeminars() {
      try {
        const res = await api('/public/seminars');
        const list = res.data?.seminars || [];
        clear(semList);
        clear(semSelect);
        if (!list.length) {
          semList.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'No open seminars scheduled right now.'));
          return;
        }
        list.forEach((s) => {
          const item = el('div', 'p-2.5 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-0.5');
          item.appendChild(el('div', 'font-title text-[13px] font-semibold text-light-on-surface', s.title));
          item.appendChild(el('div', 'text-[12px] text-light-secondary font-medium', `${s.date_time} • ${s.mode}`));
          item.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${s.venue} • ${s.seats_remaining} seats left`));
          if (s.male_female_note) item.appendChild(el('div', 'text-[11px] text-success', s.male_female_note));
          semList.appendChild(item);
          const opt = document.createElement('option');
          opt.value = String(s.id);
          opt.textContent = `${s.title} (${s.seats_remaining} left)`;
          semSelect.appendChild(opt);
        });
      } catch {
        // ignore if unavailable
      }
    }

    // Card B: Scholarship & Financial Aid
    const schCard = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex flex-col gap-3');
    schCard.appendChild(el('span', 'font-label text-[11px] uppercase tracking-wider text-light-secondary font-semibold', 'Merit & Need-Based Support'));
    schCard.appendChild(el('h2', 'font-headline text-title-lg text-light-on-surface', 'Scholarship Application'));
    schCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'Apply for partial fee concession reviewed directly by Institute Principal Admin.'));

    const schForm = el('form', 'flex flex-col gap-2');
    const schName = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    schName.placeholder = 'Applicant Full Name *';
    schName.required = true;
    const schPhone = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    schPhone.placeholder = 'Phone / WhatsApp *';
    schPhone.required = true;
    const schEmail = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    schEmail.type = 'email';
    schEmail.placeholder = 'Email Address *';
    schEmail.required = true;
    const schCourse = document.createElement('select');
    schCourse.className = 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    const schPct = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    schPct.type = 'number';
    schPct.min = '10';
    schPct.max = '100';
    schPct.value = '30';
    schPct.placeholder = 'Requested Fee Discount %';
    const schReason = document.createElement('textarea');
    schReason.rows = 2;
    schReason.required = true;
    schReason.placeholder = 'Explain merit achievements or household need... *';
    schReason.className = 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    const schBtn = el('button', 'py-2 rounded bg-light-secondary text-white font-label text-[13px] font-semibold', 'Submit Scholarship Request');
    schBtn.type = 'submit';
    const schMsg = el('div', 'hidden');
    schForm.append(schName, schPhone, schEmail, schCourse, schPct, schReason, schBtn, schMsg);
    schCard.appendChild(schForm);

    schForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      schBtn.disabled = true;
      try {
        const res = await api('/public/scholarships/apply', {
          method: 'POST',
          body: {
            applicant_name: schName.value.trim(),
            phone: schPhone.value.trim(),
            email: schEmail.value.trim(),
            course_id: schCourse.value ? Number(schCourse.value) : null,
            discount_requested_pct: Number(schPct.value || 25),
            household_reason: schReason.value.trim()
          }
        });
        showMsg(schMsg, res.message, false);
        schForm.reset();
        schPct.value = '30';
      } catch (err) {
        showMsg(schMsg, err.message, true);
      } finally {
        schBtn.disabled = false;
      }
    });

    // Card C: Career Counselling & UTM Lead Capture
    const leadCard = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex flex-col gap-3');
    leadCard.appendChild(el('span', 'font-label text-[11px] uppercase tracking-wider text-light-secondary font-semibold', 'Admissions Desk Callback'));
    leadCard.appendChild(el('h2', 'font-headline text-title-lg text-light-on-surface', 'Free Career Counselling'));
    leadCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'Unsure which IT or E-Commerce track fits your goals? Request a callback.'));

    const leadForm = el('form', 'flex flex-col gap-2');
    const leadName = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    leadName.placeholder = 'Your Full Name *';
    leadName.required = true;
    const leadPhone = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    leadPhone.placeholder = 'WhatsApp / Mobile Number *';
    leadPhone.required = true;
    const leadEmail = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    leadEmail.type = 'email';
    leadEmail.placeholder = 'Email (Optional)';
    const leadTrack = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    leadTrack.placeholder = 'Interested Track (e.g., Amazon / Web Dev)';
    const leadNotes = document.createElement('textarea');
    leadNotes.rows = 2;
    leadNotes.placeholder = 'Preferred timings (Online Day/Night or Physical Campus)';
    leadNotes.className = 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    const leadBtn = el('button', 'py-2 rounded bg-light-primary text-white font-label text-[13px] font-semibold', 'Request Admissions Callback');
    leadBtn.type = 'submit';
    const leadMsg = el('div', 'hidden');
    leadForm.append(leadName, leadPhone, leadEmail, leadTrack, leadNotes, leadBtn, leadMsg);
    leadCard.appendChild(leadForm);

    leadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      leadBtn.disabled = true;
      const params = new URLSearchParams(window.location.search);
      try {
        const res = await api('/public/leads', {
          method: 'POST',
          body: {
            full_name: leadName.value.trim(),
            phone: leadPhone.value.trim(),
            email: leadEmail.value.trim(),
            interested_course: leadTrack.value.trim() || 'General Counseling',
            utm_source: params.get('utm_source') || 'direct',
            utm_campaign: params.get('utm_campaign') || 'website',
            notes: leadNotes.value.trim()
          }
        });
        showMsg(leadMsg, res.message, false);
        leadForm.reset();
      } catch (err) {
        showMsg(leadMsg, err.message, true);
      } finally {
        leadBtn.disabled = false;
      }
    });

    grid.append(semCard, schCard, leadCard);
    mount.appendChild(grid);

    loadSeminars();
    try {
      const cRes = await api('/courses');
      const courses = cRes.data?.courses || cRes.data || [];
      const anyOpt = document.createElement('option');
      anyOpt.value = '';
      anyOpt.textContent = 'Any Eligible Course';
      schCourse.appendChild(anyOpt);
      courses.forEach((c) => {
        const o = document.createElement('option');
        o.value = String(c.id);
        o.textContent = c.title;
        schCourse.appendChild(o);
      });
    } catch {
      // ignore
    }
  }

  // ── 3. STUDENT ACADEMICS-PLUS, PREPAID WALLET, SERVICE CREDITS, GUARDIAN & GRIEVANCES ─
  async function initStudentPack() {
    const acadMount = document.getElementById('packStudentAcademicsMount');
    const finMount = document.getElementById('packStudentFinanceMount');
    const guardMount = document.getElementById('packStudentGuardianMount');
    if (!acadMount && !finMount && !guardMount) return;

    async function refreshStudentPack() {
      let data;
      try {
        const res = await api('/student/academics-plus');
        data = res.data;
      } catch {
        return;
      }
      if (!data) return;

      if (acadMount) {
        clear(acadMount);
        // Attendance + Leave Section
        const attBox = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
        const attHead = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
        attHead.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Attendance Summary & Leave Requests'));
        const pct = Number(data.attendance_summary?.attendance_pct ?? 100);
        attHead.appendChild(statusBadge(`Attendance: ${pct}% (${data.attendance_summary?.total_sessions || 0} sessions)`, pct >= 75 ? 'ok' : 'warn'));
        attBox.appendChild(attHead);

        // Leave request form
        const leaveForm = el('form', 'grid grid-cols-1 md:grid-cols-4 gap-2 items-end p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        const courseSel = labeledSelect('Course', (data.enrolled_courses || []).map((c) => ({ value: c.course_id, label: c.course_title })));
        const dateFrom = labeledInput('From Date', 'date', '', new Date().toISOString().slice(0, 10));
        const reasonIn = labeledInput('Leave Reason', 'text', 'Medical or family commitment');
        const lBtn = el('button', 'px-3 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Submit Leave Request');
        lBtn.type = 'submit';
        leaveForm.append(courseSel.wrap, dateFrom.wrap, reasonIn.wrap, lBtn);
        const lMsg = el('div', 'hidden');
        attBox.append(leaveForm, lMsg);

        leaveForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/student/leave-requests', {
              method: 'POST',
              body: {
                course_id: Number(courseSel.sel.value),
                from_date: dateFrom.input.value,
                to_date: dateFrom.input.value,
                reason: reasonIn.input.value.trim()
              }
            });
            showMsg(lMsg, res.message, false);
            refreshStudentPack();
          } catch (err) {
            showMsg(lMsg, err.message, true);
          }
        });

        // Attendance + Leave lists
        const listsGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
        const attListCol = el('div', 'flex flex-col gap-1.5');
        attListCol.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Recent Class Attendance'));
        if (!(data.attendance || []).length) {
          attListCol.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'No attendance sessions recorded yet.'));
        } else {
          data.attendance.slice(0, 12).forEach((a) => {
            const row = el('div', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
            row.appendChild(el('span', 'font-medium', `${a.course_title} • ${a.session_date}`));
            const tone = a.status === 'PRESENT' ? 'ok' : a.status === 'EXCUSED_LEAVE' ? 'neutral' : a.status === 'LATE' ? 'warn' : 'err';
            row.appendChild(statusBadge(a.status, tone));
            attListCol.appendChild(row);
          });
        }
        const leaveListCol = el('div', 'flex flex-col gap-1.5');
        leaveListCol.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Leave Requests'));
        if (!(data.leave_requests || []).length) {
          leaveListCol.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'No leave requests submitted.'));
        } else {
          data.leave_requests.slice(0, 10).forEach((lr) => {
            const row = el('div', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
            row.appendChild(el('span', '', `${lr.course_title} (${lr.from_date}): ${lr.reason}`));
            row.appendChild(statusBadge(lr.status, lr.status === 'APPROVED' ? 'ok' : lr.status === 'REJECTED' ? 'err' : 'warn'));
            leaveListCol.appendChild(row);
          });
        }
        listsGrid.append(attListCol, leaveListCol);
        attBox.appendChild(listsGrid);
        acadMount.appendChild(attBox);

        // Online Auto-Graded Quizzes Section
        const quizBox = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
        quizBox.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Online Auto-Graded Quizzes'));
        const qMsg = el('div', 'hidden');
        quizBox.appendChild(qMsg);
        if (!(data.quizzes || []).length) {
          quizBox.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'No active MCQ quizzes published for your enrolled courses yet.'));
        } else {
          (data.quizzes || []).forEach((q) => {
            const qCard = el('div', 'p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
            const qTop = el('div', 'flex flex-wrap items-center justify-between gap-2');
            qTop.appendChild(el('div', 'font-title text-title-md text-light-on-surface', `${q.title} — ${q.course_title}`));
            const badgeText = q.best_score !== null ? `Best: ${q.best_score}% (${q.attempts_used}/${q.max_attempts})` : `Pass: ${q.pass_pct}% • ${q.attempts_used}/${q.max_attempts} attempts`;
            qTop.appendChild(statusBadge(badgeText, q.passed ? 'ok' : 'neutral'));
            qCard.appendChild(qTop);

            const qForm = el('form', 'flex flex-col gap-2');
            (q.questions || []).forEach((item, qIdx) => {
              const qWrap = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-col gap-1');
              qWrap.appendChild(el('div', 'text-[13px] font-semibold', `Q${qIdx + 1}. ${item.q}`));
              (item.options || []).forEach((optText, oIdx) => {
                const lbl = el('label', 'inline-flex items-center gap-2 text-[13px] cursor-pointer');
                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = `quiz_${q.id}_q_${qIdx}`;
                radio.value = String(oIdx);
                radio.required = true;
                lbl.appendChild(radio);
                lbl.appendChild(el('span', '', optText));
                qWrap.appendChild(lbl);
              });
              qForm.appendChild(qWrap);
            });
            const subBtn = el('button', 'self-start px-4 py-1.5 rounded bg-light-primary text-white font-label text-label-sm', q.attempts_used >= q.max_attempts ? 'Max Attempts Used' : 'Submit Quiz for Auto-Grading');
            subBtn.type = 'submit';
            if (q.attempts_used >= q.max_attempts) subBtn.disabled = true;
            qForm.appendChild(subBtn);
            qForm.addEventListener('submit', async (e) => {
              e.preventDefault();
              const answers = (q.questions || []).map((_, qIdx) => {
                const checked = qForm.querySelector(`input[name="quiz_${q.id}_q_${qIdx}"]:checked`);
                return checked ? Number(checked.value) : -1;
              });
              subBtn.disabled = true;
              try {
                const res = await api(`/student/quizzes/${q.id}/attempt`, { method: 'POST', body: { answers } });
                showMsg(qMsg, res.message, false);
                refreshStudentPack();
              } catch (err) {
                showMsg(qMsg, err.message, true);
                subBtn.disabled = false;
              }
            });
            qCard.appendChild(qForm);
            quizBox.appendChild(qCard);
          });
        }
        acadMount.appendChild(quizBox);
      }

      if (finMount) {
        clear(finMount);
        const w = data.wallet || {};
        const wrap = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
        wrap.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Prepaid Tuition Wallet, Weekly Freeze-on-Pause & Service Credits'));

        if (w.hold_status === 'RISK_HOLD') {
          wrap.appendChild(el('div', 'p-3 rounded bg-light-error-container text-light-on-error-container text-[13px] font-semibold', `Account Hold Notice: ${w.hold_reason || 'Under administrative review.'}`));
        }

        const kpi = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-3');
        const c1 = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        c1.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', 'Prepaid Tuition Wallet'));
        c1.appendChild(el('div', 'font-headline text-headline-md text-light-primary tabular-nums', `Rs. ${Number(w.prepaid_fee_pkr || 0).toLocaleString()}`));
        const c2 = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        c2.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', 'Withdrawable Referral Credits'));
        c2.appendChild(el('div', 'font-headline text-headline-md text-success tabular-nums', `${Number(w.withdrawable_credits || 0)} Cr`));
        const c3 = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        c3.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', 'Non-Cash Service Credits (SCr)'));
        c3.appendChild(el('div', 'font-headline text-headline-md text-light-secondary tabular-nums', `${Number(w.service_credits || 0)} SCr`));
        c3.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', 'Goodwill & lab charges only (non-withdrawable)'));
        kpi.append(c1, c2, c3);
        wrap.appendChild(kpi);

        // Weekly Tuition Schedules
        const schedWrap = el('div', 'flex flex-col gap-2');
        schedWrap.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Weekly Tuition Schedules (Freeze-on-Pause Active)'));
        const wMsg = el('div', 'hidden');
        schedWrap.appendChild(wMsg);
        (w.weekly_schedules || []).forEach((s) => {
          const row = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-wrap items-center justify-between gap-2');
          const info = el('div', 'flex flex-col gap-0.5');
          info.appendChild(el('div', 'font-title text-[14px] font-semibold', s.course_title));
          info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant tabular-nums', `Paid: Rs. ${Number(s.paid_pkr || 0).toLocaleString()} / Rs. ${Number(s.total_fee_pkr || 0).toLocaleString()} • Weekly: Rs. ${Number(s.weekly_installment_pkr || 0).toLocaleString()} • Weeks: ${s.weeks_paid}/${s.weeks_total}`));
          row.appendChild(info);

          const actions = el('div', 'flex flex-wrap items-center gap-2');
          if (s.frozen_on_pause) {
            actions.appendChild(statusBadge('FROZEN ON PAUSE (No Billing)', 'neutral'));
          } else {
            if (s.low_balance_alert) actions.appendChild(statusBadge('LOW PREPAID BALANCE', 'warn'));
            const payBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white font-label text-[12px]', 'Pay Next Week');
            payBtn.type = 'button';
            payBtn.addEventListener('click', async () => {
              payBtn.disabled = true;
              try {
                const res = await api('/student/wallet/pay-week', { method: 'POST', body: { schedule_id: s.id } });
                showMsg(wMsg, res.message, false);
                refreshStudentPack();
              } catch (err) {
                showMsg(wMsg, err.message, true);
              } finally {
                payBtn.disabled = false;
              }
            });
            actions.appendChild(payBtn);
          }
          row.appendChild(actions);
          schedWrap.appendChild(row);
        });
        wrap.appendChild(schedWrap);

        // Two-column Forms: Prepay Tuition Deposit + Redeem Service Credits
        const formsGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-4');
        const prepayForm = el('form', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        prepayForm.appendChild(el('div', 'font-title text-[14px] font-semibold', 'Deposit to Prepaid Tuition Wallet'));
        const pAmt = labeledInput('Deposit Amount (PKR)', 'number', 'e.g., 3000', '3000');
        const pRef = labeledInput('Payment TID / Slip Reference', 'text', 'e.g., JC-88912');
        const pBtn = el('button', 'px-3 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Submit Prepaid Deposit');
        pBtn.type = 'submit';
        const pMsg = el('div', 'hidden');
        prepayForm.append(pAmt.wrap, pRef.wrap, pBtn, pMsg);
        prepayForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/student/wallet/prepay', { method: 'POST', body: { amount_pkr: Number(pAmt.input.value), tx_reference: pRef.input.value.trim() } });
            showMsg(pMsg, res.message, false);
            pRef.input.value = '';
          } catch (err) {
            showMsg(pMsg, err.message, true);
          }
        });

        const srvForm = el('form', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        srvForm.appendChild(el('div', 'font-title text-[14px] font-semibold', 'Redeem Non-Cash Service Credits (SCr)'));
        const sCr = labeledInput('Service Credits to Apply', 'number', 'e.g., 20', '20');
        const sPur = labeledInput('Purpose', 'text', 'Campus Lab / Extra Study Session', 'Campus Lab Practice');
        const sBtn = el('button', 'px-3 py-2 rounded bg-light-secondary text-white font-label text-label-sm', 'Redeem Service Credits');
        sBtn.type = 'submit';
        const sMsg = el('div', 'hidden');
        srvForm.append(sCr.wrap, sPur.wrap, sBtn, sMsg);
        srvForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/student/service-credits/use', { method: 'POST', body: { credits: Number(sCr.input.value), purpose: sPur.input.value.trim() } });
            showMsg(sMsg, res.message, false);
            refreshStudentPack();
          } catch (err) {
            showMsg(sMsg, err.message, true);
          }
        });

        formsGrid.append(prepayForm, srvForm);
        wrap.appendChild(formsGrid);
        finMount.appendChild(wrap);
      }

      if (guardMount) {
        clear(guardMount);
        // Guardian Safeguarding + Grievances
        const sec = el('div', 'grid grid-cols-1 lg:grid-cols-2 gap-4');

        const gForm = el('form', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-3');
        gForm.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Parent / Guardian Safeguarding Info'));
        const gName = labeledInput('Parent / Guardian Name', 'text', 'Full Name', data.guardian?.guardian_name || '');
        const gPhone = labeledInput('Guardian Contact Phone', 'tel', '03XX-XXXXXXX', data.guardian?.guardian_phone || '');
        const minorLbl = el('label', 'inline-flex items-center gap-2 text-[13px]');
        const minorChk = document.createElement('input');
        minorChk.type = 'checkbox';
        minorChk.checked = Boolean(data.guardian?.is_minor);
        minorLbl.append(minorChk, el('span', '', 'Student is under 18 (Safeguarding Alerts Enabled)'));
        const gBtn = el('button', 'self-start px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Save Guardian Info');
        gBtn.type = 'submit';
        const gMsg = el('div', 'hidden');
        gForm.append(gName.wrap, gPhone.wrap, minorLbl, gBtn, gMsg);
        gForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/student/guardian', {
              method: 'PATCH',
              body: { guardian_name: gName.input.value.trim(), guardian_phone: gPhone.input.value.trim(), is_minor: minorChk.checked }
            });
            showMsg(gMsg, res.message, false);
          } catch (err) {
            showMsg(gMsg, err.message, true);
          }
        });

        const grvCard = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-3');
        grvCard.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Confidential Grievances & Appeals'));
        const grvForm = el('form', 'flex flex-col gap-2');
        const grvCat = labeledSelect('Category', ['CONDUCT', 'FEE_DISPUTE', 'ATTENDANCE', 'COMMISSION', 'TECHNICAL', 'SAFEGUARDING'].map((x) => ({ value: x, label: x })));
        const grvSub = labeledInput('Subject', 'text', 'Summary of concern');
        const grvDesc = labeledInput('Description', 'textarea', 'Provide details for Principal review...');
        const anonLbl = el('label', 'inline-flex items-center gap-2 text-[12px]');
        const anonChk = document.createElement('input');
        anonChk.type = 'checkbox';
        anonLbl.append(anonChk, el('span', '', 'Submit confidentially (hide my name in reports)'));
        const grvBtn = el('button', 'self-start px-4 py-2 rounded bg-light-secondary text-white font-label text-label-sm', 'Submit Grievance / Appeal');
        grvBtn.type = 'submit';
        const grvMsg = el('div', 'hidden');
        grvForm.append(grvCat.wrap, grvSub.wrap, grvDesc.wrap, anonLbl, grvBtn, grvMsg);
        grvForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/student/grievances', {
              method: 'POST',
              body: { category: grvCat.sel.value, subject: grvSub.input.value.trim(), description: grvDesc.input.value.trim(), is_anonymous: anonChk.checked }
            });
            showMsg(grvMsg, res.message, false);
            refreshStudentPack();
          } catch (err) {
            showMsg(grvMsg, err.message, true);
          }
        });
        grvCard.appendChild(grvForm);
        (data.grievances || []).slice(0, 5).forEach((g) => {
          const item = el('div', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant text-[12px] flex items-center justify-between gap-2');
          item.appendChild(el('span', '', `#${g.id} ${g.subject} (${g.goodwill_service_credits ? `+${g.goodwill_service_credits} SCr` : g.status})`));
          item.appendChild(statusBadge(g.status, g.status === 'RESOLVED' ? 'ok' : g.status === 'REJECTED' ? 'err' : 'warn'));
          grvCard.appendChild(item);
        });

        sec.append(gForm, grvCard);
        guardMount.appendChild(sec);
      }
    }

    await refreshStudentPack();
  }

  // ── 4. AGENT FINANCE-PLUS (VESTING BREAKDOWN & GRIEVANCES) ───────────────
  async function initAgentPack() {
    const mount = document.getElementById('packAgentFinanceMount');
    if (!mount) return;

    async function load() {
      let d;
      try {
        const res = await api('/agent/finance-plus');
        d = res.data;
      } catch {
        return;
      }
      if (!d) return;
      clear(mount);

      const box = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex flex-col gap-4');
      box.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Commission Vesting Breakdown & Appeals'));
      if (d.hold_status === 'RISK_HOLD') {
        box.appendChild(el('div', 'p-3 rounded bg-light-error-container text-light-on-error-container text-[13px] font-semibold', `Risk Hold Active: ${d.hold_reason || 'Account under verification review.'}`));
      }

      const kpi = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-3');
      [
        ['Pending Unvested', `${d.pending_unvested_credits || 0} Cr`, 'text-warning'],
        ['Withdrawable', `${d.withdrawable_credits || 0} Cr`, 'text-success'],
        ['Paid Out', `${d.paid_credits || 0} Cr`, 'text-light-primary'],
        ['On Hold', `${d.on_hold_credits || 0} Cr`, 'text-light-error']
      ].forEach(([lbl, val, cls]) => {
        const c = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        c.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', lbl));
        c.appendChild(el('div', `font-headline text-title-lg tabular-nums ${cls}`, val));
        kpi.appendChild(c);
      });
      box.appendChild(kpi);

      const tblWrap = el('div', 'overflow-x-auto border border-light-outline-variant rounded');
      const tbl = el('table', 'w-full text-left border-collapse text-[12px]');
      const thead = el('thead', 'bg-light-surface-container-low border-b border-light-outline-variant');
      const hr = document.createElement('tr');
      ['Student', 'Credits / PKR', 'Vest Date', 'Status'].forEach((h) => hr.appendChild(el('th', 'px-3 py-2 font-label uppercase', h)));
      thead.appendChild(hr);
      tbl.appendChild(thead);
      const tbody = el('tbody', 'divide-y divide-light-outline-variant');
      if (!(d.entries || []).length) {
        const tr = document.createElement('tr');
        const td = el('td', 'px-3 py-2 text-light-on-surface-variant', 'No commission vesting entries yet.');
        td.colSpan = 4;
        tr.appendChild(td);
        tbody.appendChild(tr);
      } else {
        d.entries.forEach((e) => {
          const tr = document.createElement('tr');
          tr.appendChild(el('td', 'px-3 py-2', `${e.student_name} (${e.student_static_id})`));
          tr.appendChild(el('td', 'px-3 py-2 font-mono', `${e.amount_credits} Cr (Rs. ${Number(e.amount_pkr || 0).toLocaleString()})`));
          tr.appendChild(el('td', 'px-3 py-2 font-mono', (e.vest_date || '').slice(0, 10) || '—'));
          const tdS = el('td', 'px-3 py-2');
          tdS.appendChild(statusBadge(e.status, e.status === 'WITHDRAWABLE' || e.status === 'PAID' ? 'ok' : e.status === 'ON_HOLD' || e.status === 'REVERSED' ? 'err' : 'warn'));
          tr.appendChild(tdS);
          tbody.appendChild(tr);
        });
      }
      tbl.appendChild(tbody);
      tblWrap.appendChild(tbl);
      box.appendChild(tblWrap);

      const grvForm = el('form', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
      grvForm.appendChild(el('div', 'font-title text-[14px] font-semibold', 'Submit Commission Appeal or Grievance'));
      const gSub = labeledInput('Subject', 'text', 'Commission vesting or payout inquiry');
      const gDesc = labeledInput('Details', 'textarea', 'Provide admission ID or reference details...');
      const gBtn = el('button', 'self-start px-4 py-1.5 rounded bg-light-secondary text-white font-label text-label-sm', 'Submit Agent Appeal');
      gBtn.type = 'submit';
      const gMsg = el('div', 'hidden');
      grvForm.append(gSub.wrap, gDesc.wrap, gBtn, gMsg);
      grvForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api('/agent/grievances', { method: 'POST', body: { category: 'COMMISSION', subject: gSub.input.value.trim(), description: gDesc.input.value.trim() } });
          showMsg(gMsg, res.message, false);
          load();
        } catch (err) {
          showMsg(gMsg, err.message, true);
        }
      });
      box.appendChild(grvForm);
      mount.appendChild(box);
    }
    await load();
  }

  // ── 5. FACULTY ATTENDANCE, LEAVES & QUIZ BUILDER ─────────────────────────
  function initFacultyPack() {
    const mount = document.getElementById('packFacultyAcademicsMount');
    if (!mount) return;

    let loaded = false;
    async function load() {
      let d;
      try {
        const res = await api('/faculty/academics-plus');
        d = res.data;
        loaded = true;
      } catch {
        return;
      }
      if (!d) return;
      clear(mount);

      const wrap = el('div', 'flex flex-col gap-4 pt-4 border-t border-light-outline-variant');
      wrap.appendChild(el('h3', 'font-title text-title-lg text-light-on-surface', 'Class Attendance, Leave Approvals & Auto-Graded Quizzes'));

      // Attendance Marker
      const attCard = el('form', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
      attCard.appendChild(el('div', 'font-title text-title-md', 'Mark Student Attendance'));
      const row = el('div', 'grid grid-cols-1 sm:grid-cols-4 gap-2');
      const stuSel = labeledSelect('Student', (d.students || []).map((s) => ({ value: s.id, label: `${s.full_name} (${s.static_id})` })));
      const crsSel = labeledSelect('Course', (d.courses || []).map((c) => ({ value: c.id, label: c.title })));
      const dateIn = labeledInput('Session Date', 'date', '', new Date().toISOString().slice(0, 10));
      const statSel = labeledSelect('Status', ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED_LEAVE'].map((x) => ({ value: x, label: x })));
      row.append(stuSel.wrap, crsSel.wrap, dateIn.wrap, statSel.wrap);
      const aBtn = el('button', 'self-start px-4 py-1.5 rounded bg-light-primary text-white font-label text-label-sm', 'Save Attendance');
      aBtn.type = 'submit';
      aBtn.setAttribute('data-faculty-write-btn', '1');
      const aMsg = el('div', 'hidden');
      attCard.append(row, aBtn, aMsg);
      attCard.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api('/faculty/attendance', {
            method: 'POST',
            body: { student_id: Number(stuSel.sel.value), course_id: Number(crsSel.sel.value), session_date: dateIn.input.value, status: statSel.sel.value }
          });
          showMsg(aMsg, res.message, false);
          load();
        } catch (err) {
          showMsg(aMsg, err.message, true);
        }
      });
      wrap.appendChild(attCard);

      // Leave Requests Queue
      const lvCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
      lvCard.appendChild(el('div', 'font-title text-title-md', 'Student Leave Requests'));
      const lvMsg = el('div', 'hidden');
      lvCard.appendChild(lvMsg);
      if (!(d.leave_requests || []).length) {
        lvCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No student leave requests pending.'));
      } else {
        d.leave_requests.slice(0, 10).forEach((lr) => {
          const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          r.appendChild(el('span', '', `${lr.student_name} (${lr.course_title}) • ${lr.from_date}: ${lr.reason}`));
          const btns = el('div', 'flex items-center gap-1.5');
          btns.appendChild(statusBadge(lr.status, lr.status === 'APPROVED' ? 'ok' : lr.status === 'REJECTED' ? 'err' : 'warn'));
          if (lr.status === 'PENDING') {
            ['APPROVED', 'REJECTED'].forEach((act) => {
              const b = el('button', `px-2.5 py-1 rounded text-[11px] font-semibold ${act === 'APPROVED' ? 'bg-success text-white' : 'bg-light-error text-white'}`, act === 'APPROVED' ? 'Approve' : 'Reject');
              b.type = 'button';
              b.setAttribute('data-faculty-write-btn', '1');
              b.addEventListener('click', async () => {
                try {
                  const res = await api(`/faculty/leave-requests/${lr.id}`, { method: 'PATCH', body: { status: act } });
                  showMsg(lvMsg, res.message, false);
                  load();
                } catch (err) {
                  showMsg(lvMsg, err.message, true);
                }
              });
              btns.appendChild(b);
            });
          }
          r.appendChild(btns);
          lvCard.appendChild(r);
        });
      }
      wrap.appendChild(lvCard);

      // Quiz Builder
      const qCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
      qCard.appendChild(el('div', 'font-title text-title-md', 'Publish Auto-Graded MCQ Quiz'));
      const qForm = el('form', 'flex flex-col gap-2');
      const qTop = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2');
      const qCourse = labeledSelect('Course', (d.courses || []).map((c) => ({ value: c.id, label: c.title })));
      const qTitle = labeledInput('Quiz Title *', 'text', 'e.g., Week 2 Sourcing Assessment');
      const qPass = labeledInput('Pass %', 'number', '60', '60');
      qTop.append(qCourse.wrap, qTitle.wrap, qPass.wrap);

      const qPrompt = labeledInput('Question 1 *', 'text', 'Which metric indicates product demand?');
      const optRow = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2');
      const o1 = labeledInput('Option A *', 'text', 'BSR & Monthly Sales');
      const o2 = labeledInput('Option B *', 'text', 'Page Border Color');
      const o3 = labeledInput('Option C', 'text', 'Random Keyword');
      const corrSel = labeledSelect('Correct Option', [{ value: '0', label: 'Option A' }, { value: '1', label: 'Option B' }, { value: '2', label: 'Option C' }]);
      optRow.append(o1.wrap, o2.wrap, o3.wrap, corrSel.wrap);

      const qSubBtn = el('button', 'self-start px-4 py-1.5 rounded bg-light-secondary text-white font-label text-label-sm', 'Publish MCQ Quiz');
      qSubBtn.type = 'submit';
      qSubBtn.setAttribute('data-faculty-write-btn', '1');
      const qMsg = el('div', 'hidden');
      qForm.append(qTop, qPrompt.wrap, optRow, qSubBtn, qMsg);
      qForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const opts = [o1.input.value.trim(), o2.input.value.trim(), o3.input.value.trim()].filter(Boolean);
        try {
          const res = await api('/faculty/quizzes', {
            method: 'POST',
            body: {
              course_id: Number(qCourse.sel.value),
              title: qTitle.input.value.trim(),
              pass_pct: Number(qPass.input.value || 60),
              questions: [{ q: qPrompt.input.value.trim(), options: opts, correct_idx: Number(corrSel.sel.value || 0) }]
            }
          });
          showMsg(qMsg, res.message, false);
          load();
        } catch (err) {
          showMsg(qMsg, err.message, true);
        }
      });
      qCard.appendChild(qForm);

      (d.quizzes || []).forEach((q) => {
        const row = el('div', 'p-2 rounded bg-white border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
        row.appendChild(el('span', '', `${q.title} (${q.course_title}) • ${q.questions?.length || 0} Qs • ${q.attempts_count || 0} attempts`));
        const del = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container font-semibold', 'Delete');
        del.type = 'button';
        del.setAttribute('data-faculty-write-btn', '1');
        del.addEventListener('click', async () => {
          try {
            await api(`/faculty/quizzes/${q.id}`, { method: 'DELETE' });
            load();
          } catch (err) {
            showMsg(qMsg, err.message, true);
          }
        });
        row.appendChild(del);
        qCard.appendChild(row);
      });
      wrap.appendChild(qCard);
      mount.appendChild(wrap);
      window.dispatchEvent(new CustomEvent('tgi:faculty-pack-rendered'));
    }

    const ws = document.getElementById('facultyWorkspace');
    if (ws) {
      const obs = new MutationObserver(() => {
        if (!ws.classList.contains('hidden') && !loaded) load();
      });
      obs.observe(ws, { attributes: true, attributeFilter: ['class'] });
      if (!ws.classList.contains('hidden')) load();
    }
  }

  // ── 6. ADMIN PACK OPERATIONS & COMPLIANCE PANEL ──────────────────────────
  async function initAdminPack() {
    const mount = document.getElementById('packAdminControlsMount');
    if (!mount) return;

    let activeSub = 'finance';

    async function load() {
      let d;
      try {
        const res = await api('/admin/pack-overview');
        d = res.data;
      } catch {
        return;
      }
      if (!d) return;
      clear(mount);

      const tabsBar = el('div', 'flex flex-wrap gap-2 border-b border-light-outline-variant pb-3');
      [
        ['finance', 'Prepaid Wallet & Vesting'],
        ['events', 'Seminars & Scholarships'],
        ['crm', 'Leads & Gov Partners'],
        ['governance', 'Grievances & Policies']
      ].forEach(([key, label]) => {
        const b = el('button', `px-3 py-1.5 rounded font-label text-[12px] font-semibold ${activeSub === key ? 'bg-light-primary text-white' : 'bg-light-surface-container-low text-light-on-surface border border-light-outline-variant'}`, label);
        b.type = 'button';
        b.addEventListener('click', () => {
          activeSub = key;
          load();
        });
        tabsBar.appendChild(b);
      });
      mount.appendChild(tabsBar);

      const toast = el('div', 'hidden');
      mount.appendChild(toast);

      if (activeSub === 'finance') {
        // Pending Prepaid Deposits
        const pCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        pCard.appendChild(el('h3', 'font-title text-title-md', 'Pending Prepaid Tuition Deposits'));
        if (!(d.pending_prepay_tx || []).length) {
          pCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No pending prepaid tuition deposits.'));
        } else {
          d.pending_prepay_tx.forEach((tx) => {
            const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
            r.appendChild(el('span', '', `${tx.tx_code} • ${tx.user_name} (${tx.static_id}) • Rs. ${Number(tx.amount_pkr).toLocaleString()} • Ref: ${tx.tx_reference}`));
            const btns = el('div', 'flex gap-1.5');
            [['APPROVE', 'Approve', 'bg-success text-white'], ['REJECT', 'Reject', 'bg-light-error text-white']].forEach(([act, lbl, cls]) => {
              const b = el('button', `px-2.5 py-1 rounded font-semibold ${cls}`, lbl);
              b.type = 'button';
              b.addEventListener('click', async () => {
                try {
                  const res = await api(`/admin/wallet/verify-prepay/${tx.id}`, { method: 'POST', body: { action: act } });
                  showMsg(toast, res.message, false);
                  load();
                } catch (err) {
                  showMsg(toast, err.message, true);
                }
              });
              btns.appendChild(b);
            });
            r.appendChild(btns);
            pCard.appendChild(r);
          });
        }
        mount.appendChild(pCard);

        // Agent Commission Vesting Queue
        const vCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        vCard.appendChild(el('h3', 'font-title text-title-md', 'Agent Commission Vesting Queue'));
        if (!(d.vesting_entries || []).length) {
          vCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No commission vesting entries logged yet.'));
        } else {
          d.vesting_entries.slice(0, 20).forEach((e) => {
            const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
            r.appendChild(el('span', '', `Agent: ${e.agent_name} | Student: ${e.student_name} | ${e.amount_credits} Cr (Rs. ${Number(e.amount_pkr || 0).toLocaleString()}) | Status: ${e.status}`));
            const btns = el('div', 'flex flex-wrap gap-1');
            ['RELEASE', 'HOLD', 'MARK_PAID', 'REVERSE'].forEach((act) => {
              const b = el('button', 'px-2 py-1 rounded border border-light-outline-variant bg-light-surface-container-low text-[11px] font-semibold', act);
              b.type = 'button';
              b.addEventListener('click', async () => {
                try {
                  const res = await api(`/admin/commissions/${e.id}/action`, { method: 'POST', body: { action: act } });
                  showMsg(toast, res.message, false);
                  load();
                } catch (err) {
                  showMsg(toast, err.message, true);
                }
              });
              btns.appendChild(b);
            });
            r.appendChild(btns);
            vCard.appendChild(r);
          });
        }
        mount.appendChild(vCard);

        // Risk Flags
        const rCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        rCard.appendChild(el('h3', 'font-title text-title-md', 'Fraud & Anomaly Risk Flags'));
        if (!(d.risk_flags || []).length) {
          rCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'Zero risk alerts flagged.'));
        } else {
          d.risk_flags.slice(0, 15).forEach((rf) => {
            const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
            r.appendChild(el('span', '', `${rf.user_name}: ${rf.flag_type} — ${rf.detail} (${rf.status})`));
            const b = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[11px] font-semibold', rf.hold_status === 'RISK_HOLD' ? 'Clear Risk Hold' : 'Place Risk Hold');
            b.type = 'button';
            b.addEventListener('click', async () => {
              try {
                const res = await api(`/admin/users/${rf.user_id}/hold`, {
                  method: 'PATCH',
                  body: { hold_status: rf.hold_status === 'RISK_HOLD' ? 'NONE' : 'RISK_HOLD', hold_reason: rf.detail }
                });
                showMsg(toast, res.message, false);
                load();
              } catch (err) {
                showMsg(toast, err.message, true);
              }
            });
            r.appendChild(b);
            rCard.appendChild(r);
          });
        }
        mount.appendChild(rCard);
      } else if (activeSub === 'events') {
        // Seminars + Check-in + Scholarships
        const chkForm = el('form', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-wrap items-end gap-2');
        const passIn = labeledInput('Seminar Pass-Code Check-In', 'text', 'e.g., SEM-1002');
        const chkBtn = el('button', 'px-4 py-2 rounded bg-success text-white font-label text-label-sm', 'Check In Attendee');
        chkBtn.type = 'submit';
        chkForm.append(passIn.wrap, chkBtn);
        chkForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/admin/seminars/checkin', { method: 'POST', body: { pass_code: passIn.input.value.trim() } });
            showMsg(toast, res.message, false);
            passIn.input.value = '';
          } catch (err) {
            showMsg(toast, err.message, true);
          }
        });
        mount.appendChild(chkForm);

        const semForm = el('form', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant grid grid-cols-1 md:grid-cols-4 gap-2 items-end');
        const sT = labeledInput('Seminar Title *', 'text', 'AI & E-Commerce Summit');
        const sDT = labeledInput('Date & Time *', 'text', 'Saturday 11:00 AM');
        const sVen = labeledInput('Venue *', 'text', 'Mian Channu Hall & Zoom');
        const sBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', '+ Create Seminar');
        sBtn.type = 'submit';
        semForm.append(sT.wrap, sDT.wrap, sVen.wrap, sBtn);
        semForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/admin/seminars', { method: 'POST', body: { title: sT.input.value.trim(), date_time: sDT.input.value.trim(), venue: sVen.input.value.trim() } });
            showMsg(toast, res.message, false);
            load();
          } catch (err) {
            showMsg(toast, err.message, true);
          }
        });
        mount.appendChild(semForm);

        const schCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        schCard.appendChild(el('h3', 'font-title text-title-md', 'Scholarship Applications'));
        if (!(d.scholarships || []).length) {
          schCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No scholarship applications submitted yet.'));
        } else {
          d.scholarships.forEach((sa) => {
            const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
            r.appendChild(el('span', '', `${sa.applicant_name} (${sa.course_title}) • Requested ${sa.discount_requested_pct}% — "${sa.household_reason}" [${sa.status}]`));
            const btns = el('div', 'flex gap-1.5');
            if (sa.status === 'PENDING') {
              [['APPROVED', 'Approve', 'bg-success text-white'], ['REJECTED', 'Reject', 'bg-light-error text-white']].forEach(([st, lb, cls]) => {
                const b = el('button', `px-2.5 py-1 rounded font-semibold ${cls}`, lb);
                b.type = 'button';
                b.addEventListener('click', async () => {
                  try {
                    const res = await api(`/admin/scholarships/${sa.id}`, { method: 'PATCH', body: { status: st, approved_pct: sa.discount_requested_pct } });
                    showMsg(toast, res.message, false);
                    load();
                  } catch (err) {
                    showMsg(toast, err.message, true);
                  }
                });
                btns.appendChild(b);
              });
            }
            r.appendChild(btns);
            schCard.appendChild(r);
          });
        }
        mount.appendChild(schCard);
      } else if (activeSub === 'crm') {
        // Partners w/ Gov-Teacher 0% Awareness Gate + Marketing Leads CRM
        const ptForm = el('form', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
        ptForm.appendChild(el('h3', 'font-title text-title-md', 'Add Institutional Partner (Gov-Teacher 0% Legal Gate)'));
        const row1 = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2');
        const pName = labeledInput('School / Academy / Partner Name *', 'text', 'e.g., Govt High School Wing');
        const pContact = labeledInput('Contact Person *', 'text', 'Principal / Coordinator');
        const pPhone = labeledInput('Phone *', 'tel', '03XX-XXXXXXX');
        row1.append(pName.wrap, pContact.wrap, pPhone.wrap);

        const row2 = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2');
        const pCode = labeledInput('Promo Code *', 'text', 'e.g., MC-SCHOOL-10');
        const pDisc = labeledInput('Student Discount %', 'number', '10', '10');
        const pComm = labeledInput('Partner Commission %', 'number', '5', '5');
        row2.append(pCode.wrap, pDisc.wrap, pComm.wrap);

        const govRow = el('div', 'flex flex-wrap items-center gap-4 text-[12px]');
        const govChk = document.createElement('input');
        govChk.type = 'checkbox';
        const govPermChk = document.createElement('input');
        govPermChk.type = 'checkbox';
        govRow.append(
          (() => { const l = el('label', 'inline-flex items-center gap-1.5'); l.append(govChk, el('span', 'font-semibold', 'Government School / Teacher (Legal Gate: 0% unless Dept NOC confirmed)')); return l; })(),
          (() => { const l = el('label', 'inline-flex items-center gap-1.5'); l.append(govPermChk, el('span', '', 'Written Dept Permission / NOC Confirmed')); return l; })()
        );
        const ptBtn = el('button', 'self-start px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', '+ Add Institutional Partner');
        ptBtn.type = 'submit';
        ptForm.append(row1, row2, govRow, ptBtn);
        ptForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api('/admin/partners', {
              method: 'POST',
              body: {
                name: pName.input.value.trim(),
                contact_name: pContact.input.value.trim(),
                phone: pPhone.input.value.trim(),
                promo_code: pCode.input.value.trim(),
                discount_pct: Number(pDisc.input.value || 10),
                commission_pct: Number(pComm.input.value || 0),
                is_gov_teacher: govChk.checked,
                gov_permission_confirmed: govPermChk.checked
              }
            });
            showMsg(toast, res.message, false);
            load();
          } catch (err) {
            showMsg(toast, err.message, true);
          }
        });
        mount.appendChild(ptForm);

        const ptList = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        ptList.appendChild(el('h3', 'font-title text-title-md', 'Registered Institutional Partners'));
        (d.institutional_partners || []).forEach((pt) => {
          const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          r.appendChild(el('span', '', `${pt.name} (${pt.promo_code}) • Disc: ${pt.discount_pct}% • Comm: ${pt.commission_pct}% ${pt.awareness_only_mode ? '• Unpaid Awareness Mode (0% Gov Gate)' : ''}`));
          r.appendChild(statusBadge(pt.status, pt.status === 'ACTIVE' ? 'ok' : 'warn'));
          ptList.appendChild(r);
        });
        mount.appendChild(ptList);

        const leadList = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        leadList.appendChild(el('h3', 'font-title text-title-md', 'Marketing Leads & UTM Pipeline'));
        if (!(d.marketing_leads || []).length) {
          leadList.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No leads captured yet.'));
        } else {
          d.marketing_leads.slice(0, 20).forEach((ld) => {
            const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
            r.appendChild(el('span', '', `${ld.full_name} (${ld.phone}) • ${ld.interested_course} • UTM: ${ld.utm_source}/${ld.utm_campaign}`));
            const sel = document.createElement('select');
            sel.className = 'px-2 py-1 rounded border border-light-outline-variant text-[12px]';
            ['NEW', 'CONTACTED', 'COUNSELLED', 'ENROLLED', 'LOST'].forEach((st) => {
              const o = document.createElement('option');
              o.value = st;
              o.textContent = st;
              if (ld.stage === st) o.selected = true;
              sel.appendChild(o);
            });
            sel.addEventListener('change', async () => {
              try {
                const res = await api(`/admin/leads/${ld.id}`, { method: 'PATCH', body: { stage: sel.value } });
                showMsg(toast, res.message, false);
              } catch (err) {
                showMsg(toast, err.message, true);
              }
            });
            r.appendChild(sel);
            leadList.appendChild(r);
          });
        }
        mount.appendChild(leadList);
      } else {
        // Grievances + Goodwill Service Credits & Policies Registry
        const grvCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        grvCard.appendChild(el('h3', 'font-title text-title-md', 'Grievances & Goodwill Non-Cash Service Credits'));
        if (!(d.grievances || []).length) {
          grvCard.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No grievances logged.'));
        } else {
          d.grievances.forEach((g) => {
            const r = el('div', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2 text-[12px]');
            r.appendChild(el('div', 'font-semibold', `#${g.id} [${g.category}] ${g.subject} — by ${g.user_name} (${g.status})`));
            r.appendChild(el('p', 'text-light-on-surface-variant', g.description));
            const row = el('div', 'flex flex-wrap items-center gap-2');
            const crIn = el('input', 'w-28 px-2 py-1 rounded border border-light-outline-variant');
            crIn.type = 'number';
            crIn.min = '0';
            crIn.placeholder = 'Goodwill SCr';
            crIn.value = String(g.goodwill_service_credits || 0);
            const noteIn = el('input', 'flex-1 min-w-[160px] px-2 py-1 rounded border border-light-outline-variant');
            noteIn.placeholder = 'Resolution note';
            noteIn.value = g.admin_resolution || '';
            const resBtn = el('button', 'px-3 py-1 rounded bg-success text-white font-semibold', 'Resolve & Grant SCr');
            resBtn.type = 'button';
            resBtn.addEventListener('click', async () => {
              try {
                const res = await api(`/admin/grievances/${g.id}`, {
                  method: 'PATCH',
                  body: { status: 'RESOLVED', goodwill_service_credits: Number(crIn.value || 0), admin_resolution: noteIn.value.trim() }
                });
                showMsg(toast, res.message, false);
                load();
              } catch (err) {
                showMsg(toast, err.message, true);
              }
            });
            row.append(crIn, noteIn, resBtn);
            r.appendChild(row);
            grvCard.appendChild(r);
          });
        }
        mount.appendChild(grvCard);

        const polCard = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        polCard.appendChild(el('h3', 'font-title text-title-md', 'Policy Registry Quick Editor (POL-01 to POL-10)'));
        (d.policies || []).forEach((p) => {
          const r = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          r.appendChild(el('span', 'font-semibold', `${p.code} (v${p.version}) — ${p.title}`));
          const verIn = el('input', 'w-20 px-2 py-1 rounded border border-light-outline-variant font-mono');
          verIn.value = p.version || '1.0';
          const pubBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white font-semibold', 'Update Version');
          pubBtn.type = 'button';
          pubBtn.addEventListener('click', async () => {
            try {
              const res = await api(`/admin/policies/${encodeURIComponent(p.code)}`, { method: 'PATCH', body: { version: verIn.value.trim() } });
              showMsg(toast, res.message, false);
              load();
            } catch (err) {
              showMsg(toast, err.message, true);
            }
          });
          const right = el('div', 'flex items-center gap-1.5');
          right.append(verIn, pubBtn);
          r.appendChild(right);
          polCard.appendChild(r);
        });
        mount.appendChild(polCard);
      }
    }

    document.querySelectorAll('[data-admin-tab="packcontrols"]').forEach((btn) => {
      btn.addEventListener('click', () => load());
    });
    await load();
  }

  window.addEventListener('DOMContentLoaded', () => {
    initPoliciesCentre();
    initPublicShowcase();
    initStudentPack();
    initAgentPack();
    initFacultyPack();
    initAdminPack();
  });
})();
