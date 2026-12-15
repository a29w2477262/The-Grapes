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

  function statusTone(st) {
    const u = String(st || '').toUpperCase();
    if (['ACTIVE', 'REINSTATED', 'APPROVED_FULL', 'VERIFIED', 'RESOLVED', 'COMPLETED', 'EXCELLENT', 'GOOD'].includes(u)) return 'ok';
    if (['WARNING', 'AT_RISK', 'UNDER_REVIEW', 'APPEAL_PENDING', 'INFO_REQUESTED', 'SUBMITTED', 'APPROVED_CONDITIONAL', 'APPROVED_MONITORED', 'FLAGGED', 'DISPUTED', 'AVERAGE', 'NEEDS IMPROVEMENT'].includes(u)) return 'warn';
    if (['SUSPENDED', 'REJECTED', 'DISMISSED_MANIPULATED', 'CRITICAL'].includes(u)) return 'err';
    return 'neutral';
  }

  function badge(text, forcedTone) {
    const tone = forcedTone || statusTone(text);
    const map = {
      ok: 'bg-success-container text-on-success-container',
      warn: 'bg-warning-container text-on-warning-container',
      err: 'bg-light-error-container text-light-on-error-container',
      neutral: 'bg-light-surface-container-high text-light-on-surface'
    };
    return el('span', `inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-label font-semibold ${map[tone] || map.neutral}`, text);
  }

  function progressBar(score) {
    const wrap = el('div', 'w-full bg-light-surface-container-low rounded-full h-3 overflow-hidden border border-light-outline-variant');
    const bar = document.createElement('div');
    if (score === null || score === undefined) {
      bar.className = 'h-3 rounded-full bg-light-outline/40';
      bar.style.width = '100%';
    } else {
      const n = Math.max(0, Math.min(100, Number(score)));
      const color = n >= 80 ? 'bg-success' : n >= 60 ? 'bg-warning' : 'bg-light-error';
      bar.className = `h-3 rounded-full transition-all ${color}`;
      bar.style.width = `${n}%`;
    }
    wrap.appendChild(bar);
    return wrap;
  }

  function labeledInput(labelText, type, placeholder, value) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', labelText));
    const input = document.createElement(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type || 'text';
    else input.rows = 3;
    input.className = 'px-3 py-2 rounded bg-white border border-light-outline-variant text-[13px]';
    if (placeholder) input.placeholder = placeholder;
    if (value !== undefined && value !== null) input.value = String(value);
    wrap.appendChild(input);
    return { wrap, input };
  }

  function labeledSelect(labelText, options, selectedVal) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', labelText));
    const sel = document.createElement('select');
    sel.className = 'px-3 py-2 rounded bg-white border border-light-outline-variant text-[13px]';
    for (const opt of options || []) {
      const o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = String(opt.label);
      if (selectedVal !== undefined && String(selectedVal) === String(opt.value)) o.selected = true;
      sel.appendChild(o);
    }
    wrap.appendChild(sel);
    return { wrap, sel };
  }

  // ── 1. STUDENT VERIFIED LECTURE & TEACHER FEEDBACK WIDGET ────────────────
  async function initStudentTeacherFeedback() {
    const mount = document.getElementById('teacherFeedbackStudentMount');
    if (!mount) return;
    let teachers = [];
    let enrolled = [];
    try {
      const [tRes, aRes] = await Promise.all([api('/student/teachers'), api('/student/academics-plus')]);
      teachers = tRes.data?.teachers || [];
      enrolled = aRes.data?.enrolled_courses || [];
    } catch {
      return;
    }

    clear(mount);
    const card = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-3');
    card.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Rate Instructor & Lecture Teaching Quality'));
    card.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Verified enrolled student feedback updates faculty account health metrics transparently.'));

    if (!teachers.length) {
      card.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', 'No active instructors assigned yet.'));
      mount.appendChild(card);
      return;
    }

    const form = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 items-end');
    const tSel = labeledSelect('Instructor *', teachers.map((t) => ({ value: t.id, label: `${t.full_name} (${t.static_id})` })));
    const cOpts = enrolled.length
      ? enrolled.map((c) => ({ value: c.course_id, label: c.course_title }))
      : [{ value: '', label: 'General Mentoring' }];
    const cSel = labeledSelect('Enrolled Course', cOpts);
    const oSel = labeledSelect('Overall Instructor Rating *', [5, 4, 3, 2, 1].map((n) => ({ value: n, label: `${n} / 5 Stars` })), '5');
    const lSel = labeledSelect('Lecture Quality Rating *', [5, 4, 3, 2, 1].map((n) => ({ value: n, label: `${n} / 5 Stars` })), '5');
    const tpSel = labeledSelect('Teaching Clarity *', [5, 4, 3, 2, 1].map((n) => ({ value: n, label: `${n} / 5 Stars` })), '5');
    const cmt = labeledInput('Feedback Comment', 'text', 'Share constructive feedback on lectures or pace...');

    const btn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Submit Verified Instructor Rating');
    btn.type = 'submit';
    const msg = el('div', 'hidden md:col-span-3');
    form.append(tSel.wrap, cSel.wrap, oSel.wrap, lSel.wrap, tpSel.wrap, cmt.wrap, btn, msg);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const res = await api('/student/teacher-feedback', {
          method: 'POST',
          body: {
            teacher_id: Number(tSel.sel.value),
            course_id: cSel.sel.value ? Number(cSel.sel.value) : null,
            overall_rating: Number(oSel.sel.value),
            lecture_rating: Number(lSel.sel.value),
            teaching_score: Number(tpSel.sel.value),
            comment: cmt.input.value.trim()
          }
        });
        showMsg(msg, res.message, false);
        cmt.input.value = '';
      } catch (err) {
        showMsg(msg, err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
    card.appendChild(form);
    mount.appendChild(card);
  }

  // ── 2. FACULTY DASHBOARD ACCOUNT HEALTH, IMPROVEMENT PLAN & APPEALS ──────
  function initFacultyHealthAndAppeals() {
    const mount = document.getElementById('teacherHealthFacultyMount');
    if (!mount) return;

    let loaded = false;
    let uploadedAttachments = [];

    function enforceFacultySuspensionLock(isSuspended) {
      const formBtn = document.querySelector('#facultyModuleForm button[type="submit"]');
      if (formBtn) {
        formBtn.disabled = isSuspended;
        formBtn.classList.toggle('opacity-50', isSuspended);
        formBtn.classList.toggle('cursor-not-allowed', isSuspended);
      }
      document.querySelectorAll('[data-faculty-write-btn="1"]').forEach((b) => {
        b.disabled = isSuspended;
        b.classList.toggle('opacity-50', isSuspended);
        b.classList.toggle('cursor-not-allowed', isSuspended);
      });
    }

    async function load() {
      let profile;
      try {
        const res = await api('/teacher/health');
        profile = res.data;
        loaded = true;
      } catch {
        return;
      }
      if (!profile || !profile.health) return;
      clear(mount);

      const h = profile.health;
      const isSuspended = h.account_status === 'SUSPENDED';
      const isAppealPending = h.account_status === 'APPEAL_PENDING';

      const wrap = el('div', 'flex flex-col gap-4 pb-4 border-b border-light-outline-variant');

      // Suspension / Appeal Banner
      if (isSuspended || isAppealPending) {
        const susp = profile.active_suspension;
        const ban = el('div', `p-4 rounded-md border flex flex-col gap-2 ${isSuspended ? 'bg-light-error-container border-light-error text-light-on-error-container' : 'bg-warning-container border-warning text-on-warning-container'}`);
        ban.appendChild(el('div', 'font-title text-title-md font-bold', isSuspended
          ? 'Teacher Account Suspended — Restricted Academic Write Access'
          : 'Reinstatement Appeal Pending Administrative Review'));
        ban.appendChild(el('p', 'text-[13px]', susp
          ? `Reason: ${susp.reason} | Duration ends: ${(susp.ends_at || '').slice(0, 10)}`
          : 'Your account health restrictions are currently under administrative review.'));
        ban.appendChild(el('p', 'text-[12px] font-medium', 'Your existing courses, published lectures, student records, and accrued earnings remain preserved. You can track warnings, complete improvement steps, and submit or respond to appeals below.'));
        wrap.appendChild(ban);
      }

      // Account Health Overview Card
      const hCard = el('div', 'bg-light-surface-container-low border border-light-outline-variant rounded-md p-4 flex flex-col gap-3');
      const hTop = el('div', 'flex flex-wrap items-center justify-between gap-2');
      const hLeft = el('div', 'flex flex-col');
      hLeft.appendChild(el('span', 'font-label text-[11px] uppercase tracking-wider text-light-secondary font-semibold', 'Teacher Account Health Monitor'));
      const scoreText = h.health_score !== null ? `${h.health_score} / 100 (${h.health_band})` : 'Insufficient Data (No Verified Penalty Applied)';
      hLeft.appendChild(el('h3', 'font-headline text-title-lg text-light-on-surface', scoreText));
      hTop.appendChild(hLeft);

      const hBadges = el('div', 'flex flex-wrap items-center gap-1.5');
      hBadges.appendChild(badge(`Status: ${h.account_status}`));
      hBadges.appendChild(badge(`Trend: ${h.performance_trend}`, h.performance_trend === 'IMPROVING' ? 'ok' : h.performance_trend === 'DECLINING' ? 'err' : 'neutral'));
      hTop.appendChild(hBadges);
      hCard.appendChild(hTop);
      hCard.appendChild(progressBar(h.health_score));

      // Metrics Strip
      const metrics = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2');
      [
        ['Teacher Rating', h.average_rating !== null ? `${h.average_rating} / 5 ★` : 'Insufficient Data'],
        ['Verified Reviews', String(h.feedback_count || 0)],
        ['Lecture Rating', h.average_lecture_rating !== null ? `${h.average_lecture_rating} / 5` : 'Insufficient Data'],
        ['Lecture Completion', h.lecture_completion_pct !== null ? `${h.lecture_completion_pct}%` : 'Insufficient Data'],
        ['Teaching Score', h.teaching_performance_pct !== null ? `${h.teaching_performance_pct}%` : 'Insufficient Data'],
        ['Active Warnings', String(h.active_warning_count || 0)]
      ].forEach(([lbl, val]) => {
        const box = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant');
        box.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', lbl));
        box.appendChild(el('div', 'font-title text-[13px] font-semibold text-light-on-surface mt-0.5 tabular-nums', val));
        metrics.appendChild(box);
      });
      hCard.appendChild(metrics);

      // Weighted Factors Transparency
      const facWrap = el('div', 'flex flex-col gap-1.5 pt-1');
      facWrap.appendChild(el('div', 'font-label text-[12px] font-semibold text-light-on-surface', 'Health Calculation Factors (Weighted Only on Verified Data)'));
      (h.factors || []).forEach((f) => {
        const row = el('div', 'px-3 py-1.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
        row.appendChild(el('span', '', `${f.label} (${f.weight}% weight)`));
        const right = el('div', 'flex items-center gap-2');
        right.appendChild(el('span', 'font-mono font-semibold', f.display_value));
        right.appendChild(badge(f.status === 'VERIFIED' ? 'Verified' : 'Insufficient Data', f.status === 'VERIFIED' ? 'ok' : 'neutral'));
        row.appendChild(right);
        facWrap.appendChild(row);
      });
      hCard.appendChild(facWrap);
      wrap.appendChild(hCard);

      // Warnings & Improvement Plan
      if ((profile.warnings || []).length || (profile.improvement_plans || []).length) {
        const wiGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3');

        const wBox = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        wBox.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', 'Warnings History'));
        if (!(profile.warnings || []).length) {
          wBox.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', 'No performance warnings issued.'));
        } else {
          profile.warnings.forEach((w) => {
            const wc = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-col gap-1 text-[12px]');
            const wt = el('div', 'flex items-center justify-between gap-2');
            wt.appendChild(el('span', 'font-semibold', w.title));
            wt.appendChild(badge(w.status));
            wc.appendChild(wt);
            wc.appendChild(el('div', 'text-light-on-surface-variant', `Issued: ${(w.created_at || '').slice(0, 10)} • Score: ${w.health_score_at_issue ?? 'N/A'}/100 • Deadline: ${w.improvement_deadline}`));
            (w.reasons || []).forEach((rs) => wc.appendChild(el('div', 'text-light-error', `• ${rs}`)));
            wBox.appendChild(wc);
          });
        }

        const pBox = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        pBox.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', 'Performance Improvement Plan'));
        const pMsg = el('div', 'hidden');
        pBox.appendChild(pMsg);
        if (!(profile.improvement_plans || []).length) {
          pBox.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', 'No active corrective plan required.'));
        } else {
          profile.improvement_plans.forEach((pl) => {
            const pc = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-col gap-1.5 text-[12px]');
            pc.appendChild(el('div', 'font-semibold flex items-center justify-between', `Target Score: ${pl.target_health_score}/100 • Rating: ${pl.target_rating}/5 • Due: ${pl.deadline_date}`));
            (pl.action_items || []).forEach((step) => {
              const lbl = el('label', 'flex items-center gap-2 cursor-pointer');
              const chk = document.createElement('input');
              chk.type = 'checkbox';
              chk.checked = Boolean(step.completed);
              chk.addEventListener('change', async () => {
                try {
                  const res = await api(`/teacher/improvement-plans/${pl.id}/toggle-step`, {
                    method: 'POST',
                    body: { step: step.step, completed: chk.checked }
                  });
                  showMsg(pMsg, res.message, false);
                } catch (err) {
                  showMsg(pMsg, err.message, true);
                }
              });
              lbl.append(chk, el('span', step.completed ? 'line-through text-light-on-surface-variant' : '', step.action));
              pc.appendChild(lbl);
            });
            pBox.appendChild(pc);
          });
        }
        wiGrid.append(wBox, pBox);
        wrap.appendChild(wiGrid);
      }

      // Recent Verified Student Feedback + Dispute Action
      if ((profile.feedback || []).length) {
        const fbBox = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        fbBox.appendChild(el('h4', 'font-title text-title-md', 'Recent Student Feedback (With Dispute Option)'));
        const fbMsg = el('div', 'hidden');
        fbBox.appendChild(fbMsg);
        profile.feedback.slice(0, 8).forEach((fb) => {
          const row = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          row.appendChild(el('span', '', `${fb.course_title}: ★${fb.overall_rating}/5 (Lecture: ${fb.lecture_rating ?? '—'}) — "${fb.comment || 'No comment'}" [${fb.dispute_status}]`));
          if (fb.dispute_status === 'VERIFIED' && fb.overall_rating <= 3) {
            const dispIn = el('input', 'px-2 py-1 rounded border border-light-outline-variant text-[11px]');
            dispIn.placeholder = 'Reason to dispute...';
            const dispBtn = el('button', 'px-2.5 py-1 rounded bg-warning text-white text-[11px] font-semibold', 'Dispute');
            dispBtn.type = 'button';
            dispBtn.addEventListener('click', async () => {
              if (!dispIn.value.trim()) return showMsg(fbMsg, 'Enter a reason before disputing feedback.', true);
              try {
                const res = await api(`/teacher/feedback/${fb.id}/dispute`, { method: 'POST', body: { reason: dispIn.value.trim() } });
                showMsg(fbMsg, res.message, false);
                load();
              } catch (err) {
                showMsg(fbMsg, err.message, true);
              }
            });
            const right = el('div', 'flex items-center gap-1.5');
            right.append(dispIn, dispBtn);
            row.appendChild(right);
          }
          fbBox.appendChild(row);
        });
        wrap.appendChild(fbBox);
      }

      // Suspension Appeals Section (Submit New Appeal if Suspended + View/Respond to Existing)
      const appBox = el('div', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
      appBox.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', 'Suspension Appeals & Reinstatement Tracking'));
      const appMsg = el('div', 'hidden');
      appBox.appendChild(appMsg);

      const hasOpenAppeal = (profile.appeals || []).some((a) => ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED'].includes(a.status));
      if (isSuspended && !hasOpenAppeal) {
        const appForm = el('form', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-3');
        appForm.appendChild(el('div', 'font-title text-[14px] font-semibold text-light-primary', 'Submit Formal Account Reinstatement Appeal'));
        const catSel = labeledSelect('Reason Category *', [
          { value: 'IMPROVEMENT_COMPLETED', label: 'Corrective Improvements Completed' },
          { value: 'FEEDBACK_DISPUTE', label: 'Disputed / Manipulated Student Feedback' },
          { value: 'TECHNICAL_ISSUE', label: 'Technical / LMS Outage Issue' },
          { value: 'EXTENUATING_CIRCUMSTANCES', label: 'Extenuating Personal / Health Circumstances' },
          { value: 'OTHER', label: 'Other Valid Grounds' }
        ]);
        const expIn = labeledInput('Detailed Explanation (min 20 chars) *', 'textarea', 'Explain the root cause and context clearly...');
        const corIn = labeledInput('Corrective Actions Taken (min 15 chars) *', 'textarea', 'Detail concrete actions completed to restore teaching quality...');

        // Multi-file Evidence Upload (PDF / JPG / PNG)
        const upWrap = el('div', 'flex flex-col gap-1.5');
        upWrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', 'Supporting Evidence (PDF, JPG, PNG — uploaded securely)'));
        const upRow = el('div', 'flex flex-wrap items-center gap-2');
        const fileIn = document.createElement('input');
        fileIn.type = 'file';
        fileIn.accept = '.pdf,.jpg,.jpeg,.png';
        fileIn.className = 'text-[12px]';
        const upBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white text-[12px] font-semibold', 'Upload Evidence File');
        upBtn.type = 'button';
        const chipList = el('div', 'flex flex-wrap gap-1.5');

        const renderChips = () => {
          clear(chipList);
          uploadedAttachments.forEach((att, idx) => {
            const chip = el('span', 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-light-surface-container-low border border-light-outline-variant text-[11px]');
            chip.appendChild(el('span', '', att.file_name));
            const rm = el('button', 'text-light-error font-bold', '×');
            rm.type = 'button';
            rm.addEventListener('click', () => {
              uploadedAttachments.splice(idx, 1);
              renderChips();
            });
            chip.appendChild(rm);
            chipList.appendChild(chip);
          });
        };

        upBtn.addEventListener('click', () => {
          const file = fileIn.files && fileIn.files[0];
          if (!file) return showMsg(appMsg, 'Choose a PDF, JPG, or PNG file first.', true);
          const reader = new FileReader();
          reader.onload = async () => {
            upBtn.disabled = true;
            try {
              const res = await api('/teacher/appeals/upload', {
                method: 'POST',
                body: { file_name: file.name, content_base64: String(reader.result || '') }
              });
              uploadedAttachments.push(res.data);
              renderChips();
              fileIn.value = '';
              showMsg(appMsg, res.message, false);
            } catch (err) {
              showMsg(appMsg, err.message, true);
            } finally {
              upBtn.disabled = false;
            }
          };
          reader.readAsDataURL(file);
        });
        upRow.append(fileIn, upBtn);
        upWrap.append(upRow, chipList);

        const ackLbl = el('label', 'inline-flex items-center gap-2 text-[12px] cursor-pointer');
        const ackChk = document.createElement('input');
        ackChk.type = 'checkbox';
        ackChk.required = true;
        ackLbl.append(ackChk, el('span', '', 'I confirm all statements and evidence are truthful and comply with Institute Policy POL-10.'));

        const subBtn = el('button', 'self-start px-5 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Submit Reinstatement Appeal');
        subBtn.type = 'submit';
        appForm.append(catSel.wrap, expIn.wrap, corIn.wrap, upWrap, ackLbl, subBtn);
        appForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          subBtn.disabled = true;
          try {
            const res = await api('/teacher/appeals', {
              method: 'POST',
              body: {
                reason_category: catSel.sel.value,
                explanation: expIn.input.value.trim(),
                corrective_actions: corIn.input.value.trim(),
                acknowledgment_confirmed: ackChk.checked,
                attachments: uploadedAttachments
              }
            });
            uploadedAttachments = [];
            showMsg(appMsg, res.message, false);
            load();
          } catch (err) {
            showMsg(appMsg, err.message, true);
            subBtn.disabled = false;
          }
        });
        appBox.appendChild(appForm);
      }

      // Existing Appeals List & Response
      if (!(profile.appeals || []).length) {
        appBox.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', 'No suspension appeals filed.'));
      } else {
        profile.appeals.forEach((ap) => {
          const ac = el('div', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2 text-[12px]');
          const at = el('div', 'flex flex-wrap items-center justify-between gap-2');
          at.appendChild(el('span', 'font-mono font-semibold text-light-primary', `${ap.appeal_code} • ${ap.reason_category}`));
          at.appendChild(badge(ap.status));
          ac.appendChild(at);
          ac.appendChild(el('p', 'text-light-on-surface', `Explanation: ${ap.explanation}`));
          ac.appendChild(el('p', 'text-light-on-surface-variant', `Corrective Actions: ${ap.corrective_actions}`));

          if ((ap.attachments || []).length) {
            const attRow = el('div', 'flex flex-wrap gap-2');
            ap.attachments.forEach((att) => {
              const link = el('a', 'px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant text-light-primary underline', att.file_name);
              link.href = att.file_url;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              attRow.appendChild(link);
            });
            ac.appendChild(attRow);
          }

          (ap.reviews || []).forEach((rv) => {
            ac.appendChild(el('div', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant', `Decision (${rv.decision}): ${rv.decision_reason}${rv.conditions_note ? ` | Conditions: ${rv.conditions_note}` : ''}`));
          });

          (ap.comments || []).forEach((cm) => {
            ac.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `[${cm.author_name}]: ${cm.body}`));
          });

          if (['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED'].includes(ap.status)) {
            const respForm = el('form', 'flex flex-wrap gap-2 pt-1');
            const respIn = el('input', 'flex-1 min-w-[180px] px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
            respIn.placeholder = ap.status === 'INFO_REQUESTED' ? 'Provide requested clarification / evidence note...' : 'Add follow-up note...';
            respIn.required = true;
            const respBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white font-semibold', 'Send Response');
            respBtn.type = 'submit';
            respForm.append(respIn, respBtn);
            respForm.addEventListener('submit', async (e) => {
              e.preventDefault();
              try {
                const res = await api(`/teacher/appeals/${ap.id}/respond`, { method: 'POST', body: { message: respIn.value.trim() } });
                showMsg(appMsg, res.message, false);
                load();
              } catch (err) {
                showMsg(appMsg, err.message, true);
              }
            });
            ac.appendChild(respForm);
          }
          appBox.appendChild(ac);
        });
      }
      wrap.appendChild(appBox);

      mount.appendChild(wrap);
      enforceFacultySuspensionLock(isSuspended);
    }

    const ws = document.getElementById('facultyWorkspace');
    if (ws) {
      const obs = new MutationObserver(() => {
        if (!ws.classList.contains('hidden') && !loaded) load();
      });
      obs.observe(ws, { attributes: true, attributeFilter: ['class'] });
      if (!ws.classList.contains('hidden')) load();
    }
    window.addEventListener('tgi:faculty-pack-rendered', () => {
      if (loaded) {
        api('/teacher/health').then((r) => {
          enforceFacultySuspensionLock(r.data?.health?.account_status === 'SUSPENDED');
        }).catch(() => {});
      }
    });
    window.addEventListener('tgi:realtime', (ev) => {
      if (ev.detail?.event === 'teacher:health') {
        load();
      }
    });
  }

  // ── 3. ADMIN TEACHER PERFORMANCE & HEALTH MANAGER ────────────────────────
  async function initAdminTeacherHealth() {
    const mount = document.getElementById('adminTeacherHealthMount');
    if (!mount) return;

    let search = '';
    let statusFilter = 'ALL';
    let sortBy = 'health_asc';
    let page = 1;
    let selectedTeacherId = null;

    async function load() {
      let data;
      try {
        const qs = new URLSearchParams({ search, status: statusFilter, sort: sortBy, page: String(page), limit: '15' });
        const res = await api(`/admin/teachers/performance?${qs.toString()}`);
        data = res.data;
      } catch {
        return;
      }
      if (!data) return;
      clear(mount);

      const toast = el('div', 'hidden');
      mount.appendChild(toast);

      // Summary KPI Row
      const s = data.summary || {};
      const appealsBadge = document.getElementById('wpAppealsBadge');
      if (appealsBadge) appealsBadge.textContent = String(s.pending_appeals_count || 0);

      const kpi = el('div', 'grid grid-cols-2 md:grid-cols-6 gap-2');
      [
        ['Total Teachers', s.total_teachers || 0, 'text-light-primary'],
        ['Active / Reinstated', s.active_count || 0, 'text-success'],
        ['Warning / At Risk', s.warning_or_risk_count || 0, 'text-warning'],
        ['Suspended / Appeal', s.suspended_count || 0, 'text-light-error'],
        ['Pending Appeals', s.pending_appeals_count || 0, 'text-light-secondary'],
        ['Flagged Reviews', s.flagged_feedback_count || 0, 'text-warning']
      ].forEach(([lbl, val, cls]) => {
        const c = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
        c.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', lbl));
        c.appendChild(el('div', `font-headline text-title-lg tabular-nums ${cls}`, String(val)));
        kpi.appendChild(c);
      });
      mount.appendChild(kpi);

      // Filters & Search Bar
      const filterBar = el('div', 'flex flex-wrap items-end gap-2 p-3 rounded bg-light-surface-container-low border border-light-outline-variant');
      const sIn = labeledInput('Search Teacher / ID / Course', 'text', 'Name or TGI-FAC-...', search);
      const stSel = labeledSelect('Status', ['ALL', 'ACTIVE', 'WARNING', 'AT_RISK', 'UNDER_REVIEW', 'SUSPENDED', 'APPEAL_PENDING', 'REINSTATED'].map((x) => ({ value: x, label: x })), statusFilter);
      const srtSel = labeledSelect('Sort By', [
        { value: 'health_asc', label: 'Lowest Health First' },
        { value: 'health_desc', label: 'Highest Health First' },
        { value: 'rating_desc', label: 'Highest Rating' },
        { value: 'warnings_desc', label: 'Most Warnings' },
        { value: 'name_asc', label: 'Name (A-Z)' }
      ], sortBy);
      const applyBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Filter');
      applyBtn.type = 'button';
      applyBtn.addEventListener('click', () => {
        search = sIn.input.value.trim();
        statusFilter = stSel.sel.value;
        sortBy = srtSel.sel.value;
        page = 1;
        load();
      });
      filterBar.append(sIn.wrap, stSel.wrap, srtSel.wrap, applyBtn);
      mount.appendChild(filterBar);

      // Teachers Directory Table
      const tblWrap = el('div', 'overflow-x-auto border border-light-outline-variant rounded-md');
      const tbl = el('table', 'w-full text-left border-collapse text-[12px]');
      const thead = el('thead', 'bg-light-surface-container-low border-b border-light-outline-variant');
      const hr = document.createElement('tr');
      ['Teacher & Courses', 'Health Score', 'Rating / Feedback', 'Trend & Warnings', 'Status', 'Action'].forEach((h) => hr.appendChild(el('th', 'px-3 py-2.5 font-label uppercase text-light-on-surface-variant', h)));
      thead.appendChild(hr);
      tbl.appendChild(thead);

      const tbody = el('tbody', 'divide-y divide-light-outline-variant bg-white');
      if (!(data.teachers || []).length) {
        const tr = document.createElement('tr');
        const td = el('td', 'px-3 py-3 text-light-on-surface-variant', 'No faculty instructors match this filter.');
        td.colSpan = 6;
        tr.appendChild(td);
        tbody.appendChild(tr);
      } else {
        data.teachers.forEach((t) => {
          const tr = document.createElement('tr');
          const c1 = el('td', 'px-3 py-2.5');
          c1.appendChild(el('div', 'font-semibold text-light-on-surface', `${t.teacher_name} (${t.static_id})`));
          c1.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', (t.assigned_courses || []).join(', ') || 'No courses assigned'));

          const c2 = el('td', 'px-3 py-2.5 min-w-[140px]');
          c2.appendChild(el('div', 'font-mono font-semibold mb-1', t.health_score !== null ? `${t.health_score}/100 (${t.health_band})` : 'Insufficient Data'));
          c2.appendChild(progressBar(t.health_score));

          const c3 = el('td', 'px-3 py-2.5');
          c3.appendChild(el('div', 'font-semibold', t.average_rating !== null ? `★ ${t.average_rating}/5` : 'Insufficient Data'));
          c3.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${t.feedback_count} verified (${t.flagged_feedback_count} flagged)`));

          const c4 = el('td', 'px-3 py-2.5');
          c4.appendChild(el('div', '', t.performance_trend));
          c4.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `Warnings: ${t.active_warning_count} active`));

          const c5 = el('td', 'px-3 py-2.5');
          c5.appendChild(badge(t.account_status));

          const c6 = el('td', 'px-3 py-2.5');
          const inspBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white font-semibold', 'Inspect & Manage');
          inspBtn.type = 'button';
          inspBtn.addEventListener('click', () => {
            selectedTeacherId = t.teacher_id;
            load();
          });
          c6.appendChild(inspBtn);

          tr.append(c1, c2, c3, c4, c5, c6);
          tbody.appendChild(tr);
        });
      }
      tbl.appendChild(tbody);
      tblWrap.appendChild(tbl);
      mount.appendChild(tblWrap);

      // Selected Teacher Detailed Profile & Controls
      if (selectedTeacherId) {
        try {
          const detRes = await api(`/admin/teachers/${selectedTeacherId}/performance`);
          const prof = detRes.data;
          const th = prof.health;
          const detBox = el('div', 'p-4 rounded-md bg-light-surface-container-low border-2 border-light-primary/40 flex flex-col gap-4');
          const detHead = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
          detHead.appendChild(el('h3', 'font-title text-title-lg text-light-primary', `Instructor Profile: ${th.teacher_name} (${th.static_id}) — ${th.account_status}`));
          const closeDet = el('button', 'px-3 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-semibold', 'Close Inspector');
          closeDet.type = 'button';
          closeDet.addEventListener('click', () => {
            selectedTeacherId = null;
            load();
          });
          detHead.appendChild(closeDet);
          detBox.appendChild(detHead);

          // Assigned Courses + Per-Teacher Overrides
          const ovForm = el('form', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2');
          ovForm.appendChild(el('div', 'font-title text-[13px] font-semibold', 'Assigned Courses & Per-Teacher Threshold Overrides'));
          const crsGrid = el('div', 'flex flex-wrap gap-3 text-[12px]');
          const crsChecks = [];
          (data.courses || []).forEach((c) => {
            const lbl = el('label', 'inline-flex items-center gap-1.5');
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.value = String(c.id);
            chk.checked = (th.assigned_course_ids || []).includes(c.id);
            crsChecks.push(chk);
            lbl.append(chk, el('span', '', c.title));
            crsGrid.appendChild(lbl);
          });
          const ovRow = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2 items-end');
          const ovMinRat = labeledInput('Override Min Rating (optional)', 'number', 'e.g., 3.5', prof.settings?.min_teacher_rating);
          ovMinRat.input.step = '0.1';
          const ovMinHlth = labeledInput('Override Min Health (optional)', 'number', 'e.g., 70', prof.settings?.min_health_score);
          const ovBtn = el('button', 'px-3 py-2 rounded bg-light-primary text-white font-semibold text-[12px]', 'Save Courses & Overrides');
          ovBtn.type = 'submit';
          ovRow.append(ovMinRat.wrap, ovMinHlth.wrap, ovBtn);
          ovForm.append(crsGrid, ovRow);
          ovForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const res = await api(`/admin/teachers/${th.teacher_id}/override`, {
                method: 'PATCH',
                body: {
                  assigned_course_ids: crsChecks.filter((c) => c.checked).map((c) => Number(c.value)),
                  min_teacher_rating: ovMinRat.input.value,
                  min_health_score: ovMinHlth.input.value
                }
              });
              showMsg(toast, res.message, false);
              load();
            } catch (err) {
              showMsg(toast, err.message, true);
            }
          });
          detBox.appendChild(ovForm);

          // Manual Disciplinary Actions: Warn / Suspend / Reinstate
          const actGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
          const warnCard = el('form', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2');
          warnCard.appendChild(el('div', 'font-semibold text-[13px] text-warning', 'Issue Manual Warning'));
          const wR = labeledInput('Warning Reason *', 'text', 'Written warning justification');
          const wBtn = el('button', 'px-3 py-1.5 rounded bg-warning text-white font-semibold text-[12px]', 'Issue Warning');
          wBtn.type = 'submit';
          warnCard.append(wR.wrap, wBtn);
          warnCard.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const res = await api(`/admin/teachers/${th.teacher_id}/warn`, { method: 'POST', body: { reason: wR.input.value.trim() } });
              showMsg(toast, res.message, false);
              load();
            } catch (err) {
              showMsg(toast, err.message, true);
            }
          });

          const suspCard = el('form', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2');
          suspCard.appendChild(el('div', 'font-semibold text-[13px] text-light-error', 'Suspend Account'));
          const sR = labeledInput('Suspension Reason *', 'text', 'Mandatory written reason');
          const sD = labeledInput('Duration (Days)', 'number', '14', '14');
          const sBtn = el('button', 'px-3 py-1.5 rounded bg-light-error text-white font-semibold text-[12px]', 'Suspend Teacher');
          sBtn.type = 'submit';
          suspCard.append(sR.wrap, sD.wrap, sBtn);
          suspCard.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const res = await api(`/admin/teachers/${th.teacher_id}/suspend`, { method: 'POST', body: { reason: sR.input.value.trim(), duration_days: Number(sD.input.value || 14) } });
              showMsg(toast, res.message, false);
              load();
            } catch (err) {
              showMsg(toast, err.message, true);
            }
          });

          const reinCard = el('form', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2');
          reinCard.appendChild(el('div', 'font-semibold text-[13px] text-success', 'Reinstate / Update Status'));
          const rR = labeledInput('Reinstatement Reason *', 'text', 'Audit verified');
          const rBtn = el('button', 'px-3 py-1.5 rounded bg-success text-white font-semibold text-[12px]', 'Reinstate Teacher');
          rBtn.type = 'submit';
          reinCard.append(rR.wrap, rBtn);
          reinCard.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const res = await api(`/admin/teachers/${th.teacher_id}/reinstate`, { method: 'POST', body: { reason: rR.input.value.trim(), next_status: 'REINSTATED', clear_warnings: true } });
              showMsg(toast, res.message, false);
              load();
            } catch (err) {
              showMsg(toast, err.message, true);
            }
          });
          actGrid.append(warnCard, suspCard, reinCard);
          detBox.appendChild(actGrid);

          // Feedback Dispute & Manipulation Review
          const fbMod = el('div', 'p-3 rounded bg-white border border-light-outline-variant flex flex-col gap-2');
          fbMod.appendChild(el('div', 'font-semibold text-[13px]', `Verified & Flagged Student Feedback (${(prof.feedback || []).length})`));
          if (!(prof.feedback || []).length) {
            fbMod.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', 'No student feedback submitted for this instructor yet.'));
          } else {
            prof.feedback.slice(0, 12).forEach((fb) => {
              const row = el('div', 'p-2 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
              row.appendChild(el('span', '', `${fb.student_name} (${fb.course_title}) • ★${fb.overall_rating}/5 • "${fb.comment || ''}" ${fb.suspicious_reason ? `[Flag: ${fb.suspicious_reason}]` : ''}`));
              const btns = el('div', 'flex items-center gap-1.5');
              btns.appendChild(badge(fb.dispute_status));
              ['VERIFIED', 'DISMISSED_MANIPULATED'].forEach((st) => {
                const b = el('button', 'px-2 py-0.5 rounded border border-light-outline-variant bg-white text-[11px] font-semibold', st === 'VERIFIED' ? 'Verify' : 'Dismiss Manipulated');
                b.type = 'button';
                b.addEventListener('click', async () => {
                  try {
                    const res = await api(`/admin/teacher-feedback/${fb.id}/review`, { method: 'PATCH', body: { dispute_status: st } });
                    showMsg(toast, res.message, false);
                    load();
                  } catch (err) {
                    showMsg(toast, err.message, true);
                  }
                });
                btns.appendChild(b);
              });
              row.appendChild(btns);
              fbMod.appendChild(row);
            });
          }
          detBox.appendChild(fbMod);
          mount.appendChild(detBox);
        } catch {
          // ignore
        }
      }

      // Configurable Performance Settings Form
      const cfg = data.settings || {};
      const cfgForm = el('form', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
      cfgForm.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Admin-Controlled Performance Thresholds & Weighting'));
      const cfgGrid = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2');
      const fMinRat = labeledInput('Min Teacher Rating (1-5)', 'number', '3.5', cfg.min_teacher_rating ?? 3.5); fMinRat.input.step = '0.1';
      const fMinHlth = labeledInput('Min Health Score', 'number', '70', cfg.min_health_score ?? 70);
      const fMinLec = labeledInput('Min Lecture Rating (1-5)', 'number', '3.5', cfg.min_lecture_feedback_score ?? 3.5); fMinLec.input.step = '0.1';
      const fMaxNeg = labeledInput('Max Negative Feedback %', 'number', '30', cfg.max_negative_feedback_pct ?? 30);
      const fMinComp = labeledInput('Min Lecture Completion %', 'number', '60', cfg.min_lecture_completion_pct ?? 60);
      const fWarnTh = labeledInput('Warning Threshold Score', 'number', '70', cfg.warning_threshold ?? 70);
      const fWarnMax = labeledInput('Warnings Before Suspend', 'number', '3', cfg.warnings_before_suspension ?? 3);
      const fWarnExp = labeledInput('Warning Expiry (Days)', 'number', '90', cfg.warning_expiry_days ?? 90);
      const fSuspDur = labeledInput('Suspension Duration (Days)', 'number', '14', cfg.suspension_duration_days ?? 14);
      const fRevDays = labeledInput('Review Period (Days)', 'number', '30', cfg.review_period_days ?? 30);
      const fMinFb = labeledInput('Min Verified Feedback to Penalize', 'number', '3', cfg.min_feedback_for_penalty ?? 3);
      const fInsuf = labeledSelect('Insufficient Data Policy', [
        { value: 'NEUTRAL_EXCLUDE', label: 'Exclude Neutral (Never 0)' },
        { value: 'BASELINE_75', label: 'Baseline 75% Neutral' }
      ], cfg.insufficient_data_policy || 'NEUTRAL_EXCLUDE');
      cfgGrid.append(fMinRat.wrap, fMinHlth.wrap, fMinLec.wrap, fMaxNeg.wrap, fMinComp.wrap, fWarnTh.wrap, fWarnMax.wrap, fWarnExp.wrap, fSuspDur.wrap, fRevDays.wrap, fMinFb.wrap, fInsuf.wrap);
      cfgForm.appendChild(cfgGrid);

      const wGrid = el('div', 'grid grid-cols-2 sm:grid-cols-5 gap-2');
      const wSat = labeledInput('Wt: Lecture Satisfaction %', 'number', '35', cfg.weight_lecture_satisfaction ?? 35);
      const wRat = labeledInput('Wt: Teacher Rating %', 'number', '25', cfg.weight_teacher_rating ?? 25);
      const wTch = labeledInput('Wt: Teaching Perf %', 'number', '20', cfg.weight_teaching_performance ?? 20);
      const wCmp = labeledInput('Wt: Lecture Completion %', 'number', '10', cfg.weight_lecture_completion ?? 10);
      const wAdm = labeledInput('Wt: Admin Compliance %', 'number', '10', cfg.weight_admin_compliance ?? 10);
      wGrid.append(wSat.wrap, wRat.wrap, wTch.wrap, wCmp.wrap, wAdm.wrap);
      cfgForm.appendChild(wGrid);

      const cfgBtn = el('button', 'self-start px-5 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Save Performance Rules & Recalculate All Scores');
      cfgBtn.type = 'submit';
      cfgForm.appendChild(cfgBtn);
      cfgForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api('/admin/teachers/settings', {
            method: 'PATCH',
            body: {
              min_teacher_rating: Number(fMinRat.input.value),
              min_health_score: Number(fMinHlth.input.value),
              min_lecture_feedback_score: Number(fMinLec.input.value),
              max_negative_feedback_pct: Number(fMaxNeg.input.value),
              min_lecture_completion_pct: Number(fMinComp.input.value),
              warning_threshold: Number(fWarnTh.input.value),
              warnings_before_suspension: Number(fWarnMax.input.value),
              warning_expiry_days: Number(fWarnExp.input.value),
              suspension_duration_days: Number(fSuspDur.input.value),
              review_period_days: Number(fRevDays.input.value),
              min_feedback_for_penalty: Number(fMinFb.input.value),
              insufficient_data_policy: fInsuf.sel.value,
              weight_lecture_satisfaction: Number(wSat.input.value),
              weight_teacher_rating: Number(wRat.input.value),
              weight_teaching_performance: Number(wTch.input.value),
              weight_lecture_completion: Number(wCmp.input.value),
              weight_admin_compliance: Number(wAdm.input.value)
            }
          });
          showMsg(toast, res.message, false);
          load();
        } catch (err) {
          showMsg(toast, err.message, true);
        }
      });
      mount.appendChild(cfgForm);
    }

    document.querySelectorAll('[data-admin-tab="teacher_health"]').forEach((b) => b.addEventListener('click', load));
    window.addEventListener('tgi:realtime', (ev) => {
      if (ev.detail?.event === 'teacher:health') load();
    });
    await load();
  }

  // ── 4. ADMIN APPEALS & REINSTATEMENT REVIEWS ─────────────────────────────
  async function initAdminAppeals() {
    const mount = document.getElementById('adminTeacherAppealsMount');
    if (!mount) return;

    let filterStatus = 'ALL';
    let selectedAppealId = null;

    async function load() {
      let list = [];
      try {
        const res = await api(`/admin/appeals?status=${encodeURIComponent(filterStatus)}`);
        list = res.data?.appeals || [];
      } catch {
        return;
      }
      clear(mount);

      const toast = el('div', 'hidden');
      mount.appendChild(toast);

      const bar = el('div', 'flex flex-wrap items-center justify-between gap-2');
      const fSel = labeledSelect('Filter Appeals', ['ALL', 'SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED_FULL', 'APPROVED_CONDITIONAL', 'APPROVED_MONITORED', 'REJECTED'].map((x) => ({ value: x, label: x })), filterStatus);
      fSel.sel.addEventListener('change', () => {
        filterStatus = fSel.sel.value;
        load();
      });
      bar.appendChild(fSel.wrap);
      mount.appendChild(bar);

      const listBox = el('div', 'flex flex-col gap-2');
      if (!list.length) {
        listBox.appendChild(el('p', 'p-4 rounded bg-light-surface-container-low border border-light-outline-variant text-[13px] text-light-on-surface-variant', 'No teacher suspension appeals match the selected filter.'));
      } else {
        list.forEach((ap) => {
          const card = el('div', 'p-3.5 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          const left = el('div', 'flex flex-col gap-0.5');
          left.appendChild(el('div', 'font-semibold text-light-on-surface', `${ap.appeal_code} — ${ap.teacher_name} (${ap.teacher_static_id}) • ${ap.reason_category}`));
          left.appendChild(el('div', 'text-light-on-surface-variant', `Submitted: ${(ap.submitted_at || '').slice(0, 10)} • Attachments: ${(ap.attachments || []).length}`));
          const right = el('div', 'flex items-center gap-2');
          right.appendChild(badge(ap.status));
          const revBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white font-semibold', 'Review Case');
          revBtn.type = 'button';
          revBtn.addEventListener('click', () => {
            selectedAppealId = ap.id;
            load();
          });
          right.appendChild(revBtn);
          card.append(left, right);
          listBox.appendChild(card);
        });
      }
      mount.appendChild(listBox);

      if (selectedAppealId) {
        try {
          const detRes = await api(`/admin/appeals/${selectedAppealId}`);
          const ap = detRes.data?.appeal;
          const tp = detRes.data?.teacher_profile;
          if (ap) {
            const box = el('div', 'p-4 rounded-md bg-white border-2 border-light-secondary flex flex-col gap-3');
            const head = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
            head.appendChild(el('h3', 'font-title text-title-lg text-light-secondary', `Appeal Review: ${ap.appeal_code} — ${ap.teacher_name} (Health: ${tp?.health?.health_score ?? 'Insufficient Data'})`));
            const cBtn = el('button', 'px-3 py-1 rounded border border-light-outline-variant text-[12px] font-semibold', 'Close Case');
            cBtn.type = 'button';
            cBtn.addEventListener('click', () => {
              selectedAppealId = null;
              load();
            });
            head.appendChild(cBtn);
            box.appendChild(head);

            if (ap.suspension) {
              box.appendChild(el('div', 'p-2.5 rounded bg-light-error-container text-light-on-error-container text-[12px]', `Suspension Reason: ${ap.suspension.reason}`));
            }
            box.appendChild(el('p', 'text-[13px]', `Teacher Explanation: ${ap.explanation}`));
            box.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', `Corrective Actions Claimed: ${ap.corrective_actions}`));

            if ((ap.attachments || []).length) {
              const attWrap = el('div', 'flex flex-wrap gap-2');
              ap.attachments.forEach((att) => {
                const a = el('a', 'px-2.5 py-1 rounded bg-light-surface-container-low border border-light-outline-variant text-light-primary underline text-[12px]', `Evidence: ${att.file_name}`);
                a.href = att.file_url;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                attWrap.appendChild(a);
              });
              box.appendChild(attWrap);
            }

            const decForm = el('form', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
            decForm.appendChild(el('div', 'font-title text-[14px] font-semibold', 'Administrative Decision & Audit Trail'));
            const decSel = labeledSelect('Decision Action *', [
              { value: 'MARK_UNDER_REVIEW', label: 'Mark Under Review' },
              { value: 'REQUEST_INFO', label: 'Request Additional Information / Evidence' },
              { value: 'APPROVE_FULL', label: 'Approve & Fully Reinstate (Clear Active Warnings)' },
              { value: 'APPROVE_CONDITIONAL', label: 'Approve Conditional Reinstatement (Probation)' },
              { value: 'APPROVE_MONITORED', label: 'Reinstate Under Monitored Review' },
              { value: 'EXTEND_SUSPENSION', label: 'Extend Suspension Duration' },
              { value: 'REJECT', label: 'Reject Appeal (Remain Suspended)' }
            ]);
            const extraRow = el('div', 'grid grid-cols-1 sm:grid-cols-3 gap-2');
            const pDays = labeledInput('Probation Days (Conditional)', 'number', '30', '30');
            const tHealth = labeledInput('Target Health Score', 'number', '75', '75');
            const extDays = labeledInput('Extend Days (if extending)', 'number', '14', '14');
            extraRow.append(pDays.wrap, tHealth.wrap, extDays.wrap);
            const condIn = labeledInput('Conditions Note (optional)', 'text', 'Complete weekly audit for 30 days');
            const decReason = labeledInput('Mandatory Written Decision Reason *', 'textarea', 'Provide transparent administrative reasoning...');
            decReason.input.required = true;
            const subDec = el('button', 'self-start px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Record Appeal Decision');
            subDec.type = 'submit';
            decForm.append(decSel.wrap, extraRow, condIn.wrap, decReason.wrap, subDec);
            decForm.addEventListener('submit', async (e) => {
              e.preventDefault();
              try {
                const res = await api(`/admin/appeals/${ap.id}/decision`, {
                  method: 'POST',
                  body: {
                    decision: decSel.sel.value,
                    decision_reason: decReason.input.value.trim(),
                    probation_days: Number(pDays.input.value || 30),
                    target_health_score: Number(tHealth.input.value || 75),
                    extend_days: Number(extDays.input.value || 14),
                    conditions_note: condIn.input.value.trim()
                  }
                });
                showMsg(toast, res.message, false);
                load();
              } catch (err) {
                showMsg(toast, err.message, true);
              }
            });
            box.appendChild(decForm);
            mount.appendChild(box);
          }
        } catch {
          // ignore
        }
      }
    }

    document.querySelectorAll('[data-admin-tab="teacher_appeals"]').forEach((b) => b.addEventListener('click', load));
    window.addEventListener('tgi:realtime', (ev) => {
      if (ev.detail?.event === 'teacher:health') load();
    });
    await load();
  }

  window.addEventListener('DOMContentLoaded', () => {
    initStudentTeacherFeedback();
    initFacultyHealthAndAppeals();
    initAdminTeacherHealth();
    initAdminAppeals();
  });
})();
