(function () {
  // Resolve canonical & og:url dynamically if static placeholder wasn't replaced
  try {
    const origin = window.location.origin;
    const currentUrl = origin + window.location.pathname;
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical && canonical.getAttribute('href')?.includes('__APP_ORIGIN__')) {
      canonical.setAttribute('href', currentUrl);
    }
    const ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl && ogUrl.getAttribute('content')?.includes('__APP_ORIGIN__')) {
      ogUrl.setAttribute('content', currentUrl);
    }
  } catch { /* ignore */ }

  // Google AdSense / GDPR / ePrivacy Cookie Consent Banner on public pages only
  const CONSENT_KEY = 'tgi_cookie_consent';
  let saved = null;
  try { saved = localStorage.getItem(CONSENT_KEY); } catch { saved = null; }
  if (saved) return;

  const isPortal = /dashboard|login|fee-checkout|admissions/i.test(window.location.pathname);
  if (isPortal) return;

  window.addEventListener('DOMContentLoaded', () => {
    const banner = document.createElement('aside');
    banner.id = 'tgiCookieBanner';
    banner.setAttribute('aria-label', 'Cookie and privacy preferences');
    banner.className = 'fixed bottom-4 inset-x-4 md:left-auto md:right-6 md:max-w-md z-50 bg-white border border-[#E4E2DC] rounded-xl p-4 shadow-lg flex flex-col gap-3 text-sm text-[#18181B]';

    const title = document.createElement('div');
    title.className = 'font-semibold text-[#14213D]';
    title.textContent = 'Cookies & Ad Transparency';

    const desc = document.createElement('p');
    desc.className = 'text-xs leading-relaxed text-[#52525B]';
    desc.textContent = 'The Grapes Institute uses essential security cookies and, on public pages, optional Google AdSense advertising cookies. ';

    const link = document.createElement('a');
    link.href = '/legal/PrivacyPolicy.html';
    link.className = 'underline font-semibold text-[#14213D]';
    link.textContent = 'Privacy Policy';
    desc.appendChild(link);

    const actions = document.createElement('div');
    actions.className = 'flex items-center justify-end gap-2';

    const essentialBtn = document.createElement('button');
    essentialBtn.type = 'button';
    essentialBtn.className = 'px-3 py-1.5 rounded border border-[#E4E2DC] bg-[#F3F1EC] text-xs font-semibold text-[#18181B] hover:bg-[#E4E2DC]';
    essentialBtn.textContent = 'Essential Only';
    essentialBtn.addEventListener('click', () => {
      try { localStorage.setItem(CONSENT_KEY, 'essential'); } catch {}
      banner.remove();
    });

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'px-3 py-1.5 rounded bg-[#14213D] text-white text-xs font-semibold hover:opacity-95';
    acceptBtn.textContent = 'Accept All';
    acceptBtn.addEventListener('click', () => {
      try { localStorage.setItem(CONSENT_KEY, 'all'); } catch {}
      banner.remove();
    });

    actions.appendChild(essentialBtn);
    actions.appendChild(acceptBtn);
    banner.appendChild(title);
    banner.appendChild(desc);
    banner.appendChild(actions);
    document.body.appendChild(banner);
  });
})();
