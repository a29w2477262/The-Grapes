(function () {
  if (window.__TGI_RHM_INIT) return;
  window.__TGI_RHM_INIT = true;

  const pathLower = window.location.pathname.toLowerCase();
  const isHomePage = pathLower.includes('/home') || pathLower.endsWith('/');
  const isStudentPage = pathLower.includes('/student-dashboard');
  const isAgentPage = pathLower.includes('/agent-dashboard');
  const isAdminPage = pathLower.includes('/admin-dashboard');
  const isMobilePage = pathLower.includes('-mobile');

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeUrl(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    if (/^(https?:\/\/|\/|\.\.\/|#)/i.test(val)) return val;
    return '';
  }

  function inp(cls, opts = {}) {
    const node = document.createElement(opts.tag || 'input');
    if (node.tagName === 'INPUT') node.type = opts.type || 'text';
    if (opts.placeholder) node.placeholder = opts.placeholder;
    if (opts.value !== undefined) node.value = String(opts.value);
    if (opts.dir) node.dir = opts.dir;
    if (opts.rows) node.rows = opts.rows;
    if (opts.min !== undefined) node.min = String(opts.min);
    if (opts.max !== undefined) node.max = String(opts.max);
    if (opts.step !== undefined) node.step = String(opts.step);
    node.className = cls || 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    return node;
  }

  function labeled(labelText, control) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[12px] text-light-on-surface-variant', labelText));
    wrap.appendChild(control);
    return wrap;
  }

  function makeSelect(options, currentVal) {
    const s = document.createElement('select');
    s.className = 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]';
    for (const [val, txt] of options) {
      const o = document.createElement('option');
      o.value = String(val);
      o.textContent = String(txt);
      if (String(val) === String(currentVal)) o.selected = true;
      s.appendChild(o);
    }
    return s;
  }

  function makeChk(text, checked = false) {
    const lbl = el('label', 'inline-flex items-center gap-2 text-[12px] font-label cursor-pointer');
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = Boolean(checked);
    c.className = 'rounded text-light-primary';
    lbl.append(c, el('span', '', text));
    return { wrap: lbl, input: c };
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Unable to read file.'));
      reader.readAsDataURL(file);
    });
  }

  function showPortalMsg(msg, isError = false) {
    if (window.TGIAdminControl?.showToast) {
      window.TGIAdminControl.showToast(msg, isError);
      return;
    }
    let toast = document.getElementById('tgiRhmToast');
    if (!toast) {
      toast = el('div', '');
      toast.id = 'tgiRhmToast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.className = isError
      ? 'fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container shadow-lg text-body-md font-semibold'
      : 'fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-md border border-success bg-success-container text-on-success-container shadow-lg text-body-md font-semibold';
    toast.textContent = String(msg || '');
    toast.classList.remove('hidden');
    clearTimeout(showPortalMsg._t);
    showPortalMsg._t = setTimeout(() => toast.classList.add('hidden'), 5000);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. HOME HERO CAROUSEL HYDRATOR (Desktop & Mobile)
  // ═══════════════════════════════════════════════════════════════════════════
  let heroState = { slides: [], settings: null, idx: 0, timer: null };

  function renderHeroBanner() {
    if (!isHomePage) return;
    const slides = heroState.slides || [];
    if (!slides.length) return;
    const lang = window.TGI_I18N?.getLang?.() === 'ur' ? 'ur' : 'en';
    const slide = slides[heroState.idx % slides.length];
    if (!slide) return;

    const section = document.querySelector('main > section');
    if (!section) return;

    const badgeEl = section.querySelector('[data-i18n="heroBadge"]');
    const titleEl = section.querySelector('[data-i18n="heroTitle"]') || section.querySelector('h1');
    const subEl = section.querySelector('[data-i18n="heroSubtitle"]');
    const cta1 = section.querySelector('[data-i18n="heroPrimaryCta"]');
    const cta2 = section.querySelector('[data-i18n="heroSecondaryCta"]');
    const capEl = section.querySelector('[data-i18n="heroCaption"]');
    const imgEl = section.querySelector('img');

    const badgeVal = (lang === 'ur' && slide.badge_text_ur) ? slide.badge_text_ur : (slide.badge_text || '');
    if (badgeEl) {
      const badgeWrap = badgeEl.parentElement;
      if (String(badgeVal).trim()) {
        badgeEl.textContent = badgeVal;
        badgeWrap?.classList.remove('hidden');
      } else {
        badgeEl.textContent = '';
        badgeWrap?.classList.add('hidden');
      }
    }
    const titleVal = (lang === 'ur' && slide.title_ur) ? slide.title_ur : (slide.title || '');
    if (titleEl) {
      titleEl.textContent = titleVal;
      titleEl.classList.toggle('hidden', !String(titleVal).trim());
    }
    const subVal = (lang === 'ur' && slide.subtitle_ur) ? slide.subtitle_ur : (slide.subtitle || '');
    if (subEl) {
      subEl.textContent = subVal;
      subEl.classList.toggle('hidden', !String(subVal).trim());
    }
    if (capEl) {
      const capVal = String(slide.caption_text || '').trim();
      if (capVal) {
        capEl.textContent = capVal;
        capEl.classList.remove('hidden');
      } else if (slide.caption_text === '') {
        capEl.textContent = '';
        capEl.classList.add('hidden');
      }
    }

    if (cta1) {
      const l1 = (lang === 'ur' && slide.primary_cta_label_ur) ? slide.primary_cta_label_ur : (slide.primary_cta_label || '');
      const a1 = cta1.closest('a');
      const u1 = safeUrl(slide.primary_cta_url);
      if (String(l1).trim()) {
        cta1.textContent = l1;
        a1?.classList.remove('hidden');
        if (a1 && u1) a1.setAttribute('href', u1);
      } else {
        a1?.classList.add('hidden');
      }
    }
    if (cta2) {
      const l2 = (lang === 'ur' && slide.secondary_cta_label_ur) ? slide.secondary_cta_label_ur : (slide.secondary_cta_label || '');
      const a2 = cta2.closest('a');
      const u2 = safeUrl(slide.secondary_cta_url);
      if (String(l2).trim()) {
        cta2.textContent = l2;
        a2?.classList.remove('hidden');
        if (a2 && u2) a2.setAttribute('href', u2);
      } else {
        a2?.classList.add('hidden');
      }
    }

    const rawMedia = isMobilePage ? (slide.mobile_media_url || slide.desktop_media_url) : (slide.desktop_media_url || slide.mobile_media_url);
    const mediaUrl = safeUrl(rawMedia);
    if (imgEl) {
      if (mediaUrl) {
        imgEl.src = mediaUrl;
        imgEl.alt = slide.title || 'The Grapes Institute';
        imgEl.classList.remove('hidden');
      } else {
        imgEl.removeAttribute('src');
        imgEl.classList.add('hidden');
      }
    }

    // Slide controls bar (render once if multiple slides)
    let ctrlBar = document.getElementById('tgiHeroSlideControls');
    if (slides.length > 1) {
      if (!ctrlBar) {
        ctrlBar = el('div', 'max-w-7xl mx-auto px-gutter-lg mt-3 flex items-center justify-between gap-2');
        ctrlBar.id = 'tgiHeroSlideControls';
        section.appendChild(ctrlBar);
      }
      ctrlBar.textContent = '';
      const dots = el('div', 'flex items-center gap-1.5');
      slides.forEach((_s, i) => {
        const dot = el('button', i === heroState.idx ? 'w-6 h-2 rounded-full bg-light-primary' : 'w-2.5 h-2 rounded-full bg-light-outline-variant hover:bg-light-outline');
        dot.type = 'button';
        dot.setAttribute('aria-label', `Hero Slide ${i + 1}`);
        dot.addEventListener('click', () => {
          heroState.idx = i;
          renderHeroBanner();
        });
        dots.appendChild(dot);
      });
      const navBtns = el('div', 'flex items-center gap-1.5');
      const prevBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-label hover:bg-light-surface-container-low', 'Prev');
      const nextBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-label hover:bg-light-surface-container-low', 'Next');
      prevBtn.type = 'button';
      nextBtn.type = 'button';
      prevBtn.addEventListener('click', () => {
        heroState.idx = (heroState.idx - 1 + slides.length) % slides.length;
        renderHeroBanner();
      });
      nextBtn.addEventListener('click', () => {
        heroState.idx = (heroState.idx + 1) % slides.length;
        renderHeroBanner();
      });
      navBtns.append(prevBtn, nextBtn);
      ctrlBar.append(dots, navBtns);
    } else if (ctrlBar) {
      ctrlBar.remove();
    }
  }

  async function initHeroHydrator() {
    if (!isHomePage || !window.TGIApi?.getPublicHero) return;
    try {
      const res = await window.TGIApi.getPublicHero();
      heroState.slides = res.data?.slides || [];
      heroState.settings = res.data?.settings || { autoplay: true, interval_seconds: 7 };
      heroState.idx = 0;
      renderHeroBanner();

      clearInterval(heroState.timer);
      if (heroState.slides.length > 1 && heroState.settings?.autoplay) {
        const ms = Math.max(3000, Number(heroState.settings.interval_seconds || 7) * 1000);
        heroState.timer = setInterval(() => {
          heroState.idx = (heroState.idx + 1) % heroState.slides.length;
          renderHeroBanner();
        }, ms);
      }
    } catch {}
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. PUBLIC & STUDENT JOB BOARD + STRUCTURED ELIGIBILITY + INTERVIEWS
  // ═══════════════════════════════════════════════════════════════════════════
  function openJobApplyModal(job, onApplied) {
    const old = document.getElementById('tgiJobApplyModal');
    if (old) old.remove();

    const backdrop = el('div', 'fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4');
    backdrop.id = 'tgiJobApplyModal';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    const dlg = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 flex flex-col gap-3');
    const hdr = el('div', 'flex items-start justify-between gap-2 border-b border-light-outline-variant pb-2');
    const hdrTxt = el('div');
    hdrTxt.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', `Apply: ${job.title}`));
    hdrTxt.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `${job.company} • ${job.location} • ${job.work_mode}`));
    const closeBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[12px] font-label', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => backdrop.remove());
    hdr.append(hdrTxt, closeBtn);

    const elig = job.eligibility_evaluation || {};
    const eligTone = elig.status === 'ELIGIBLE'
      ? 'bg-success-container text-on-success-container'
      : elig.status === 'NOT_ELIGIBLE'
        ? 'bg-light-error-container text-light-on-error-container'
        : 'bg-warning-container text-on-warning-container';
    const eligBox = el('div', `p-2.5 rounded text-[12px] ${eligTone}`);
    eligBox.appendChild(el('div', 'font-semibold', `Eligibility Status: ${elig.status || 'OPEN'}${elig.score_pct !== null && elig.score_pct !== undefined ? ` (${elig.score_pct}%)` : ''}`));
    if (Array.isArray(elig.missing_reasons) && elig.missing_reasons.length) {
      eligBox.appendChild(el('div', 'mt-0.5', `Notes: ${elig.missing_reasons.join('; ')}`));
    }

    const form = el('form', 'flex flex-col gap-2.5');
    const fName = inp('', { placeholder: 'Full Name *' });
    const fEmail = inp('', { type: 'email', placeholder: 'Email Address *' });
    const fPhone = inp('', { type: 'tel', placeholder: 'Phone / WhatsApp' });
    const fCv = inp('', { placeholder: 'Portfolio / CV Link (https://... or leave blank)' });
    const fNote = inp('', { tag: 'textarea', rows: 3, placeholder: 'Why are you a strong fit for this role?' });
    const fHoney = inp('hidden', { placeholder: 'Leave empty' });
    fHoney.setAttribute('aria-hidden', 'true');
    fHoney.tabIndex = -1;

    // Pre-fill signed in user if known
    if (window.TGIApi?.me) {
      window.TGIApi.me().then((res) => {
        const u = res.data?.user;
        if (u) {
          if (!fName.value) fName.value = u.full_name || '';
          if (!fEmail.value) fEmail.value = u.email || '';
          if (!fPhone.value) fPhone.value = u.phone || u.whatsapp || '';
        }
      }).catch(() => {});
    }

    form.append(
      labeled('Full Name *', fName),
      labeled('Email Address *', fEmail),
      labeled('Phone / WhatsApp', fPhone),
      labeled('Portfolio / CV URL (Optional)', fCv)
    );

    const customInputs = [];
    for (const field of (job.form_schema || [])) {
      const fKey = field.key || field.label;
      const ctrl = inp('', { placeholder: field.placeholder || field.label || 'Response' });
      if (field.required) ctrl.required = true;
      form.appendChild(labeled(`${field.label || fKey}${field.required ? ' *' : ''}`, ctrl));
      customInputs.push({ key: fKey, ctrl });
    }

    form.append(labeled('Cover Note / Experience Summary', fNote), fHoney);

    const msgEl = el('p', 'hidden text-[13px] font-semibold');
    const subBtn = el('button', 'w-full py-2.5 rounded bg-light-primary text-white font-label text-label-sm', 'Submit Job Application');
    subBtn.type = 'submit';
    form.append(msgEl, subBtn);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const custom_answers = {};
        for (const ci of customInputs) custom_answers[ci.key] = ci.ctrl.value.trim();
        const out = await window.TGIApi.applyPublicOrStudentJob(job.id, {
          full_name: fName.value.trim(),
          email: fEmail.value.trim(),
          phone: fPhone.value.trim(),
          cv_url: fCv.value.trim(),
          cover_note: fNote.value.trim(),
          custom_answers,
          website_honeypot: fHoney.value
        });
        showPortalMsg(out.message);
        backdrop.remove();
        if (onApplied) await onApplied();
      } catch (err) {
        msgEl.textContent = err.message;
        msgEl.className = 'text-[13px] font-semibold text-light-error';
      }
    });

    dlg.append(hdr, eligBox, form);
    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);
  }

  function renderJobCards(container, jobs, onApplied) {
    if (!container) return;
    container.textContent = '';
    if (!jobs || !jobs.length) {
      container.appendChild(el('div', 'col-span-full p-4 rounded border border-light-outline-variant bg-light-surface-container-low text-[13px] text-light-on-surface-variant', 'No matching open positions at the moment.'));
      return;
    }
    for (const j of jobs) {
      const card = el('article', 'p-4 rounded-md border border-light-outline-variant bg-light-surface-container-lowest flex flex-col justify-between gap-3');
      const top = el('div', 'flex flex-col gap-1.5');
      const head = el('div', 'flex flex-wrap items-start justify-between gap-2');
      const titleBox = el('div');
      const jobTitleEl = el('h3', 'font-title text-title-md text-light-on-surface cursor-pointer hover:text-light-primary hover:underline', j.title);
      jobTitleEl.setAttribute('role', 'button');
      jobTitleEl.setAttribute('tabindex', '0');
      jobTitleEl.addEventListener('click', () => openJobApplyModal(j, onApplied));
      jobTitleEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openJobApplyModal(j, onApplied);
        }
      });
      titleBox.appendChild(jobTitleEl);
      const jobMeta = [j.company, j.location].filter(Boolean).join(' • ') + (j.work_mode ? ` (${j.work_mode})` : '');
      if (jobMeta.trim()) titleBox.appendChild(el('div', 'text-[12px] text-light-secondary font-semibold', jobMeta));
      head.appendChild(titleBox);

      const ev = j.eligibility_evaluation || {};
      const badgeCls = ev.status === 'ELIGIBLE'
        ? 'bg-success-container text-on-success-container'
        : ev.status === 'NOT_ELIGIBLE'
          ? 'bg-light-error-container text-light-on-error-container'
          : 'bg-warning-container text-on-warning-container';
      head.appendChild(el('span', `px-2 py-0.5 rounded-full text-[11px] font-label ${badgeCls}`, ev.status || 'OPEN'));
      top.appendChild(head);

      if (String(j.description || '').trim()) {
        top.appendChild(el('p', 'text-body-md text-light-on-surface-variant', j.description));
      }
      const elig = j.eligibility || {};
      const metaBits = [];
      if (j.salary_pkr) metaBits.push(`Compensation: ${j.salary_pkr}`);
      if (j.job_type) metaBits.push(j.job_type);
      if (elig.min_experience_years) metaBits.push(`Min Exp: ${elig.min_experience_years}y`);
      if (elig.education_level && elig.education_level !== 'Any') metaBits.push(`Education: ${elig.education_level}`);
      if (metaBits.length) top.appendChild(el('div', 'text-[12px] font-mono text-light-primary', metaBits.join(' • ')));

      if (Array.isArray(elig.required_skills) && elig.required_skills.length) {
        top.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Skills: ${elig.required_skills.join(', ')}`));
      }
      if (Array.isArray(ev.missing_reasons) && ev.missing_reasons.length) {
        top.appendChild(el('div', 'text-[11px] text-light-error', ev.missing_reasons.join(' | ')));
      }

      const foot = el('div', 'flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant');
      foot.appendChild(el('span', 'text-[11px] text-light-on-surface-variant', j.deadline_at ? `Deadline: ${new Date(j.deadline_at).toLocaleDateString()}` : 'Open Until Filled'));
      const btn = el('button', 'px-3.5 py-1.5 rounded bg-light-primary text-white font-label text-[12px]', 'Apply Now');
      btn.type = 'button';
      btn.addEventListener('click', () => openJobApplyModal(j, onApplied));
      foot.appendChild(btn);

      card.append(top, foot);
      container.appendChild(card);
    }
  }

  async function initJobsAndInterviews() {
    if (!window.TGIApi?.getPublicJobs) return;

    if (isHomePage) {
      let mount = document.getElementById('tgiPublicJobsSection');
      if (!mount) {
        const anchor = document.getElementById('packPublicShowcase')?.closest('section') || document.getElementById('packPublicShowcase');
        if (anchor && anchor.parentNode) {
          mount = el('section', isMobilePage ? 'flex flex-col gap-gutter-sm' : 'py-section bg-light-surface-container-lowest border-t border-light-outline-variant');
          mount.id = 'tgiPublicJobsSection';
          anchor.parentNode.insertBefore(mount, anchor);
        }
      }
      if (!mount) return;
      mount.textContent = '';
      const inner = el('div', isMobilePage ? 'flex flex-col gap-3' : 'max-w-7xl mx-auto px-gutter-lg flex flex-col gap-4');
      const hdr = el('div', 'flex flex-wrap items-end justify-between gap-3');
      const hdrLeft = el('div');
      hdrLeft.appendChild(el('h2', isMobilePage ? 'font-title text-title-md text-light-on-surface' : 'font-headline text-headline-md text-light-on-surface', 'Career Board & Partner Employers'));
      hdrLeft.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Verified internships & placements matched to institute tracks and open digital talent.'));
      const filters = el('div', 'flex flex-wrap gap-2');
      const qInp = inp('', { type: 'search', placeholder: 'Search jobs or skills...' });
      const modeSel = makeSelect([['ALL', 'All Modes'], ['REMOTE', 'Remote'], ['ONSITE', 'On-Site'], ['HYBRID', 'Hybrid']], 'ALL');
      filters.append(qInp, modeSel);
      hdr.append(hdrLeft, filters);
      const grid = el('div', isMobilePage ? 'flex flex-col gap-2' : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4');
      inner.append(hdr, grid);
      mount.appendChild(inner);

      let allJobs = [];
      const draw = () => {
        const q = qInp.value.trim().toLowerCase();
        const m = modeSel.value;
        const list = allJobs.filter((j) => {
          const okM = m === 'ALL' || String(j.work_mode || '').toUpperCase() === m;
          const okQ = !q || `${j.title} ${j.company} ${j.location} ${(j.eligibility?.required_skills || []).join(' ')}`.toLowerCase().includes(q);
          return okM && okQ;
        });
        renderJobCards(grid, list, loadJobs);
      };
      async function loadJobs() {
        try {
          const res = await window.TGIApi.getPublicJobs();
          allJobs = res.data?.jobs || [];
          draw();
        } catch {}
      }
      qInp.addEventListener('input', draw);
      modeSel.addEventListener('change', draw);
      await loadJobs();
    }

    if (isStudentPage) {
      const stuJobsList = document.getElementById('stuJobsList');
      if (!stuJobsList) return;

      let ivWrap = document.getElementById('stuInterviewsTrackerBox');
      if (!ivWrap) {
        ivWrap = el('div', 'mb-3 p-3.5 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        ivWrap.id = 'stuInterviewsTrackerBox';
        stuJobsList.parentNode.insertBefore(ivWrap, stuJobsList);
      }

      async function loadStudentJobsAndInterviews() {
        try {
          const [jobsRes, ivRes] = await Promise.all([
            window.TGIApi.getPublicJobs(),
            window.TGIApi.getStudentInterviews().catch(() => ({ data: { interviews: [] } }))
          ]);
          const ivs = ivRes.data?.interviews || [];
          ivWrap.textContent = '';
          ivWrap.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'My Interview Schedules'));
          if (!ivs.length) {
            ivWrap.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No interviews scheduled yet. Shortlisted applications appear here with meeting links and campus slots.'));
          } else {
            for (const iv of ivs) {
              const row = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
              row.appendChild(el('div', 'font-semibold', `${iv.interview_mode} • ${iv.scheduled_at} • ${iv.location_or_link} (Interviewer: ${iv.interviewer_name})`));
              row.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-light-primary text-white font-label text-[11px]', iv.status));
              ivWrap.appendChild(row);
            }
          }
          renderJobCards(stuJobsList, jobsRes.data?.jobs || [], loadStudentJobsAndInterviews);
        } catch {}
      }
      await loadStudentJobsAndInterviews();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. PROTECTED MEDIA VAULT, STREAMING PLAYER, STAR RATINGS & THREADED COMMENTS
  // ═══════════════════════════════════════════════════════════════════════════
  function mountProtectedMediaCard(item, reloadFn) {
    const card = el('article', 'p-4 rounded-md border border-light-outline-variant bg-light-surface-container-lowest flex flex-col gap-3');
    const hdr = el('div', 'flex flex-wrap items-start justify-between gap-2');
    const hLeft = el('div');
    hLeft.appendChild(el('div', 'font-title text-title-md text-light-on-surface', item.title));
    hLeft.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `${item.kind} • ${item.media_type}${item.course_title ? ` • ${item.course_title}` : ''} • ★ ${item.avg_rating || 0} (${item.rating_count || 0}) • ${item.comment_count || 0} comments`));
    hdr.appendChild(hLeft);

    const hRight = el('div', 'flex items-center gap-1.5');
    if (item.can_download && item.download_url) {
      const dl = el('a', 'px-2.5 py-1 rounded bg-light-secondary text-white text-[11px] font-label', 'Download');
      dl.href = item.download_url;
      dl.setAttribute('download', item.file_name || '');
      hRight.appendChild(dl);
    } else {
      hRight.appendChild(el('span', 'px-2 py-0.5 rounded bg-light-surface-container-low text-[10px] font-label text-light-on-surface-variant', 'Stream Only'));
    }
    hdr.appendChild(hRight);
    card.appendChild(hdr);

    if (item.description) card.appendChild(el('p', 'text-[13px] text-light-on-surface-variant', item.description));

    // Inline Player (served strictly via authorized stream endpoint)
    const previewWrap = el('div', 'rounded overflow-hidden border border-light-outline-variant bg-light-surface-container-low');
    const previewBtn = el('button', 'w-full py-2 px-3 bg-light-primary text-white font-label text-[12px] text-start flex items-center justify-between', `Open Protected Player (${item.media_type})`);
    previewBtn.type = 'button';
    const playerSlot = el('div', 'hidden p-2 bg-black/5');
    previewBtn.addEventListener('click', () => {
      if (!playerSlot.classList.contains('hidden')) {
        playerSlot.classList.add('hidden');
        playerSlot.textContent = '';
        return;
      }
      playerSlot.textContent = '';
      if (item.media_type === 'VIDEO') {
        const v = document.createElement('video');
        v.controls = true;
        if (!item.can_download) v.setAttribute('controlsList', 'nodownload');
        v.className = 'w-full max-h-72 rounded bg-black';
        v.src = item.stream_url;
        playerSlot.appendChild(v);
      } else if (item.media_type === 'AUDIO') {
        const a = document.createElement('audio');
        a.controls = true;
        if (!item.can_download) a.setAttribute('controlsList', 'nodownload');
        a.className = 'w-full';
        a.src = item.stream_url;
        playerSlot.appendChild(a);
      } else if (item.media_type === 'PHOTO') {
        const img = document.createElement('img');
        img.src = item.stream_url;
        img.alt = item.title;
        img.className = 'max-h-72 rounded mx-auto object-contain';
        playerSlot.appendChild(img);
      } else {
        const fr = document.createElement('iframe');
        fr.src = item.stream_url;
        fr.title = item.title;
        fr.className = 'w-full h-72 rounded bg-white';
        playerSlot.appendChild(fr);
      }
      playerSlot.classList.remove('hidden');
    });
    previewWrap.append(previewBtn, playerSlot);
    card.appendChild(previewWrap);

    // 1-5 Star Rating Widget
    if (item.can_rate) {
      const rateRow = el('div', 'flex flex-wrap items-center gap-1.5 text-[12px]');
      rateRow.appendChild(el('span', 'font-label text-light-on-surface-variant', 'Rate:'));
      for (let star = 1; star <= 5; star++) {
        const active = Number(item.user_rating || 0) >= star;
        const sBtn = el('button', `px-1.5 py-0.5 rounded border text-[12px] ${active ? 'bg-warning-container border-warning text-warning font-bold' : 'border-light-outline-variant text-light-outline'}`, `${star}★`);
        sBtn.type = 'button';
        sBtn.addEventListener('click', async () => {
          try {
            const out = await window.TGIApi.rateMediaItem(item.kind, item.id, star);
            showPortalMsg(`Rated ${star}/5 stars (Avg: ${out.data?.avg_rating || star}).`);
            if (reloadFn) await reloadFn();
          } catch (err) { showPortalMsg(err.message, true); }
        });
        rateRow.appendChild(sBtn);
      }
      card.appendChild(rateRow);
    }

    // Comments Toggle & Threaded Discussion
    const cToggle = el('button', 'self-start px-3 py-1 rounded border border-light-outline-variant text-[12px] font-label hover:bg-light-surface-container-low', `Comments (${item.comment_count || 0})`);
    cToggle.type = 'button';
    const cBox = el('div', 'hidden flex-col gap-2 pt-2 border-t border-light-outline-variant');
    card.append(cToggle, cBox);

    async function loadComments() {
      const res = await window.TGIApi.getMediaComments(item.kind, item.id);
      cBox.textContent = '';
      const comments = res.data?.comments || [];
      for (const c of comments) {
        const row = el('div', 'p-2 rounded bg-light-surface-container-low text-[12px] flex flex-col gap-1');
        row.appendChild(el('div', 'font-semibold text-light-primary', `${c.author_name} (${c.author_role}) • ${new Date(c.created_at).toLocaleString()}`));
        row.appendChild(el('div', '', c.body));
        const acts = el('div', 'flex gap-2');
        const delBtn = el('button', 'text-[11px] text-light-error underline', 'Delete');
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          try {
            await window.TGIApi.deleteMediaComment(item.kind, item.id, c.id);
            await loadComments();
          } catch (err) { showPortalMsg(err.message, true); }
        });
        acts.appendChild(delBtn);
        row.appendChild(acts);
        cBox.appendChild(row);
      }
      if (!comments.length) {
        cBox.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No comments yet.'));
      }
      if (res.data?.can_comment) {
        const cForm = el('form', 'flex gap-2');
        const cInp = inp('flex-1 px-2.5 py-1.5 rounded border border-light-outline-variant bg-white text-[12px]', { placeholder: 'Write a question or comment...' });
        const cSub = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white text-[12px] font-label', 'Post');
        cSub.type = 'submit';
        cForm.append(cInp, cSub);
        cForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const txt = cInp.value.trim();
          if (!txt) return;
          try {
            await window.TGIApi.postMediaComment(item.kind, item.id, txt);
            await loadComments();
          } catch (err) { showPortalMsg(err.message, true); }
        });
        cBox.appendChild(cForm);
      }
    }

    cToggle.addEventListener('click', async () => {
      if (cBox.classList.contains('hidden')) {
        cBox.classList.remove('hidden');
        cBox.classList.add('flex');
        await loadComments().catch((e) => showPortalMsg(e.message, true));
      } else {
        cBox.classList.add('hidden');
        cBox.classList.remove('flex');
      }
    });

    return card;
  }

  async function initAuthorizedMediaVault() {
    if ((!isStudentPage && !isAgentPage) || !window.TGIApi?.getAccessibleMediaLibrary) return;
    let host = document.getElementById('tgiAuthorizedMediaVault');
    if (!host) {
      const stuGrid = document.getElementById('stuMediaLibraryGrid');
      const agtUpdates = document.getElementById('agent-panel-updates');
      if (stuGrid && stuGrid.parentNode) {
        host = el('div', 'mt-4 p-4 rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-3');
        host.id = 'tgiAuthorizedMediaVault';
        stuGrid.parentNode.insertBefore(host, stuGrid);
      } else if (agtUpdates) {
        host = el('div', 'p-4 rounded-md border border-light-outline-variant bg-light-surface-container-lowest flex flex-col gap-3');
        host.id = 'tgiAuthorizedMediaVault';
        agtUpdates.appendChild(host);
      }
    }
    if (!host) return;

    async function load() {
      try {
        const res = await window.TGIApi.getAccessibleMediaLibrary();
        const items = res.data?.items || [];
        host.textContent = '';
        host.appendChild(el('h3', 'font-title text-title-md text-light-on-surface', 'Protected Course Media, Recordings & Resources'));
        if (!items.length) {
          host.appendChild(el('div', 'text-[13px] text-light-on-surface-variant', 'No private media or lectures are currently unlocked for your account.'));
          return;
        }
        const grid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3');
        for (const item of items) {
          grid.appendChild(mountProtectedMediaCard(item, load));
        }
        host.appendChild(grid);
      } catch {}
    }
    await load();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. ADMIN PANELS (Hero CMS, Media & ACL Hub, Recruitment Hub, History & Lifecycle)
  // ═══════════════════════════════════════════════════════════════════════════
  function mountAdminExtensions() {
    const adm = window.TGIAdminControl;
    if (!isAdminPage || !adm) return;

    // ── A. Hero Slider & Banner CMS ───────────────────────────────────────────
    (function mountHeroPanel() {
      const sec = adm.createPanelShell(
        'hero_cms',
        'Hero Slider, Banner & Multilingual CMS',
        'Create multiple hero slides with desktop/mobile media uploads, EN/UR copy, autoplay speed, archive/restore, and version history.'
      );
      if (!sec) return;
      const body = el('div', 'flex flex-col gap-4');
      sec.appendChild(body);

      const cfgBox = el('div', 'p-3.5 rounded-md bg-light-surface-container-low border border-light-outline-variant grid grid-cols-1 md:grid-cols-4 gap-3 items-end');
      const hAuto = makeChk('Autoplay Slides', true);
      const hDots = makeChk('Show Indicators', true);
      const hSec = inp('', { type: 'number', min: 3, max: 30, value: 7 });
      const hSaveCfg = el('button', 'px-4 py-2 rounded bg-light-secondary text-white font-label text-[12px]', 'Save Hero Playback');
      hSaveCfg.type = 'button';
      cfgBox.append(hAuto.wrap, hDots.wrap, labeled('Interval (seconds)', hSec), hSaveCfg);

      const form = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
      const sTitle = inp('', { placeholder: 'Slide Headline (EN) *' });
      const sTitleUr = inp('', { placeholder: 'سرخی (Urdu optional)', dir: 'rtl' });
      const sBadge = inp('', { placeholder: 'Top Badge Text (EN)' });
      const sBadgeUr = inp('', { placeholder: 'بیج اردو', dir: 'rtl' });
      const sSub = inp('md:col-span-2', { tag: 'textarea', rows: 2, placeholder: 'Subtitle / Summary (EN)' });
      const sSubUr = inp('', { tag: 'textarea', rows: 2, placeholder: 'تفصیل اردو', dir: 'rtl' });
      const sCta1L = inp('', { value: 'Start Admission Application' });
      const sCta1U = inp('', { value: '../admissions-registration/AdmissionsRegistration.html' });
      const sCta2L = inp('', { value: 'Browse 20 Courses' });
      const sDeskUrl = inp('', { value: '/assets/images/campus_lab.jpg', placeholder: 'Desktop Image URL' });
      const sDeskFile = inp('', { type: 'file' });
      sDeskFile.accept = 'image/png,image/jpeg,image/webp';
      const sMobUrl = inp('', { value: '/assets/images/campus_lab.jpg', placeholder: 'Mobile Image URL' });
      const sStatus = makeSelect([['PUBLISHED', 'Published'], ['DRAFT', 'Draft']], 'PUBLISHED');
      const sOrder = inp('', { type: 'number', min: 1, value: 1 });
      const sBtn = el('button', 'md:col-span-3 py-2.5 rounded bg-light-primary text-white font-label text-label-sm', '+ Publish Hero Slide');
      sBtn.type = 'submit';

      const upDeskBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white text-[12px] font-label', 'Upload Desktop Image');
      upDeskBtn.type = 'button';
      upDeskBtn.addEventListener('click', async () => {
        const f = sDeskFile.files?.[0];
        if (!f) return showPortalMsg('Select an image file first.', true);
        try {
          const b64 = await readFileAsBase64(f);
          const up = await window.TGIApi.adminUploadFile(f.name, b64);
          sDeskUrl.value = up.data.file_url;
          if (!sMobUrl.value || sMobUrl.value === '/assets/images/campus_lab.jpg') sMobUrl.value = up.data.file_url;
          showPortalMsg('Hero desktop image uploaded.');
        } catch (err) { showPortalMsg(err.message, true); }
      });
      const deskFileRow = el('div', 'flex items-center gap-2');
      deskFileRow.append(sDeskFile, upDeskBtn);

      form.append(
        labeled('Headline (EN) *', sTitle), labeled('Headline (UR)', sTitleUr), labeled('Status', sStatus),
        labeled('Badge (EN)', sBadge), labeled('Badge (UR)', sBadgeUr), labeled('Sort Order', sOrder),
        labeled('Subtitle (EN)', sSub), labeled('Subtitle (UR)', sSubUr),
        labeled('Primary CTA Label', sCta1L), labeled('Primary CTA URL', sCta1U), labeled('Secondary CTA Label', sCta2L),
        labeled('Desktop Image URL', sDeskUrl), labeled('Upload Desktop Image', deskFileRow), labeled('Mobile Image URL', sMobUrl),
        sBtn
      );

      const slidesList = el('div', 'flex flex-col gap-2');
      const versionsList = el('div', 'flex flex-col gap-1.5');
      body.append(cfgBox, form, el('h3', 'font-title text-title-md', 'Hero Slides'), slidesList, el('h3', 'font-title text-title-md', 'Hero Version Snapshots'), versionsList);

      async function load() {
        const res = await window.TGIApi.adminGetHero();
        const st = res.data?.settings || {};
        hAuto.input.checked = Boolean(st.autoplay);
        hDots.input.checked = Boolean(st.show_indicators !== false);
        hSec.value = String(st.interval_seconds || 7);

        slidesList.textContent = '';
        for (const sl of (res.data?.slides || [])) {
          const card = el('div', 'p-3 rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-2');
          const left = el('div');
          left.appendChild(el('div', 'font-semibold text-[13px]', `#${sl.sort_order} ${sl.title} [${sl.status}${sl.is_archived ? ' / ARCHIVED' : ''}]`));
          left.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${sl.badge_text || ''} • Desktop: ${sl.desktop_media_url}`));
          const acts = el('div', 'flex gap-1.5');
          const pubBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[11px] font-label', sl.status === 'PUBLISHED' ? 'Set Draft' : 'Publish');
          pubBtn.type = 'button';
          pubBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateHeroSlide(sl.id, { status: sl.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED', is_active: sl.status !== 'PUBLISHED' });
            showPortalMsg('Slide status updated.');
            await load();
          });
          const archBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[11px] font-label', sl.is_archived ? 'Restore' : 'Archive');
          archBtn.type = 'button';
          archBtn.addEventListener('click', async () => {
            const out = sl.is_archived ? await window.TGIApi.adminRestoreHeroSlide(sl.id) : await window.TGIApi.adminArchiveHeroSlide(sl.id);
            showPortalMsg(out.message);
            await load();
          });
          acts.append(pubBtn, archBtn);
          card.append(left, acts);
          slidesList.appendChild(card);
        }

        versionsList.textContent = '';
        for (const v of (res.data?.versions || [])) {
          const row = el('div', 'p-2 rounded border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
          row.appendChild(el('span', '', `${v.version_label} (${new Date(v.created_at).toLocaleString()})`));
          const rBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white text-[11px] font-label', 'Restore Snapshot');
          rBtn.type = 'button';
          rBtn.addEventListener('click', async () => {
            const out = await window.TGIApi.adminRestoreHeroVersion(v.id);
            showPortalMsg(out.message);
            await load();
          });
          row.appendChild(rBtn);
          versionsList.appendChild(row);
        }
      }

      hSaveCfg.addEventListener('click', async () => {
        try {
          const out = await window.TGIApi.adminUpdateHeroSettings({
            autoplay: hAuto.input.checked,
            show_indicators: hDots.input.checked,
            interval_seconds: Number(hSec.value || 7)
          });
          showPortalMsg(out.message);
        } catch (err) { showPortalMsg(err.message, true); }
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminCreateHeroSlide({
            title: sTitle.value.trim(),
            title_ur: sTitleUr.value.trim(),
            badge_text: sBadge.value.trim(),
            badge_text_ur: sBadgeUr.value.trim(),
            subtitle: sSub.value.trim(),
            subtitle_ur: sSubUr.value.trim(),
            primary_cta_label: sCta1L.value.trim(),
            primary_cta_url: sCta1U.value.trim(),
            secondary_cta_label: sCta2L.value.trim(),
            desktop_media_url: sDeskUrl.value.trim(),
            mobile_media_url: sMobUrl.value.trim(),
            status: sStatus.value,
            sort_order: Number(sOrder.value || 1)
          });
          form.reset();
          sDeskUrl.value = '/assets/images/campus_lab.jpg';
          sMobUrl.value = '/assets/images/campus_lab.jpg';
          showPortalMsg(out.message);
          await load();
        } catch (err) { showPortalMsg(err.message, true); }
      });

      adm.registerLoader('hero_cms', load);
    })();

    // ── B. Private Media, Lectures, ACL Grants & Access Audit ──────────────────
    (function mountMediaAclPanel() {
      const sec = adm.createPanelShell(
        'media_acl_hub',
        'Private Media Library, Recorded Lectures & ACL Permissions',
        'Upload protected course videos/PDFs, set per-student/agent/course ACL grants, moderate ratings/comments, and inspect stream audit logs.'
      );
      if (!sec) return;
      const body = el('div', 'flex flex-col gap-5');
      sec.appendChild(body);

      const mForm = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
      const mTitle = inp('', { placeholder: 'Media Title *' });
      const mCourseId = inp('', { type: 'number', min: 1, placeholder: 'Course ID (optional)' });
      const mScope = makeSelect([
        ['ENROLLED_ONLY', 'Enrolled Students Only'],
        ['ASSIGNED_ONLY', 'Explicit Grants Only (Private)'],
        ['ALL_STUDENTS', 'All Active Students'],
        ['ALL_AGENTS', 'All Active Agents'],
        ['PUBLIC', 'Public Showcase'],
        ['HIDDEN', 'Hidden']
      ], 'ENROLLED_ONLY');
      const mStorage = makeSelect([['PRIVATE', 'Private Protected Storage'], ['PUBLIC', 'Public Uploads']], 'PRIVATE');
      const mFile = inp('', { type: 'file' });
      const mDesc = inp('md:col-span-2', { placeholder: 'Description / Syllabus Notes' });
      const mWatch = makeChk('Allow Stream / View', true);
      const mDl = makeChk('Allow Download', false);
      const mRate = makeChk('Allow Star Rating', true);
      const mComm = makeChk('Allow Comments', true);
      const mFlags = el('div', 'md:col-span-3 flex flex-wrap gap-4');
      mFlags.append(mWatch.wrap, mDl.wrap, mRate.wrap, mComm.wrap);
      const mSub = el('button', 'md:col-span-3 py-2 rounded bg-light-primary text-white font-label text-label-sm', '+ Upload / Create Protected Media Item');
      mSub.type = 'submit';

      mForm.append(
        labeled('Title *', mTitle), labeled('Course ID', mCourseId), labeled('Visibility Scope', mScope),
        labeled('Storage Protection', mStorage), labeled('Media File (MP4/PDF/Img/Audio)', mFile), labeled('Description', mDesc),
        mFlags, mSub
      );

      // ACL Grant Form
      const gForm = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md border border-light-outline-variant bg-white');
      const gTargetKind = makeSelect([['MEDIA', 'Media Item'], ['LECTURE', 'Recorded Lecture']], 'MEDIA');
      const gTargetId = inp('', { type: 'number', min: 1, placeholder: 'Media / Lecture ID *' });
      const gType = makeSelect([
        ['STUDENT', 'Specific Student ID'],
        ['AGENT', 'Specific Agent ID'],
        ['COURSE', 'Course Enrollment ID'],
        ['ROLE', 'Role Key (STUDENT/AGENT/FACULTY)']
      ], 'STUDENT');
      const gId = inp('', { type: 'number', min: 1, placeholder: 'User / Course Numeric ID' });
      const gKey = inp('', { placeholder: 'Or Role Key (if ROLE)' });
      const gView = makeChk('Can View/Stream', true);
      const gDl = makeChk('Can Download', false);
      const gFlags = el('div', 'flex flex-wrap gap-4 items-center');
      gFlags.append(gView.wrap, gDl.wrap);
      const gBtn = el('button', 'md:col-span-3 py-2 rounded bg-light-secondary text-white font-label text-label-sm', '+ Grant / Override Media Access Permission');
      gBtn.type = 'submit';
      gForm.append(
        labeled('Target Type', gTargetKind), labeled('Target ID *', gTargetId), labeled('Grantee Type', gType),
        labeled('Grantee Numeric ID', gId), labeled('Grantee Key (Role)', gKey), gFlags,
        gBtn
      );

      const itemsList = el('div', 'flex flex-col gap-2');
      const logsList = el('div', 'max-h-56 overflow-y-auto border border-light-outline-variant rounded p-2 flex flex-col gap-1 text-[12px]');
      body.append(mForm, el('h3', 'font-title text-title-md', 'Custom ACL Permission Grant Builder'), gForm, el('h3', 'font-title text-title-md', 'Media Library & Lectures'), itemsList, el('h3', 'font-title text-title-md', 'Stream & Download Access Audit Logs'), logsList);

      async function load() {
        const [libRes, logRes] = await Promise.all([
          window.TGIApi.adminListMediaLibrary(),
          window.TGIApi.adminGetMediaAccessLogs()
        ]);
        itemsList.textContent = '';
        const combined = [
          ...(libRes.data?.media_library || []).map((x) => ({ ...x, _kind: 'MEDIA' })),
          ...(libRes.data?.lectures || []).map((x) => ({ ...x, _kind: 'LECTURE' }))
        ];
        for (const it of combined) {
          const card = el('div', 'p-3 rounded border border-light-outline-variant flex flex-col gap-2');
          const row = el('div', 'flex flex-wrap items-center justify-between gap-2');
          const left = el('div');
          left.appendChild(el('div', 'font-semibold text-[13px]', `[${it._kind} #${it.id}] ${it.title} • Scope: ${it.visibility_scope} • ★ ${it.avg_rating || 0}`));
          left.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `Watch: ${it.watch_enabled ? 'ON' : 'OFF'} • Download: ${it.download_enabled ? 'ON' : 'OFF'} • Grants: ${(it.grants || []).length} • ${it.is_archived ? 'Archived' : 'Active'}`));
          const acts = el('div', 'flex flex-wrap gap-1.5');
          const toggleDl = el('button', 'px-2 py-1 rounded border text-[11px] font-label', it.download_enabled ? 'Disable Download' : 'Allow Download');
          toggleDl.type = 'button';
          toggleDl.addEventListener('click', async () => {
            if (it._kind === 'MEDIA') await window.TGIApi.adminUpdatePrivateMedia(it.id, { download_enabled: !it.download_enabled });
            else await window.TGIApi.adminUpdatePrivateLecture(it.id, { download_enabled: !it.download_enabled });
            showPortalMsg('Download setting updated.');
            await load();
          });
          const fillGrantBtn = el('button', 'px-2 py-1 rounded bg-light-surface-container-low border text-[11px] font-label', 'Select for ACL');
          fillGrantBtn.type = 'button';
          fillGrantBtn.addEventListener('click', () => {
            gTargetKind.value = it._kind;
            gTargetId.value = String(it.id);
            gTargetId.focus();
          });
          acts.append(toggleDl, fillGrantBtn);
          row.append(left, acts);
          card.appendChild(row);

          if ((it.grants || []).length) {
            const gWrap = el('div', 'flex flex-wrap gap-1.5');
            for (const g of it.grants) {
              const pill = el('span', 'inline-flex items-center gap-1 px-2 py-0.5 rounded bg-light-surface-container-low border text-[11px]');
              pill.appendChild(el('span', '', `${g.grantee_type}:${g.grantee_id || g.grantee_key} (view:${g.can_view ? 'Y' : 'N'}, dl:${g.can_download ? 'Y' : 'N'})`));
              const rev = el('button', 'text-light-error font-bold', '×');
              rev.type = 'button';
              rev.addEventListener('click', async () => {
                await window.TGIApi.adminDeleteMediaGrant(g.id);
                showPortalMsg('Grant revoked.');
                await load();
              });
              pill.appendChild(rev);
              gWrap.appendChild(pill);
            }
            card.appendChild(gWrap);
          }
          itemsList.appendChild(card);
        }

        logsList.textContent = '';
        for (const l of (logRes.data?.logs || []).slice(0, 60)) {
          logsList.appendChild(el('div', 'font-mono text-[11px] border-b border-light-outline-variant/50 py-0.5', `[${l.allowed ? 'ALLOW' : 'DENY'}] ${l.action_type} ${l.target_kind}#${l.target_id} user:${l.user_id || 'anon'} (${l.reason}) • ${new Date(l.created_at).toLocaleString()}`));
        }
      }

      mForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const file = mFile.files?.[0];
          const b64 = file ? await readFileAsBase64(file) : '';
          const out = await window.TGIApi.adminCreatePrivateMedia({
            title: mTitle.value.trim(),
            course_id: mCourseId.value ? Number(mCourseId.value) : null,
            visibility_scope: mScope.value,
            storage_mode: mStorage.value,
            description: mDesc.value.trim(),
            file_name: file ? file.name : '',
            content_base64: b64,
            watch_enabled: mWatch.input.checked,
            download_enabled: mDl.input.checked,
            allow_rating: mRate.input.checked,
            allow_comments: mComm.input.checked
          });
          mForm.reset();
          showPortalMsg(out.message);
          await load();
        } catch (err) { showPortalMsg(err.message, true); }
      });

      gForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminSaveMediaPermissions(gTargetKind.value, Number(gTargetId.value), {
            grantee_type: gType.value,
            grantee_id: gId.value ? Number(gId.value) : null,
            grantee_key: gKey.value.trim().toUpperCase(),
            can_view: gView.input.checked,
            can_download: gDl.input.checked
          });
          showPortalMsg(out.message);
          await load();
        } catch (err) { showPortalMsg(err.message, true); }
      });

      adm.registerLoader('media_acl_hub', load);
    })();

    // ── C. Jobs, Employers, Eligibility Criteria & Interview Scheduler ───────
    (function mountRecruitmentPanel() {
      const sec = adm.createPanelShell(
        'recruitment_hub',
        'Employers, Jobs Board, Eligibility Engine & Interviews',
        'Manage partner employers, custom job criteria/forms, candidate shortlisting with eligibility overrides, and interview scorecards.'
      );
      if (!sec) return;
      const body = el('div', 'flex flex-col gap-5');
      sec.appendChild(body);

      const eForm = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-2 p-3.5 rounded-md bg-light-surface-container-low border border-light-outline-variant');
      const eName = inp('', { placeholder: 'Partner Employer Name *' });
      const eInd = inp('', { placeholder: 'Industry (e.g. E-Commerce / Software)' });
      const eCity = inp('', { placeholder: 'City' });
      const eBtn = el('button', 'md:col-span-3 py-2 rounded bg-light-secondary text-white font-label text-[12px]', '+ Add Partner Employer');
      eBtn.type = 'submit';
      eForm.append(labeled('Employer Name *', eName), labeled('Industry', eInd), labeled('City', eCity), eBtn);

      const jForm = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-2 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
      const jTitle = inp('', { placeholder: 'Job Title *' });
      const jCompany = inp('', { placeholder: 'Company Display Name *' });
      const jMode = makeSelect([['HYBRID', 'Hybrid'], ['REMOTE', 'Remote'], ['ONSITE', 'On-Site']], 'HYBRID');
      const jLoc = inp('', { value: 'Mian Channu / Remote' });
      const jSal = inp('', { placeholder: 'Salary e.g. Rs. 45,000 - 70,000' });
      const jCourseId = inp('', { type: 'number', min: 1, placeholder: 'Required Course ID (optional)' });
      const jSkills = inp('', { placeholder: 'Required Skills (comma-separated)' });
      const jEdu = inp('', { value: 'Intermediate / Bachelor' });
      const jExp = inp('', { type: 'number', min: 0, value: 0 });
      const jDesc = inp('md:col-span-3', { tag: 'textarea', rows: 2, placeholder: 'Job description & responsibilities' });
      const jBtn = el('button', 'md:col-span-3 py-2 rounded bg-light-primary text-white font-label text-label-sm', '+ Publish Job with Eligibility Criteria');
      jBtn.type = 'submit';
      jForm.append(
        labeled('Job Title *', jTitle), labeled('Company Name *', jCompany), labeled('Work Mode', jMode),
        labeled('Location', jLoc), labeled('Salary / Compensation', jSal), labeled('Required Course ID', jCourseId),
        labeled('Required Skills', jSkills), labeled('Education Level', jEdu), labeled('Min Experience (Yrs)', jExp),
        labeled('Job Description', jDesc), jBtn
      );

      const appsBox = el('div', 'flex flex-col gap-2');
      const ivBox = el('div', 'flex flex-col gap-2');
      body.append(eForm, jForm, el('h3', 'font-title text-title-md', 'Candidate Applications & Pipeline'), appsBox, el('h3', 'font-title text-title-md', 'Scheduled Interviews'), ivBox);

      async function load() {
        const res = await window.TGIApi.adminGetRecruitmentOverview();
        appsBox.textContent = '';
        for (const a of (res.data?.applications || [])) {
          const card = el('div', 'p-3 rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          const left = el('div');
          left.appendChild(el('div', 'font-semibold', `#${a.id} ${a.applicant_name} (${a.applicant_email}) -> ${a.job_title}`));
          left.appendChild(el('div', 'text-light-on-surface-variant', `Eligibility: ${a.eligibility_snapshot?.status || 'OPEN'} • Status: ${a.status}${a.admin_override ? ' • ADMIN OVERRIDE' : ''}`));
          const acts = el('div', 'flex flex-wrap items-center gap-1.5');
          const stSel = makeSelect([
            ['RECEIVED', 'RECEIVED'], ['UNDER_REVIEW', 'UNDER_REVIEW'], ['SHORTLISTED', 'SHORTLISTED'],
            ['INTERVIEW_SCHEDULED', 'INTERVIEW_SCHEDULED'], ['INTERVIEWED', 'INTERVIEWED'],
            ['OFFERED', 'OFFERED'], ['HIRED', 'HIRED'], ['REJECTED', 'REJECTED']
          ], a.status);
          const svBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white font-label', 'Save Status');
          svBtn.type = 'button';
          svBtn.addEventListener('click', async () => {
            const out = await window.TGIApi.adminUpdateRecruitmentApp(a.id, { status: stSel.value, admin_override: true });
            showPortalMsg(out.message);
            await load();
          });
          const ivBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white font-label', 'Schedule Interview');
          ivBtn.type = 'button';
          ivBtn.addEventListener('click', async () => {
            const slot = new Date(Date.now() + 86400_000).toISOString().slice(0, 16).replace('T', ' ');
            const out = await window.TGIApi.adminScheduleInterview({
              application_id: a.id,
              scheduled_at: slot,
              interview_mode: 'ONLINE',
              location_or_link: 'Campus Interview Room / Google Meet'
            });
            showPortalMsg(out.message);
            await load();
          });
          acts.append(stSel, svBtn, ivBtn);
          card.append(left, acts);
          appsBox.appendChild(card);
        }
        if (!(res.data?.applications || []).length) {
          appsBox.appendChild(el('div', 'p-3 rounded border text-[12px] text-light-on-surface-variant', 'No recruitment applications submitted yet.'));
        }

        ivBox.textContent = '';
        for (const iv of (res.data?.interviews || [])) {
          const row = el('div', 'p-2.5 rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[12px]');
          row.appendChild(el('span', '', `#${iv.id} ${iv.candidate_name} • ${iv.interview_mode} @ ${iv.scheduled_at} • ${iv.status}`));
          const doneBtn = el('button', 'px-2.5 py-1 rounded border text-[11px] font-label', 'Mark Completed');
          doneBtn.type = 'button';
          doneBtn.addEventListener('click', async () => {
            const out = await window.TGIApi.adminUpdateInterview(iv.id, { status: 'COMPLETED', scorecard_score: 85 });
            showPortalMsg(out.message);
            await load();
          });
          row.appendChild(doneBtn);
          ivBox.appendChild(row);
        }
      }

      eForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminCreateEmployer({ name: eName.value.trim(), industry: eInd.value.trim(), city: eCity.value.trim() });
          eForm.reset();
          showPortalMsg(out.message);
          await load();
        } catch (err) { showPortalMsg(err.message, true); }
      });

      jForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminCreateJob({
            title: jTitle.value.trim(),
            company: jCompany.value.trim(),
            work_mode: jMode.value,
            location: jLoc.value.trim(),
            salary_pkr: jSal.value.trim(),
            course_id: jCourseId.value ? Number(jCourseId.value) : null,
            description: jDesc.value.trim(),
            eligibility: {
              required_course_ids: jCourseId.value ? [Number(jCourseId.value)] : [],
              required_skills: jSkills.value.split(',').map((s) => s.trim()).filter(Boolean),
              education_level: jEdu.value.trim(),
              min_experience_years: Number(jExp.value || 0),
              work_mode: jMode.value
            }
          });
          jForm.reset();
          showPortalMsg(out.message);
          await load();
        } catch (err) { showPortalMsg(err.message, true); }
      });

      adm.registerLoader('recruitment_hub', load);
    })();

    // ── D. History Logs, Audit Annotations & Archive/Restore Quick Manager ───
    (function mountHistoryAuditPanel() {
      const sec = adm.createPanelShell(
        'history_audit_hub',
        'Audit History, Compliance Notes & Record Archive/Restore',
        'Inspect immutable activity logs, append compliance annotations, and archive/restore courses or user profiles safely.'
      );
      if (!sec) return;
      const body = el('div', 'flex flex-col gap-4');
      sec.appendChild(body);

      const filterRow = el('div', 'flex flex-wrap gap-2');
      const qInp = inp('flex-1', { type: 'search', placeholder: 'Search action, table, or details...' });
      const searchBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-[12px]', 'Filter Logs');
      searchBtn.type = 'button';
      filterRow.append(qInp, searchBtn);

      const logsBox = el('div', 'flex flex-col gap-2 max-h-96 overflow-y-auto');
      body.append(filterRow, logsBox);

      async function load() {
        const res = await window.TGIApi.adminGetHistoryLogs({ q: qInp.value.trim() });
        logsBox.textContent = '';
        for (const l of (res.data?.audit_logs || [])) {
          const card = el('div', 'p-2.5 rounded border border-light-outline-variant flex flex-col gap-1 text-[12px]');
          card.appendChild(el('div', 'font-mono font-semibold', `#${l.id} [${l.action}] ${l.target_table}#${l.target_id} • ${new Date(l.created_at).toLocaleString()}`));
          if (l.details_json) card.appendChild(el('div', 'text-[11px] text-light-on-surface-variant break-all', l.details_json));
          for (const ann of (l.annotations || [])) {
            card.appendChild(el('div', 'pl-2 border-l-2 border-light-secondary text-[11px] text-light-secondary', `Note by ${ann.actor_name}: ${ann.note}`));
          }
          const noteRow = el('div', 'flex gap-1.5 pt-1');
          const nInp = inp('flex-1 px-2 py-1 rounded border text-[11px]', { placeholder: 'Add immutable compliance note...' });
          const nBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white text-[11px] font-label', 'Annotate');
          nBtn.type = 'button';
          nBtn.addEventListener('click', async () => {
            if (!nInp.value.trim()) return;
            const out = await window.TGIApi.adminAnnotateHistoryLog(l.id, nInp.value.trim());
            showPortalMsg(out.message);
            await load();
          });
          noteRow.append(nInp, nBtn);
          card.appendChild(noteRow);
          logsBox.appendChild(card);
        }
      }

      searchBtn.addEventListener('click', () => load().catch((e) => showPortalMsg(e.message, true)));
      adm.registerLoader('history_audit_hub', load);
    })();
  }

  function bootAll() {
    initHeroHydrator();
    initJobsAndInterviews();
    initAuthorizedMediaVault();
    mountAdminExtensions();
  }

  window.addEventListener('tgi:langchange', renderHeroBanner);
  window.addEventListener('tgi:realtime', (ev) => {
    const evt = ev.detail?.event || '';
    if (evt === 'hero:updated') initHeroHydrator();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootAll);
  } else {
    bootAll();
  }
})();
