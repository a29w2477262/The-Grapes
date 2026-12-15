(function () {
  if (window.__TGI_ADMIN_CENTER_INIT) return;
  window.__TGI_ADMIN_CENTER_INIT = true;

  const isAdminPage = window.location.pathname.toLowerCase().includes('/admin-dashboard');
  if (!isAdminPage) return;

  const isMobileAdmin = window.location.pathname.toLowerCase().includes('admin-dashboard-mobile');
  const ADMIN_PERM_LIST = [
    '*', 'dashboard', 'admissions', 'users', 'finance', 'courses',
    'support', 'chat', 'campaigns', 'promotions', 'mobile_api',
    'email_otp', 'backups_updates', 'security_rbac'
  ];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showToast(msg, isError = false) {
    const toast = document.getElementById('wpAdminToast');
    if (!toast) return;
    toast.textContent = String(msg || '');
    toast.className = isError
      ? 'px-4 py-3 rounded-md border border-light-error bg-light-error-container text-light-on-error-container text-body-md font-semibold'
      : 'px-4 py-3 rounded-md border border-success bg-success-container text-on-success-container text-body-md font-semibold';
    toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toast.classList.add('hidden'), 6000);
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });
  }

  function switchAdminTab(targetKey) {
    if (!isMobileAdmin && typeof window.activateAdminTab === 'function') {
      window.activateAdminTab(targetKey);
      return;
    }
    document.querySelectorAll('.admin-nav').forEach((b) => {
      const active = b.getAttribute('data-admin-tab') === targetKey;
      if (isMobileAdmin) {
        b.className = active
          ? 'admin-nav px-2 py-1.5 rounded bg-light-primary text-white text-start'
          : 'admin-nav px-2 py-1.5 rounded bg-light-surface-container-low text-light-on-surface text-start';
      } else {
        b.className = active
          ? 'admin-nav flex items-center justify-between px-3 py-2 rounded bg-light-secondary text-white font-label text-[13px] text-start'
          : 'admin-nav flex items-center justify-between px-3 py-2 rounded text-white/85 hover:bg-white/10 font-label text-[13px] text-start';
      }
    });
    document.querySelectorAll('.admin-panel').forEach((p) => {
      p.classList.add('hidden');
      p.classList.remove('flex');
    });
    const panel = document.getElementById(`admin-panel-${targetKey}`);
    if (panel) {
      panel.classList.remove('hidden');
      panel.classList.add('flex');
    }
  }

  const NEW_ADMIN_TABS = [
    { key: 'dashboard', label: 'Dashboard Overview', icon: 'dashboard', group: 'core', rbac: 'dashboard' },
    { key: 'hero_cms', label: 'Hero Slider & Banners', icon: 'view_carousel', group: 'core', rbac: 'hero' },
    { key: 'media_acl_hub', label: 'Media, Lectures & ACL', icon: 'perm_media', group: 'media_acl', rbac: 'media' },
    { key: 'recruitment_hub', label: 'Jobs, Employers & Interviews', icon: 'work', group: 'recruitment', rbac: 'jobs' },
    { key: 'history_audit_hub', label: 'History & Audit Log', icon: 'history', group: 'history_audit', rbac: 'history' },
    { key: 'services', label: 'Credit Services & Billing', icon: 'auto_awesome', group: 'academics', rbac: 'services' },
    { key: 'live_chat', label: 'Live Chat, WhatsApp & Bot', icon: 'forum', group: 'students_ops', rbac: 'chat' },
    { key: 'announcements_bar', label: 'Announcement Bars', i18n: 'admNavAnnouncements', icon: 'campaign', group: 'promotions', rbac: 'campaigns' },
    { key: 'promotions_coupons', label: 'Promotions & Coupons', i18n: 'admNavPromotions', icon: 'local_offer', group: 'promotions', rbac: 'promotions' },
    { key: 'popups_center', label: 'Popup Messages', i18n: 'admNavPopups', icon: 'web_asset', group: 'promotions', rbac: 'campaigns' },
    { key: 'dash_config', label: 'Role Dashboards', i18n: 'admNavDashConfig', icon: 'dashboard_customize', group: 'system_api', rbac: 'rbac' },
    { key: 'mobile_api', label: 'Mobile API & Devices', i18n: 'admNavMobileApi', icon: 'api', group: 'system_api', rbac: 'mobile_api' },
    { key: 'email_otp', label: 'Email SMTP & OTP', i18n: 'admNavEmailOtp', icon: 'mark_email_read', group: 'system_api', rbac: 'email_otp' },
    { key: 'backups_center', label: 'Backup & Restore', i18n: 'admNavBackups', icon: 'backup', group: 'system_api', rbac: 'backups' },
    { key: 'updates_center', label: 'Safe Updates & SQL', i18n: 'admNavUpdates', icon: 'system_update_alt', group: 'system_api', rbac: 'updates' },
    { key: 'rbac_security', label: 'Admin RBAC & Security', i18n: 'admNavRbacSecurity', icon: 'admin_panel_settings', group: 'others_ops', rbac: 'rbac' }
  ];

  const TAB_RBAC_MAP = {
    dashboard: 'dashboard', hero_cms: 'hero', customize: 'updates', sitekit: 'updates', seoads: 'updates',
    verifications: 'students', students: 'students', student_rules: 'students', tickets: 'support', inquiries: 'support', live_chat: 'chat',
    faculty: 'teachers', teacher_health: 'teachers', teacher_appeals: 'teachers',
    agents: 'agents', agent_rules: 'agents',
    users: 'users', rbac_security: 'rbac',
    recruitment_hub: 'jobs',
    pricing: 'courses', payments: 'finance', upcoming: 'courses', services: 'services',
    media_acl_hub: 'media', lectures: 'lectures',
    packcontrols: 'seminars',
    announcements_bar: 'campaigns', promotions_coupons: 'promotions', popups_center: 'campaigns',
    history_audit_hub: 'history', exports: 'exports',
    mobile_api: 'mobile_api', email_otp: 'email_otp', dash_config: 'rbac', referrals: 'campaigns', backups_center: 'backups', updates_center: 'updates', profile: 'dashboard'
  };

  const PANEL_LOADERS = new Map();
  let sidebarPrefs = {};
  let currentAdminPerms = ['*'];

  function adminHasPerm(mod) {
    if (!mod || currentAdminPerms.includes('*')) return true;
    if (currentAdminPerms.includes(mod) || currentAdminPerms.includes(`${mod}:*`) || currentAdminPerms.includes(`${mod}:view`)) return true;
    const aliases = {
      students: 'users', teachers: 'users', agents: 'users', others: 'users',
      employers: 'jobs', candidates: 'jobs', interviews: 'jobs',
      lectures: 'media', announcements_bar: 'campaigns', popups_center: 'campaigns', hero: 'campaigns'
    };
    const parent = aliases[mod];
    if (parent && (currentAdminPerms.includes(parent) || currentAdminPerms.includes(`${parent}:view`))) return true;
    return false;
  }

  function saveSidebarPrefsDebounced(nextState) {
    sidebarPrefs = { ...sidebarPrefs, ...nextState };
    try { localStorage.setItem('tgi_admin_sidebar_groups', JSON.stringify(sidebarPrefs)); } catch {}
    clearTimeout(saveSidebarPrefsDebounced._t);
    saveSidebarPrefsDebounced._t = setTimeout(() => {
      if (window.TGIApi?.adminUpdateUiPreferences) {
        window.TGIApi.adminUpdateUiPreferences({ admin_sidebar_state: sidebarPrefs }).catch(() => {});
      }
    }, 450);
  }

  function buildSidebarAndNavigation() {
    try {
      const saved = localStorage.getItem('tgi_admin_sidebar_groups');
      if (saved) sidebarPrefs = JSON.parse(saved);
    } catch {}

    const nav = isMobileAdmin
      ? document.querySelector('nav[aria-label="Admin Mobile Sections"]')
      : document.querySelector('#wpAdminSidebar nav');
    if (!nav) return;

    const existingButtons = Array.from(nav.querySelectorAll('button.admin-nav[data-admin-tab]'));
    const btnByTab = new Map(existingButtons.map((b) => [b.getAttribute('data-admin-tab'), b]));

    for (const def of NEW_ADMIN_TABS) {
      if (btnByTab.has(def.key)) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-admin-tab', def.key);
      if (isMobileAdmin) {
        btn.className = 'admin-nav px-2 py-1.5 rounded bg-light-surface-container-low text-light-on-surface text-start text-[12px]';
        btn.textContent = def.label;
      } else {
        btn.className = 'admin-nav flex items-center justify-between px-3 py-2 rounded text-white/85 hover:bg-white/10 font-label text-[13px] text-start';
        const inner = el('span', 'flex items-center gap-2.5');
        const ic = el('span', 'material-symbols-outlined text-[18px]', def.icon);
        ic.setAttribute('aria-hidden', 'true');
        const lbl = el('span', '', def.label);
        if (def.i18n) lbl.setAttribute('data-i18n', def.i18n);
        inner.append(ic, lbl);
        btn.appendChild(inner);
      }
      if (def.i18n) btn.setAttribute('data-i18n', def.i18n);
      btnByTab.set(def.key, btn);
    }

    const groups = [
      { id: 'core', title: 'Overview & Hero CMS', defaultOpen: true, keys: ['dashboard', 'hero_cms', 'customize', 'sitekit', 'seoads'] },
      { id: 'students_ops', title: 'Students & Support', defaultOpen: true, keys: ['verifications', 'students', 'student_rules', 'tickets', 'live_chat', 'inquiries'] },
      { id: 'teachers_ops', title: 'Teachers & Faculty', defaultOpen: false, keys: ['faculty', 'teacher_health', 'teacher_appeals'] },
      { id: 'agents_ops', title: 'Agents & Partners', defaultOpen: false, keys: ['agents', 'agent_rules'] },
      { id: 'others_ops', title: 'All Users & RBAC', defaultOpen: false, keys: ['users', 'rbac_security'] },
      { id: 'recruitment', title: 'Jobs & Recruitment', defaultOpen: true, keys: ['recruitment_hub'] },
      { id: 'academics', title: 'Courses & Services', defaultOpen: true, keys: ['pricing', 'services', 'payments', 'upcoming'] },
      { id: 'media_acl', title: 'Media & Lectures & ACL', defaultOpen: true, keys: ['media_acl_hub', 'lectures'] },
      { id: 'engagement', title: 'Seminars, CRM & Policies', defaultOpen: false, keys: ['packcontrols'] },
      { id: 'promotions', title: 'Promotions & Campaigns', defaultOpen: true, keys: ['announcements_bar', 'promotions_coupons', 'popups_center'] },
      { id: 'history_audit', title: 'History, Audit & Exports', defaultOpen: false, keys: ['history_audit_hub', 'exports'] },
      { id: 'system_api', title: 'Email/SMTP, API & Backups', defaultOpen: true, keys: ['email_otp', 'mobile_api', 'dash_config', 'referrals', 'backups_center', 'updates_center', 'profile'] }
    ];

    const assignedKeys = new Set(groups.flatMap((g) => g.keys));
    for (const k of btnByTab.keys()) {
      if (!assignedKeys.has(k)) groups[groups.length - 1].keys.push(k);
    }

    const searchWrap = el('div', isMobileAdmin ? 'col-span-full flex flex-col gap-1.5 pb-2 border-b border-light-outline-variant' : 'flex flex-col gap-1.5 pb-2 mb-1 border-b border-white/15');
    const searchInput = inp(
      isMobileAdmin
        ? 'w-full px-2.5 py-1.5 rounded border border-light-outline-variant bg-white text-[12px] text-light-on-surface'
        : 'w-full px-2.5 py-1.5 rounded bg-white/10 border border-white/20 text-white placeholder:text-white/60 text-[12px]',
      { type: 'search', placeholder: 'Search admin sections...' }
    );
    searchInput.setAttribute('aria-label', 'Filter admin navigation sections');

    const toggleAllRow = el('div', 'flex items-center justify-between gap-2 text-[11px]');
    const expandAllBtn = el('button', isMobileAdmin ? 'text-light-primary underline font-label' : 'text-white/75 hover:text-white underline font-label', 'Expand All');
    expandAllBtn.type = 'button';
    const collapseAllBtn = el('button', isMobileAdmin ? 'text-light-primary underline font-label' : 'text-white/75 hover:text-white underline font-label', 'Collapse All');
    collapseAllBtn.type = 'button';
    toggleAllRow.append(expandAllBtn, collapseAllBtn);
    searchWrap.append(searchInput, toggleAllRow);

    nav.textContent = '';
    nav.appendChild(searchWrap);

    const groupEntries = [];
    for (const grp of groups) {
      const wrap = el('div', isMobileAdmin ? 'col-span-full flex flex-col gap-1 border-b border-light-outline-variant pb-2' : 'flex flex-col gap-0.5 border-b border-white/10 pb-2 mb-1');
      const isOpen = sidebarPrefs[grp.id] !== undefined ? Boolean(sidebarPrefs[grp.id]) : grp.defaultOpen;

      const hdr = el(
        'button',
        isMobileAdmin
          ? 'w-full flex items-center justify-between px-2 py-1.5 text-[11px] uppercase tracking-wider text-light-on-surface-variant font-label font-semibold text-start rounded hover:bg-light-surface-container-low'
          : 'w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] uppercase tracking-wider text-white/75 hover:text-white font-label text-start rounded hover:bg-white/5'
      );
      hdr.type = 'button';
      hdr.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      hdr.setAttribute('aria-controls', `adm-grp-${grp.id}`);

      const titleSpan = el('span', 'flex items-center gap-1.5');
      titleSpan.appendChild(el('span', '', grp.title));
      const countBadge = el('span', isMobileAdmin ? 'text-[10px] opacity-70' : 'text-[10px] text-white/50', `(${grp.keys.length})`);
      titleSpan.appendChild(countBadge);

      const arrow = el('span', 'material-symbols-outlined text-[16px]', isOpen ? 'expand_less' : 'expand_more');
      arrow.setAttribute('aria-hidden', 'true');
      hdr.append(titleSpan, arrow);

      const body = el(
        'div',
        isMobileAdmin
          ? (isOpen ? 'grid grid-cols-2 gap-1.5 pt-1' : 'hidden grid-cols-2 gap-1.5 pt-1')
          : (isOpen ? 'flex flex-col gap-1' : 'hidden flex-col gap-1')
      );
      body.id = `adm-grp-${grp.id}`;

      const setGroupOpen = (opening, persist = true) => {
        body.classList.toggle('hidden', !opening);
        if (isMobileAdmin) {
          body.classList.toggle('grid', opening);
        } else {
          body.classList.toggle('flex', opening);
        }
        hdr.setAttribute('aria-expanded', opening ? 'true' : 'false');
        arrow.textContent = opening ? 'expand_less' : 'expand_more';
        if (persist) saveSidebarPrefsDebounced({ [grp.id]: opening });
      };

      hdr.addEventListener('click', () => {
        setGroupOpen(body.classList.contains('hidden'), true);
      });

      const groupBtns = [];
      for (const k of grp.keys) {
        const btn = btnByTab.get(k);
        if (!btn) continue;
        btn.setAttribute('data-rbac-module', TAB_RBAC_MAP[k] || 'dashboard');
        if (!btn.dataset.tgiBound) {
          btn.dataset.tgiBound = '1';
          btn.addEventListener('click', () => {
            switchAdminTab(k);
            const loader = PANEL_LOADERS.get(k);
            if (loader) loader().catch((e) => {
              if (e && e.isForbidden) showToast(e.message, true);
            });
            if (!isMobileAdmin && window.innerWidth < 768) {
              document.getElementById('wpAdminSidebar')?.classList.add('hidden');
            }
          });
        }
        body.appendChild(btn);
        groupBtns.push(btn);
      }

      if (groupBtns.length) {
        wrap.append(hdr, body);
        nav.appendChild(wrap);
        groupEntries.push({ grp, wrap, countBadge, body, setGroupOpen, groupBtns });
      }
    }

    expandAllBtn.addEventListener('click', () => {
      const next = {};
      groupEntries.forEach((ge) => {
        ge.setGroupOpen(true, false);
        next[ge.grp.id] = true;
      });
      saveSidebarPrefsDebounced(next);
    });
    collapseAllBtn.addEventListener('click', () => {
      const next = {};
      groupEntries.forEach((ge) => {
        ge.setGroupOpen(false, false);
        next[ge.grp.id] = false;
      });
      saveSidebarPrefsDebounced(next);
    });

    searchInput.addEventListener('input', () => {
      const q = searchInput.value.trim().toLowerCase();
      for (const ge of groupEntries) {
        let visibleCount = 0;
        for (const btn of ge.groupBtns) {
          const allowed = adminHasPerm(btn.getAttribute('data-rbac-module'));
          const text = `${btn.textContent || ''} ${btn.getAttribute('data-admin-tab') || ''}`.toLowerCase();
          const match = allowed && (!q || text.includes(q) || ge.grp.title.toLowerCase().includes(q));
          btn.classList.toggle('hidden', !match);
          if (match) visibleCount += 1;
        }
        ge.countBadge.textContent = `(${visibleCount})`;
        ge.wrap.classList.toggle('hidden', visibleCount === 0);
        if (q && visibleCount > 0) ge.setGroupOpen(true, false);
      }
    });

    if (window.TGIApi?.adminGetUiPreferences) {
      window.TGIApi.adminGetUiPreferences().then((res) => {
        const remote = res.data?.admin_sidebar_state;
        const perms = res.data?.permissions;
        if (Array.isArray(perms)) {
          currentAdminPerms = perms;
          for (const ge of groupEntries) {
            let visibleCount = 0;
            for (const btn of ge.groupBtns) {
              const allowed = adminHasPerm(btn.getAttribute('data-rbac-module'));
              btn.classList.toggle('hidden', !allowed);
              if (allowed) visibleCount += 1;
            }
            ge.countBadge.textContent = `(${visibleCount})`;
            ge.wrap.classList.toggle('hidden', visibleCount === 0);
          }
        }
        if (remote && typeof remote === 'object' && Object.keys(remote).length > 0) {
          sidebarPrefs = { ...sidebarPrefs, ...remote };
          for (const ge of groupEntries) {
            if (remote[ge.grp.id] !== undefined) ge.setGroupOpen(Boolean(remote[ge.grp.id]), false);
          }
        }
      }).catch(() => {});
    }
  }

  function createPanelShell(key, titleText, subtitleText) {
    const main = document.querySelector('main');
    if (!main) return null;
    let sec = document.getElementById(`admin-panel-${key}`);
    if (sec) return sec;
    sec = el('section', 'admin-panel hidden bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-4 md:p-5 flex-col gap-5');
    sec.id = `admin-panel-${key}`;
    const hdr = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-3');
    const left = el('div');
    left.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', titleText));
    if (subtitleText) left.appendChild(el('p', 'text-body-md text-light-on-surface-variant', subtitleText));
    const refreshBtn = el('button', 'px-3 py-1.5 rounded border border-light-outline-variant bg-light-surface-container-low font-label text-label-sm hover:bg-light-surface-container', 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => {
      const loader = PANEL_LOADERS.get(key);
      if (loader) loader().catch((e) => showToast(e.message, true));
    });
    hdr.append(left, refreshBtn);
    sec.appendChild(hdr);
    main.appendChild(sec);
    return sec;
  }

  function inp(cls, opts = {}) {
    const node = document.createElement(opts.tag || 'input');
    if (node.tagName === 'INPUT') node.type = opts.type || 'text';
    if (opts.placeholder) node.placeholder = opts.placeholder;
    if (opts.value !== undefined) node.value = opts.value;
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
      o.value = val;
      o.textContent = txt;
      if (String(val) === String(currentVal)) o.selected = true;
      s.appendChild(o);
    }
    return s;
  }

  function makeCheckbox(text, checked = false) {
    const lbl = el('label', 'inline-flex items-center gap-2 text-[13px] font-label cursor-pointer');
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = Boolean(checked);
    c.className = 'rounded text-light-primary';
    lbl.append(c, el('span', '', text));
    return { wrap: lbl, input: c };
  }

  // ── 1. ANNOUNCEMENT BAR MANAGER ─────────────────────────────────────────────
  function mountAnnouncementsPanel() {
    const sec = createPanelShell(
      'announcements_bar',
      'Website Announcement Bars & Live Ticker',
      'Publish top announcement strips with custom colors, scrolling ticker speed, audience targeting, and schedules.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-4');
    sec.appendChild(body);

    const form = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
    const fTitle = inp('', { placeholder: 'Headline (EN) *' });
    const fTitleUr = inp('', { placeholder: 'عنوان (Urdu optional)', dir: 'rtl' });
    const fIcon = makeSelect([
      ['campaign', 'Campaign Megaphone'],
      ['local_offer', 'Offer Tag'],
      ['school', 'Admissions / School'],
      ['celebration', 'Celebration'],
      ['warning', 'Notice / Warning'],
      ['verified', 'Verified Update']
    ], 'campaign');
    const fMsg = inp('md:col-span-2', { placeholder: 'Announcement text (EN) *' });
    const fMsgUr = inp('', { placeholder: 'پیغام (Urdu optional)', dir: 'rtl' });
    const fCtaText = inp('', { placeholder: 'CTA Button Label (e.g. Enroll Now)' });
    const fCtaTextUr = inp('', { placeholder: 'بٹن اردو', dir: 'rtl' });
    const fCtaUrl = inp('', { placeholder: 'CTA Link (/admissions-registration/AdmissionsRegistration.html)' });
    const fBg = inp('w-full h-9 rounded border p-0.5', { type: 'color', value: '#14213D' });
    const fText = inp('w-full h-9 rounded border p-0.5', { type: 'color', value: '#FFFFFF' });
    const fFontPx = inp('', { type: 'number', min: 11, max: 20, value: 13 });
    const fSpeed = inp('', { type: 'number', min: 8, max: 60, value: 18 });
    const fPageScope = inp('', { value: 'ALL', placeholder: 'ALL or /home,/student-dashboard' });
    const fPriority = inp('', { type: 'number', min: 1, max: 999, value: 10 });
    const fStarts = inp('', { type: 'datetime-local' });
    const fEnds = inp('', { type: 'datetime-local' });
    const scrollChk = makeCheckbox('Enable Scrolling Ticker', true);
    const audAll = makeCheckbox('ALL', true);
    const audPublic = makeCheckbox('PUBLIC', false);
    const audStudent = makeCheckbox('STUDENT', false);
    const audAgent = makeCheckbox('AGENT', false);
    const audFaculty = makeCheckbox('FACULTY', false);

    const audBox = el('div', 'md:col-span-3 flex flex-wrap items-center gap-4 pt-1');
    audBox.append(el('span', 'text-[12px] font-semibold', 'Target Audiences:'), audAll.wrap, audPublic.wrap, audStudent.wrap, audAgent.wrap, audFaculty.wrap, scrollChk.wrap);

    let editingBarId = null;
    const actionRow = el('div', 'md:col-span-3 flex flex-wrap items-center gap-3');
    const submitBtn = el('button', 'flex-1 min-w-[200px] py-2.5 px-4 rounded bg-light-primary text-white font-label text-label-sm', '+ Publish Announcement Bar');
    submitBtn.type = 'submit';
    const cancelEditBtn = el('button', 'hidden py-2.5 px-4 rounded border border-light-outline-variant bg-white font-label text-label-sm', 'Cancel Edit');
    cancelEditBtn.type = 'button';
    const previewLink = el('a', 'py-2.5 px-4 rounded border border-light-outline-variant text-light-primary font-label text-label-sm whitespace-nowrap', 'Preview Public Site ↗');
    previewLink.href = '../home/Home.html';
    previewLink.target = '_blank';
    previewLink.rel = 'noopener noreferrer';
    actionRow.append(submitBtn, cancelEditBtn, previewLink);

    function resetAnnouncementForm() {
      editingBarId = null;
      form.reset();
      fBg.value = '#14213D';
      fText.value = '#FFFFFF';
      fFontPx.value = '13';
      fSpeed.value = '18';
      fPageScope.value = 'ALL';
      fPriority.value = '10';
      audAll.input.checked = true;
      audPublic.input.checked = false;
      audStudent.input.checked = false;
      audAgent.input.checked = false;
      audFaculty.input.checked = false;
      scrollChk.input.checked = true;
      submitBtn.textContent = '+ Publish Announcement Bar';
      cancelEditBtn.classList.add('hidden');
    }

    function toDatetimeLocalVal(isoStr) {
      if (!isoStr) return '';
      const d = new Date(isoStr);
      if (!Number.isFinite(d.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    cancelEditBtn.addEventListener('click', resetAnnouncementForm);

    form.append(
      labeled('Headline (EN) *', fTitle),
      labeled('Headline (UR)', fTitleUr),
      labeled('Icon', fIcon),
      labeled('Message (EN) *', fMsg),
      labeled('Message (UR)', fMsgUr),
      labeled('CTA Label (EN)', fCtaText),
      labeled('CTA Label (UR)', fCtaTextUr),
      labeled('CTA Link URL', fCtaUrl),
      labeled('Background Color', fBg),
      labeled('Text Color', fText),
      labeled('Font Size (px)', fFontPx),
      labeled('Scroll Speed (sec)', fSpeed),
      labeled('Page Scope', fPageScope),
      labeled('Priority Order', fPriority),
      labeled('Starts At (Optional)', fStarts),
      labeled('Ends At (Optional)', fEnds),
      audBox,
      actionRow
    );

    const listBox = el('div', 'flex flex-col gap-2');
    body.append(form, listBox);

    async function load() {
      const res = await window.TGIApi.adminListAnnouncementBars();
      listBox.textContent = '';
      const bars = res.data?.bars || [];
      if (!bars.length) {
        listBox.appendChild(el('div', 'p-4 rounded border border-light-outline-variant text-[13px] text-light-on-surface-variant', 'No announcement bars configured yet.'));
        return;
      }
      for (const b of bars) {
        const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant flex flex-wrap items-center justify-between gap-3');
        const info = el('div', 'min-w-0 flex-1');
        const preview = el('div', 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-semibold mb-1');
        preview.style.backgroundColor = b.bg_color || '#14213D';
        preview.style.color = b.text_color || '#FFFFFF';
        preview.textContent = `${b.title}: ${b.message}`;
        info.appendChild(preview);
        info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Audiences: ${(b.audiences || ['ALL']).join(', ')} • Pages: ${b.page_scope || 'ALL'} • Ticker: ${b.scrolling_enabled ? `${b.scroll_speed_sec}s` : 'Static'} • Status: ${b.is_active ? 'Active' : 'Paused'}`));
        const actions = el('div', 'flex items-center gap-2 shrink-0');
        const editBtn = el('button', 'px-2.5 py-1 rounded text-[12px] font-label bg-light-primary text-white', 'Edit');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => {
          editingBarId = b.id;
          fTitle.value = b.title || '';
          fTitleUr.value = b.title_ur || '';
          fIcon.value = b.icon_name || 'campaign';
          fMsg.value = b.message || '';
          fMsgUr.value = b.message_ur || '';
          fCtaText.value = b.cta_text || '';
          fCtaTextUr.value = b.cta_text_ur || '';
          fCtaUrl.value = b.cta_url || '';
          fBg.value = /^#[0-9A-Fa-f]{6}$/.test(b.bg_color || '') ? b.bg_color : '#14213D';
          fText.value = /^#[0-9A-Fa-f]{6}$/.test(b.text_color || '') ? b.text_color : '#FFFFFF';
          fFontPx.value = String(b.font_size_px || 13);
          fSpeed.value = String(b.scroll_speed_sec || 18);
          fPageScope.value = b.page_scope || 'ALL';
          fPriority.value = String(b.priority || 10);
          fStarts.value = toDatetimeLocalVal(b.starts_at);
          fEnds.value = toDatetimeLocalVal(b.ends_at);
          scrollChk.input.checked = Boolean(b.scrolling_enabled);
          const audSet = new Set((b.audiences || ['ALL']).map((x) => String(x).toUpperCase()));
          audAll.input.checked = audSet.has('ALL');
          audPublic.input.checked = audSet.has('PUBLIC');
          audStudent.input.checked = audSet.has('STUDENT');
          audAgent.input.checked = audSet.has('AGENT');
          audFaculty.input.checked = audSet.has('FACULTY');
          submitBtn.textContent = 'Save Announcement Bar Changes';
          cancelEditBtn.classList.remove('hidden');
          form.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        const tog = el('button', 'px-2.5 py-1 rounded text-[12px] font-label border border-light-outline-variant', b.is_active ? 'Pause' : 'Activate');
        tog.type = 'button';
        tog.addEventListener('click', async () => {
          try {
            await window.TGIApi.adminUpdateAnnouncementBar(b.id, { is_active: !b.is_active });
            showToast('Announcement bar updated live on public site.');
            await load();
          } catch (err) { showToast(err.message, true); }
        });
        const del = el('button', 'px-2.5 py-1 rounded text-[12px] font-label bg-light-error-container text-light-on-error-container', 'Delete');
        del.type = 'button';
        del.addEventListener('click', async () => {
          try {
            if (editingBarId === b.id) resetAnnouncementForm();
            await window.TGIApi.adminDeleteAnnouncementBar(b.id);
            showToast('Announcement bar deleted.');
            await load();
          } catch (err) { showToast(err.message, true); }
        });
        actions.append(editBtn, tog, del);
        card.append(info, actions);
        listBox.appendChild(card);
      }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const audiences = [];
        if (audAll.input.checked) audiences.push('ALL');
        if (audPublic.input.checked) audiences.push('PUBLIC');
        if (audStudent.input.checked) audiences.push('STUDENT');
        if (audAgent.input.checked) audiences.push('AGENT');
        if (audFaculty.input.checked) audiences.push('FACULTY');
        const payload = {
          title: fTitle.value.trim(),
          title_ur: fTitleUr.value.trim(),
          message: fMsg.value.trim(),
          message_ur: fMsgUr.value.trim(),
          cta_text: fCtaText.value.trim(),
          cta_text_ur: fCtaTextUr.value.trim(),
          cta_url: fCtaUrl.value.trim(),
          icon_name: fIcon.value,
          bg_color: fBg.value,
          text_color: fText.value,
          font_size_px: Number(fFontPx.value || 13),
          scrolling_enabled: scrollChk.input.checked,
          scroll_speed_sec: Number(fSpeed.value || 18),
          audiences: audiences.length ? audiences : ['ALL'],
          page_scope: fPageScope.value.trim() || 'ALL',
          priority: Number(fPriority.value || 10),
          starts_at: fStarts.value ? new Date(fStarts.value).toISOString() : null,
          ends_at: fEnds.value ? new Date(fEnds.value).toISOString() : null
        };
        const out = editingBarId
          ? await window.TGIApi.adminUpdateAnnouncementBar(editingBarId, payload)
          : await window.TGIApi.adminCreateAnnouncementBar(payload);
        resetAnnouncementForm();
        showToast(out.message || 'Announcement bar saved live.');
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('announcements_bar', load);
  }

  // ── 2. PROMOTIONS & COUPONS MANAGER ─────────────────────────────────────────
  function mountPromotionsPanel() {
    const sec = createPanelShell(
      'promotions_coupons',
      'Promotions, Tuition Coupons & Agent Bonus Offers',
      'Configure percentage or fixed PKR promo codes with server-enforced eligibility isolation, limits, and schedules.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-4');
    sec.appendChild(body);

    const form = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
    const pCode = inp('', { placeholder: 'Code e.g. GRAPES20 *' });
    const pTitle = inp('', { placeholder: 'Offer Title (EN) *' });
    const pTitleUr = inp('', { placeholder: 'عنوان (Urdu optional)', dir: 'rtl' });
    const pType = makeSelect([
      ['COURSE_DISCOUNT', 'Course Tuition Discount'],
      ['SERVICE_DISCOUNT', 'Credit Service Discount'],
      ['REGISTRATION_OFFER', 'Registration Offer'],
      ['AGENT_BONUS', 'Agent Bonus (Hidden from Students)']
    ], 'COURSE_DISCOUNT');
    const pKind = makeSelect([
      ['PERCENT', 'Percentage (%)'],
      ['FIXED_PKR', 'Fixed PKR Amount']
    ], 'PERCENT');
    const pVal = inp('', { type: 'number', min: 1, value: 15 });
    const pMax = inp('', { type: 'number', min: 0, placeholder: 'Optional Max Cap PKR' });
    const pMin = inp('', { type: 'number', min: 0, value: 0 });
    const pRole = makeSelect([
      ['ALL', 'All Eligible Roles'],
      ['STUDENT', 'Students Only'],
      ['AGENT', 'Agents Only'],
      ['PUBLIC', 'Public Visitors']
    ], 'STUDENT');
    const pLimit = inp('', { type: 'number', min: 1, placeholder: 'Total Usage Cap (blank = unlimited)' });
    const pEnds = inp('', { type: 'datetime-local' });
    const pBanner = inp('md:col-span-2', { placeholder: 'Promo Banner Text (optional)' });
    const submitBtn = el('button', 'md:col-span-3 py-2.5 rounded bg-light-primary text-white font-label text-label-sm', '+ Create Promotion Code');
    submitBtn.type = 'submit';

    form.append(
      labeled('Promo Code *', pCode),
      labeled('Title (EN) *', pTitle),
      labeled('Title (UR)', pTitleUr),
      labeled('Promotion Type', pType),
      labeled('Discount Kind', pKind),
      labeled('Discount Value', pVal),
      labeled('Max Discount Cap (PKR)', pMax),
      labeled('Minimum Order Spend (PKR)', pMin),
      labeled('Eligible Role', pRole),
      labeled('Global Usage Limit', pLimit),
      labeled('Expires At (Optional)', pEnds),
      labeled('Banner Caption', pBanner),
      submitBtn
    );

    // Server Coupon Tester
    const testerBox = el('div', 'p-3.5 rounded-md border border-light-outline-variant flex flex-wrap items-end gap-2 bg-white');
    const tCode = inp('', { placeholder: 'Test Promo Code' });
    const tAmt = inp('', { type: 'number', min: 0, value: 15000 });
    const tRole = makeSelect([['STUDENT', 'As Student'], ['AGENT', 'As Agent']], 'STUDENT');
    const tBtn = el('button', 'px-3.5 py-2 rounded bg-light-secondary text-white font-label text-label-sm', 'Test Coupon Calculation');
    tBtn.type = 'button';
    const tOut = el('div', 'w-full text-[13px] text-light-on-surface-variant');
    tBtn.addEventListener('click', async () => {
      try {
        const res = await window.TGIApi.evaluatePromo({
          promo_code: tCode.value.trim(),
          amount_pkr: Number(tAmt.value || 0),
          role: tRole.value
        });
        tOut.className = 'w-full text-[13px] font-semibold text-success';
        tOut.textContent = `${res.message} | Original: Rs. ${res.data.original_pkr.toLocaleString()} -> Net: Rs. ${res.data.net_payable_pkr.toLocaleString()}`;
      } catch (err) {
        tOut.className = 'w-full text-[13px] font-semibold text-light-error';
        tOut.textContent = err.message;
      }
    });
    testerBox.append(labeled('Coupon Code', tCode), labeled('Base Fee (PKR)', tAmt), labeled('Role Simulation', tRole), tBtn, tOut);

    const listBox = el('div', 'flex flex-col gap-2');
    body.append(form, testerBox, listBox);

    async function load() {
      const res = await window.TGIApi.adminListPromotions();
      listBox.textContent = '';
      const promos = res.data?.promotions || [];
      if (!promos.length) {
        listBox.appendChild(el('div', 'p-4 rounded border border-light-outline-variant text-[13px] text-light-on-surface-variant', 'No promotional coupon codes created yet.'));
        return;
      }
      for (const p of promos) {
        const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant flex flex-wrap items-center justify-between gap-3');
        const info = el('div');
        info.appendChild(el('div', 'font-mono font-bold text-[14px] text-light-primary', `${p.promo_code} — ${p.title} (${p.discount_kind === 'PERCENT' ? `${p.discount_value}%` : `Rs. ${p.discount_value}`})`));
        info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Type: ${p.promo_type} • Role: ${p.eligible_role} • Min Spend: Rs. ${Number(p.min_spend_pkr || 0).toLocaleString()} • Used: ${p.used_count || 0}${p.usage_limit ? `/${p.usage_limit}` : ''} • ${p.is_archived ? 'Archived' : p.is_active ? 'Active' : 'Paused'}`));
        const actions = el('div', 'flex items-center gap-2');
        const tog = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[12px] font-label', p.is_active ? 'Pause' : 'Activate');
        tog.type = 'button';
        tog.addEventListener('click', async () => {
          await window.TGIApi.adminUpdatePromotion(p.id, { is_active: !p.is_active });
          showToast(`Promotion ${p.promo_code} updated.`);
          await load();
        });
        const archBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[12px] font-label', p.is_archived ? 'Restore' : 'Archive');
        archBtn.type = 'button';
        archBtn.addEventListener('click', async () => {
          const out = p.is_archived
            ? await window.TGIApi.adminRestorePromotion(p.id)
            : await window.TGIApi.adminArchivePromotion(p.id);
          showToast(out.message);
          await load();
        });
        const del = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Delete');
        del.type = 'button';
        del.addEventListener('click', async () => {
          await window.TGIApi.adminDeletePromotion(p.id);
          showToast(`Promotion ${p.promo_code} deleted.`);
          await load();
        });
        actions.append(tog, archBtn, del);
        card.append(info, actions);
        listBox.appendChild(card);
      }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreatePromotion({
          promo_code: pCode.value.trim().toUpperCase(),
          title: pTitle.value.trim(),
          title_ur: pTitleUr.value.trim(),
          promo_type: pType.value,
          discount_kind: pKind.value,
          discount_value: Number(pVal.value || 10),
          max_discount_pkr: pMax.value ? Number(pMax.value) : null,
          min_spend_pkr: Number(pMin.value || 0),
          eligible_role: pRole.value,
          usage_limit: pLimit.value ? Number(pLimit.value) : null,
          ends_at: pEnds.value ? new Date(pEnds.value).toISOString() : null,
          banner_text: pBanner.value.trim()
        });
        form.reset();
        pVal.value = '15';
        pMin.value = '0';
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('promotions_coupons', load);
  }

  // ── 3. POPUP MESSAGES MANAGER ───────────────────────────────────────────────
  function mountPopupsPanel() {
    const sec = createPanelShell(
      'popups_center',
      'Popup Messages & Live Campaign Modals',
      'Display targeted modal or corner announcements with image uploads, delay rules, frequency caps, and instant preview.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-4');
    sec.appendChild(body);

    const form = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
    const mTitle = inp('', { placeholder: 'Popup Title (EN) *' });
    const mTitleUr = inp('', { placeholder: 'عنوان (Urdu optional)', dir: 'rtl' });
    const mPos = makeSelect([
      ['CENTER', 'Center Modal'],
      ['BOTTOM_RIGHT', 'Bottom Right Toast'],
      ['BOTTOM_LEFT', 'Bottom Left Toast'],
      ['TOP_CENTER', 'Top Center Banner']
    ], 'CENTER');
    const mBody = inp('md:col-span-2', { tag: 'textarea', rows: 2, placeholder: 'Popup Message Content (EN) *' });
    const mBodyUr = inp('', { tag: 'textarea', rows: 2, placeholder: 'پیغام (Urdu optional)', dir: 'rtl' });
    const mImgUrl = inp('', { placeholder: '/uploads/banner.png or https://...' });
    const mImgFile = inp('', { type: 'file' });
    mImgFile.accept = 'image/png,image/jpeg,image/webp';
    const upImgBtn = el('button', 'px-3 py-2 rounded bg-light-secondary text-white font-label text-label-sm', 'Upload Banner');
    upImgBtn.type = 'button';
    upImgBtn.addEventListener('click', async () => {
      const f = mImgFile.files?.[0];
      if (!f) return showToast('Select an image file first.', true);
      try {
        const b64 = await readFileAsBase64(f);
        const up = await window.TGIApi.adminUploadFile(f.name, b64);
        mImgUrl.value = up.data.file_url;
        showToast('Popup banner uploaded.');
      } catch (err) { showToast(err.message, true); }
    });
    const mCtaText = inp('', { placeholder: 'CTA Button (e.g. Apply Now)' });
    const mCtaTextUr = inp('', { placeholder: 'CTA اردو', dir: 'rtl' });
    const mCtaUrl = inp('', { placeholder: 'CTA Target URL' });
    const mWidth = inp('', { type: 'number', min: 280, max: 820, value: 480 });
    const mDelay = inp('', { type: 'number', min: 0, max: 120, value: 1 });
    const mFreq = makeSelect([
      ['ONCE_PER_DAY', 'Once Per Day'],
      ['ONCE_PER_SESSION', 'Once Per Session'],
      ['EVERY_VISIT', 'Every Page Visit'],
      ['ONCE_PER_USER', 'Once Per User'],
      ['UNTIL_DISMISSED', 'Until Dismissed'],
      ['CUSTOM_HOURS', 'Custom Hours']
    ], 'ONCE_PER_DAY');
    const mCustomHrs = inp('', { type: 'number', min: 1, max: 720, value: 24 });
    const mBg = inp('w-full h-9 rounded border p-0.5', { type: 'color', value: '#FFFFFF' });
    const mText = inp('w-full h-9 rounded border p-0.5', { type: 'color', value: '#18181B' });
    const mAud = makeSelect([
      ['ALL', 'All Visitors & Portals'],
      ['PUBLIC', 'Public Visitors'],
      ['STUDENT', 'Students'],
      ['AGENT', 'Agents'],
      ['FACULTY', 'Faculty']
    ], 'ALL');
    const mPageScope = inp('', { value: 'ALL', placeholder: 'ALL or /home,/student-dashboard' });

    const previewDraftBtn = el('button', 'px-4 py-2.5 rounded border border-light-primary text-light-primary bg-white font-label text-label-sm', 'Live Preview Draft');
    previewDraftBtn.type = 'button';
    previewDraftBtn.addEventListener('click', () => {
      if (window.TGICampaigns?.previewPopup) {
        window.TGICampaigns.previewPopup({
          id: 0,
          title: mTitle.value.trim() || 'Sample Popup Preview',
          title_ur: mTitleUr.value.trim(),
          body: mBody.value.trim() || 'Preview how this campaign modal renders for institute visitors.',
          body_ur: mBodyUr.value.trim(),
          image_url: mImgUrl.value.trim(),
          cta_text: mCtaText.value.trim(),
          cta_text_ur: mCtaTextUr.value.trim(),
          cta_url: mCtaUrl.value.trim() || '#preview',
          position: mPos.value,
          width_px: Number(mWidth.value || 480),
          bg_color: mBg.value,
          text_color: mText.value
        });
      }
    });
    const submitBtn = el('button', 'md:col-span-2 py-2.5 rounded bg-light-primary text-white font-label text-label-sm', '+ Publish Popup Campaign');
    submitBtn.type = 'submit';

    const imgUploadWrap = el('div', 'flex items-center gap-2');
    imgUploadWrap.append(mImgFile, upImgBtn);

    form.append(
      labeled('Title (EN) *', mTitle),
      labeled('Title (UR)', mTitleUr),
      labeled('Position', mPos),
      labeled('Body Content (EN) *', mBody),
      labeled('Body Content (UR)', mBodyUr),
      labeled('Image URL', mImgUrl),
      labeled('Upload Image', imgUploadWrap),
      labeled('CTA Label (EN)', mCtaText),
      labeled('CTA Label (UR)', mCtaTextUr),
      labeled('CTA URL', mCtaUrl),
      labeled('Width (px)', mWidth),
      labeled('Delay (sec)', mDelay),
      labeled('Display Frequency', mFreq),
      labeled('Custom Hours', mCustomHrs),
      labeled('Audience', mAud),
      labeled('Page Scope', mPageScope),
      labeled('Background Color', mBg),
      labeled('Text Color', mText),
      previewDraftBtn,
      submitBtn
    );

    const listBox = el('div', 'flex flex-col gap-2');
    body.append(form, listBox);

    async function load() {
      const res = await window.TGIApi.adminListPopups();
      listBox.textContent = '';
      const list = res.data?.popups || [];
      if (!list.length) {
        listBox.appendChild(el('div', 'p-4 rounded border border-light-outline-variant text-[13px] text-light-on-surface-variant', 'No popup messages configured yet.'));
        return;
      }
      for (const p of list) {
        const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant flex flex-wrap items-center justify-between gap-3');
        const info = el('div');
        info.appendChild(el('div', 'font-semibold text-[14px]', `${p.title} (${p.position} • ${p.frequency})`));
        info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Audience: ${(p.audiences || ['ALL']).join(', ')} • Delay: ${p.delay_seconds}s • Status: ${p.is_active ? 'Active' : 'Paused'}`));
        const actions = el('div', 'flex items-center gap-2');
        const prev = el('button', 'px-2.5 py-1 rounded bg-light-surface-container-low border border-light-outline-variant text-[12px] font-label', 'Preview');
        prev.type = 'button';
        prev.addEventListener('click', () => window.TGICampaigns?.previewPopup?.(p));
        const tog = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[12px] font-label', p.is_active ? 'Pause' : 'Activate');
        tog.type = 'button';
        tog.addEventListener('click', async () => {
          await window.TGIApi.adminUpdatePopup(p.id, { is_active: !p.is_active });
          showToast('Popup status updated.');
          await load();
        });
        const del = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Delete');
        del.type = 'button';
        del.addEventListener('click', async () => {
          await window.TGIApi.adminDeletePopup(p.id);
          showToast('Popup deleted.');
          await load();
        });
        actions.append(prev, tog, del);
        card.append(info, actions);
        listBox.appendChild(card);
      }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreatePopup({
          title: mTitle.value.trim(),
          title_ur: mTitleUr.value.trim(),
          body: mBody.value.trim(),
          body_ur: mBodyUr.value.trim(),
          image_url: mImgUrl.value.trim(),
          cta_text: mCtaText.value.trim(),
          cta_text_ur: mCtaTextUr.value.trim(),
          cta_url: mCtaUrl.value.trim(),
          position: mPos.value,
          width_px: Number(mWidth.value || 480),
          delay_seconds: Number(mDelay.value || 1),
          frequency: mFreq.value,
          custom_hours: Number(mCustomHrs.value || 24),
          bg_color: mBg.value,
          text_color: mText.value,
          audiences: [mAud.value],
          page_scope: mPageScope.value.trim() || 'ALL'
        });
        form.reset();
        mWidth.value = '480';
        mDelay.value = '1';
        mCustomHrs.value = '24';
        mBg.value = '#FFFFFF';
        mText.value = '#18181B';
        mPageScope.value = 'ALL';
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('popups_center', load);
  }

  // ── 4. ROLE DASHBOARD CONFIGURATOR ──────────────────────────────────────────
  function mountDashConfigPanel() {
    const sec = createPanelShell(
      'dash_config',
      'Role Dashboard Feature & Tab Configurator',
      'Enable or disable portal sections, customize English/Urdu labels, and enforce real backend 403 gating per role.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-4');
    sec.appendChild(body);

    const roleSelect = makeSelect([
      ['STUDENT', 'Student Dashboard'],
      ['AGENT', 'Agent Dashboard'],
      ['FACULTY', 'Faculty / Teacher Portal']
    ], 'STUDENT');
    const editorHost = el('div', 'flex flex-col gap-4');
    body.append(labeled('Select Portal Role to Configure', roleSelect), editorHost);

    let configsState = {};
    let criticalTabs = new Set(['overview', 'profile']);

    function renderRoleEditor() {
      const roleKey = roleSelect.value;
      const cfg = configsState[roleKey];
      editorHost.textContent = '';
      if (!cfg) return;

      const tabsWrap = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3');
      const tabInputs = [];
      for (const t of (cfg.tabs || [])) {
        const isCritical = criticalTabs.has(t.key);
        const card = el('div', 'p-3 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-2');
        const chk = makeCheckbox(`${t.key}${isCritical ? ' (Required Core Tab)' : ''}`, isCritical ? true : t.enabled !== false);
        if (isCritical) chk.input.disabled = true;
        const enInp = inp('', { value: t.label || '', placeholder: 'English Label' });
        const urInp = inp('', { value: t.label_ur || '', placeholder: 'اردو عنوان', dir: 'rtl' });
        card.append(chk.wrap, labeled('Label (EN)', enInp), labeled('Label (UR)', urInp));
        tabsWrap.appendChild(card);
        tabInputs.push({ key: t.key, chk: chk.input, enInp, urInp });
      }

      const widgetsWrap = el('div', 'p-3 rounded-md border border-light-outline-variant flex flex-wrap gap-4');
      const widgetInputs = [];
      for (const [wk, wv] of Object.entries(cfg.widgets || {})) {
        const wChk = makeCheckbox(wk.replace(/_/g, ' '), Boolean(wv));
        widgetsWrap.appendChild(wChk.wrap);
        widgetInputs.push({ key: wk, chk: wChk.input });
      }

      const saveBtn = el('button', 'px-5 py-2.5 rounded bg-light-primary text-white font-label text-label-sm self-start', `Save ${roleKey} Dashboard Config & Enforce API Gate`);
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        try {
          const tabsPayload = tabInputs.map((ti) => ({
            key: ti.key,
            enabled: ti.chk.checked,
            label: ti.enInp.value.trim(),
            label_ur: ti.urInp.value.trim()
          }));
          const widgetsPayload = {};
          for (const wi of widgetInputs) widgetsPayload[wi.key] = wi.chk.checked;
          const out = await window.TGIApi.adminUpdateDashboardConfig(roleKey, { tabs: tabsPayload, widgets: widgetsPayload });
          configsState[roleKey] = out.data.config;
          showToast(out.message);
        } catch (err) { showToast(err.message, true); }
      });

      editorHost.append(
        el('h3', 'font-title text-title-md', 'Sidebar Modules & Endpoint Access'),
        tabsWrap,
        el('h3', 'font-title text-title-md', 'Dashboard Summary Widgets'),
        widgetsWrap,
        saveBtn
      );
    }

    roleSelect.addEventListener('change', renderRoleEditor);

    async function load() {
      const res = await window.TGIApi.adminGetDashboardConfigs();
      configsState = res.data?.dashboard_configs || {};
      criticalTabs = new Set(res.data?.critical_tabs || ['overview', 'profile']);
      renderRoleEditor();
    }

    PANEL_LOADERS.set('dash_config', load);
  }

  // ── 5. MOBILE API & DEVICES MANAGEMENT ──────────────────────────────────────
  function mountMobileApiPanel() {
    const sec = createPanelShell(
      'mobile_api',
      'Mobile Application API Keys, Devices & Usage Logs',
      'Issue scoped X-API-Key credentials, rotate keys, monitor live requests, revoke mobile devices, and test docs.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-4');
    sec.appendChild(body);

    const cfgCard = el('div', 'p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
    const cGlobal = makeCheckbox('Enable Mobile API v1 Globally', true);
    const cPublicReg = makeCheckbox('Allow Public Registration (/api/v1/auth/register)', true);
    const cReqKey = makeCheckbox('Require X-API-Key Header on External Mobile Requests', true);
    const cRate = inp('', { type: 'number', min: 10, max: 5000, value: 120 });
    const cMaintMsg = inp('md:col-span-2', { placeholder: 'Maintenance message when API disabled' });
    const saveCfgBtn = el('button', 'px-4 py-2 rounded bg-light-secondary text-white font-label text-label-sm self-start', 'Save Global API Config');
    saveCfgBtn.type = 'button';
    const cfgRow = el('div', 'flex flex-wrap gap-4');
    cfgRow.append(cGlobal.wrap, cPublicReg.wrap, cReqKey.wrap);
    const cfgInputs = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    cfgInputs.append(labeled('Default Rate Limit / min', cRate), labeled('Disabled Message', cMaintMsg));
    cfgCard.append(el('h3', 'font-title text-title-md', 'Global API Gateway Settings'), cfgRow, cfgInputs, saveCfgBtn);

    const keyForm = el('form', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const kName = inp('', { placeholder: 'App Label (e.g. Android Student App Prod) *' });
    const kRate = inp('', { type: 'number', min: 10, max: 5000, value: 120 });
    const kExpDays = inp('', { type: 'number', min: 0, max: 3650, placeholder: 'Expiry Days (0 = No Expiry)' });
    const scRead = makeCheckbox('student:read', true);
    const scAgent = makeCheckbox('agent:read', true);
    const scAuth = makeCheckbox('auth:write', true);
    const scChat = makeCheckbox('chat:read', true);
    const scAll = makeCheckbox('* (Full)', false);
    const kScopesRow = el('div', 'flex flex-wrap gap-4');
    kScopesRow.append(scRead.wrap, scAgent.wrap, scAuth.wrap, scChat.wrap, scAll.wrap);
    const kGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    kGrid.append(labeled('Key Label *', kName), labeled('Rate Limit / min', kRate), labeled('Expiry Days', kExpDays));
    const genKeyBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm self-start', '+ Generate New X-API-Key');
    genKeyBtn.type = 'submit';
    const secretBanner = el('div', 'hidden p-3 rounded bg-warning-container text-on-warning-container border border-warning flex flex-wrap items-center justify-between gap-2');
    const secretText = el('code', 'font-mono text-[12px] break-all');
    const copySecBtn = el('button', 'px-3 py-1 rounded bg-light-primary text-white text-[12px] font-label shrink-0', 'Copy Secret Key');
    copySecBtn.type = 'button';
    copySecBtn.addEventListener('click', () => {
      navigator.clipboard?.writeText(secretText.textContent || '').then(() => showToast('API secret copied to clipboard.'));
    });
    secretBanner.append(el('span', 'text-[12px] font-semibold', 'Copy now — shown once only:'), secretText, copySecBtn);
    keyForm.append(el('h3', 'font-title text-title-md', 'Issue Mobile App API Key'), kGrid, kScopesRow, genKeyBtn, secretBanner);

    const keysBox = el('div', 'flex flex-col gap-2');
    const devicesBox = el('div', 'flex flex-col gap-2');
    const logsBox = el('div', 'flex flex-col gap-1 max-h-64 overflow-y-auto border border-light-outline-variant rounded p-2');
    const docsBox = el('div', 'flex flex-col gap-1 max-h-64 overflow-y-auto border border-light-outline-variant rounded p-2');

    body.append(
      cfgCard,
      keyForm,
      el('h3', 'font-title text-title-md', 'Issued API Keys'),
      keysBox,
      el('h3', 'font-title text-title-md', 'Connected Mobile Devices'),
      devicesBox,
      el('h3', 'font-title text-title-md', 'Live API Request & Error Logs'),
      logsBox,
      el('h3', 'font-title text-title-md', 'Mobile API v1 Endpoints (/api/v1/mobile/docs)'),
      docsBox
    );

    async function load() {
      const [ov, docs] = await Promise.all([
        window.TGIApi.adminGetApiOverview(),
        window.TGIApi.getMobileApiDocs().catch(() => ({ data: { endpoints: [] } }))
      ]);
      const cfg = ov.data?.api_config || {};
      cGlobal.input.checked = cfg.global_enabled !== false;
      cPublicReg.input.checked = cfg.allow_public_registration !== false;
      cReqKey.input.checked = cfg.require_api_key_for_mobile !== false;
      cRate.value = String(cfg.default_rate_limit_per_min || 120);
      cMaintMsg.value = cfg.maintenance_message || '';

      keysBox.textContent = '';
      for (const k of (ov.data?.keys || [])) {
        const row = el('div', 'p-3 rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-2');
        const info = el('div');
        info.appendChild(el('div', 'font-mono font-semibold text-[13px]', `${k.key_id} • ${k.name} (${k.prefix}...)`));
        info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `Status: ${k.status} • Limit: ${k.rate_limit_per_min}/min • Scopes: ${(k.scopes || []).join(', ')} • Last Used: ${k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'Never'}`));
        const acts = el('div', 'flex flex-wrap gap-1.5');
        const toggleStatus = k.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
        const sBtn = el('button', 'px-2.5 py-1 rounded border text-[12px] font-label', k.status === 'ACTIVE' ? 'Suspend' : 'Activate');
        sBtn.type = 'button';
        sBtn.addEventListener('click', async () => {
          await window.TGIApi.adminUpdateApiKey(k.id, { status: toggleStatus });
          showToast(`Key ${k.key_id} -> ${toggleStatus}`);
          await load();
        });
        const rBtn = el('button', 'px-2.5 py-1 rounded bg-warning-container text-on-warning-container text-[12px] font-label', 'Rotate');
        rBtn.type = 'button';
        rBtn.addEventListener('click', async () => {
          const out = await window.TGIApi.adminRotateApiKey(k.id);
          secretText.textContent = out.data?.plaintext_secret || '';
          secretBanner.classList.remove('hidden');
          showToast(out.message);
          await load();
        });
        const dBtn = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Revoke');
        dBtn.type = 'button';
        dBtn.addEventListener('click', async () => {
          await window.TGIApi.adminDeleteApiKey(k.id);
          showToast(`Key ${k.key_id} revoked.`);
          await load();
        });
        acts.append(sBtn, rBtn, dBtn);
        row.append(info, acts);
        keysBox.appendChild(row);
      }
      if (!(ov.data?.keys || []).length) {
        keysBox.appendChild(el('div', 'p-3 rounded border text-[13px] text-light-on-surface-variant', 'No API keys issued yet.'));
      }

      devicesBox.textContent = '';
      for (const dev of (ov.data?.devices || [])) {
        const row = el('div', 'p-2.5 rounded border border-light-outline-variant flex items-center justify-between gap-2 text-[12px]');
        row.appendChild(el('span', '', `${dev.user_name} (${dev.user_role}) • ${dev.platform} ${dev.app_version} • Device: ${dev.device_id} • ${dev.is_revoked ? 'REVOKED' : 'ACTIVE'}`));
        if (!dev.is_revoked) {
          const rv = el('button', 'px-2 py-1 rounded bg-light-error-container text-light-on-error-container font-label', 'Revoke Device');
          rv.type = 'button';
          rv.addEventListener('click', async () => {
            await window.TGIApi.adminRevokeDevice(dev.id);
            showToast('Mobile device access revoked.');
            await load();
          });
          row.appendChild(rv);
        }
        devicesBox.appendChild(row);
      }
      if (!(ov.data?.devices || []).length) {
        devicesBox.appendChild(el('div', 'p-3 rounded border text-[12px] text-light-on-surface-variant', 'No mobile device sessions registered yet.'));
      }

      logsBox.textContent = '';
      for (const l of (ov.data?.recent_logs || []).slice(0, 50)) {
        const cls = l.status_code >= 400 ? 'text-light-error' : 'text-success';
        const line = el('div', `font-mono text-[11px] py-0.5 border-b border-light-outline-variant/50 ${cls}`, `[${l.status_code}] ${l.method} ${l.endpoint} (${l.duration_ms}ms) ${l.error_code || ''} • ${new Date(l.created_at).toLocaleTimeString()}`);
        logsBox.appendChild(line);
      }
      if (!(ov.data?.recent_logs || []).length) {
        logsBox.appendChild(el('div', 'text-[12px] text-light-on-surface-variant p-2', 'No API traffic recorded yet.'));
      }

      docsBox.textContent = '';
      for (const ep of (docs.data?.endpoints || [])) {
        const item = el('div', 'text-[12px] py-1 border-b border-light-outline-variant/50 flex flex-wrap gap-2');
        item.append(el('span', 'font-mono font-bold text-light-primary', `${ep.method} ${ep.path}`), el('span', 'text-light-on-surface-variant', `(${ep.scope}) — ${ep.description}`));
        docsBox.appendChild(item);
      }
    }

    saveCfgBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateApiConfig({
          global_enabled: cGlobal.input.checked,
          allow_public_registration: cPublicReg.input.checked,
          require_api_key_for_mobile: cReqKey.input.checked,
          default_rate_limit_per_min: Number(cRate.value || 120),
          maintenance_message: cMaintMsg.value.trim()
        });
        showToast(out.message);
      } catch (err) { showToast(err.message, true); }
    });

    keyForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const scopes = [];
        if (scAll.input.checked) scopes.push('*');
        if (scRead.input.checked) scopes.push('student:read');
        if (scAgent.input.checked) scopes.push('agent:read');
        if (scAuth.input.checked) scopes.push('auth:write');
        if (scChat.input.checked) scopes.push('chat:read');
        const out = await window.TGIApi.adminCreateApiKey({
          name: kName.value.trim(),
          scopes: scopes.length ? scopes : ['student:read'],
          rate_limit_per_min: Number(kRate.value || 120),
          expires_days: Number(kExpDays.value || 0)
        });
        secretText.textContent = out.data?.plaintext_secret || '';
        secretBanner.classList.remove('hidden');
        kName.value = '';
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('mobile_api', load);
  }

  // ── 6. EMAIL SMTP & OTP SETTINGS ────────────────────────────────────────────
  function mountEmailOtpPanel() {
    const sec = createPanelShell(
      'email_otp',
      'Email SMTP Provider, Encryption Diagnostics & OTP Rules',
      'Configure SMTP (Hostinger, Titan Mail, Gmail, Google Workspace, Custom), inspect SETTINGS_ENCRYPTION_KEY health, verify handshakes, and manage OTP per flow.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-5');
    sec.appendChild(body);

    const smtpCard = el('div', 'p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
    const presetRow = el('div', 'flex flex-wrap gap-2');
    const eProv = makeSelect([
      ['HOSTINGER', 'Hostinger Business SMTP'],
      ['TITAN', 'Titan Email (Hostinger Titan)'],
      ['GMAIL', 'Gmail SMTP (App Password)'],
      ['GOOGLE_WORKSPACE', 'Google Workspace SMTP'],
      ['CUSTOM_SMTP', 'Custom SMTP Server'],
      ['NONE', 'Disabled']
    ], 'HOSTINGER');
    const eHost = inp('', { placeholder: 'smtp.hostinger.com' });
    const ePort = inp('', { type: 'number', min: 1, max: 65535, value: 465 });
    const eEnc = makeSelect([['TLS', 'TLS (SSL 465)'], ['STARTTLS', 'STARTTLS (587)'], ['NONE', 'None']], 'TLS');
    const eUser = inp('', { placeholder: 'noreply@thegrapesofficial.com' });
    const ePass = inp('', { type: 'password', placeholder: 'Leave blank to keep existing saved password' });
    const eClearPass = makeCheckbox('Clear Saved SMTP Password (wipe stored secret)', false);
    const eSenderName = inp('', { value: 'The Grapes Institute' });
    const eSenderEmail = inp('', { placeholder: 'noreply@thegrapesofficial.com' });
    const eReplyTo = inp('', { placeholder: 'support@thegrapesofficial.com' });
    const eDnsDomain = inp('', { placeholder: 'thegrapesofficial.com' });
    const statusPill = el('div', 'text-[12px] font-semibold text-light-on-surface-variant', '');
    const diagBox = el('div', 'p-3 rounded border border-light-outline-variant bg-white text-[12px] flex flex-col gap-1', '');

    [
      ['Hostinger Business (465 SSL)', 'HOSTINGER', 'smtp.hostinger.com', 465, 'TLS'],
      ['Titan Mail (587 STARTTLS)', 'TITAN', 'smtp.titan.email', 587, 'STARTTLS'],
      ['Gmail App Pass (587)', 'GMAIL', 'smtp.gmail.com', 587, 'STARTTLS'],
      ['Google Workspace', 'GOOGLE_WORKSPACE', 'smtp.gmail.com', 587, 'STARTTLS'],
      ['Custom SMTP', 'CUSTOM_SMTP', '', 587, 'STARTTLS']
    ].forEach(([lbl, p, h, port, enc]) => {
      const b = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-label hover:bg-light-surface-container-low', lbl);
      b.type = 'button';
      b.addEventListener('click', () => {
        eProv.value = p;
        if (h) eHost.value = h;
        ePort.value = String(port);
        eEnc.value = enc;
      });
      presetRow.appendChild(b);
    });

    const smtpGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    smtpGrid.append(
      labeled('Provider', eProv),
      labeled('SMTP Host', eHost),
      labeled('Port', ePort),
      labeled('Encryption', eEnc),
      labeled('SMTP Username', eUser),
      labeled('SMTP Password (AES-256-GCM Encrypted)', ePass),
      labeled('Sender Name', eSenderName),
      labeled('Sender Email', eSenderEmail),
      labeled('Reply-To Email', eReplyTo),
      labeled('Domain (SPF/DKIM/DMARC)', eDnsDomain)
    );

    const smtpActions = el('div', 'flex flex-wrap items-center gap-2');
    const saveSmtpBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Save SMTP Settings');
    saveSmtpBtn.type = 'button';
    const verifySmtpBtn = el('button', 'px-4 py-2 rounded bg-light-secondary text-white font-label text-label-sm', 'Verify SMTP Connection');
    verifySmtpBtn.type = 'button';
    const testEmailInp = inp('', { type: 'email', placeholder: 'Recipient email for live test' });
    const sendTestBtn = el('button', 'px-4 py-2 rounded border border-light-outline-variant bg-white font-label text-label-sm', 'Send Test Email');
    sendTestBtn.type = 'button';
    smtpActions.append(saveSmtpBtn, verifySmtpBtn, testEmailInp, sendTestBtn);

    const dnsList = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2');
    const emailLogsBox = el('div', 'max-h-48 overflow-y-auto border border-light-outline-variant rounded bg-white p-2 flex flex-col gap-1');

    smtpCard.append(
      el('h3', 'font-title text-title-md', 'SMTP Configuration & Connection Verification'),
      presetRow,
      statusPill,
      diagBox,
      smtpGrid,
      eClearPass.wrap,
      smtpActions,
      el('div', 'text-[12px] font-semibold pt-1', 'DNS Deliverability Records (SPF / DKIM / DMARC for thegrapesofficial.com)'),
      dnsList,
      el('div', 'text-[12px] font-semibold pt-1', 'Recent Email Delivery Logs'),
      emailLogsBox
    );

    // OTP Settings Card
    const otpCard = el('div', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const fStuReg = makeCheckbox('Student Registration OTP Required', false);
    const fAgtReg = makeCheckbox('Agent Registration OTP Required', false);
    const fLogin = makeCheckbox('Login Two-Step OTP Required', false);
    const fReset = makeCheckbox('Password Reset OTP Required', true);
    const fSensitive = makeCheckbox('Sensitive Withdrawals / Changes OTP', true);
    const fAutoHost = makeCheckbox('Auto-require Registration OTP on Live Hosted Domain', true);
    const chEmail = makeCheckbox('Email Channel', true);
    const chPhone = makeCheckbox('Phone (SMS) Channel', true);
    const chWa = makeCheckbox('WhatsApp Channel', true);

    const oLen = inp('', { type: 'number', min: 4, max: 8, value: 6 });
    const oExp = inp('', { type: 'number', min: 60, max: 3600, value: 600 });
    const oCool = inp('', { type: 'number', min: 15, max: 600, value: 60 });
    const oMaxVer = inp('', { type: 'number', min: 2, max: 20, value: 5 });
    const oDaily = inp('', { type: 'number', min: 1, max: 100, value: 15 });
    const oLock = inp('', { type: 'number', min: 1, max: 1440, value: 15 });
    const oTplEn = inp('md:col-span-2', { placeholder: 'EN Template ({code}, {expiry_minutes})' });
    const oTplUr = inp('md:col-span-2', { placeholder: 'UR Template ({code}, {expiry_minutes})', dir: 'rtl' });

    const flowsBox = el('div', 'flex flex-wrap gap-4');
    flowsBox.append(fStuReg.wrap, fAgtReg.wrap, fLogin.wrap, fReset.wrap, fSensitive.wrap, fAutoHost.wrap);
    const chBox = el('div', 'flex flex-wrap gap-4 border-t border-light-outline-variant pt-2');
    chBox.append(chEmail.wrap, chPhone.wrap, chWa.wrap);
    const otpGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    otpGrid.append(
      labeled('OTP Digits (4-8)', oLen),
      labeled('Expiry (seconds)', oExp),
      labeled('Resend Cooldown (sec)', oCool),
      labeled('Max Verify Attempts', oMaxVer),
      labeled('Daily Cap Per User', oDaily),
      labeled('Lockout Minutes', oLock),
      labeled('English Message Template', oTplEn),
      labeled('Urdu Message Template', oTplUr)
    );
    const otpActions = el('div', 'flex flex-wrap items-center gap-2');
    const saveOtpBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Save OTP Rules & Toggles');
    saveOtpBtn.type = 'button';
    const testOtpTarget = inp('', { placeholder: 'Email or phone for Test OTP' });
    const testOtpBtn = el('button', 'px-4 py-2 rounded border border-light-outline-variant bg-light-surface-container-low font-label text-label-sm', 'Dispatch Test OTP');
    testOtpBtn.type = 'button';
    otpActions.append(saveOtpBtn, testOtpTarget, testOtpBtn);

    otpCard.append(el('h3', 'font-title text-title-md', 'OTP Verification Controls Per User Flow'), flowsBox, chBox, otpGrid, otpActions);
    body.append(smtpCard, otpCard);

    async function load() {
      const [emRes, otpRes, diagRes] = await Promise.all([
        window.TGIApi.adminGetEmailSettings(),
        window.TGIApi.adminGetOtpSettings(),
        window.TGIApi.adminGetEmailDiagnostics().catch(() => null)
      ]);
      const es = emRes.data?.email_settings || {};
      const diag = diagRes?.data || null;
      eProv.value = es.provider || 'HOSTINGER';
      eHost.value = es.smtp_host || '';
      ePort.value = String(es.smtp_port || 465);
      eEnc.value = es.encryption || 'TLS';
      eUser.value = es.smtp_user || '';
      ePass.value = '';
      eClearPass.input.checked = false;
      ePass.placeholder = es.has_smtp_pass
        ? (es.password_decrypt_ok === false
          ? 'Saved ciphertext unreadable with current key — re-enter password to fix'
          : `Saved (${es.smtp_pass_masked}) — leave blank to retain`)
        : 'Enter SMTP password / App password';
      eSenderName.value = es.sender_name || 'The Grapes Institute';
      eSenderEmail.value = es.sender_email || 'noreply@thegrapesofficial.com';
      eReplyTo.value = es.reply_to || '';
      eDnsDomain.value = es.dns_domain || 'thegrapesofficial.com';

      const statusCategory = es.last_error_category ? `[${es.last_error_category}] ` : '';
      statusPill.textContent = es.is_verified
        ? `Status: VERIFIED (${es.provider} • Last OK: ${es.last_verified_at ? new Date(es.last_verified_at).toLocaleString() : 'Yes'})`
        : `Status: ${es.is_configured ? 'Configured (Unverified)' : 'Incomplete'}${es.last_error ? ` — ${statusCategory}${es.last_error}` : ''}`;
      statusPill.className = es.is_verified ? 'text-[12px] font-semibold text-success' : 'text-[12px] font-semibold text-warning';

      diagBox.textContent = '';
      if (diag) {
        const enc = diag.encryption || {};
        const passState = diag.password_state || {};
        diagBox.appendChild(el('div', 'font-semibold text-light-primary',
          `Encryption Key: ${enc.has_primary_settings_key ? 'SETTINGS_ENCRYPTION_KEY active' : `Fallback (${enc.primary_source})`} • Stored Password: ${passState.has_ciphertext ? (passState.decrypt_ok ? `Decryptable via ${passState.decrypt_source || 'key'}` : `Key Mismatch (${passState.code}) — re-enter password`) : 'Not yet saved'}`
        ));
        if (diag.recommendations?.length) {
          for (const rec of diag.recommendations) {
            diagBox.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `• ${rec}`));
          }
        }
      }

      dnsList.textContent = '';
      for (const rec of (es.dns_checklist || [])) {
        const card = el('div', 'p-2.5 rounded bg-white border border-light-outline-variant text-[11px]');
        card.appendChild(el('div', 'font-semibold text-light-primary', `${rec.type} • Host: ${rec.host}`));
        card.appendChild(el('div', 'font-mono break-all mt-0.5', rec.value));
        dnsList.appendChild(card);
      }

      emailLogsBox.textContent = '';
      for (const log of (emRes.data?.recent_logs || []).slice(0, 30)) {
        const cls = log.status === 'FAILED' ? 'text-light-error' : 'text-success';
        emailLogsBox.appendChild(el('div', `font-mono text-[11px] ${cls}`, `[${log.status}] ${log.template_type} -> ${log.recipient_masked} (${log.error_detail || log.message_id || 'OK'})`));
      }
      if (!(emRes.data?.recent_logs || []).length) {
        emailLogsBox.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No email dispatches logged yet.'));
      }

      const os = otpRes.data?.otp_settings || {};
      const fl = os.flows || {};
      const ch = os.channels || {};
      fStuReg.input.checked = Boolean(fl.student_registration);
      fAgtReg.input.checked = Boolean(fl.agent_registration);
      fLogin.input.checked = Boolean(fl.login);
      fReset.input.checked = fl.password_reset !== false;
      fSensitive.input.checked = fl.sensitive_actions !== false;
      fAutoHost.input.checked = os.auto_require_on_domain !== false;
      chEmail.input.checked = ch.email !== false;
      chPhone.input.checked = ch.phone !== false;
      chWa.input.checked = ch.whatsapp !== false;
      oLen.value = String(os.otp_length || 6);
      oExp.value = String(os.expiry_seconds || 600);
      oCool.value = String(os.resend_cooldown_seconds || 60);
      oMaxVer.value = String(os.max_verify_attempts || 5);
      oDaily.value = String(os.daily_cap_per_user || 15);
      oLock.value = String(os.lockout_minutes || 15);
      oTplEn.value = os.template_en || '';
      oTplUr.value = os.template_ur || '';
    }

    saveSmtpBtn.addEventListener('click', async () => {
      try {
        const payload = {
          provider: eProv.value,
          smtp_host: eHost.value.trim(),
          smtp_port: Number(ePort.value || 465),
          encryption: eEnc.value,
          smtp_user: eUser.value.trim(),
          sender_name: eSenderName.value.trim(),
          sender_email: eSenderEmail.value.trim(),
          reply_to: eReplyTo.value.trim(),
          dns_domain: eDnsDomain.value.trim()
        };
        if (eClearPass.input.checked) {
          payload.clear_smtp_pass = true;
        } else if (ePass.value.trim()) {
          payload.smtp_pass = ePass.value.trim();
        }
        const out = await window.TGIApi.adminUpdateEmailSettings(payload);
        showToast(`${out.message} (Password: ${out.data?.password_status || 'OK'})`);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    verifySmtpBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminVerifySmtp();
        showToast(out.message);
        await load();
      } catch (err) {
        showToast(err.message, true);
        await load();
      }
    });

    sendTestBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminSendTestEmail(testEmailInp.value.trim());
        showToast(out.message);
        await load();
      } catch (err) {
        showToast(err.message, true);
        await load();
      }
    });

    saveOtpBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateOtpSettings({
          otp_length: Number(oLen.value || 6),
          expiry_seconds: Number(oExp.value || 600),
          resend_cooldown_seconds: Number(oCool.value || 60),
          max_verify_attempts: Number(oMaxVer.value || 5),
          daily_cap_per_user: Number(oDaily.value || 15),
          lockout_minutes: Number(oLock.value || 15),
          auto_require_on_domain: fAutoHost.input.checked,
          flows: {
            student_registration: fStuReg.input.checked,
            agent_registration: fAgtReg.input.checked,
            login: fLogin.input.checked,
            password_reset: fReset.input.checked,
            sensitive_actions: fSensitive.input.checked
          },
          channels: {
            email: chEmail.input.checked,
            phone: chPhone.input.checked,
            whatsapp: chWa.input.checked
          },
          template_en: oTplEn.value.trim(),
          template_ur: oTplUr.value.trim()
        });
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    testOtpBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminSendTestOtp({ channel: 'EMAIL', target: testOtpTarget.value.trim() });
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('email_otp', load);
  }

  // ── 7. BACKUP & RESTORE CENTER ──────────────────────────────────────────────
  function mountBackupsPanel() {
    const sec = createPanelShell(
      'backups_center',
      'Backup & Restore Center',
      'Create verified full, database, selective-table, files, or config backups; schedule automated snapshots; download or restore safely.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-5');
    sec.appendChild(body);

    const createCard = el('div', 'p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
    const bScope = makeSelect([
      ['FULL', 'Full Backup (Database + Uploads + Config)'],
      ['DATABASE', 'Database Only'],
      ['SELECTIVE', 'Selective Collections / Tables'],
      ['FILES', 'Uploaded Media & Files Only'],
      ['CONFIG', 'Site & Policy Configuration Only']
    ], 'FULL');
    const bFormat = makeSelect([
      ['zip', 'Compressed Archive (.zip)'],
      ['json', 'Structured Snapshot (.json)'],
      ['sql', 'Additive SQL Script (.sql)']
    ], 'zip');
    const bNote = inp('', { placeholder: 'Optional backup label / audit note' });
    const tablesBox = el('div', 'hidden flex-wrap gap-3 p-2.5 rounded bg-white border border-light-outline-variant');
    const tableCheckboxes = new Map();
    bScope.addEventListener('change', () => {
      const show = bScope.value === 'SELECTIVE';
      tablesBox.classList.toggle('hidden', !show);
      tablesBox.classList.toggle('flex', show);
    });
    const bCreateBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm self-start', '+ Create Verified Backup Now');
    bCreateBtn.type = 'button';
    const bGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    bGrid.append(labeled('Scope', bScope), labeled('Archive Format', bFormat), labeled('Note', bNote));
    createCard.append(el('h3', 'font-title text-title-md', 'Create Manual Backup'), bGrid, tablesBox, bCreateBtn);

    const schedCard = el('div', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const sEn = makeCheckbox('Enable Automated Scheduled Backups', true);
    const sFreq = makeSelect([['DAILY', 'Daily'], ['WEEKLY', 'Weekly'], ['MONTHLY', 'Monthly']], 'DAILY');
    const sRet = inp('', { type: 'number', min: 2, max: 100, value: 14 });
    const sMaxMb = inp('', { type: 'number', min: 50, max: 20000, value: 500 });
    const sIncDb = makeCheckbox('Include DB', true);
    const sIncFiles = makeCheckbox('Include Files', true);
    const saveSchedBtn = el('button', 'px-4 py-2 rounded bg-light-secondary text-white font-label text-label-sm self-start', 'Save Schedule & Retention');
    saveSchedBtn.type = 'button';
    const sGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
    sGrid.append(labeled('Frequency', sFreq), labeled('Retention Count', sRet), labeled('Storage Limit (MB)', sMaxMb));
    const sChkRow = el('div', 'flex flex-wrap gap-4');
    sChkRow.append(sEn.wrap, sIncDb.wrap, sIncFiles.wrap);
    schedCard.append(el('h3', 'font-title text-title-md', 'Automated Backup Schedule'), sChkRow, sGrid, saveSchedBtn);

    const listBox = el('div', 'flex flex-col gap-2');
    body.append(createCard, schedCard, el('h3', 'font-title text-title-md', 'Stored Backup Archives (Protected Outside /public)'), listBox);

    async function load() {
      const res = await window.TGIApi.adminListBackups();
      const tables = res.data?.available_tables || [];
      if (!tableCheckboxes.size && tables.length) {
        for (const tbl of tables) {
          const chk = makeCheckbox(tbl, tbl === 'users' || tbl === 'courses');
          tablesBox.appendChild(chk.wrap);
          tableCheckboxes.set(tbl, chk.input);
        }
      }
      const sched = res.data?.schedule || {};
      sEn.input.checked = sched.enabled !== false;
      sFreq.value = sched.frequency || 'DAILY';
      sRet.value = String(sched.retention_count || 14);
      sMaxMb.value = String(sched.max_storage_mb || 500);
      sIncDb.input.checked = sched.include_db !== false;
      sIncFiles.input.checked = sched.include_files !== false;

      listBox.textContent = '';
      const backups = res.data?.backups || [];
      if (!backups.length) {
        listBox.appendChild(el('div', 'p-4 rounded border text-[13px] text-light-on-surface-variant', 'No backup archives saved yet.'));
        return;
      }
      for (const b of backups) {
        const card = el('div', 'p-3.5 rounded-md border border-light-outline-variant flex flex-col gap-2');
        const top = el('div', 'flex flex-wrap items-center justify-between gap-2');
        const info = el('div');
        info.appendChild(el('div', 'font-mono font-semibold text-[13px]', `${b.backup_code} • ${b.scope} (.${b.format}) • ${b.trigger_type}`));
        info.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `${Math.round((b.size_bytes || 0) / 1024)} KB • SHA-256: ${String(b.checksum_sha256 || '').slice(0, 14)}... • ${new Date(b.created_at).toLocaleString()}`));
        const acts = el('div', 'flex flex-wrap gap-1.5');
        const vBtn = el('button', 'px-2.5 py-1 rounded border text-[12px] font-label', 'Verify');
        vBtn.type = 'button';
        vBtn.addEventListener('click', async () => {
          try {
            const out = await window.TGIApi.adminVerifyBackup(b.id);
            showToast(out.message, !out.data?.valid);
          } catch (err) { showToast(err.message, true); }
        });
        const dlBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[12px] font-label', 'Download');
        dlBtn.type = 'button';
        dlBtn.addEventListener('click', async () => {
          try {
            const out = await window.TGIApi.adminDownloadBackup(b.id);
            showToast(`Downloaded ${out.filename}`);
          } catch (err) { showToast(err.message, true); }
        });
        const rstBtn = el('button', 'px-2.5 py-1 rounded bg-warning-container text-on-warning-container text-[12px] font-label', 'Restore...');
        rstBtn.type = 'button';
        const delBtn = el('button', 'px-2.5 py-1 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Delete');
        delBtn.type = 'button';

        const confirmRow = el('div', 'hidden p-2.5 rounded bg-warning-container/60 border border-warning flex flex-wrap items-center gap-3 text-[12px]');
        const rstMode = makeSelect([
          ['MERGE_ADDITIVE', 'Additive Safe Merge (Keep Newer Records)'],
          ['EXACT_SNAPSHOT', 'Exact Snapshot Restore (Auto PRE_RESTORE Backup First)']
        ], 'MERGE_ADDITIVE');
        const rstChk = makeCheckbox('Confirm restore & auto PRE_RESTORE safety snapshot', false);
        const rstGo = el('button', 'px-3 py-1 rounded bg-light-error text-white font-label', 'Execute Restore');
        rstGo.type = 'button';
        rstGo.addEventListener('click', async () => {
          if (!rstChk.input.checked) return showToast('Please check restore confirmation first.', true);
          try {
            const out = await window.TGIApi.adminRestoreBackup(b.id, { confirm_restore: true, restore_mode: rstMode.value });
            showToast(out.message);
            await load();
          } catch (err) { showToast(err.message, true); }
        });
        confirmRow.append(rstMode, rstChk.wrap, rstGo);

        rstBtn.addEventListener('click', () => {
          confirmRow.classList.toggle('hidden');
          confirmRow.classList.toggle('flex');
        });

        let delArmed = false;
        delBtn.addEventListener('click', async () => {
          if (!delArmed) {
            delArmed = true;
            delBtn.textContent = 'Confirm Delete?';
            setTimeout(() => { delArmed = false; delBtn.textContent = 'Delete'; }, 4000);
            return;
          }
          try {
            const out = await window.TGIApi.adminDeleteBackup(b.id, true);
            showToast(out.message);
            await load();
          } catch (err) { showToast(err.message, true); }
        });

        acts.append(vBtn, dlBtn, rstBtn, delBtn);
        top.append(info, acts);
        card.append(top, confirmRow);
        listBox.appendChild(card);
      }
    }

    bCreateBtn.addEventListener('click', async () => {
      try {
        const selectedTables = [];
        tableCheckboxes.forEach((chk, tbl) => { if (chk.checked) selectedTables.push(tbl); });
        const out = await window.TGIApi.adminCreateBackup({
          scope: bScope.value,
          format: bFormat.value,
          tables: bScope.value === 'SELECTIVE' ? selectedTables : [],
          note: bNote.value.trim()
        });
        bNote.value = '';
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    saveSchedBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminUpdateBackupSchedule({
          enabled: sEn.input.checked,
          frequency: sFreq.value,
          retention_count: Number(sRet.value || 14),
          max_storage_mb: Number(sMaxMb.value || 500),
          include_db: sIncDb.input.checked,
          include_files: sIncFiles.input.checked
        });
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('backups_center', load);
  }

  // ── 8. SAFE UPDATES & SCHEMA MIGRATIONS ─────────────────────────────────────
  function mountUpdatesPanel() {
    const sec = createPanelShell(
      'updates_center',
      'Safe Website Updates & Additive Schema Migrations',
      '6-stage deployment pipeline protecting .env, database, and uploads; additive SQL migration runner; and Maintenance Mode.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-5');
    sec.appendChild(body);

    const maintCard = el('div', 'p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-3');
    const mChk = makeCheckbox('Enable Maintenance Mode Banner & Guard (Admins stay signed in)', false);
    const mMsg = inp('', { placeholder: 'Maintenance notice shown to non-admin portals' });
    const mBtn = el('button', 'px-4 py-2 rounded bg-warning text-white font-label text-label-sm self-start', 'Save Maintenance Mode');
    mBtn.type = 'button';
    maintCard.append(el('h3', 'font-title text-title-md', 'Maintenance Mode Control'), mChk.wrap, labeled('Banner Message', mMsg), mBtn);

    const schemaCard = el('div', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const schemaSummary = el('div', 'text-[13px] text-light-on-surface-variant');
    const schemaActions = el('div', 'flex flex-wrap gap-2');
    const migBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm', 'Run Pending Additive Migrations (Auto Backup First)');
    migBtn.type = 'button';
    schemaActions.appendChild(migBtn);
    schemaCard.append(el('h3', 'font-title text-title-md', 'Database Schema Inspector & Additive Migrations'), schemaSummary, schemaActions);

    const pipeCard = el('div', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const pipeStatus = el('div', 'p-3 rounded bg-light-surface-container-low text-[13px] font-mono');
    const stage1Btn = el('button', 'px-3 py-1.5 rounded border text-[12px] font-label', '1. Precheck');
    const stage2Btn = el('button', 'px-3 py-1.5 rounded border text-[12px] font-label', '2. Pre-Update Backup');
    const zipFileInp = inp('', { type: 'file' });
    zipFileInp.accept = '.zip';
    const verInp = inp('', { placeholder: 'Target Version (e.g. 2026.12.2)' });
    const stage3Btn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white text-[12px] font-label', '3. Stage ZIP');
    const stage4Btn = el('button', 'px-3 py-1.5 rounded border text-[12px] font-label', '4. Verify Migrations');
    const stage5Btn = el('button', 'px-3 py-1.5 rounded border text-[12px] font-label', '5. Health Check');
    const stage6Btn = el('button', 'px-3 py-1.5 rounded bg-success text-white text-[12px] font-label', '6. Activate Update');
    const rbChk = makeCheckbox('Confirm Rollback', false);
    const rbBtn = el('button', 'px-3 py-1.5 rounded bg-light-error-container text-light-on-error-container text-[12px] font-label', 'Rollback Last Update');
    [stage1Btn, stage2Btn, stage3Btn, stage4Btn, stage5Btn, stage6Btn, rbBtn].forEach((b) => { b.type = 'button'; });

    const stageBtns = el('div', 'flex flex-wrap items-center gap-2');
    stageBtns.append(stage1Btn, stage2Btn, stage4Btn, stage5Btn, stage6Btn);
    const zipRow = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-2 items-end');
    zipRow.append(labeled('Update ZIP Archive', zipFileInp), labeled('Version Label', verInp), stage3Btn);
    const rbRow = el('div', 'flex flex-wrap items-center gap-3 pt-2 border-t border-light-outline-variant');
    rbRow.append(rbChk.wrap, rbBtn);

    const logsBox = el('div', 'max-h-48 overflow-y-auto border border-light-outline-variant rounded p-2 flex flex-col gap-1 text-[12px]');
    pipeCard.append(el('h3', 'font-title text-title-md', '6-Stage Safe Hostinger Update Pipeline'), pipeStatus, stageBtns, zipRow, rbRow, el('div', 'text-[12px] font-semibold', 'Update History'), logsBox);

    body.append(maintCard, schemaCard, pipeCard);

    async function load() {
      const [scRes, upRes] = await Promise.all([
        window.TGIApi.adminGetSchemaHealth(),
        window.TGIApi.adminGetUpdateStatus()
      ]);
      const sc = scRes.data || {};
      const tableCount = (sc.live_mysql_tables?.length || 0) || (sc.json_collections?.length || 0);
      schemaSummary.textContent = `Mode: ${sc.storage_engine || 'JSON_FILE_STORE'} • Applied Migrations: ${sc.applied_count ?? 0} • Pending Files: ${sc.pending_count ?? 0} • Tracked Collections/Tables: ${tableCount}`;

      const up = upRes.data || {};
      mChk.input.checked = Boolean(up.maintenance_mode?.enabled);
      mMsg.value = up.maintenance_mode?.message || '';
      const wf = up.workflow || {};
      pipeStatus.textContent = `App v${up.app_version || '1.0.0'} | Stage: ${wf.stage || 'IDLE'} | Pre-Backup ID: ${wf.pre_backup_id || 'None'} | Staged Files: ${wf.files_count || 0}`;

      logsBox.textContent = '';
      const updatesList = up.recent_updates || [];
      for (const l of updatesList.slice(0, 20)) {
        logsBox.appendChild(el('div', 'font-mono text-[11px]', `[${l.status}] ${l.stage || ''} — ${l.summary || l.target_version || ''} (${new Date(l.created_at).toLocaleString()})`));
      }
      if (!updatesList.length) {
        logsBox.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No update pipeline runs logged yet.'));
      }
    }

    mBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminToggleMaintenance({ enabled: mChk.input.checked, message: mMsg.value.trim() });
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    migBtn.addEventListener('click', async () => {
      try {
        const out = await window.TGIApi.adminRunMigrations();
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    stage1Btn.addEventListener('click', async () => {
      try { showToast((await window.TGIApi.adminRunUpdatePrecheck()).message); await load(); } catch (e) { showToast(e.message, true); }
    });
    stage2Btn.addEventListener('click', async () => {
      try { showToast((await window.TGIApi.adminCreatePreUpdateBackup(verInp.value.trim())).message); await load(); } catch (e) { showToast(e.message, true); }
    });
    stage3Btn.addEventListener('click', async () => {
      const f = zipFileInp.files?.[0];
      if (!f) return showToast('Select an update .zip file first.', true);
      try {
        const b64 = await readFileAsBase64(f);
        const out = await window.TGIApi.adminStageUpdate({
          file_name: f.name,
          content_base64: b64,
          target_version: verInp.value.trim()
        });
        showToast(out.message);
        await load();
      } catch (e) { showToast(e.message, true); }
    });
    stage4Btn.addEventListener('click', async () => {
      try { showToast((await window.TGIApi.adminRunUpdateMigrate()).message); await load(); } catch (e) { showToast(e.message, true); }
    });
    stage5Btn.addEventListener('click', async () => {
      try { showToast((await window.TGIApi.adminRunUpdateHealthCheck()).message); await load(); } catch (e) { showToast(e.message, true); }
    });
    stage6Btn.addEventListener('click', async () => {
      try { showToast((await window.TGIApi.adminActivateUpdate()).message); await load(); } catch (e) { showToast(e.message, true); }
    });
    rbBtn.addEventListener('click', async () => {
      if (!rbChk.input.checked) return showToast('Check Confirm Rollback first.', true);
      try {
        const out = await window.TGIApi.adminRollbackUpdate(true, 'Admin manual rollback');
        showToast(out.message);
        await load();
      } catch (e) { showToast(e.message, true); }
    });

    PANEL_LOADERS.set('updates_center', load);
  }

  // ── 9. GRANULAR RBAC, SECURITY AUDIT & DEMO CLEANUP ─────────────────────────
  function mountRbacSecurityPanel() {
    const sec = createPanelShell(
      'rbac_security',
      'Admin Roles (RBAC), Security Audit & Safe Demo Cleanup',
      'Assign least-privilege sub-roles to admin staff, inspect immutable audit logs, and safely clean incomplete/test records.'
    );
    if (!sec) return;
    const body = el('div', 'flex flex-col gap-5');
    sec.appendChild(body);

    const roleCreateForm = el('form', 'grid grid-cols-1 md:grid-cols-3 gap-2 p-4 rounded-md bg-light-surface-container-low border border-light-outline-variant');
    const rKey = inp('', { placeholder: 'ROLE_KEY (e.g. CONTENT_EDITOR)' });
    const rName = inp('', { placeholder: 'Display Name *' });
    const rDesc = inp('', { placeholder: 'Description' });
    const rSubmit = el('button', 'md:col-span-3 px-4 py-2 rounded bg-light-primary text-white font-label text-label-sm justify-self-start', '+ Create Admin Sub-Role');
    rSubmit.type = 'submit';
    roleCreateForm.append(labeled('Role Key', rKey), labeled('Display Name', rName), labeled('Description', rDesc), rSubmit);

    const rolesBox = el('div', 'flex flex-col gap-3');
    const staffBox = el('div', 'flex flex-col gap-2');

    const demoCard = el('div', 'p-4 rounded-md border border-light-outline-variant flex flex-col gap-3');
    const demoList = el('div', 'flex flex-col gap-1.5');
    const demoChk = makeCheckbox('Confirm cleanup of checked flagged test/incomplete records (Auto PRE_RESTORE snapshot first)', false);
    const demoBtn = el('button', 'px-4 py-2 rounded bg-light-error text-white font-label text-label-sm self-start', 'Clean Flagged Test Records');
    demoBtn.type = 'button';
    demoCard.append(el('h3', 'font-title text-title-md', 'Safe Demo / Incomplete Registration Cleanup'), demoList, demoChk.wrap, demoBtn);

    const auditSearch = inp('', { type: 'search', placeholder: 'Filter audit logs by action or table...' });
    const auditBox = el('div', 'max-h-64 overflow-y-auto border border-light-outline-variant rounded p-2 flex flex-col gap-1');

    body.append(
      roleCreateForm,
      el('h3', 'font-title text-title-md', 'Role Permission Matrix'),
      rolesBox,
      el('h3', 'font-title text-title-md', 'Admin Staff Sub-Role Assignments'),
      staffBox,
      demoCard,
      el('h3', 'font-title text-title-md', 'Immutable Security Audit Log'),
      auditSearch,
      auditBox
    );

    let allAuditLogs = [];
    let demoCheckboxes = new Map();

    function renderAudit() {
      const q = auditSearch.value.trim().toLowerCase();
      auditBox.textContent = '';
      const filtered = q
        ? allAuditLogs.filter((l) => `${l.action} ${l.target_table} ${l.details_json}`.toLowerCase().includes(q))
        : allAuditLogs;
      for (const l of filtered.slice(0, 60)) {
        auditBox.appendChild(el('div', 'font-mono text-[11px] py-0.5 border-b border-light-outline-variant/50', `[${l.action}] ${l.target_table}#${l.target_id} by #${l.actor_user_id} • ${new Date(l.created_at).toLocaleString()}`));
      }
      if (!filtered.length) auditBox.appendChild(el('div', 'text-[12px] text-light-on-surface-variant p-2', 'No matching audit records.'));
    }
    auditSearch.addEventListener('input', renderAudit);

    async function load() {
      const [rbacRes, auditRes, demoRes] = await Promise.all([
        window.TGIApi.adminGetRbacRoles(),
        window.TGIApi.adminGetSecurityAudit(),
        window.TGIApi.adminPreviewDemoRecords()
      ]);

      rolesBox.textContent = '';
      const roles = rbacRes.data?.roles || [];
      for (const r of roles) {
        const card = el('div', 'p-3 rounded border border-light-outline-variant flex flex-col gap-2');
        card.appendChild(el('div', 'font-semibold text-[13px]', `${r.display_name} (${r.role_key}) — ${r.description || ''}`));
        const permGrid = el('div', 'flex flex-wrap gap-3');
        const permChks = [];
        for (const p of ADMIN_PERM_LIST) {
          const chk = makeCheckbox(p, (r.permissions || []).includes(p));
          if (r.role_key === 'SUPER_ADMIN') chk.input.disabled = true;
          permGrid.appendChild(chk.wrap);
          permChks.push({ perm: p, chk: chk.input });
        }
        card.appendChild(permGrid);
        if (r.role_key !== 'SUPER_ADMIN') {
          const sv = el('button', 'px-3 py-1 rounded bg-light-secondary text-white text-[12px] font-label self-start', 'Save Role Permissions');
          sv.type = 'button';
          sv.addEventListener('click', async () => {
            try {
              const perms = permChks.filter((x) => x.chk.checked).map((x) => x.perm);
              const out = await window.TGIApi.adminUpdateRbacRole(r.role_key, { permissions: perms });
              showToast(out.message);
            } catch (err) { showToast(err.message, true); }
          });
          card.appendChild(sv);
        }
        rolesBox.appendChild(card);
      }

      staffBox.textContent = '';
      for (const adm of (rbacRes.data?.admins || [])) {
        const row = el('div', 'p-2.5 rounded border border-light-outline-variant flex flex-wrap items-center justify-between gap-2 text-[13px]');
        row.appendChild(el('span', '', `${adm.full_name} (${adm.email}) • ${adm.static_id}`));
        const sel = makeSelect(roles.map((r) => [r.role_key, r.display_name]), adm.admin_role_key);
        if (adm.id === 1) sel.disabled = true;
        sel.addEventListener('change', async () => {
          try {
            const out = await window.TGIApi.adminAssignUserRole(adm.id, sel.value);
            showToast(out.message);
          } catch (err) { showToast(err.message, true); }
        });
        row.appendChild(sel);
        staffBox.appendChild(row);
      }

      demoList.textContent = '';
      demoCheckboxes = new Map();
      const candidates = demoRes.data?.candidates || [];
      if (!candidates.length) {
        demoList.appendChild(el('div', 'text-[13px] text-success font-semibold', 'No test, dummy, or incomplete accounts flagged. Real records are clean.'));
      } else {
        for (const c of candidates) {
          const item = makeCheckbox(`${c.full_name} (${c.email}) • ${c.role} • Credits: ${c.credit_balance}`, true);
          demoList.appendChild(item.wrap);
          demoCheckboxes.set(c.id, item.input);
        }
      }

      allAuditLogs = auditRes.data?.audit_logs || [];
      renderAudit();
    }

    roleCreateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await window.TGIApi.adminCreateRbacRole({
          role_key: rKey.value.trim().toUpperCase(),
          display_name: rName.value.trim(),
          description: rDesc.value.trim(),
          permissions: ['dashboard']
        });
        roleCreateForm.reset();
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    demoBtn.addEventListener('click', async () => {
      if (!demoChk.input.checked) return showToast('Please check the explicit cleanup confirmation box first.', true);
      const ids = [];
      demoCheckboxes.forEach((chk, id) => { if (chk.checked) ids.push(id); });
      if (!ids.length) return showToast('No records selected for cleanup.', true);
      try {
        const out = await window.TGIApi.adminCleanupDemoRecords({ confirm_cleanup: true, user_ids: ids });
        demoChk.input.checked = false;
        showToast(out.message);
        await load();
      } catch (err) { showToast(err.message, true); }
    });

    PANEL_LOADERS.set('rbac_security', load);
  }

  window.TGIAdminControl = {
    switchAdminTab,
    createPanelShell,
    showToast,
    el,
    inp,
    labeled,
    makeSelect,
    readFileAsBase64,
    registerLoader: (key, fn) => PANEL_LOADERS.set(key, fn)
  };

  function initAdminControlCenter() {
    buildSidebarAndNavigation();
    mountAnnouncementsPanel();
    mountPromotionsPanel();
    mountPopupsPanel();
    mountDashConfigPanel();
    mountMobileApiPanel();
    mountEmailOtpPanel();
    mountBackupsPanel();
    mountUpdatesPanel();
    mountRbacSecurityPanel();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdminControlCenter);
  } else {
    initAdminControlCenter();
  }
})();
