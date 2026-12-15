(function () {
  'use strict';

  function isMobilePath() {
    return window.location.pathname.includes('-mobile/');
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function isUr() {
    return Boolean(window.TGI_I18N && window.TGI_I18N.getLang() === 'ur');
  }

  function normalizeCourse(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cleanStr = (v) => (typeof v === 'string' ? v.trim() : '');
    const cleanArr = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : []);
    return {
      id: raw.id,
      slug: cleanStr(raw.slug),
      title: cleanStr(raw.title || raw.name) || 'Course',
      title_ur: cleanStr(raw.title_ur),
      category: cleanStr(raw.category || raw.cat) || 'it',
      category_label: cleanStr(raw.category_label || raw.label),
      thumbnail_url: cleanStr(raw.thumbnail_url || raw.thumb),
      description: cleanStr(raw.description || raw.desc),
      description_ur: cleanStr(raw.description_ur),
      target_audience: cleanStr(raw.target_audience),
      target_audience_ur: cleanStr(raw.target_audience_ur),
      benefits: cleanArr(raw.benefits),
      benefits_ur: cleanArr(raw.benefits_ur),
      rating: Number(raw.rating || 4.8),
      review_count: Number(raw.review_count ?? raw.reviews ?? 0),
      show_stars: raw.show_stars,
      feature_video_url: cleanStr(raw.feature_video_url),
      policy_video_url: cleanStr(raw.policy_video_url),
      packages: Array.isArray(raw.packages) ? raw.packages : []
    };
  }

  function makeClickable(node, onActivate, label) {
    if (!node || typeof onActivate !== 'function') return node;
    node.classList.add('cursor-pointer');
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    if (label) node.setAttribute('aria-label', label);
    node.addEventListener('click', (e) => {
      e.preventDefault();
      onActivate();
    });
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onActivate();
      }
    });
    return node;
  }

  function trCourse(c, field) {
    if (window.TGI_I18N && typeof window.TGI_I18N.translateCourseField === 'function') {
      return window.TGI_I18N.translateCourseField(c, field);
    }
    return c[field] || '';
  }

  function parseVideoSource(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const clean = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!clean) return null;

    if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(clean)) {
      return { kind: 'video', src: clean, raw: clean };
    }
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(clean)) {
      return null;
    }

    try {
      const u = new URL(clean);
      const host = u.hostname.toLowerCase();

      // YouTube URL formats: watch?v=, youtu.be/, /embed/, /shorts/
      let ytId = '';
      if (host === 'youtu.be' || host === 'www.youtu.be') {
        ytId = u.pathname.replace(/^\/+/, '').split('/')[0];
      } else if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
        if (u.pathname === '/watch') {
          ytId = u.searchParams.get('v') || '';
        } else {
          const parts = u.pathname.split('/').filter(Boolean);
          if (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live') {
            ytId = parts[1] || '';
          }
        }
      }
      if (ytId && /^[A-Za-z0-9_-]{6,20}$/.test(ytId)) {
        return {
          kind: 'iframe',
          embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytId)}?rel=0`,
          raw: clean
        };
      }

      // Vimeo URL formats
      if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
        const segs = u.pathname.split('/').filter(Boolean);
        const vId = segs[segs.length - 1] || '';
        if (/^\d{5,15}$/.test(vId)) {
          return {
            kind: 'iframe',
            embedUrl: `https://player.vimeo.com/video/${encodeURIComponent(vId)}`,
            raw: clean
          };
        }
      }

      return { kind: 'video', src: clean, raw: clean };
    } catch {
      return null;
    }
  }

  function hasAnyVideo(rawCourse) {
    const c = normalizeCourse(rawCourse);
    if (!c) return false;
    return Boolean(parseVideoSource(c.feature_video_url) || parseVideoSource(c.policy_video_url));
  }

  function mountMediaIntoStage(stage, parsed, posterUrl, autoplay) {
    stage.textContent = '';
    if (!parsed) return;

    if (parsed.kind === 'iframe') {
      const iframe = document.createElement('iframe');
      const sep = parsed.embedUrl.includes('?') ? '&' : '?';
      iframe.src = autoplay ? `${parsed.embedUrl}${sep}autoplay=1` : parsed.embedUrl;
      iframe.title = 'Course briefing video';
      iframe.className = 'w-full h-full border-0';
      iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture');
      iframe.setAttribute('allowfullscreen', 'true');
      iframe.setAttribute('loading', 'lazy');
      stage.appendChild(iframe);
      return;
    }

    const vid = document.createElement('video');
    vid.src = parsed.src;
    vid.controls = true;
    vid.playsInline = true;
    vid.preload = 'metadata';
    if (autoplay) vid.autoplay = true;
    if (posterUrl && /^(\/uploads\/|\/assets\/|https?:\/\/)/i.test(posterUrl)) {
      vid.poster = posterUrl;
    }
    vid.className = 'w-full h-full object-contain bg-black';
    vid.setAttribute('controlsList', 'nodownload');
    stage.appendChild(vid);
  }

  function createInlineBriefingWidget(rawCourse, options) {
    const course = normalizeCourse(rawCourse);
    const opts = options || {};
    const compact = Boolean(opts.compact);
    const ur = isUr();

    const fvParsed = parseVideoSource(course?.feature_video_url || '');
    const pvParsed = parseVideoSource(course?.policy_video_url || '');

    // Hide video section cleanly for this course if neither video has been uploaded
    if (!fvParsed && !pvParsed) {
      return null;
    }

    let activeKind = opts.initialKind === 'policy'
      ? (pvParsed ? 'policy' : 'feature')
      : (fvParsed ? 'feature' : 'policy');
    let playerMounted = Boolean(opts.autoplay);

    const card = el(
      'section',
      'rounded-md border border-light-outline-variant bg-light-surface-container-low p-3.5 flex flex-col gap-2.5'
    );

    const header = el('div', 'flex flex-wrap items-center justify-between gap-2');
    const titleWrap = el('div', 'min-w-0');
    const heading = el(
      'h4',
      'font-title text-title-md text-light-on-surface flex items-center gap-1.5',
      ''
    );
    const playLeadIcon = el('span', 'material-symbols-outlined text-[18px] text-light-primary', 'smart_display');
    playLeadIcon.setAttribute('aria-hidden', 'true');
    const headingTxt = el(
      'span',
      '',
      ur ? 'کورس ویڈیو بریفنگ' : (fvParsed && pvParsed ? 'Course Features & Policies Video' : (fvParsed ? 'Course Features Video' : 'Course Policies Video'))
    );
    heading.append(playLeadIcon, headingTxt);
    const sub = el(
      'div',
      'text-[12px] text-light-on-surface-variant truncate',
      trCourse(course, 'title') || course.title
    );
    titleWrap.append(heading, sub);

    const tabRow = el('div', 'flex flex-wrap items-center gap-1.5');
    const featBtn = el('button', '');
    featBtn.type = 'button';
    if (!fvParsed) featBtn.classList.add('hidden');
    const polBtn = el('button', '');
    polBtn.type = 'button';
    if (!pvParsed) polBtn.classList.add('hidden');
    tabRow.append(featBtn, polBtn);

    header.append(titleWrap, tabRow);

    const stage = el(
      'div',
      compact
        ? 'w-full aspect-video max-h-60 rounded border border-light-outline-variant bg-light-surface-container-lowest overflow-hidden flex items-center justify-center'
        : 'w-full aspect-video rounded border border-light-outline-variant bg-light-surface-container-lowest overflow-hidden flex items-center justify-center'
    );

    const renderStage = (shouldAutoplay) => {
      if (fvParsed) {
        featBtn.className = activeKind === 'feature'
          ? 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-primary text-light-on-primary font-label text-[11px] whitespace-nowrap'
          : 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-light-outline-variant text-light-on-surface font-label text-[11px] whitespace-nowrap hover:bg-light-surface-container';
        featBtn.textContent = (ur ? 'فیچرز ویڈیو' : 'Features Video') + ' ✓';
      } else {
        featBtn.className = 'hidden';
      }

      if (pvParsed) {
        polBtn.className = activeKind === 'policy'
          ? 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-secondary text-white font-label text-[11px] whitespace-nowrap'
          : 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-light-outline-variant text-light-on-surface font-label text-[11px] whitespace-nowrap hover:bg-light-surface-container';
        polBtn.textContent = (ur ? 'پالیسیز ویڈیو' : 'Policies Video') + ' ✓';
      } else {
        polBtn.className = 'hidden';
      }

      const selectedSource = activeKind === 'policy' ? pvParsed : fvParsed;
      if (!selectedSource) return;

      if (playerMounted || shouldAutoplay) {
        mountMediaIntoStage(stage, selectedSource, course.thumbnail_url, Boolean(shouldAutoplay));
        return;
      }

      // Click-to-play preview stage (shows thumbnail + Play Video button)
      stage.textContent = '';
      const posterBox = el('div', 'relative w-full h-full flex items-center justify-center bg-light-inverse-surface overflow-hidden');
      if (course.thumbnail_url && /^(\/uploads\/|\/assets\/|https?:\/\/)/i.test(course.thumbnail_url)) {
        const bgImg = document.createElement('img');
        bgImg.src = course.thumbnail_url;
        bgImg.alt = `${course.title} preview`;
        bgImg.className = 'absolute inset-0 w-full h-full object-cover opacity-45';
        posterBox.appendChild(bgImg);
      }
      const overlay = el('div', 'relative z-10 flex flex-col items-center gap-2 p-4 text-center');
      const playBtn = el(
        'button',
        'inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-light-primary text-light-on-primary font-label text-label-lg shadow-lg hover:opacity-95 transition-opacity whitespace-nowrap'
      );
      playBtn.type = 'button';
      const pIco = el('span', 'material-symbols-outlined text-[22px]', 'play_circle');
      pIco.setAttribute('aria-hidden', 'true');
      const pTxt = el(
        'span',
        '',
        activeKind === 'policy'
          ? (ur ? 'کورس پالیسیز ویڈیو چلائیں' : 'Play Course Policies Video')
          : (ur ? 'کورس فیچرز ویڈیو چلائیں' : 'Play Course Features Video')
      );
      playBtn.append(pIco, pTxt);
      playBtn.addEventListener('click', () => {
        playerMounted = true;
        mountMediaIntoStage(stage, selectedSource, course.thumbnail_url, true);
      });
      const cap = el(
        'span',
        'text-[11px] font-label text-white bg-black/55 px-2.5 py-0.5 rounded',
        selectedSource.kind === 'iframe' ? 'Streaming Embed Video' : 'Institute Course Video'
      );
      overlay.append(playBtn, cap);
      posterBox.appendChild(overlay);
      stage.appendChild(posterBox);
    };

    featBtn.addEventListener('click', () => {
      activeKind = 'feature';
      renderStage(playerMounted);
    });
    polBtn.addEventListener('click', () => {
      activeKind = 'policy';
      renderStage(playerMounted);
    });

    card.append(header, stage);

    // Compact footer linking target audience (only if filled) + Policies Centre
    const audTxt = String(trCourse(course, 'target_audience') || course.target_audience || '').trim();
    const footRow = el('div', 'flex flex-wrap items-center justify-between gap-2 text-[11px] text-light-on-surface-variant');
    if (audTxt) {
      footRow.appendChild(el('span', '', audTxt));
    }
    const polFootLink = el('a', 'text-light-primary font-label hover:underline whitespace-nowrap ms-auto', ur ? 'پالیسیز سینٹر (POL-01..10)' : 'Institute Policies (POL-01..10)');
    polFootLink.href = '../legal/PoliciesCentre.html';
    footRow.appendChild(polFootLink);
    card.appendChild(footRow);

    renderStage(Boolean(opts.autoplay));
    return card;
  }

  function openCourseVideoModal(rawCourse, preferredKind) {
    const course = normalizeCourse(rawCourse);
    if (!course) return;
    const ur = isUr();

    let modal = document.getElementById('tgiCourseVideoModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'tgiCourseVideoModal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
    }

    let isFull = false;
    const renderModal = () => {
      modal.className = isFull
        ? 'fixed inset-0 z-50 bg-light-surface-container-lowest flex flex-col'
        : 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-6';
      modal.textContent = '';

      const dialog = el(
        'div',
        isFull
          ? 'bg-light-surface-container-lowest w-screen h-screen overflow-y-auto p-5 sm:p-8 flex flex-col gap-4'
          : 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg max-w-4xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 flex flex-col gap-4'
      );

      const topBar = el('div', 'flex flex-wrap items-start justify-between gap-3 border-b border-light-outline-variant pb-3');
      const left = el('div', 'min-w-0 flex-1');
      left.appendChild(el('div', 'font-label text-label-sm text-light-secondary uppercase', `${course.category_label} • ★ ${course.rating.toFixed(1)}`));
      left.appendChild(el('h3', 'font-headline text-headline-md text-light-on-surface', trCourse(course, 'title') || course.title));

      const rightBtns = el('div', 'flex items-center gap-2 shrink-0');
      const fullBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap', isFull ? (ur ? 'مختصر' : 'Compact') : (ur ? 'مکمل صفحہ' : 'Full Page'));
      fullBtn.type = 'button';
      fullBtn.addEventListener('click', () => {
        isFull = !isFull;
        renderModal();
      });
      const closeBtn = el('button', 'px-3 py-1.5 rounded bg-light-surface-container-low border border-light-outline-variant font-label text-label-sm whitespace-nowrap', ur ? 'بند کریں' : 'Close');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => modal.remove());
      rightBtns.append(fullBtn, closeBtn);
      topBar.append(left, rightBtns);
      dialog.appendChild(topBar);

      const playerCard = createInlineBriefingWidget(course, {
        initialKind: preferredKind || (course.feature_video_url ? 'feature' : 'policy'),
        autoplay: hasAnyVideo(course)
      });
      if (playerCard) dialog.appendChild(playerCard);

      const descTxt = String(trCourse(course, 'description') || course.description || '').trim();
      if (descTxt) {
        dialog.appendChild(el('p', 'text-body-md text-light-on-surface-variant', descTxt));
      }

      const rawBenefits = trCourse(course, 'benefits');
      const benefits = Array.isArray(rawBenefits) ? rawBenefits.map((x) => String(x || '').trim()).filter(Boolean) : [];
      if (benefits.length) {
        const benBox = el('div', 'p-3.5 rounded bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-1.5');
        benBox.appendChild(el('div', 'font-title text-title-md text-light-on-surface', ur ? 'کورس کے اہم فوائد' : 'Key Course Benefits'));
        const ul = el('ul', 'list-disc pl-5 text-body-md text-light-on-surface-variant flex flex-col gap-0.5');
        benefits.slice(0, 6).forEach((b) => ul.appendChild(el('li', '', b)));
        benBox.appendChild(ul);
        dialog.appendChild(benBox);
      }

      const footer = el('div', 'flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-light-outline-variant');
      const enrollHref = isMobilePath()
        ? `../admissions-registration-mobile/AdmissionsRegistrationMobile.html?course=${encodeURIComponent(course.id || '')}`
        : `../admissions-registration/AdmissionsRegistration.html?course=${encodeURIComponent(course.id || '')}`;
      const applyLink = el('a', 'px-4 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap', ur ? 'اس کورس میں داخلہ لیں' : 'Select & Apply for Course');
      applyLink.href = enrollHref;
      const pkgLink = el('a', 'px-4 py-2 rounded border border-light-outline-variant bg-white text-light-primary font-label text-label-sm whitespace-nowrap', ur ? 'ہوم کیٹلاگ میں دیکھیں' : 'Open Full Catalogue Page');
      pkgLink.href = isMobilePath()
        ? `../home-mobile/HomeMobile.html?course=${encodeURIComponent(course.id || '')}`
        : `../home/Home.html?course=${encodeURIComponent(course.id || '')}`;
      footer.append(applyLink, pkgLink);
      dialog.appendChild(footer);

      modal.appendChild(dialog);
    };

    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });
    renderModal();
  }

  function openCoursePackageViewer(rawCourse, roleContext, extraOpts) {
    const course = normalizeCourse(rawCourse);
    if (!course) return;
    const opts = extraOpts || {};
    const ur = isUr();
    const creditRate = Math.max(1, Number(opts.creditRatePkr || 10));
    const commPct = Number(opts.firstMonthPct || 10);
    const perAdmCredits = Number(opts.perAdmissionCredits || 50);

    let modal = document.getElementById('tgiCoursePkgModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'tgiCoursePkgModal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
    }

    let isFull = false;
    const render = () => {
      modal.className = isFull
        ? 'fixed inset-0 z-50 bg-light-surface-container-lowest flex flex-col'
        : 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-5';
      modal.textContent = '';

      const dialog = el(
        'div',
        isFull
          ? 'bg-light-surface-container-lowest w-screen h-screen overflow-y-auto p-5 sm:p-10 flex flex-col gap-4'
          : 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg max-w-5xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 flex flex-col gap-4'
      );

      // Header
      const header = el('div', 'flex flex-wrap items-start justify-between gap-3 border-b border-light-outline-variant pb-3');
      const left = el('div', 'flex items-start gap-3 min-w-0 flex-1');
      if (course.thumbnail_url && /^(\/uploads\/|\/assets\/|https?:\/\/)/i.test(course.thumbnail_url)) {
        const img = document.createElement('img');
        img.src = course.thumbnail_url;
        img.alt = course.title;
        img.className = 'w-20 h-14 rounded object-cover border border-light-outline-variant shrink-0 bg-light-surface-container-low';
        left.appendChild(img);
      }
      const txtWrap = el('div', 'min-w-0');
      const catBits = [course.category_label, course.show_stars !== 0 ? `★ ${course.rating.toFixed(1)} (${course.review_count})` : ''].filter(Boolean);
      if (catBits.length) {
        txtWrap.appendChild(el('div', 'font-label text-label-sm text-light-secondary uppercase', catBits.join(' • ')));
      }
      txtWrap.appendChild(el('h3', 'font-headline text-headline-md text-light-on-surface', trCourse(course, 'title') || course.title));
      left.appendChild(txtWrap);

      const controls = el('div', 'flex items-center gap-2 shrink-0');
      const fullBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap', isFull ? (ur ? 'مختصر مینو' : 'Compact Menu') : (ur ? 'مکمل صفحہ' : 'Full Page View'));
      fullBtn.type = 'button';
      fullBtn.addEventListener('click', () => {
        isFull = !isFull;
        render();
      });
      const closeBtn = el('button', 'px-3 py-1.5 rounded bg-light-surface-container-low border border-light-outline-variant font-label text-label-sm whitespace-nowrap', ur ? 'بند کریں' : 'Close');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => modal.remove());
      controls.append(fullBtn, closeBtn);
      header.append(left, controls);
      dialog.appendChild(header);

      const descText = String(trCourse(course, 'description') || course.description || '').trim();
      if (descText) {
        dialog.appendChild(el('p', 'text-body-md text-light-on-surface-variant', descText));
      }

      // Embedded Video Player (only shown when at least one video is uploaded for this course)
      const videoWidget = createInlineBriefingWidget(course, {
        initialKind: course.feature_video_url ? 'feature' : 'policy'
      });
      if (videoWidget) {
        dialog.appendChild(videoWidget);
      }

      // Audience & Benefits (hidden individually when empty for this course)
      const audVal = String(trCourse(course, 'target_audience') || course.target_audience || '').trim();
      const rawBens = trCourse(course, 'benefits');
      const bensList = Array.isArray(rawBens) ? rawBens.map((x) => String(x || '').trim()).filter(Boolean) : [];
      if (audVal || bensList.length) {
        const infoGrid = el('div', `grid grid-cols-1 ${audVal && bensList.length ? 'md:grid-cols-2' : ''} gap-3`);
        if (audVal) {
          const audCard = el('div', 'p-3.5 rounded bg-light-surface-container-low border border-light-outline-variant');
          audCard.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', ur ? 'یہ کورس کن لوگوں کے لیے ہے؟' : 'Who This Course Is For'));
          audCard.appendChild(el('p', 'text-body-md text-light-on-surface-variant mt-1', audVal));
          infoGrid.appendChild(audCard);
        }
        if (bensList.length) {
          const benCard = el('div', 'p-3.5 rounded bg-light-surface-container-low border border-light-outline-variant');
          benCard.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', ur ? 'کورس کے فوائد' : 'Course Benefits'));
          const benUl = el('ul', 'list-disc pl-5 text-body-md text-light-on-surface-variant mt-1 flex flex-col gap-0.5');
          bensList.forEach((b) => benUl.appendChild(el('li', '', b)));
          benCard.appendChild(benUl);
          infoGrid.appendChild(benCard);
        }
        dialog.appendChild(infoGrid);
      }

      // Pricing Tiers
      const pkgs = Array.isArray(course.packages) ? course.packages : [];
      if (pkgs.length) {
        dialog.appendChild(el('h4', 'font-title text-title-md text-light-on-surface', ur ? 'دستیاب فیس پیکیجز' : 'Available Packages & Pricing Tiers'));
      }
      const copyToast = el('p', 'hidden text-[12px] text-success font-semibold');
      dialog.appendChild(copyToast);

      const pkgGrid = el('div', 'grid grid-cols-1 md:grid-cols-3 gap-3');
      pkgs.forEach((p) => {
        const tierFee = Number(p.fee_pkr || 0);
        const crEq = Math.ceil(tierFee / creditRate);
        const card = el(
          'article',
          p.is_featured
            ? 'p-3.5 rounded-md border-2 border-light-primary bg-light-surface-container-lowest flex flex-col justify-between gap-2.5'
            : 'p-3.5 rounded-md border border-light-outline-variant bg-light-surface-container-low flex flex-col justify-between gap-2.5'
        );
        const top = el('div', 'flex flex-col gap-1');
        const tName = (window.TGI_I18N ? window.TGI_I18N.translatePkgField(p, 'tier_name') : p.tier_name) || p.tier_name || '';
        const tDur = String((window.TGI_I18N ? window.TGI_I18N.translatePkgField(p, 'duration_summary') : p.duration_summary) || '').trim();
        const tDesc = String((window.TGI_I18N ? window.TGI_I18N.translatePkgField(p, 'description') : p.description) || '').trim();
        if (tName) top.appendChild(el('h5', 'font-title text-title-md text-light-on-surface', tName));
        top.appendChild(el('div', 'font-mono text-mono-md text-light-primary tabular-nums', `Rs. ${tierFee.toLocaleString()} PKR · ${crEq} Cr`));
        if (tDur) top.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', tDur));
        if (tDesc) top.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', tDesc));

        if (roleContext === 'AGENT') {
          const ac = p.agent_commission;
          const pct = ac ? Number(ac.commission_pct) : commPct;
          const commPkr = ac ? Number(ac.fee_commission_pkr) : Math.round((tierFee * pct) / 100);
          const commCr = ac ? Number(ac.fee_commission_credits) : Math.round(commPkr / creditRate);
          const bonusCr = ac ? Number(ac.admission_bonus_credits) : perAdmCredits;
          const totalCr = ac ? Number(ac.total_est_credits) : (bonusCr + commCr);
          const totalPkr = ac ? Number(ac.total_est_pkr) : (totalCr * creditRate);
          const commBox = el('div', 'mt-1 p-2 rounded bg-success-container text-on-success-container text-[11px] font-mono tabular-nums flex flex-col gap-0.5');
          commBox.appendChild(el('div', 'font-bold', `Your Agent Earning: Rs. ${totalPkr.toLocaleString()} (${totalCr} Cr)`));
          commBox.appendChild(el('div', '', `+${bonusCr} Cr Bonus + ${commCr} Cr (${pct}% 1st-mo fee)`));
          top.appendChild(commBox);
        }

        const rawFeats = window.TGI_I18N ? window.TGI_I18N.translatePkgField(p, 'features') : p.features;
        const feats = Array.isArray(rawFeats) ? rawFeats.map((x) => String(x || '').trim()).filter(Boolean) : [];
        if (feats.length) {
          const ul = el('ul', 'mt-1 flex flex-col gap-0.5 text-[12px] text-light-on-surface');
          feats.forEach((f) => ul.appendChild(el('li', '', `✓ ${f}`)));
          top.appendChild(ul);
        }
        card.appendChild(top);

        if (roleContext === 'AGENT') {
          const copyBtn = el('button', 'w-full px-3 py-2 rounded bg-light-secondary text-white font-label text-label-sm whitespace-nowrap', ur ? 'ریفرل لنک کاپی کریں' : 'Copy Course Referral Link');
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', async () => {
            const refCode = opts.agentStaticId || '';
            const targetUrl = `${window.location.origin}/admissions-registration/AdmissionsRegistration.html?course=${encodeURIComponent(course.id)}&pkg=${encodeURIComponent(p.id || '')}${refCode ? `&ref=${encodeURIComponent(refCode)}` : ''}`;
            try {
              if (navigator.clipboard) await navigator.clipboard.writeText(targetUrl);
              copyToast.textContent = `Copied referral link for ${course.title} (${tName}): ${targetUrl}`;
              copyToast.classList.remove('hidden');
            } catch {
              copyToast.textContent = `Referral link: ${targetUrl}`;
              copyToast.classList.remove('hidden');
            }
          });
          card.appendChild(copyBtn);
        } else {
          const payHref = isMobilePath()
            ? `../fee-checkout-mobile/FeeCheckoutMobile.html?course=${encodeURIComponent(course.id)}&pkg=${encodeURIComponent(p.id || '')}`
            : `../fee-checkout/FeeCheckout.html?course=${encodeURIComponent(course.id)}&pkg=${encodeURIComponent(p.id || '')}`;
          const cta = el('a', 'w-full inline-flex items-center justify-center px-3 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm whitespace-nowrap', ur ? 'یہ پیکیج منتخب کریں' : 'Select & Proceed to Fee');
          cta.href = payHref;
          card.appendChild(cta);
        }
        pkgGrid.appendChild(card);
      });
      dialog.appendChild(pkgGrid);

      // Feature comparison table
      const allFeatures = [];
      const seen = new Set();
      pkgs.forEach((p) => (p.features || []).forEach((f) => {
        const key = String(f).trim();
        if (key && !seen.has(key.toLowerCase())) {
          seen.add(key.toLowerCase());
          allFeatures.push(key);
        }
      }));
      if (allFeatures.length) {
        const cmpWrap = el('div', 'overflow-x-auto border border-light-outline-variant rounded-md');
        const tbl = el('table', 'w-full text-left border-collapse text-[12px]');
        const thead = el('thead', 'bg-light-surface-container-low border-b border-light-outline-variant');
        const hr = document.createElement('tr');
        hr.appendChild(el('th', 'px-3 py-2 font-label text-light-on-surface-variant', ur ? 'خصوصیت' : 'Feature'));
        pkgs.forEach((p) => hr.appendChild(el('th', 'px-3 py-2 font-title text-center whitespace-nowrap', p.tier_name)));
        thead.appendChild(hr);
        const tbody = el('tbody', 'divide-y divide-light-outline-variant');
        allFeatures.forEach((fk) => {
          const tr = document.createElement('tr');
          tr.appendChild(el('td', 'px-3 py-1.5 font-medium', window.TGI_I18N ? window.TGI_I18N.translatePhrase(fk) : fk));
          pkgs.forEach((p) => {
            const hasIt = (p.features || []).some((x) => String(x).trim().toLowerCase() === fk.toLowerCase());
            tr.appendChild(el('td', `px-3 py-1.5 text-center font-semibold ${hasIt ? 'text-success' : 'text-light-outline'}`, hasIt ? '✓' : '—'));
          });
          tbody.appendChild(tr);
        });
        tbl.append(thead, tbody);
        cmpWrap.appendChild(tbl);
        dialog.appendChild(cmpWrap);
      }

      modal.appendChild(dialog);
    };

    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });
    render();
  }

  function renderPortalCourseCatalogue(mountEl, rawCourses, roleContext, extraOpts) {
    if (!mountEl) return;
    const courses = (Array.isArray(rawCourses) ? rawCourses : []).map(normalizeCourse).filter(Boolean);
    const ur = isUr();
    mountEl.textContent = '';

    const section = el('section', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-md sm:p-gutter-lg flex flex-col gap-3');
    const head = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2.5');
    const headTxt = el('div');
    headTxt.appendChild(el('h2', 'font-title text-title-md sm:text-title-lg text-light-on-surface', ur ? 'کورسز، پیکیجز اور بریفنگ ویڈیوز' : 'Course Packages & Briefing Videos'));
    headTxt.appendChild(el('p', 'text-[12px] sm:text-body-md text-light-on-surface-variant', roleContext === 'AGENT'
      ? (ur ? 'ہر کورس کی فیچرز و پالیسیز ویڈیو دیکھیں اور طلبہ کو گائیڈ کرنے کے لیے پیکیجز چیک کریں۔' : 'Play each course’s Admin-uploaded Features & Policies video and open View Packages to share fees and commissions.')
      : (ur ? 'کسی بھی کورس کی فیچرز اور پالیسیز ویڈیو چلائیں یا پیکیجز کا موازنہ کریں۔' : 'Play Features & Policies videos or open View Packages for any institute course.')));

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = ur ? 'کورس تلاش کریں...' : 'Search courses...';
    searchInput.className = 'px-3 py-1.5 rounded bg-light-surface-container-low border border-light-outline-variant text-[13px] w-full sm:w-56';

    head.append(headTxt, searchInput);
    section.appendChild(head);

    let catFilter = 'all';
    const filterRow = el('div', 'flex flex-wrap gap-1.5');
    const cats = [
      ['all', ur ? 'تمام کورسز' : 'All Courses'],
      ['ecommerce', ur ? 'ای کامرس' : 'E-Commerce'],
      ['digital', ur ? 'ڈیجیٹل' : 'Digital Skills'],
      ['programming', ur ? 'پروگرامنگ' : 'Programming'],
      ['it', ur ? 'آئی ٹی' : 'IT']
    ];
    const grid = el('div', 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3');

    const drawCards = () => {
      const q = searchInput.value.trim().toLowerCase();
      const list = courses.filter((c) => {
        const okCat = catFilter === 'all' || c.category === catFilter;
        const okQ = !q || c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
        return okCat && okQ;
      });
      grid.textContent = '';
      if (!list.length) {
        grid.appendChild(el('div', 'col-span-full p-4 rounded bg-light-surface-container-low text-center text-body-md text-light-on-surface-variant', ur ? 'کوئی کورس نہیں ملا۔' : 'No matching courses found.'));
        return;
      }
      list.forEach((c) => {
        const card = el('article', 'rounded-md border border-light-outline-variant bg-light-surface-container-low p-3 flex flex-col justify-between gap-2.5');
        const openCourseDetails = () => openCoursePackageViewer(c, roleContext, extraOpts);
        const top = el('div', 'flex items-start gap-2.5');
        if (c.thumbnail_url && /^(\/uploads\/|\/assets\/|https?:\/\/)/i.test(c.thumbnail_url)) {
          const img = document.createElement('img');
          img.src = c.thumbnail_url;
          img.alt = c.title;
          img.className = 'w-16 h-12 rounded object-cover border border-light-outline-variant shrink-0 bg-white hover:opacity-90 transition-opacity';
          makeClickable(img, openCourseDetails, `View ${c.title} packages`);
          top.appendChild(img);
        }
        const meta = el('div', 'min-w-0 flex-1');
        const hasPkgs = Array.isArray(c.packages) && c.packages.length > 0;
        const minFee = hasPkgs ? Math.min(...c.packages.map((p) => Number(p.fee_pkr) || 0)) : 0;
        const crEq = minFee > 0 ? Math.ceil(minFee / Math.max(1, Number(extraOpts?.creditRatePkr || 10))) : 0;
        const catParts = [c.category_label, hasPkgs ? `From Rs. ${minFee.toLocaleString()} (${crEq} Cr)` : ''].filter(Boolean);
        if (catParts.length) {
          meta.appendChild(el('div', 'text-[11px] font-label text-light-secondary truncate', catParts.join(' · ')));
        }
        const titleNode = el('div', 'font-title text-[14px] text-light-on-surface leading-snug hover:text-light-primary hover:underline', trCourse(c, 'title') || c.title);
        makeClickable(titleNode, openCourseDetails, `View ${c.title} packages`);
        meta.appendChild(titleNode);

        if (roleContext === 'AGENT' && hasPkgs) {
          const earnings = c.packages.map((p) => {
            if (p.agent_commission) return Number(p.agent_commission.total_est_pkr || 0);
            const fee = Number(p.fee_pkr || 0);
            const pct = Number(extraOpts?.firstMonthPct || 10);
            const bonusCr = Number(extraOpts?.perAdmissionCredits || 50);
            const rate = Math.max(1, Number(extraOpts?.creditRatePkr || 10));
            return Math.round((fee * pct) / 100) + (bonusCr * rate);
          });
          const minEarn = Math.min(...earnings);
          const maxEarn = Math.max(...earnings);
          meta.appendChild(el(
            'div',
            'text-[11px] font-mono text-success font-semibold mt-0.5 tabular-nums',
            minEarn === maxEarn
              ? `Earn Rs. ${minEarn.toLocaleString()} / admission`
              : `Earn Rs. ${minEarn.toLocaleString()}–${maxEarn.toLocaleString()} / admission`
          ));
        }

        const fv = Boolean(parseVideoSource(c.feature_video_url));
        const pv = Boolean(parseVideoSource(c.policy_video_url));
        if (fv || pv) {
          const vidLine = [fv ? 'Features Video' : '', pv ? 'Policies Video' : ''].filter(Boolean).join(' · ');
          meta.appendChild(el('div', 'text-[11px] mt-0.5 text-success font-medium', vidLine));
        }
        top.appendChild(meta);

        const actions = el('div', 'flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-light-outline-variant');
        if (fv || pv) {
          const playBtn = el('button', 'inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-secondary text-white font-label text-[11px] whitespace-nowrap hover:opacity-95');
          playBtn.type = 'button';
          const pIcon = el('span', 'material-symbols-outlined text-[15px]', 'play_circle');
          pIcon.setAttribute('aria-hidden', 'true');
          playBtn.append(pIcon, el('span', '', ur ? 'ویڈیو چلائیں' : 'Play Video'));
          playBtn.addEventListener('click', () => openCourseVideoModal(c, fv ? 'feature' : 'policy'));
          actions.appendChild(playBtn);
        }

        const pkgBtn = el('button', 'px-2.5 py-1 rounded bg-white border border-light-outline-variant text-light-primary font-label text-[11px] whitespace-nowrap hover:bg-light-primary hover:text-white ms-auto', ur ? 'پیکیجز دیکھیں' : 'View Packages');
        pkgBtn.type = 'button';
        pkgBtn.addEventListener('click', openCourseDetails);

        actions.appendChild(pkgBtn);
        card.append(top, actions);
        grid.appendChild(card);
      });
    };

    const drawCatButtons = () => {
      filterRow.textContent = '';
      cats.forEach(([key, label]) => {
        const b = el(
          'button',
          catFilter === key
            ? 'px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-label text-[11px] whitespace-nowrap'
            : 'px-3 py-1 rounded-full bg-light-surface-container-low border border-light-outline-variant text-light-on-surface font-label text-[11px] whitespace-nowrap',
          label
        );
        b.type = 'button';
        b.addEventListener('click', () => {
          catFilter = key;
          drawCatButtons();
          drawCards();
        });
        filterRow.appendChild(b);
      });
    };

    searchInput.addEventListener('input', drawCards);
    drawCatButtons();
    drawCards();
    section.append(filterRow, grid);
    mountEl.appendChild(section);
  }

  window.TGICourseVideo = {
    parseVideoSource,
    hasAnyVideo,
    createInlineBriefingWidget,
    openCourseVideoModal,
    openCoursePackageViewer,
    renderPortalCourseCatalogue
  };
})();
