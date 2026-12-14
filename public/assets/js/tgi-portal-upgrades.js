(function () {
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function formatPkr(val) {
    return `Rs. ${Math.round(Number(val || 0)).toLocaleString()}`;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });
  }

  function showStatusBanner(target, msg, isErr = false) {
    if (!target) return;
    target.textContent = String(msg || '');
    target.className = isErr
      ? 'px-3 py-2 rounded border border-red-300 bg-red-50 text-red-800 text-[12px] font-semibold'
      : 'px-3 py-2 rounded border border-green-300 bg-green-50 text-green-800 text-[12px] font-semibold';
    target.classList.remove('hidden');
  }

  function createField(labelText, inputEl) {
    const wrap = el('label', 'flex flex-col gap-1');
    wrap.appendChild(el('span', 'font-label text-[11px] font-semibold text-light-on-surface-variant', labelText));
    wrap.appendChild(inputEl);
    return wrap;
  }

  function isMobilePath() {
    return window.location.pathname.toLowerCase().includes('-mobile');
  }

  // ── SHARED REUSABLE LIVE CHAT CONSOLE COMPONENT (NON-ADMIN & ADMIN) ────────
  function mountUserLiveChatWorkspace({ container, roleLabel }) {
    if (!container || container.dataset.chatMounted) return;
    container.dataset.chatMounted = '1';

    const card = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex flex-col gap-4');
    const header = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-3');
    const hLeft = el('div');
    hLeft.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', `Live Support Chat (${roleLabel})`));
    hLeft.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Instant real-time chat with Institute Support Advisors. Conversations persist across sessions and can convert to Support Tickets.'));
    const hRight = el('div', 'flex items-center gap-2');
    const transportBadge = el('span', 'px-2.5 py-1 rounded-full bg-light-surface-container-low border border-light-outline-variant font-label text-[11px] font-semibold', 'Realtime Sync');
    const newChatBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white font-label text-[12px] font-semibold', 'New Chat');
    newChatBtn.type = 'button';
    hRight.append(transportBadge, newChatBtn);
    header.append(hLeft, hRight);
    card.appendChild(header);

    const grid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4');
    const convCol = el('div', 'flex flex-col gap-2 border border-light-outline-variant rounded-md p-3 bg-light-surface-container-low max-h-[460px] overflow-y-auto');
    const threadCol = el('div', 'lg:col-span-2 flex flex-col gap-3 border border-light-outline-variant rounded-md p-3 bg-white');

    const threadHead = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
    const threadTitle = el('div', 'font-title text-[14px] font-bold text-light-on-surface', 'Select or start a conversation');
    const threadActions = el('div', 'flex flex-wrap gap-1.5');
    const convertBtn = el('button', 'hidden px-2.5 py-1 rounded bg-light-primary text-white font-label text-[11px] font-semibold', 'Convert to Ticket');
    convertBtn.type = 'button';
    const closeToggleBtn = el('button', 'hidden px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low font-label text-[11px] font-semibold', 'Close Chat');
    closeToggleBtn.type = 'button';
    threadActions.append(convertBtn, closeToggleBtn);
    threadHead.append(threadTitle, threadActions);

    const msgsList = el('div', 'flex-1 min-h-[260px] max-h-[340px] overflow-y-auto flex flex-col gap-2 p-2 rounded bg-[#FAF9F6] border border-light-outline-variant');
    const typingIndicator = el('div', 'hidden text-[11px] italic text-light-secondary font-semibold');
    const msgBanner = el('div', 'hidden');

    const form = el('form', 'flex flex-col gap-2 pt-1');
    const row1 = el('div', 'flex gap-2');
    const textInp = el('input', 'flex-1 px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
    textInp.type = 'text';
    textInp.placeholder = 'Write your message to Support...';
    const sendBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-[13px] font-semibold shrink-0', 'Send');
    sendBtn.type = 'submit';
    row1.append(textInp, sendBtn);
    const fileInp = document.createElement('input');
    fileInp.type = 'file';
    fileInp.accept = '.jpg,.jpeg,.png,.webp,.pdf';
    fileInp.className = 'text-[11px]';
    form.append(row1, fileInp);

    threadCol.append(threadHead, msgsList, typingIndicator, msgBanner, form);
    grid.append(convCol, threadCol);
    card.appendChild(grid);
    container.appendChild(card);

    let conversations = [];
    let selectedConvId = null;

    async function loadMessages(convId) {
      if (!convId) return;
      selectedConvId = convId;
      window.TGIRealtime?.joinChatRoom(convId);
      const res = await window.TGIApi.getChatMessages(convId);
      const conv = res.data.conversation;
      const msgs = res.data.messages || [];

      threadTitle.textContent = `${conv.conversation_code} • ${conv.subject} (${conv.status})`;
      convertBtn.classList.toggle('hidden', conv.status === 'CONVERTED_TO_TICKET');
      closeToggleBtn.classList.remove('hidden');
      closeToggleBtn.textContent = conv.status === 'CLOSED' ? 'Reopen Chat' : 'Close Chat';

      clear(msgsList);
      if (!msgs.length) {
        msgsList.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No messages yet. Type below to reach Support.'));
      }
      for (const m of msgs) {
        const isOther = m.sender_role === 'ADMIN';
        const bubble = el(
          'div',
          !isOther
            ? 'self-end max-w-[85%] rounded-lg px-3 py-2 bg-[#14213D] text-white text-[13px]'
            : 'self-start max-w-[85%] rounded-lg px-3 py-2 bg-white border border-light-outline-variant text-light-on-surface text-[13px]'
        );
        bubble.appendChild(el('div', 'text-[10px] opacity-75 font-semibold mb-0.5', `${m.sender_name} (${m.sender_role}) • ${new Date(m.created_at).toLocaleString()}`));
        bubble.appendChild(el('div', 'whitespace-pre-line', m.body));
        if (m.attachment_url) {
          const link = el('a', 'inline-block mt-1 underline text-[11px] font-semibold', m.attachment_name || 'Attachment');
          link.href = m.attachment_url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          bubble.appendChild(link);
        }
        msgsList.appendChild(bubble);
      }
      msgsList.scrollTop = msgsList.scrollHeight;
      await window.TGIApi.markChatRead(convId).catch(() => {});
    }

    async function loadConversations(autoSelect = true) {
      try {
        const res = await window.TGIApi.getChatConversations();
        conversations = res.data?.conversations || [];
        const st = window.TGIRealtime?.getTransportStatus?.();
        transportBadge.textContent = st?.mode === 'websocket' ? 'Live WebSocket' : st?.mode === 'sse' ? 'Live SSE' : (res.data?.support_online ? 'Support Online' : 'Queue Active');

        clear(convCol);
        if (!conversations.length) {
          convCol.appendChild(el('div', 'text-[12px] text-light-on-surface-variant p-2', 'No conversations yet. Click "New Chat" to start one.'));
        } else {
          for (const c of conversations) {
            const active = c.id === selectedConvId;
            const item = el(
              'button',
              `p-2.5 rounded border text-left flex flex-col gap-0.5 ${active ? 'border-light-primary bg-white shadow-sm' : 'border-light-outline-variant bg-white/70 hover:bg-white'}`
            );
            item.type = 'button';
            const top = el('div', 'flex items-center justify-between gap-1');
            top.appendChild(el('span', 'font-mono text-[11px] font-bold text-light-primary', c.conversation_code));
            if (Number(c.unread_user_count || 0) > 0) {
              top.appendChild(el('span', 'px-1.5 py-0.5 rounded-full bg-light-secondary text-white text-[10px] font-bold', `${c.unread_user_count} new`));
            }
            item.appendChild(top);
            item.appendChild(el('div', 'text-[12px] font-semibold text-light-on-surface truncate', c.subject));
            item.appendChild(el('div', 'text-[11px] text-light-on-surface-variant truncate', `${c.status} • ${c.last_message_preview || ''}`));
            item.addEventListener('click', () => {
              loadMessages(c.id).catch(() => {});
              loadConversations(false).catch(() => {});
            });
            convCol.appendChild(item);
          }
          if (autoSelect && (!selectedConvId || !conversations.some((c) => c.id === selectedConvId))) {
            await loadMessages(conversations[0].id);
          }
        }
      } catch (err) {
        showStatusBanner(msgBanner, err.message, true);
      }
    }

    newChatBtn.addEventListener('click', async () => {
      try {
        const subject = textInp.value.trim() || `${roleLabel} Support Request`;
        const out = await window.TGIApi.createChatConversation({
          subject,
          category: 'GENERAL',
          reuse_open: false
        });
        selectedConvId = out.data.conversation.id;
        await loadConversations(false);
        await loadMessages(selectedConvId);
      } catch (err) {
        showStatusBanner(msgBanner, err.message, true);
      }
    });

    convertBtn.addEventListener('click', async () => {
      if (!selectedConvId) return;
      try {
        const out = await window.TGIApi.convertChatToTicket(selectedConvId, {});
        showStatusBanner(msgBanner, out.message, false);
        await loadConversations(false);
        await loadMessages(selectedConvId);
      } catch (err) {
        showStatusBanner(msgBanner, err.message, true);
      }
    });

    closeToggleBtn.addEventListener('click', async () => {
      const conv = conversations.find((c) => c.id === selectedConvId);
      if (!conv) return;
      const next = conv.status === 'CLOSED' ? 'OPEN' : 'CLOSED';
      try {
        await window.TGIApi.updateChatConversation(conv.id, { status: next });
        await loadConversations(false);
        await loadMessages(conv.id);
      } catch (err) {
        showStatusBanner(msgBanner, err.message, true);
      }
    });

    textInp.addEventListener('input', () => {
      if (selectedConvId) window.TGIRealtime?.sendTyping(selectedConvId, Boolean(textInp.value.trim()));
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = textInp.value.trim();
      const file = fileInp.files?.[0] || null;
      if (!body && !file) return;
      sendBtn.disabled = true;
      try {
        if (!selectedConvId) {
          const created = await window.TGIApi.createChatConversation({ subject: body.slice(0, 60) || 'Support Inquiry', category: 'GENERAL' });
          selectedConvId = created.data.conversation.id;
        }
        let attachment_url = '';
        let attachment_name = '';
        if (file) {
          const b64 = await readFileAsDataUrl(file);
          const up = await window.TGIApi.uploadChatAttachment(file.name, b64);
          attachment_url = up.data.file_url;
          attachment_name = up.data.file_name;
        }
        await window.TGIApi.sendChatMessage(selectedConvId, {
          message: body,
          attachment_url,
          attachment_name,
          reopen: true
        });
        textInp.value = '';
        fileInp.value = '';
        window.TGIRealtime?.sendTyping(selectedConvId, false);
        await loadMessages(selectedConvId);
        await loadConversations(false);
      } catch (err) {
        showStatusBanner(msgBanner, err.message, true);
      } finally {
        sendBtn.disabled = false;
      }
    });

    window.addEventListener('tgi:realtime', (ev) => {
      const { event, data } = ev.detail || {};
      if (event === 'chat:message' || event === 'chat:conversation' || event === 'chat:status' || event === 'chat:read') {
        loadConversations(false).catch(() => {});
        if (selectedConvId && Number(data?.conversation_id || data?.message?.conversation_id || data?.conversation?.id) === selectedConvId) {
          loadMessages(selectedConvId).catch(() => {});
        }
      }
      if (event === 'chat:typing' && selectedConvId && Number(data?.conversation_id) === selectedConvId && data?.role === 'ADMIN') {
        typingIndicator.textContent = `${data.full_name} is typing...`;
        typingIndicator.classList.toggle('hidden', !data.is_typing);
      }
    });

    loadConversations(true).catch(() => {});
  }

  // ── 1. STUDENT PORTAL UPGRADES ──────────────────────────────────────────────
  function initStudentUpgrades() {
    const mobile = isMobilePath();

    // Ensure Desktop nav buttons & panels support services and live_chat cleanly via delegation
    if (!mobile) {
      const nav = document.querySelector('aside nav[aria-label="Student Navigation"]');
      const mainEl = document.querySelector('main');
      if (nav && mainEl) {
        if (!nav.querySelector('[data-tab="services"]')) {
          const svcBtn = el('button', 'tab-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded text-light-on-surface hover:bg-light-surface-container-low font-label text-label-lg text-start');
          svcBtn.type = 'button';
          svcBtn.setAttribute('data-tab', 'services');
          const ic = el('span', 'material-symbols-outlined text-[20px]', 'auto_awesome');
          ic.setAttribute('aria-hidden', 'true');
          svcBtn.append(ic, el('span', '', 'Credit Services'));
          const upcomingBtn = nav.querySelector('[data-tab="upcoming"]');
          nav.insertBefore(svcBtn, upcomingBtn || null);
        }
        if (!nav.querySelector('[data-tab="live_chat"]')) {
          const chatBtn = el('button', 'tab-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded text-light-on-surface hover:bg-light-surface-container-low font-label text-label-lg text-start');
          chatBtn.type = 'button';
          chatBtn.setAttribute('data-tab', 'live_chat');
          const ic = el('span', 'material-symbols-outlined text-[20px]', 'forum');
          ic.setAttribute('aria-hidden', 'true');
          chatBtn.append(ic, el('span', '', 'Live Chat Support'));
          const ticketsBtn = nav.querySelector('[data-tab="tickets"]');
          nav.insertBefore(chatBtn, ticketsBtn || null);
        }

        if (!document.getElementById('panel-services')) {
          const secSvc = el('section', 'tab-panel hidden flex-col gap-gutter-md');
          secSvc.id = 'panel-services';
          mainEl.appendChild(secSvc);
        }
        if (!document.getElementById('panel-live_chat')) {
          const secChat = el('section', 'tab-panel hidden flex-col gap-gutter-md');
          secChat.id = 'panel-live_chat';
          mainEl.appendChild(secChat);
        }

        if (!nav.dataset.tgiDelegated) {
          nav.dataset.tgiDelegated = '1';
          nav.addEventListener('click', (e) => {
            const btn = e.target.closest('.tab-nav[data-tab]');
            if (!btn) return;
            const target = btn.getAttribute('data-tab');
            document.querySelectorAll('.tab-nav').forEach((b) => {
              b.className = 'tab-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded text-light-on-surface hover:bg-light-surface-container-low font-label text-label-lg text-start';
            });
            btn.className = 'tab-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg text-start';
            document.querySelectorAll('.tab-panel').forEach((p) => {
              p.classList.add('hidden');
              p.classList.remove('flex');
            });
            const pnl = document.getElementById(`panel-${target}`);
            if (pnl) {
              pnl.classList.remove('hidden');
              pnl.classList.add('flex');
            }
          });
        }
      }
    }

    // Mount containers on desktop panels OR mobile main
    const mainMobile = mobile ? document.querySelector('main') : null;

    // A) Separated Wallet Summary & Course/Service Ledger
    let walletMount = document.getElementById('tgiStudentWalletSeparationMount');
    if (!walletMount) {
      walletMount = el('div', 'flex flex-col gap-4');
      walletMount.id = 'tgiStudentWalletSeparationMount';
      const finPanel = document.getElementById('panel-finance');
      if (finPanel) finPanel.insertBefore(walletMount, finPanel.firstChild);
      else if (mainMobile) mainMobile.insertBefore(walletMount, document.getElementById('packStudentFinanceMount') || null);
    }

    // B) Two-Week Advance Course Enrollment Panel
    let advanceEnrollMount = document.getElementById('tgiAdvanceEnrollMount');
    if (!advanceEnrollMount) {
      advanceEnrollMount = el('div', 'flex flex-col gap-4');
      advanceEnrollMount.id = 'tgiAdvanceEnrollMount';
      const learnPanel = document.getElementById('panel-learning');
      if (learnPanel) learnPanel.insertBefore(advanceEnrollMount, learnPanel.firstChild);
      else if (mainMobile) mainMobile.insertBefore(advanceEnrollMount, document.getElementById('packStudentAcademicsMount') || null);
    }

    // C) Credit Services Catalog & Active Subscriptions
    let servicesMount = document.getElementById('panel-services') || document.getElementById('tgiStudentServicesMount');
    if (!servicesMount && mainMobile) {
      servicesMount = el('section', 'flex flex-col gap-3');
      servicesMount.id = 'tgiStudentServicesMount';
      mainMobile.insertBefore(servicesMount, document.getElementById('packStudentFinanceMount') || null);
    }

    // D) Live Chat Workspace
    let chatMount = document.getElementById('panel-live_chat') || document.getElementById('tgiStudentChatMount');
    if (!chatMount && mainMobile) {
      chatMount = el('section', 'flex flex-col gap-3');
      chatMount.id = 'tgiStudentChatMount';
      mainMobile.appendChild(chatMount);
    }
    if (chatMount) {
      mountUserLiveChatWorkspace({ container: chatMount, roleLabel: 'Student' });
    }

    // E) Notification Category Filter Pills (above existing stuNotificationsList)
    const notifList = document.getElementById('stuNotificationsList');
    if (notifList && !document.getElementById('tgiNotifCategoryBar')) {
      const filterBar = el('div', 'flex flex-wrap items-center gap-1.5 pb-2');
      filterBar.id = 'tgiNotifCategoryBar';
      const cats = [
        { k: 'ALL', lbl: 'All Alerts' },
        { k: 'PAYMENT_APPROVAL', lbl: 'Payments' },
        { k: 'COURSE_WEEKLY_BILLED', lbl: 'Course Billing' },
        { k: 'BILLING_HOLD', lbl: 'Billing Holds' },
        { k: 'SERVICE_ACTIVATED', lbl: 'Services' },
        { k: 'LOW_BALANCE_WARNING', lbl: 'Low Balance' },
        { k: 'LIVE_CHAT', lbl: 'Live Chat' }
      ];
      let activeFilter = 'ALL';
      const filteredBox = el('div', 'hidden flex-col gap-2 mb-2');

      const applyNotifFilter = async (cat) => {
        activeFilter = cat;
        filterBar.querySelectorAll('button').forEach((b) => {
          const on = b.dataset.cat === activeFilter;
          b.className = on
            ? 'px-2.5 py-1 rounded-full bg-light-primary text-white text-[11px] font-semibold'
            : 'px-2.5 py-1 rounded-full border border-light-outline-variant bg-white text-[11px] font-semibold';
        });
        if (activeFilter === 'ALL') {
          filteredBox.classList.add('hidden');
          notifList.classList.remove('hidden');
          return;
        }
        try {
          const res = await window.TGIApi.getNotificationSummary({ category: activeFilter });
          const items = res.data?.notifications || [];
          clear(filteredBox);
          filteredBox.classList.remove('hidden');
          filteredBox.classList.add('flex');
          notifList.classList.add('hidden');
          if (!items.length) {
            filteredBox.appendChild(el('div', 'p-3 rounded bg-light-surface-container-low text-[12px] text-light-on-surface-variant', `No notifications in ${activeFilter}.`));
          } else {
            for (const n of items) {
              const c = el('div', 'p-3 rounded border border-light-outline-variant bg-white flex flex-col gap-1');
              c.appendChild(el('div', 'font-semibold text-[13px] text-light-on-surface', n.title));
              c.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', n.message));
              filteredBox.appendChild(c);
            }
          }
        } catch {}
      };

      for (const c of cats) {
        const b = el('button', c.k === 'ALL' ? 'px-2.5 py-1 rounded-full bg-light-primary text-white text-[11px] font-semibold' : 'px-2.5 py-1 rounded-full border border-light-outline-variant bg-white text-[11px] font-semibold', c.lbl);
        b.type = 'button';
        b.dataset.cat = c.k;
        b.addEventListener('click', () => applyNotifFilter(c.k));
        filterBar.appendChild(b);
      }
      notifList.parentNode.insertBefore(filterBar, notifList);
      notifList.parentNode.insertBefore(filteredBox, notifList);
    }

    let ledgerFilter = 'ALL';
    let selectedPreviewService = null;

    async function refreshStudentUpgrades() {
      try {
        const [walletRes, svcRes, mySubsRes, coursesRes] = await Promise.all([
          window.TGIApi.getWalletSummary(),
          window.TGIApi.getServicesCatalog(),
          window.TGIApi.getMySubscriptions(),
          window.TGIApi.getCourses()
        ]);
        const w = walletRes.data || {};
        const services = svcRes.data?.services || [];
        const subs = mySubsRes.data?.subscriptions || [];
        const courses = coursesRes.data?.courses || [];

        // Render Separated Wallet Summary & Ledger
        const b = w.balances || {};
        const courseHoldCount = (w.weekly_schedules || []).filter((x) => x.billing_hold).length;
        const svcHoldCount = subs.filter((x) => x.status === 'PAYMENT_REQUIRED' || x.status === 'SUSPENDED').length;
        clear(walletMount);
        const wCard = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
        const wHead = el('div', 'flex flex-wrap items-center justify-between gap-2');
        wHead.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Separated Wallets & Financial Breakdown'));
        if (courseHoldCount > 0 || svcHoldCount > 0 || b.billing_hold) {
          wHead.appendChild(el('span', 'px-3 py-1 rounded-full bg-red-100 text-red-800 text-[11px] font-bold', `Action Required: ${courseHoldCount} Course Hold / ${svcHoldCount} Service Hold`));
        } else {
          wHead.appendChild(el('span', 'px-3 py-1 rounded-full bg-green-100 text-green-800 text-[11px] font-bold', 'All Wallets in Good Standing'));
        }
        wCard.appendChild(wHead);

        const kpiGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-3');
        const totalAvailCr = Number(b.credit_balance || 0) + Number(b.service_credits || 0);
        const kpis = [
          { lbl: 'Prepaid Course Wallet', val: formatPkr(b.prepaid_course_pkr), sub: 'Tuition & 2-Week Advance ONLY', tone: 'text-light-primary' },
          { lbl: 'Credit & Service Balance', val: `${totalAvailCr} Cr`, sub: `${formatPkr(totalAvailCr * (w.credit_rate_pkr || 10))} (${b.service_credits || 0} Non-Cash)`, tone: 'text-light-secondary' },
          { lbl: 'Withdrawable Balance', val: `${b.withdrawable_credits || 0} Cr`, sub: formatPkr(b.withdrawable_pkr), tone: 'text-success' },
          { lbl: 'Pending & Deductions', val: formatPkr(b.pending_deposits_pkr), sub: `Course Ded: ${formatPkr(b.total_course_deductions_pkr)} • Svc: ${b.total_service_credits_deducted || 0} Cr`, tone: 'text-light-on-surface' }
        ];
        for (const k of kpis) {
          const box = el('div', 'p-3 rounded-md border border-light-outline-variant bg-light-surface-container-low');
          box.appendChild(el('div', 'text-[11px] font-label text-light-on-surface-variant', k.lbl));
          box.appendChild(el('div', `font-headline text-[19px] font-bold tabular-nums ${k.tone}`, k.val));
          box.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', k.sub));
          kpiGrid.appendChild(box);
        }
        wCard.appendChild(kpiGrid);

        // Ledger filter buttons
        const lTabs = el('div', 'flex flex-wrap gap-2 pt-1');
        [
          { k: 'ALL', l: 'All Ledger Entries' },
          { k: 'COURSE_PREPAID', l: 'Course Prepaid Ledger' },
          { k: 'CREDIT_WALLET', l: 'Service & Credit Ledger' }
        ].forEach((tb) => {
          const btn = el(
            'button',
            ledgerFilter === tb.k
              ? 'px-3 py-1 rounded bg-light-primary text-white text-[12px] font-semibold'
              : 'px-3 py-1 rounded border border-light-outline-variant bg-white text-[12px] font-semibold',
            tb.l
          );
          btn.type = 'button';
          btn.addEventListener('click', () => {
            ledgerFilter = tb.k;
            refreshStudentUpgrades();
          });
          lTabs.appendChild(btn);
        });
        wCard.appendChild(lTabs);

        const ledgerRows = (w.all_ledger || []).filter((r) => {
          if (ledgerFilter === 'ALL') return true;
          if (ledgerFilter === 'COURSE_PREPAID') return r.account_bucket === 'COURSE_PREPAID';
          return r.account_bucket !== 'COURSE_PREPAID';
        }).slice(0, 15);

        const lTableWrap = el('div', 'overflow-x-auto border border-light-outline-variant rounded');
        const tbl = el('table', 'w-full text-left border-collapse text-[12px]');
        const thead = el('thead', 'bg-light-surface-container-low border-b border-light-outline-variant');
        const htr = document.createElement('tr');
        ['Ref', 'Bucket', 'Direction', 'PKR / Cr', 'Details'].forEach((h) => {
          htr.appendChild(el('th', 'px-3 py-2 font-label text-[11px] uppercase text-light-on-surface-variant', h));
        });
        thead.appendChild(htr);
        const tbody = el('tbody', 'divide-y divide-light-outline-variant');
        if (!ledgerRows.length) {
          const r = document.createElement('tr');
          const td = el('td', 'px-3 py-3 text-light-on-surface-variant', 'No ledger entries in this bucket yet.');
          td.colSpan = 5;
          r.appendChild(td);
          tbody.appendChild(r);
        } else {
          for (const row of ledgerRows) {
            const tr = document.createElement('tr');
            tr.appendChild(el('td', 'px-3 py-2 font-mono text-[11px]', row.ledger_code));
            tr.appendChild(el('td', 'px-3 py-2 font-semibold', row.account_bucket));
            tr.appendChild(el('td', `px-3 py-2 font-bold ${row.direction === 'CREDIT' ? 'text-green-700' : 'text-red-700'}`, row.direction));
            tr.appendChild(el('td', 'px-3 py-2 tabular-nums', `${row.amount_pkr ? formatPkr(row.amount_pkr) : ''}${row.credits_delta ? ` (${row.credits_delta > 0 ? '+' : ''}${row.credits_delta} Cr)` : ''}`));
            tr.appendChild(el('td', 'px-3 py-2 text-light-on-surface-variant', row.note || row.category));
            tbody.appendChild(tr);
          }
        }
        tbl.append(thead, tbody);
        lTableWrap.appendChild(tbl);
        wCard.appendChild(lTableWrap);
        walletMount.appendChild(wCard);

        // Render Two-Week Advance Enrollment Form (only initialize DOM once per course list so selections aren't wiped)
        if (!advanceEnrollMount.dataset.built && courses.length) {
          advanceEnrollMount.dataset.built = '1';
          const advCard = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-3');
          advCard.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Enroll New Course (Two-Week Advance Payment)'));
          advCard.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Pay your first 2 weeks in advance from your Prepaid Course Wallet. Weeks 3+ bill automatically per week; course access unlocks immediately.'));

          const fGrid = el('div', 'grid grid-cols-1 md:grid-cols-4 gap-3');
          const cSel = el('select', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
          for (const c of courses) {
            const opt = document.createElement('option');
            opt.value = String(c.id);
            opt.textContent = c.title;
            cSel.appendChild(opt);
          }
          const pSel = el('select', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
          const mSel = el('select', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
          ['ONLINE', 'PHYSICAL'].forEach((m) => {
            const o = document.createElement('option');
            o.value = m;
            o.textContent = m;
            mSel.appendChild(o);
          });
          const sSel = el('select', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
          ['DAY', 'NIGHT', 'EVENING'].forEach((s) => {
            const o = document.createElement('option');
            o.value = s;
            o.textContent = s;
            sSel.appendChild(o);
          });

          fGrid.append(
            createField('Select Course', cSel),
            createField('Select Package Tier', pSel),
            createField('Study Mode', mSel),
            createField('Shift Slot', sSel)
          );
          advCard.appendChild(fGrid);

          const quoteBox = el('div', 'p-3 rounded bg-light-surface-container-low border border-light-outline-variant text-[13px] flex flex-wrap items-center justify-between gap-3');
          const quoteText = el('div', 'font-medium text-light-on-surface', 'Calculating 2-week advance quote...');
          const enrollBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-[13px] font-semibold', 'Pay 2-Week Advance & Enroll');
          enrollBtn.type = 'button';
          quoteBox.append(quoteText, enrollBtn);
          advCard.appendChild(quoteBox);

          const advMsg = el('div', 'hidden');
          advCard.appendChild(advMsg);

          const syncPackagesAndQuote = async () => {
            const c = courses.find((x) => String(x.id) === cSel.value) || courses[0];
            clear(pSel);
            for (const pkg of (c?.packages || [])) {
              const o = document.createElement('option');
              o.value = String(pkg.id);
              o.textContent = `${pkg.tier_name} (${formatPkr(pkg.fee_pkr)})`;
              pSel.appendChild(o);
            }
            await loadQuoteOnly();
          };

          const loadQuoteOnly = async () => {
            try {
              const qRes = await window.TGIApi.getAdvanceCourseQuote(cSel.value, pSel.value);
              const q = qRes.data;
              quoteText.textContent = `Weekly Fee: ${formatPkr(q.weekly_installment_pkr)} • 2-Week Advance Due Now: ${formatPkr(q.advance_amount_pkr)} • Total ${q.weeks_total} Weeks • Next Due: ${q.next_due_date}`;
            } catch (err) {
              quoteText.textContent = err.message;
            }
          };

          cSel.addEventListener('change', syncPackagesAndQuote);
          pSel.addEventListener('change', loadQuoteOnly);
          enrollBtn.addEventListener('click', async () => {
            enrollBtn.disabled = true;
            try {
              const out = await window.TGIApi.advanceEnrollCourse({
                course_id: Number(cSel.value),
                package_id: Number(pSel.value),
                study_mode: mSel.value,
                shift_slot: sSel.value
              });
              showStatusBanner(advMsg, out.message, false);
              if (typeof window.__TGI_PORTAL_REFRESH === 'function') await window.__TGI_PORTAL_REFRESH();
              await refreshStudentUpgrades();
            } catch (err) {
              showStatusBanner(advMsg, err.message, true);
            } finally {
              enrollBtn.disabled = false;
            }
          });

          advanceEnrollMount.appendChild(advCard);
          syncPackagesAndQuote();
        }

        // Render Credit-Based Services Catalog & Active Subscriptions
        if (servicesMount) {
          clear(servicesMount);
          const sWrap = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
          sWrap.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Automated Credit-Based Services'));
          sWrap.appendChild(el('p', 'text-body-md text-light-on-surface-variant', 'Activate Daily, Weekly, Monthly, or One-Time institute tools using your Credit Balance. Course Prepaid Wallet funds are strictly separated and never used for services.'));

          const previewPanel = el('div', selectedPreviewService ? 'p-4 rounded-md border-2 border-light-secondary bg-[#FAF9F6] flex flex-col gap-2' : 'hidden');
          if (selectedPreviewService) {
            previewPanel.appendChild(el('div', 'font-title text-[15px] font-bold text-light-on-surface', `Activation Preview: ${selectedPreviewService.service.name}`));
            previewPanel.appendChild(el('div', 'text-[13px]', `Cycle: ${selectedPreviewService.billing_cycle} • Charge Now: ${selectedPreviewService.credits_required} Cr (${formatPkr(selectedPreviewService.charges_pkr)}) • Balance After: ${selectedPreviewService.remaining_credits_after} Cr • Next Renewal: ${selectedPreviewService.next_renewal_date || 'One-Time'}`));
            previewPanel.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', `${selectedPreviewService.reason} (Credit Balance ONLY — Prepaid Course Wallet untouched)`));
            const pBtns = el('div', 'flex gap-2 pt-1');
            const confirmBtn = el('button', 'px-4 py-1.5 rounded bg-light-primary text-white text-[12px] font-semibold', selectedPreviewService.eligible ? 'Confirm & Activate Service' : (selectedPreviewService.already_active ? 'Already Subscribed' : 'Insufficient Credits'));
            confirmBtn.type = 'button';
            confirmBtn.disabled = !selectedPreviewService.eligible || selectedPreviewService.already_active;
            const cancelPrevBtn = el('button', 'px-3 py-1.5 rounded border border-light-outline-variant bg-white text-[12px]', 'Cancel Preview');
            cancelPrevBtn.type = 'button';
            cancelPrevBtn.addEventListener('click', () => {
              selectedPreviewService = null;
              refreshStudentUpgrades();
            });
            confirmBtn.addEventListener('click', async () => {
              confirmBtn.disabled = true;
              try {
                const out = await window.TGIApi.activateService(selectedPreviewService.service.id);
                window.TGIRealtime?.showLiveToast('Service Activated', out.message, 'success');
                selectedPreviewService = null;
                if (typeof window.__TGI_PORTAL_REFRESH === 'function') await window.__TGI_PORTAL_REFRESH();
                await refreshStudentUpgrades();
              } catch (err) {
                window.TGIRealtime?.showLiveToast('Activation Blocked', err.message, 'warn');
                confirmBtn.disabled = false;
              }
            });
            pBtns.append(confirmBtn, cancelPrevBtn);
            previewPanel.appendChild(pBtns);
          }
          sWrap.appendChild(previewPanel);

          const sGrid = el('div', 'grid grid-cols-1 md:grid-cols-2 gap-3');
          for (const svc of services) {
            const existing = subs.find((s) => s.service_id === svc.id && ['ACTIVE', 'PAYMENT_REQUIRED'].includes(s.status));
            const box = el('div', 'p-4 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-col justify-between gap-2');
            const top = el('div', 'flex items-start justify-between gap-2');
            top.appendChild(el('div', 'font-title text-[14px] font-bold text-light-on-surface', svc.name));
            top.appendChild(el('span', 'px-2 py-0.5 rounded-full bg-light-primary text-white text-[10px] font-bold shrink-0', `${svc.billing_cycle} • ${svc.credit_cost} Cr`));
            box.appendChild(top);
            box.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', svc.description));
            const actRow = el('div', 'flex items-center justify-between gap-2 pt-1');
            actRow.appendChild(el('span', 'text-[11px] font-semibold text-light-on-surface-variant', `Grace: ${svc.grace_period_days}d • ${formatPkr(svc.price_pkr)}`));
            if (existing) {
              actRow.appendChild(el('span', 'px-2.5 py-1 rounded bg-green-100 text-green-800 text-[11px] font-bold', existing.status));
            } else {
              const prevBtn = el('button', 'px-3 py-1.5 rounded bg-light-secondary text-white text-[12px] font-semibold', 'Preview & Activate');
              prevBtn.type = 'button';
              prevBtn.addEventListener('click', async () => {
                try {
                  const res = await window.TGIApi.previewService(svc.id);
                  selectedPreviewService = res.data;
                  refreshStudentUpgrades();
                } catch (err) {
                  window.TGIRealtime?.showLiveToast('Preview Unavailable', err.message, 'warn');
                }
              });
              actRow.appendChild(prevBtn);
            }
            box.appendChild(actRow);
            sGrid.appendChild(box);
          }
          sWrap.appendChild(sGrid);

          sWrap.appendChild(el('h3', 'font-title text-[15px] font-bold text-light-on-surface pt-2', 'My Active & Held Service Subscriptions'));
          const subList = el('div', 'flex flex-col gap-2');
          if (!subs.length) {
            subList.appendChild(el('div', 'text-[12px] text-light-on-surface-variant', 'No service subscriptions activated yet.'));
          } else {
            for (const sb of subs) {
              const row = el('div', 'p-3 rounded border border-light-outline-variant bg-white flex flex-wrap items-center justify-between gap-2');
              const info = el('div');
              info.appendChild(el('div', 'text-[13px] font-bold', `${sb.subscription_code} • ${sb.service_name}`));
              info.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `Status: ${sb.status} • Last Period: ${sb.last_billed_period_key || '—'} • Next Due: ${sb.next_billing_date || '—'}${sb.credit_cost ? ` • ${sb.credit_cost} Cr/${sb.billing_cycle}` : ''}`));
              row.appendChild(info);
              if (['ACTIVE', 'PAYMENT_REQUIRED', 'SUSPENDED'].includes(sb.status)) {
                const cBtn = el('button', 'px-3 py-1 rounded border border-red-300 text-red-700 text-[11px] font-semibold', 'Cancel Subscription');
                cBtn.type = 'button';
                cBtn.addEventListener('click', async () => {
                  await window.TGIApi.cancelServiceSubscription(sb.id);
                  refreshStudentUpgrades();
                });
                row.appendChild(cBtn);
              }
              subList.appendChild(row);
            }
          }
          sWrap.appendChild(subList);
          servicesMount.appendChild(sWrap);
        }
      } catch {
        // Ignore silent background sync errors
      }
    }

    refreshStudentUpgrades();
    window.TGI_UPGRADES_REFRESH = () => refreshStudentUpgrades();
  }

  // ── 2. AGENT PORTAL UPGRADES (LIVE CHAT TAB) ───────────────────────────────
  function initAgentUpgrades() {
    const mobile = isMobilePath();
    const nav = mobile
      ? document.querySelector('nav[aria-label="Agent Portal Sections"]')
      : document.querySelector('aside nav[aria-label="Agent Navigation"]');
    const mainEl = document.querySelector('main');
    if (!nav || !mainEl) return;

    if (!nav.querySelector('[data-agent-tab="live_chat"]')) {
      const btn = el(
        'button',
        mobile
          ? 'agent-nav col-span-2 flex items-center justify-center gap-gutter-xs px-2.5 py-2 rounded bg-light-surface-container-low text-light-on-surface font-label text-label-sm'
          : 'agent-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded text-light-on-surface hover:bg-light-surface-container-low font-label text-label-lg text-start'
      );
      btn.type = 'button';
      btn.setAttribute('data-agent-tab', 'live_chat');
      const ic = el('span', 'material-symbols-outlined text-[18px]', 'forum');
      ic.setAttribute('aria-hidden', 'true');
      btn.append(ic, el('span', '', 'Live Chat Support'));
      nav.appendChild(btn);
    }

    let chatPanel = document.getElementById('agent-panel-live_chat');
    if (!chatPanel) {
      chatPanel = el('section', 'agent-panel hidden flex-col gap-gutter-md');
      chatPanel.id = 'agent-panel-live_chat';
      mainEl.appendChild(chatPanel);
    }
    mountUserLiveChatWorkspace({ container: chatPanel, roleLabel: 'Agent' });

    if (!nav.dataset.tgiDelegated) {
      nav.dataset.tgiDelegated = '1';
      nav.addEventListener('click', (e) => {
        const btn = e.target.closest('.agent-nav[data-agent-tab]');
        if (!btn) return;
        const target = btn.getAttribute('data-agent-tab');
        document.querySelectorAll('.agent-nav').forEach((b) => {
          b.className = mobile
            ? 'agent-nav flex items-center justify-center gap-gutter-xs px-2.5 py-2 rounded bg-light-surface-container-low text-light-on-surface font-label text-label-sm'
            : 'agent-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded text-light-on-surface hover:bg-light-surface-container-low font-label text-label-lg text-start';
        });
        btn.className = mobile
          ? 'agent-nav flex items-center justify-center gap-gutter-xs px-2.5 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm'
          : 'agent-nav flex items-center gap-gutter-sm px-3 py-2.5 rounded bg-light-primary text-light-on-primary font-label text-label-lg text-start';
        document.querySelectorAll('.agent-panel').forEach((p) => {
          p.classList.add('hidden');
          p.classList.remove('flex');
        });
        const activePanel = document.getElementById(`agent-panel-${target}`);
        if (activePanel) {
          activePanel.classList.remove('hidden');
          activePanel.classList.add('flex');
        }
      });
    }
  }

  // ── 3. FACULTY PORTAL LIVE SUPPORT CHAT & REAL-TIME SYNC ───────────────────
  async function initFacultyUpgrades() {
    try {
      const me = await window.TGIApi?.me().catch(() => null);
      const user = me?.data?.user;
      if (!user || !['FACULTY', 'ADMIN'].includes(user.role)) return;
      const mount = document.getElementById('teacherHealthFacultyMount') || document.querySelector('main');
      if (!mount || document.getElementById('tgiFacultyLiveChatMount')) return;
      const chatWrap = el('div', 'mt-4');
      chatWrap.id = 'tgiFacultyLiveChatMount';
      mount.parentNode.insertBefore(chatWrap, mount.nextSibling);
      mountUserLiveChatWorkspace({ container: chatWrap, roleLabel: 'Faculty / Teacher' });
    } catch {}
  }

  // ── 4. SUPERADMIN LIVE OPS, SERVICES MANAGER, LIVE CHAT & WHATSAPP/BOT ─────
  function initAdminUpgrades() {
    const mobile = isMobilePath();
    const mainEl = document.querySelector('main');
    if (!mainEl) return;

    const desktopNav = document.querySelector('#wpAdminSidebar nav');
    const mobileNav = mobile ? document.querySelector('nav .admin-nav')?.parentNode : null;
    const nav = desktopNav || mobileNav;

    const addAdminNavBtn = (tabKey, icon, label, badgeId = '') => {
      if (!nav || nav.querySelector(`[data-admin-tab="${tabKey}"]`)) return;
      const btn = el(
        'button',
        mobile
          ? 'admin-nav px-2 py-1.5 rounded bg-light-surface-container-low text-light-on-surface'
          : 'admin-nav flex items-center justify-between px-3 py-2 rounded text-white/85 hover:bg-white/10 font-label text-[13px] text-start'
      );
      btn.type = 'button';
      btn.setAttribute('data-admin-tab', tabKey);
      if (mobile) {
        btn.textContent = label;
      } else {
        const left = el('span', 'flex items-center gap-2.5');
        const ic = el('span', 'material-symbols-outlined text-[18px]', icon);
        ic.setAttribute('aria-hidden', 'true');
        left.append(ic, el('span', '', label));
        btn.appendChild(left);
        if (badgeId) {
          const b = el('span', 'px-2 py-0.5 rounded-full bg-light-secondary text-white text-[11px] tabular-nums', '0');
          b.id = badgeId;
          btn.appendChild(b);
        }
      }
      nav.appendChild(btn);
    };

    addAdminNavBtn('services', 'auto_awesome', 'Credit Services & Billing');
    addAdminNavBtn('live_chat', 'forum', 'Live Chat, WhatsApp & Bot', 'wpLiveChatBadge');

    const ensureAdminPanel = (tabKey) => {
      let panel = document.getElementById(`admin-panel-${tabKey}`);
      if (!panel) {
        panel = el('section', 'admin-panel hidden bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-5 flex-col gap-5');
        panel.id = `admin-panel-${tabKey}`;
        mainEl.appendChild(panel);
      }
      return panel;
    };

    const servicesPanel = ensureAdminPanel('services');
    const liveChatPanel = ensureAdminPanel('live_chat');

    // Delegate Admin nav clicks so newly injected tabs work cleanly on Desktop & Mobile
    if (nav && !nav.dataset.tgiAdminDelegated) {
      nav.dataset.tgiAdminDelegated = '1';
      nav.addEventListener('click', (e) => {
        const btn = e.target.closest('.admin-nav[data-admin-tab]');
        if (!btn) return;
        const target = btn.getAttribute('data-admin-tab');
        if (typeof window.activateAdminTab === 'function') {
          window.activateAdminTab(target);
        } else {
          document.querySelectorAll('.admin-nav').forEach((b) => {
            b.className = 'admin-nav px-2 py-1.5 rounded bg-light-surface-container-low text-light-on-surface';
          });
          btn.className = 'admin-nav px-2 py-1.5 rounded bg-light-primary text-white';
          document.querySelectorAll('.admin-panel').forEach((p) => {
            p.classList.add('hidden');
            p.classList.remove('flex');
          });
          const p = document.getElementById(`admin-panel-${target}`);
          if (p) {
            p.classList.remove('hidden');
            p.classList.add('flex');
          }
        }
      });
    }

    // A) Live Operations Control Center Card inside #admin-panel-dashboard
    const dashPanel = document.getElementById('admin-panel-dashboard');
    let liveOpsMount = document.getElementById('tgiAdminLiveOpsMount');
    if (dashPanel && !liveOpsMount) {
      liveOpsMount = el('div', 'bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-5 flex flex-col gap-4');
      liveOpsMount.id = 'tgiAdminLiveOpsMount';
      dashPanel.insertBefore(liveOpsMount, dashPanel.children[1] || null);
    }

    async function refreshAdminLiveOps() {
      if (!liveOpsMount) return;
      try {
        const res = await window.TGIApi.adminLiveOps();
        const d = res.data || {};
        const m = d.metrics || {};
        const online = d.online_summary || { counts: {} };
        const chatBadge = document.getElementById('wpLiveChatBadge');
        if (chatBadge) chatBadge.textContent = String(m.unread_live_chats || m.open_live_chats || 0);

        clear(liveOpsMount);
        const top = el('div', 'flex flex-wrap items-center justify-between gap-3');
        const tLeft = el('div');
        tLeft.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Live Institute Operations & Real-Time Stream'));
        tLeft.appendChild(el('p', 'text-[12px] text-light-on-surface-variant', `Online via WebSocket/SSE: ${online.counts?.TOTAL || 0} (Students: ${online.counts?.STUDENT || 0}, Agents: ${online.counts?.AGENT || 0}, Faculty: ${online.counts?.FACULTY || 0}, Admin: ${online.counts?.ADMIN || 0}) • Storage: ${d.mysql?.mode || 'JSON'}`));
        const tRight = el('div', 'flex flex-wrap gap-2');
        const runCronBtn = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white text-[12px] font-semibold', 'Run Automated Billing Cycle Now');
        runCronBtn.type = 'button';
        runCronBtn.addEventListener('click', async () => {
          runCronBtn.disabled = true;
          try {
            const out = await window.TGIApi.adminTriggerBillingRun();
            window.TGIRealtime?.showLiveToast('Billing Cycle Complete', out.message, 'success');
            await refreshAdminLiveOps();
            await refreshAdminServices();
          } catch (err) {
            window.TGIRealtime?.showLiveToast('Billing Error', err.message, 'warn');
          } finally {
            runCronBtn.disabled = false;
          }
        });
        tRight.appendChild(runCronBtn);
        top.append(tLeft, tRight);
        liveOpsMount.appendChild(top);

        const grid = el('div', 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5');
        const cards = [
          { lbl: 'Users (Active / Susp)', val: `${m.active_users || 0} / ${m.suspended_accounts || 0}`, sub: `Total ${m.total_users || 0} • 7d New: ${m.new_registrations_7d || 0}` },
          { lbl: 'Pending Deposits', val: String(m.pending_deposit_requests || 0), sub: `Approved: ${formatPkr(m.approved_payments_pkr)}` },
          { lbl: 'Prepaid Tuition Wallets', val: formatPkr(m.total_prepaid_wallet_pkr), sub: `Credit Pool: ${m.total_credit_balance || 0} Cr` },
          { lbl: 'Courses (Active / Hold)', val: `${m.active_enrollments || 0} / ${m.held_enrollments || 0}`, sub: `Services Active: ${m.active_services || 0}` },
          { lbl: 'Withdrawals Pending', val: String(m.pending_withdrawals || 0), sub: formatPkr(m.pending_withdrawals_pkr) },
          { lbl: 'Chats / Tickets / Alerts', val: `${m.open_live_chats || 0} / ${m.open_tickets || 0} / ${m.teacher_health_alerts || 0}`, sub: `Open Obligations: ${m.open_obligations || 0}` }
        ];
        for (const c of cards) {
          const box = el('div', 'p-2.5 rounded border border-light-outline-variant bg-light-surface-container-low');
          box.appendChild(el('div', 'text-[10px] font-label text-light-on-surface-variant', c.lbl));
          box.appendChild(el('div', 'font-headline text-[16px] font-bold text-light-on-surface tabular-nums', c.val));
          box.appendChild(el('div', 'text-[10px] text-light-on-surface-variant', c.sub));
          grid.appendChild(box);
        }
        liveOpsMount.appendChild(grid);

        liveOpsMount.appendChild(el('div', 'text-[12px] font-bold text-light-on-surface', 'Live Financial & Platform Activity Feed'));
        const feed = el('div', 'max-h-48 overflow-y-auto divide-y divide-light-outline-variant border border-light-outline-variant rounded bg-white');
        for (const act of (d.recent_activities || []).slice(0, 15)) {
          const r = el('div', 'px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]');
          r.appendChild(el('span', 'text-light-on-surface', `[${act.event_type}] ${act.summary}`));
          r.appendChild(el('span', 'text-[10px] text-light-on-surface-variant', new Date(act.created_at).toLocaleTimeString()));
          feed.appendChild(r);
        }
        liveOpsMount.appendChild(feed);
      } catch {}
    }

    // B) Admin Credit-Based Services & Automated Billing Console
    async function refreshAdminServices() {
      try {
        const res = await window.TGIApi.adminListServices();
        const d = res.data || {};
        clear(servicesPanel);

        servicesPanel.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Credit-Based Services & Automated Billing Manager'));
        const form = el('form', 'p-4 rounded border border-light-outline-variant bg-light-surface-container-low grid grid-cols-1 md:grid-cols-3 gap-3');
        const nameInp = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
        nameInp.placeholder = 'Service Name *';
        nameInp.required = true;
        const cycleSel = el('select', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
        ['DAILY', 'WEEKLY', 'MONTHLY', 'ONE_TIME'].forEach((c) => {
          const o = document.createElement('option');
          o.value = c;
          o.textContent = c;
          cycleSel.appendChild(o);
        });
        const costInp = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
        costInp.type = 'number';
        costInp.min = '1';
        costInp.value = '25';
        const graceInp = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
        graceInp.type = 'number';
        graceInp.min = '0';
        graceInp.value = '2';
        const descInp = el('input', 'md:col-span-2 px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
        descInp.placeholder = 'Description *';
        const subBtn = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-label text-[13px] font-semibold', 'Create Credit Service');
        subBtn.type = 'submit';
        const svcMsg = el('div', 'hidden md:col-span-3');
        form.append(
          createField('Service Name', nameInp),
          createField('Billing Cycle', cycleSel),
          createField('Credit Cost / Cycle', costInp),
          createField('Grace Days', graceInp),
          createField('Service Description', descInp),
          subBtn,
          svcMsg
        );
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const out = await window.TGIApi.adminCreateService({
              name: nameInp.value.trim(),
              billing_cycle: cycleSel.value,
              credit_cost: Number(costInp.value || 10),
              grace_period_days: Number(graceInp.value || 1),
              description: descInp.value.trim(),
              is_active: true
            });
            showStatusBanner(svcMsg, out.message, false);
            await refreshAdminServices();
          } catch (err) {
            showStatusBanner(svcMsg, err.message, true);
          }
        });
        servicesPanel.appendChild(form);

        const list = el('div', 'flex flex-col gap-2');
        for (const s of (d.services || [])) {
          const row = el('div', 'p-3 rounded border border-light-outline-variant bg-white flex flex-wrap items-center justify-between gap-2');
          const info = el('div');
          info.appendChild(el('div', 'font-bold text-[13px]', `${s.service_code} • ${s.name} (${s.billing_cycle} • ${s.credit_cost} Cr)`));
          info.appendChild(el('div', 'text-[11px] text-light-on-surface-variant', `${s.description} • Grace: ${s.grace_period_days}d`));
          const btns = el('div', 'flex gap-2');
          const togBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant text-[11px] font-semibold', s.is_active ? 'Disable' : 'Enable');
          togBtn.type = 'button';
          togBtn.addEventListener('click', async () => {
            await window.TGIApi.adminUpdateService(s.id, { is_active: !s.is_active });
            refreshAdminServices();
          });
          const delBtn = el('button', 'px-2.5 py-1 rounded bg-red-50 border border-red-200 text-red-700 text-[11px] font-semibold', 'Delete');
          delBtn.type = 'button';
          delBtn.addEventListener('click', async () => {
            await window.TGIApi.adminDeleteService(s.id);
            refreshAdminServices();
          });
          btns.append(togBtn, delBtn);
          row.append(info, btns);
          list.appendChild(row);
        }
        servicesPanel.appendChild(list);

        servicesPanel.appendChild(el('h3', 'font-title text-[15px] font-bold text-light-on-surface pt-2', `Active/Held Service Subscriptions (${(d.subscriptions || []).length}) & Recent Billing Job Runs`));
        const runsBox = el('div', 'flex flex-col gap-1.5');
        for (const run of (d.billing_runs || []).slice(0, 8)) {
          const sm = run.summary_json || {};
          const holds = Number(sm.course_holds || 0) + Number(sm.service_holds || 0);
          runsBox.appendChild(el('div', 'p-2.5 rounded bg-light-surface-container-low border border-light-outline-variant text-[12px]', `${run.run_code} • ${run.trigger_source} • Course Ded: ${sm.course_deductions || 0} • Service Renewals: ${sm.service_renewals || 0} • Holds: ${holds} • Alerts: ${sm.low_balance_alerts || 0}`));
        }
        servicesPanel.appendChild(runsBox);
      } catch {}
    }

    // C) Admin Live Chat Inbox + WhatsApp Settings + Bilingual Chatbot Manager
    let adminSelectedConvId = null;
    async function mountAdminLiveChatDesk() {
      if (liveChatPanel.dataset.built) return;
      liveChatPanel.dataset.built = '1';

      liveChatPanel.appendChild(el('h2', 'font-title text-title-lg text-light-on-surface', 'Live Chat Support Desk, WhatsApp Configuration & Chatbot Topics'));

      const inboxGrid = el('div', 'grid grid-cols-1 lg:grid-cols-3 gap-4');
      const leftCol = el('div', 'flex flex-col gap-2 border border-light-outline-variant rounded p-3 bg-light-surface-container-low');
      const filterRow = el('div', 'grid grid-cols-2 gap-1.5');
      const statusSel = el('select', 'px-2 py-1.5 rounded border border-light-outline-variant bg-white text-[12px]');
      ['ALL', 'OPEN', 'ASSIGNED', 'CLOSED', 'CONVERTED_TO_TICKET'].forEach((s) => {
        const o = document.createElement('option');
        o.value = s;
        o.textContent = s;
        statusSel.appendChild(o);
      });
      const roleSel = el('select', 'px-2 py-1.5 rounded border border-light-outline-variant bg-white text-[12px]');
      ['ALL', 'STUDENT', 'AGENT', 'FACULTY'].forEach((r) => {
        const o = document.createElement('option');
        o.value = r;
        o.textContent = r;
        roleSel.appendChild(o);
      });
      filterRow.append(statusSel, roleSel);
      const searchInp = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant bg-white text-[12px]');
      searchInp.placeholder = 'Search member, code, or subject...';
      const convList = el('div', 'flex flex-col gap-2 max-h-[380px] overflow-y-auto');
      leftCol.append(filterRow, searchInp, convList);

      const rightCol = el('div', 'lg:col-span-2 flex flex-col gap-2 border border-light-outline-variant rounded p-3 bg-white');
      const rHead = el('div', 'flex flex-wrap items-center justify-between gap-2 border-b border-light-outline-variant pb-2');
      const rTitle = el('div', 'font-bold text-[14px]', 'Select a live chat conversation');
      const rActions = el('div', 'flex flex-wrap gap-1.5');
      const assignBtn = el('button', 'px-2.5 py-1 rounded border border-light-outline-variant bg-light-surface-container-low text-[11px] font-semibold', 'Assign to Me');
      const convTicketBtn = el('button', 'px-2.5 py-1 rounded bg-light-secondary text-white text-[11px] font-semibold', 'Convert to Ticket');
      const closeBtn = el('button', 'px-2.5 py-1 rounded bg-light-primary text-white text-[11px] font-semibold', 'Close / Reopen');
      [assignBtn, convTicketBtn, closeBtn].forEach((b) => { b.type = 'button'; rActions.appendChild(b); });
      rHead.append(rTitle, rActions);

      const rMsgs = el('div', 'min-h-[260px] max-h-[320px] overflow-y-auto flex flex-col gap-2 p-2 rounded bg-[#FAF9F6] border border-light-outline-variant');
      const rForm = el('form', 'flex flex-col gap-2');
      const rRow = el('div', 'flex gap-2');
      const rInput = el('input', 'flex-1 px-3 py-2 rounded border border-light-outline-variant text-[13px]');
      rInput.placeholder = 'Reply to user or post internal note...';
      const rSend = el('button', 'px-4 py-2 rounded bg-light-primary text-white font-semibold text-[13px]', 'Send Reply');
      rSend.type = 'submit';
      rRow.append(rInput, rSend);
      const internalChkWrap = el('label', 'inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800');
      const internalChk = document.createElement('input');
      internalChk.type = 'checkbox';
      internalChkWrap.append(internalChk, el('span', '', 'Save as Internal Admin Note (hidden from user)'));
      const rMsgBanner = el('div', 'hidden');
      rForm.append(rRow, internalChkWrap, rMsgBanner);
      rightCol.append(rHead, rMsgs, rForm);

      inboxGrid.append(leftCol, rightCol);
      liveChatPanel.appendChild(inboxGrid);

      // WhatsApp Configuration Card
      const waCard = el('form', 'p-4 rounded border border-light-outline-variant bg-light-surface-container-low grid grid-cols-1 md:grid-cols-2 gap-3');
      waCard.appendChild(el('h3', 'md:col-span-2 font-title text-[15px] font-bold text-light-on-surface', 'WhatsApp Support & Floating Widget Settings'));
      const waNumInp = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
      const waHoursInp = el('input', 'px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
      const waWelcomeInp = el('input', 'md:col-span-2 px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
      const waDefaultInp = el('input', 'md:col-span-2 px-3 py-2 rounded border border-light-outline-variant bg-white text-[13px]');
      const waEnabledChk = document.createElement('input');
      waEnabledChk.type = 'checkbox';
      const waAvailChk = document.createElement('input');
      waAvailChk.type = 'checkbox';
      const waChkRow = el('div', 'md:col-span-2 flex flex-wrap gap-4 text-[12px] font-semibold');
      const lblEn = el('label', 'inline-flex items-center gap-1.5');
      lblEn.append(waEnabledChk, el('span', '', 'Enable WhatsApp Widget'));
      const lblAv = el('label', 'inline-flex items-center gap-1.5');
      lblAv.append(waAvailChk, el('span', '', 'Support Advisors Available Now'));
      waChkRow.append(lblEn, lblAv);
      const waSaveBtn = el('button', 'px-4 py-2 rounded bg-[#15803D] text-white font-semibold text-[13px] justify-self-start', 'Save WhatsApp Support Config');
      waSaveBtn.type = 'submit';
      const waMsg = el('div', 'hidden md:col-span-2');
      waCard.append(
        createField('WhatsApp Number (with country code)', waNumInp),
        createField('Business Hours Text', waHoursInp),
        createField('Welcome Message', waWelcomeInp),
        createField('Default Pre-filled User Message', waDefaultInp),
        waChkRow,
        waSaveBtn,
        waMsg
      );
      liveChatPanel.appendChild(waCard);

      // Load current WhatsApp settings
      window.TGIApi.adminGetIntegrations().then((res) => {
        const it = res.data || {};
        waNumInp.value = it.whatsapp_number || '923309996272';
        waHoursInp.value = it.whatsapp_business_hours || '';
        waWelcomeInp.value = it.whatsapp_welcome_message || '';
        waDefaultInp.value = it.whatsapp_default_message || '';
        waEnabledChk.checked = it.whatsapp_enabled !== false;
        waAvailChk.checked = it.whatsapp_support_available !== false;
      }).catch(() => {});

      waCard.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminUpdateIntegrations({
            whatsapp_number: waNumInp.value.trim(),
            whatsapp_business_hours: waHoursInp.value.trim(),
            whatsapp_welcome_message: waWelcomeInp.value.trim(),
            whatsapp_default_message: waDefaultInp.value.trim(),
            whatsapp_enabled: waEnabledChk.checked,
            whatsapp_support_available: waAvailChk.checked
          });
          const skNum = document.getElementById('intWhatsappNumber');
          const skEn = document.getElementById('intWhatsappEnabled');
          if (skNum) skNum.value = waNumInp.value.trim();
          if (skEn) skEn.checked = waEnabledChk.checked;
          showStatusBanner(waMsg, out.message, false);
        } catch (err) {
          showStatusBanner(waMsg, err.message, true);
        }
      });

      // Bilingual Chatbot FAQs Manager (15+ Topics)
      const faqCard = el('div', 'p-4 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-col gap-3');
      faqCard.appendChild(el('h3', 'font-title text-[15px] font-bold text-light-on-surface', 'Read-Only Bilingual Chatbot Knowledge Topics (EN / UR)'));
      const faqForm = el('form', 'grid grid-cols-1 md:grid-cols-2 gap-2.5 bg-white p-3 rounded border border-light-outline-variant');
      const faqKey = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqKey.placeholder = 'Topic Key (e.g., exam_policy)';
      faqKey.required = true;
      const faqKw = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqKw.placeholder = 'Keywords comma-separated (e.g., exam, test, quiz)';
      const faqQEn = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqQEn.placeholder = 'Question (English) *';
      faqQEn.required = true;
      const faqQUr = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqQUr.placeholder = 'Question (Urdu / Roman Urdu)';
      const faqAEn = el('textarea', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqAEn.rows = 2;
      faqAEn.placeholder = 'Answer (English) *';
      faqAEn.required = true;
      const faqAUr = el('textarea', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqAUr.rows = 2;
      faqAUr.placeholder = 'Answer (Urdu)';
      const faqUrl = el('input', 'px-2.5 py-1.5 rounded border border-light-outline-variant text-[12px]');
      faqUrl.placeholder = 'Optional Action Link (e.g., /courses/Courses.html)';
      const faqSubmit = el('button', 'px-3 py-1.5 rounded bg-light-primary text-white text-[12px] font-semibold justify-self-start', 'Add Chatbot Topic');
      faqSubmit.type = 'submit';
      const faqBanner = el('div', 'hidden md:col-span-2');
      faqForm.append(
        createField('Topic Key', faqKey),
        createField('Match Keywords', faqKw),
        createField('Question (EN)', faqQEn),
        createField('Question (UR)', faqQUr),
        createField('Answer (EN)', faqAEn),
        createField('Answer (UR)', faqAUr),
        createField('Guided Link', faqUrl),
        faqSubmit,
        faqBanner
      );
      faqCard.appendChild(faqForm);

      const faqList = el('div', 'flex flex-col gap-1.5 max-h-64 overflow-y-auto');
      faqCard.appendChild(faqList);
      liveChatPanel.appendChild(faqCard);

      const loadFaqs = async () => {
        try {
          const res = await window.TGIApi.adminGetChatbotFaqs();
          const faqs = res.data?.faqs || [];
          clear(faqList);
          for (const f of faqs) {
            const row = el('div', 'p-2.5 rounded border border-light-outline-variant bg-white flex flex-wrap items-center justify-between gap-2 text-[12px]');
            const left = el('div', 'min-w-0 flex-1');
            left.appendChild(el('div', 'font-bold text-light-on-surface truncate', `${f.topic_key} • ${f.question_en}`));
            left.appendChild(el('div', 'text-[11px] text-light-on-surface-variant truncate', `${f.answer_en}`));
            const btns = el('div', 'flex items-center gap-1.5 shrink-0');
            const tBtn = el('button', 'px-2 py-1 rounded border border-light-outline-variant text-[11px] font-semibold', f.is_active === false ? 'Enable' : 'Disable');
            tBtn.type = 'button';
            tBtn.addEventListener('click', async () => {
              await window.TGIApi.adminUpdateChatbotFaq(f.id, { is_active: f.is_active === false });
              loadFaqs();
            });
            const dBtn = el('button', 'px-2 py-1 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold', 'Delete');
            dBtn.type = 'button';
            dBtn.addEventListener('click', async () => {
              await window.TGIApi.adminDeleteChatbotFaq(f.id);
              loadFaqs();
            });
            btns.append(tBtn, dBtn);
            row.append(left, btns);
            faqList.appendChild(row);
          }
        } catch {}
      };

      faqForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const out = await window.TGIApi.adminCreateChatbotFaq({
            topic_key: faqKey.value.trim(),
            keywords: faqKw.value.split(',').map((s) => s.trim()).filter(Boolean),
            question_en: faqQEn.value.trim(),
            question_ur: faqQUr.value.trim() || faqQEn.value.trim(),
            answer_en: faqAEn.value.trim(),
            answer_ur: faqAUr.value.trim() || faqAEn.value.trim(),
            action_url: faqUrl.value.trim() || null,
            is_active: true
          });
          showStatusBanner(faqBanner, out.message, false);
          faqForm.reset();
          loadFaqs();
        } catch (err) {
          showStatusBanner(faqBanner, err.message, true);
        }
      });
      loadFaqs();

      let currentConvs = [];
      const loadAdminMsgs = async (convId) => {
        if (!convId) return;
        adminSelectedConvId = convId;
        window.TGIRealtime?.joinChatRoom(convId);
        const res = await window.TGIApi.getChatMessages(convId);
        const conv = res.data.conversation;
        const msgs = res.data.messages || [];
        rTitle.textContent = `${conv.conversation_code} • ${conv.participant_name} (${conv.participant_role}) • ${conv.status}`;
        closeBtn.textContent = conv.status === 'CLOSED' ? 'Reopen Chat' : 'Close Chat';
        clear(rMsgs);
        for (const m of msgs) {
          const box = el(
            'div',
            m.is_internal_note
              ? 'self-end max-w-[85%] p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-[12px]'
              : m.sender_role === 'ADMIN'
                ? 'self-end max-w-[85%] p-2.5 rounded-lg bg-[#14213D] text-white text-[12px]'
                : 'self-start max-w-[85%] p-2.5 rounded-lg bg-white border border-light-outline-variant text-light-on-surface text-[12px]'
          );
          box.appendChild(el('div', 'text-[10px] opacity-75 font-semibold', `${m.sender_name}${m.is_internal_note ? ' [INTERNAL NOTE]' : ''} • ${new Date(m.created_at).toLocaleString()}`));
          box.appendChild(el('div', 'whitespace-pre-line', m.body));
          if (m.attachment_url) {
            const a = el('a', 'underline text-[11px] block mt-1', m.attachment_name || 'Attachment');
            a.href = m.attachment_url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            box.appendChild(a);
          }
          rMsgs.appendChild(box);
        }
        rMsgs.scrollTop = rMsgs.scrollHeight;
        await window.TGIApi.markChatRead(convId).catch(() => {});
      };

      const loadAdminConvs = async () => {
        const res = await window.TGIApi.getChatConversations({
          status: statusSel.value,
          role: roleSel.value,
          q: searchInp.value.trim()
        });
        currentConvs = res.data?.conversations || [];
        clear(convList);
        if (!currentConvs.length) {
          convList.appendChild(el('div', 'text-[12px] text-light-on-surface-variant p-2', 'No matching chat conversations.'));
          return;
        }
        for (const c of currentConvs) {
          const item = el('button', `p-2.5 rounded border text-left flex flex-col gap-0.5 ${c.id === adminSelectedConvId ? 'border-light-primary bg-white shadow-sm' : 'border-light-outline-variant bg-white/80 hover:bg-white'}`);
          item.type = 'button';
          const top = el('div', 'flex items-center justify-between gap-1');
          top.appendChild(el('span', 'font-mono text-[11px] font-bold text-light-primary', `${c.conversation_code} • ${c.participant_role}`));
          if (Number(c.unread_admin_count || 0) > 0) {
            top.appendChild(el('span', 'px-1.5 py-0.5 rounded-full bg-light-secondary text-white text-[10px] font-bold', `${c.unread_admin_count}`));
          }
          item.appendChild(top);
          item.appendChild(el('div', 'text-[12px] font-semibold truncate', `${c.participant_name}: ${c.subject}`));
          item.appendChild(el('div', 'text-[11px] text-light-on-surface-variant truncate', `${c.status} • ${c.last_message_preview || ''}`));
          item.addEventListener('click', () => loadAdminMsgs(c.id));
          convList.appendChild(item);
        }
      };

      statusSel.addEventListener('change', loadAdminConvs);
      roleSel.addEventListener('change', loadAdminConvs);
      searchInp.addEventListener('input', loadAdminConvs);

      assignBtn.addEventListener('click', async () => {
        if (!adminSelectedConvId) return;
        const meRes = await window.TGIApi.me();
        await window.TGIApi.updateChatConversation(adminSelectedConvId, { assigned_admin_id: meRes.data.user.id });
        await loadAdminConvs();
        await loadAdminMsgs(adminSelectedConvId);
      });

      convTicketBtn.addEventListener('click', async () => {
        if (!adminSelectedConvId) return;
        const out = await window.TGIApi.convertChatToTicket(adminSelectedConvId, {});
        showStatusBanner(rMsgBanner, out.message, false);
        await loadAdminConvs();
        await loadAdminMsgs(adminSelectedConvId);
      });

      closeBtn.addEventListener('click', async () => {
        const c = currentConvs.find((x) => x.id === adminSelectedConvId);
        if (!c) return;
        await window.TGIApi.updateChatConversation(c.id, { status: c.status === 'CLOSED' ? 'OPEN' : 'CLOSED' });
        await loadAdminConvs();
        await loadAdminMsgs(c.id);
      });

      rForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!adminSelectedConvId || !rInput.value.trim()) return;
        await window.TGIApi.sendChatMessage(adminSelectedConvId, {
          message: rInput.value.trim(),
          is_internal_note: internalChk.checked,
          reopen: true
        });
        rInput.value = '';
        await loadAdminMsgs(adminSelectedConvId);
        await loadAdminConvs();
      });

      window.addEventListener('tgi:realtime', (ev) => {
        const { event, data } = ev.detail || {};
        if (event === 'chat:message' || event === 'chat:conversation' || event === 'chat:status') {
          loadAdminConvs().catch(() => {});
          if (adminSelectedConvId && Number(data?.conversation_id || data?.message?.conversation_id || data?.conversation?.id) === adminSelectedConvId) {
            loadAdminMsgs(adminSelectedConvId).catch(() => {});
          }
        }
      });

      loadAdminConvs().catch(() => {});
    }

    refreshAdminLiveOps();
    refreshAdminServices();
    mountAdminLiveChatDesk();

    window.TGI_UPGRADES_REFRESH = () => {
      refreshAdminLiveOps();
      refreshAdminServices();
    };
  }

  window.addEventListener('DOMContentLoaded', () => {
    const p = window.location.pathname.toLowerCase();
    if (p.includes('/student-dashboard')) initStudentUpgrades();
    else if (p.includes('/agent-dashboard')) initAgentUpgrades();
    else if (p.includes('/admin-dashboard')) initAdminUpgrades();
    else if (p.includes('/certificate-verification')) initFacultyUpgrades();
  });
})();
