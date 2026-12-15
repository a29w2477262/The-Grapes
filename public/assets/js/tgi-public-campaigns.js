(function () {
  if (window.__TGI_CAMPAIGNS_INIT) return;
  window.__TGI_CAMPAIGNS_INIT = true;

  const isAdmin = window.location.pathname.toLowerCase().includes('/admin-dashboard');

  let cachedState = { announcement_bars: [], popups: [], promotions: [], maintenance_mode: { enabled: false } };
  let activePopupTimer = null;
  let shownInPagePopups = new Set();

  function getLang() {
    return window.TGI_I18N ? window.TGI_I18N.getLang() : 'en';
  }

  function safeUrl(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    if (/^(\/|\.\.\/|\.\/)/.test(val)) return val;
    try {
      const u = new URL(val);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch { /* ignore */ }
    return '';
  }

  function ensureStyles() {
    if (document.getElementById('tgi-campaign-styles')) return;
    const style = document.createElement('style');
    style.id = 'tgi-campaign-styles';
    style.textContent = [
      '@keyframes tgiTicker { 0% { transform: translateX(0%); } 100% { transform: translateX(-50%); } }',
      '.tgi-ticker-track { display: inline-flex; gap: 3rem; white-space: nowrap; will-change: transform; animation: tgiTicker var(--tgi-ticker-sec, 18s) linear infinite; }',
      '.tgi-ticker-wrap:hover .tgi-ticker-track { animation-play-state: paused; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  function getBarVersion(bar) {
    return String(bar?.updated_at || bar?.created_at || '1');
  }

  function isBarDismissed(bar) {
    try {
      const stored = sessionStorage.getItem(`tgi_dismiss_bar_${bar?.id}`);
      if (!stored) return false;
      return stored === getBarVersion(bar);
    } catch { return false; }
  }

  function dismissBar(bar) {
    try { sessionStorage.setItem(`tgi_dismiss_bar_${bar?.id}`, getBarVersion(bar)); } catch { /* ignore */ }
  }

  function canShowPopup(pop) {
    if (!pop || shownInPagePopups.has(pop.id)) return false;
    const freq = String(pop.frequency || 'ONCE_PER_DAY').toUpperCase();
    const sessKey = `tgi_pop_sess_${pop.id}`;
    const permKey = `tgi_pop_perm_${pop.id}`;
    const tsKey = `tgi_pop_ts_${pop.id}`;
    try {
      if (freq === 'EVERY_VISIT') return true;
      if (freq === 'ONCE_PER_SESSION') return sessionStorage.getItem(sessKey) !== '1';
      if (freq === 'UNTIL_DISMISSED' || freq === 'ONCE_PER_USER') return localStorage.getItem(permKey) !== '1';
      if (freq === 'ONCE_PER_DAY' || freq === 'CUSTOM_HOURS') {
        const prev = Number(localStorage.getItem(tsKey) || 0);
        if (!prev) return true;
        const hrs = freq === 'ONCE_PER_DAY' ? 24 : Math.max(1, Number(pop.custom_hours || 24));
        return Date.now() - prev >= hrs * 3600000;
      }
    } catch { return true; }
    return true;
  }

  function markPopupShown(pop, dismissed = false) {
    shownInPagePopups.add(pop.id);
    const freq = String(pop.frequency || 'ONCE_PER_DAY').toUpperCase();
    try {
      sessionStorage.setItem(`tgi_pop_sess_${pop.id}`, '1');
      localStorage.setItem(`tgi_pop_ts_${pop.id}`, String(Date.now()));
      if (dismissed || freq === 'ONCE_PER_USER' || freq === 'UNTIL_DISMISSED') {
        localStorage.setItem(`tgi_pop_perm_${pop.id}`, '1');
      }
    } catch { /* ignore */ }
  }

  function renderMaintenanceBanner() {
    let banner = document.getElementById('tgiMaintenanceBanner');
    if (!cachedState.maintenance_mode?.enabled) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'tgiMaintenanceBanner';
      banner.className = 'w-full px-4 py-2.5 bg-warning-container text-on-warning-container border-b border-light-outline-variant text-center font-label text-label-sm z-50';
      document.body.insertAdjacentElement('afterbegin', banner);
    }
    banner.textContent = cachedState.maintenance_mode.message || 'Scheduled maintenance is currently in progress. Some actions may be temporarily paused.';
  }

  function renderAnnouncementBars() {
    ensureStyles();
    let wrap = document.getElementById('tgiAnnouncementBarWrap');
    const bars = (cachedState.announcement_bars || []).filter((b) => !isBarDismissed(b));
    if (!bars.length) {
      if (wrap) wrap.remove();
      return;
    }
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'tgiAnnouncementBarWrap';
      wrap.className = 'w-full flex flex-col z-40';
      const maint = document.getElementById('tgiMaintenanceBanner');
      if (maint) maint.insertAdjacentElement('afterend', wrap);
      else document.body.insertAdjacentElement('afterbegin', wrap);
    }
    wrap.textContent = '';

    const lang = getLang();
    for (const bar of bars) {
      const row = document.createElement('div');
      row.className = 'w-full px-3 sm:px-6 py-2 flex items-center justify-between gap-3 border-b border-black/10';
      row.style.backgroundColor = /^#[0-9A-Fa-f]{6}$/.test(bar.bg_color || '') ? bar.bg_color : '#14213D';
      row.style.color = /^#[0-9A-Fa-f]{6}$/.test(bar.text_color || '') ? bar.text_color : '#FFFFFF';
      row.style.fontSize = `${Math.max(11, Math.min(20, Number(bar.font_size_px || 13)))}px`;

      const title = lang === 'ur' && bar.title_ur ? bar.title_ur : bar.title;
      const msg = lang === 'ur' && bar.message_ur ? bar.message_ur : bar.message;
      const ctaText = lang === 'ur' && bar.cta_text_ur ? bar.cta_text_ur : bar.cta_text;
      const ctaHref = safeUrl(bar.cta_url);

      const contentBox = document.createElement('div');
      contentBox.className = 'flex-1 min-w-0 flex items-center gap-2 overflow-hidden';

      const icon = document.createElement('span');
      icon.className = 'material-symbols-outlined text-[18px] shrink-0';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = bar.icon_name || 'campaign';
      contentBox.appendChild(icon);

      const buildLine = () => {
        const line = document.createElement('div');
        line.className = 'flex items-center gap-2';
        if (title) {
          const strong = document.createElement('strong');
          strong.className = 'font-bold shrink-0';
          strong.textContent = title;
          line.appendChild(strong);
        }
        const span = document.createElement('span');
        span.textContent = msg;
        line.appendChild(span);
        if (ctaText && ctaHref) {
          const a = document.createElement('a');
          a.href = ctaHref;
          a.className = 'ms-2 px-2.5 py-0.5 rounded bg-white/20 hover:bg-white/30 font-semibold underline-offset-2 whitespace-nowrap';
          a.style.color = 'inherit';
          a.textContent = ctaText;
          line.appendChild(a);
        }
        return line;
      };

      if (bar.scrolling_enabled) {
        const tickerWrap = document.createElement('div');
        tickerWrap.className = 'tgi-ticker-wrap flex-1 min-w-0 overflow-hidden';
        const track = document.createElement('div');
        track.className = 'tgi-ticker-track';
        track.style.setProperty('--tgi-ticker-sec', `${Math.max(8, Math.min(60, Number(bar.scroll_speed_sec || 18)))}s`);
        track.appendChild(buildLine());
        track.appendChild(buildLine());
        tickerWrap.appendChild(track);
        contentBox.appendChild(tickerWrap);
      } else {
        const staticWrap = document.createElement('div');
        staticWrap.className = 'flex flex-wrap items-center gap-1.5';
        staticWrap.appendChild(buildLine());
        contentBox.appendChild(staticWrap);
      }

      row.appendChild(contentBox);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Dismiss announcement');
      closeBtn.className = 'px-1.5 py-0.5 rounded hover:bg-white/20 text-xs font-bold shrink-0';
      closeBtn.style.color = 'inherit';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', () => {
        dismissBar(bar);
        renderAnnouncementBars();
      });
      row.appendChild(closeBtn);
      wrap.appendChild(row);
    }
  }

  function showPopupElement(pop, isPreview = false) {
    const existing = document.getElementById('tgiPopupLayer');
    if (existing) existing.remove();

    const lang = getLang();
    const title = lang === 'ur' && pop.title_ur ? pop.title_ur : pop.title;
    const body = lang === 'ur' && pop.body_ur ? pop.body_ur : pop.body;
    const ctaText = lang === 'ur' && pop.cta_text_ur ? pop.cta_text_ur : pop.cta_text;
    const ctaHref = safeUrl(pop.cta_url);
    const imgUrl = safeUrl(pop.image_url);
    const pos = String(pop.position || 'CENTER').toUpperCase();

    const layer = document.createElement('div');
    layer.id = 'tgiPopupLayer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', pos === 'CENTER' ? 'true' : 'false');
    if (pos === 'CENTER') {
      layer.className = 'fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4';
    } else if (pos === 'BOTTOM_RIGHT') {
      layer.className = 'fixed bottom-5 right-5 z-50 max-w-[calc(100vw-2rem)]';
    } else if (pos === 'BOTTOM_LEFT') {
      layer.className = 'fixed bottom-5 left-5 z-50 max-w-[calc(100vw-2rem)]';
    } else {
      layer.className = 'fixed top-5 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)]';
    }

    const card = document.createElement('div');
    card.className = 'rounded-lg shadow-2xl border border-light-outline-variant overflow-hidden flex flex-col';
    card.style.width = `${Math.max(280, Math.min(820, Number(pop.width_px || 480)))}px`;
    card.style.maxWidth = 'calc(100vw - 2rem)';
    card.style.backgroundColor = /^#[0-9A-Fa-f]{6}$/.test(pop.bg_color || '') ? pop.bg_color : '#FFFFFF';
    card.style.color = /^#[0-9A-Fa-f]{6}$/.test(pop.text_color || '') ? pop.text_color : '#18181B';

    const openOfferLink = () => {
      if (!ctaHref) return;
      if (!isPreview) markPopupShown(pop, true);
      window.location.href = ctaHref;
    };

    if (imgUrl) {
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = title || 'Announcement';
      img.className = ctaHref ? 'w-full max-h-48 object-cover cursor-pointer hover:opacity-95 transition-opacity' : 'w-full max-h-48 object-cover';
      if (ctaHref) img.addEventListener('click', openOfferLink);
      card.appendChild(img);
    }

    const inner = document.createElement('div');
    inner.className = 'p-5 flex flex-col gap-3';

    const headRow = document.createElement('div');
    headRow.className = 'flex items-start justify-between gap-3';
    if (title) {
      const h = document.createElement('h3');
      h.className = ctaHref ? 'font-title text-title-lg font-semibold leading-snug cursor-pointer hover:underline' : 'font-title text-title-lg font-semibold leading-snug';
      h.textContent = title;
      if (ctaHref) h.addEventListener('click', openOfferLink);
      headRow.appendChild(h);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close message');
    closeBtn.className = 'px-2 py-1 rounded border border-current/20 text-xs font-bold hover:opacity-75 shrink-0 ms-auto';
    closeBtn.textContent = '✕';
    const closeHandler = () => {
      if (!isPreview) markPopupShown(pop, true);
      layer.remove();
      document.removeEventListener('keydown', onEsc);
    };
    const onEsc = (ev) => { if (ev.key === 'Escape') closeHandler(); };
    closeBtn.addEventListener('click', closeHandler);
    document.addEventListener('keydown', onEsc);
    headRow.appendChild(closeBtn);
    inner.appendChild(headRow);

    if (body) {
      const p = document.createElement('p');
      p.className = 'text-body-md leading-relaxed whitespace-pre-line opacity-90';
      p.textContent = body;
      inner.appendChild(p);
    }

    const foot = document.createElement('div');
    foot.className = 'flex flex-wrap items-center justify-end gap-2 pt-2';
    const dismissLink = document.createElement('button');
    dismissLink.type = 'button';
    dismissLink.className = 'px-3 py-1.5 rounded border border-current/25 font-label text-label-sm hover:opacity-80';
    dismissLink.textContent = lang === 'ur' ? 'بند کریں' : 'Dismiss';
    dismissLink.addEventListener('click', closeHandler);
    foot.appendChild(dismissLink);

    if (ctaText && ctaHref) {
      const a = document.createElement('a');
      a.href = ctaHref;
      a.className = 'px-4 py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:opacity-95';
      a.textContent = ctaText;
      a.addEventListener('click', () => {
        if (!isPreview) markPopupShown(pop, true);
      });
      foot.appendChild(a);
    }

    inner.appendChild(foot);
    card.appendChild(inner);
    layer.appendChild(card);

    if (pos === 'CENTER') {
      layer.addEventListener('click', (ev) => {
        if (ev.target === layer) closeHandler();
      });
    }

    document.body.appendChild(layer);
    if (!isPreview) markPopupShown(pop, false);
  }

  function schedulePopupDisplay() {
    clearTimeout(activePopupTimer);
    const eligible = (cachedState.popups || []).find((p) => canShowPopup(p));
    if (!eligible) return;
    const delayMs = Math.max(0, Math.min(120, Number(eligible.delay_seconds || 1))) * 1000;
    activePopupTimer = setTimeout(() => {
      if (canShowPopup(eligible)) showPopupElement(eligible, false);
    }, delayMs);
  }

  async function loadCampaigns() {
    try {
      const res = await fetch(`/api/v1/public/campaigns?page=${encodeURIComponent(window.location.pathname)}`, {
        credentials: 'include',
        cache: 'no-store'
      });
      const json = await res.json().catch(() => null);
      if (json && json.success && json.data) {
        cachedState = json.data;
        renderMaintenanceBanner();
        renderAnnouncementBars();
        schedulePopupDisplay();
      }
    } catch { /* silent */ }
  }

  function connectPublicStream() {
    if (typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource('/api/v1/realtime/public-stream');
      ['announcement:updated', 'popup:updated', 'promotion:updated', 'maintenance:updated'].forEach((evtName) => {
        es.addEventListener(evtName, () => {
          loadCampaigns();
        });
      });
      es.addEventListener('site_config:updated', () => {
        window.dispatchEvent(new CustomEvent('tgi:siteconfig-updated'));
      });
    } catch { /* fallback polling/realtime handles it */ }
  }

  window.addEventListener('tgi:langchange', () => {
    renderAnnouncementBars();
  });

  window.addEventListener('tgi:realtime', (ev) => {
    const type = ev?.detail?.event || '';
    if (['announcement:updated', 'popup:updated', 'promotion:updated', 'maintenance:updated'].includes(type)) {
      loadCampaigns();
    } else if (type === 'site_config:updated') {
      window.dispatchEvent(new CustomEvent('tgi:siteconfig-updated'));
    }
  });

  window.TGICampaigns = {
    reload: loadCampaigns,
    previewPopup: (pop) => showPopupElement(pop, true)
  };

  if (!isAdmin) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        loadCampaigns();
        connectPublicStream();
      });
    } else {
      loadCampaigns();
      connectPublicStream();
    }
  }
})();
