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

  function isMobilePath() {
    return window.location.pathname.toLowerCase().includes('-mobile');
  }

  function getLang() {
    return window.TGI_I18N?.getLang?.() === 'ur' ? 'ur' : 'en';
  }

  async function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('Could not read file.'));
      r.readAsDataURL(file);
    });
  }

  async function initSupportWidget() {
    if (document.getElementById('tgiSupportLauncher')) return;
    if (!window.TGIApi) return;

    let widgetCfg = null;
    let currentUser = null;
    try {
      const [cfgRes, meRes] = await Promise.all([
        window.TGIApi.getSupportWidgetConfig(),
        window.TGIApi.me().catch(() => null)
      ]);
      widgetCfg = cfgRes?.data || null;
      currentUser = meRes?.data?.user || null;
    } catch {
      return;
    }

    const root = document.createElement('div');
    root.id = 'tgiSupportLauncher';
    root.className = 'fixed bottom-5 right-5 z-[9950] flex flex-col items-end gap-3';

    const panel = el(
      'div',
      'hidden w-[360px] max-w-[92vw] h-[510px] max-h-[78vh] rounded-2xl border border-[#D4D0C8] bg-white shadow-2xl overflow-hidden flex flex-col'
    );
    panel.id = 'tgiSupportWidgetPanel';

    // Header
    const head = el('div', 'bg-[#14213D] text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0');
    const headTitle = el('div', 'flex flex-col');
    headTitle.appendChild(el('span', 'font-["Archivo",sans-serif] text-[14px] font-bold', 'The Grapes Support Desk'));
    const statusLine = el(
      'span',
      'text-[11px] text-white/80',
      widgetCfg?.whatsapp?.whatsapp_support_available
        ? 'Support Online • Bilingual Bot, Live Chat & WhatsApp'
        : '24/7 Chatbot & Ticket Desk • WhatsApp Offline Hours'
    );
    headTitle.appendChild(statusLine);
    const closeBtn = el('button', 'px-2 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-[12px] font-semibold', 'Close');
    closeBtn.type = 'button';
    head.append(headTitle, closeBtn);
    panel.appendChild(head);

    // Tab strip
    const tabRow = el('div', 'grid grid-cols-4 border-b border-[#E4E2DC] bg-[#FAF9F6] text-[11px] font-semibold shrink-0');
    const tabs = [
      { id: 'bot', label: 'Chatbot' },
      { id: 'chat', label: 'Live Chat' },
      { id: 'wa', label: 'WhatsApp' },
      { id: 'ticket', label: 'Ticket' }
    ];
    const tabBtns = {};
    const tabViews = {};
    const bodyWrap = el('div', 'flex-1 min-h-0 overflow-hidden flex flex-col');

    function switchTab(activeId) {
      for (const t of tabs) {
        const isOn = t.id === activeId;
        tabBtns[t.id].className = isOn
          ? 'py-2.5 px-1 text-center bg-white text-[#14213D] border-b-2 border-[#B43F71] font-bold'
          : 'py-2.5 px-1 text-center text-[#52525B] hover:bg-white/60';
        tabViews[t.id].classList.toggle('hidden', !isOn);
        tabViews[t.id].classList.toggle('flex', isOn);
      }
      if (activeId === 'chat' && currentUser) {
        loadWidgetLiveChat();
      }
    }

    for (const t of tabs) {
      const btn = el('button', '', t.label);
      btn.type = 'button';
      btn.addEventListener('click', () => switchTab(t.id));
      tabBtns[t.id] = btn;
      tabRow.appendChild(btn);
    }
    panel.appendChild(tabRow);
    panel.appendChild(bodyWrap);

    // ── TAB 1: BILINGUAL EN/UR CHATBOT (15 TOPICS, STRICTLY READ-ONLY) ────────
    const botView = el('div', 'flex-1 min-h-0 flex flex-col p-3 gap-2.5');
    const botTop = el('div', 'flex items-center justify-between gap-2 text-[11px]');
    botTop.appendChild(el('span', 'text-[#52525B] font-medium', 'Read-only Guide (EN / اردو)'));
    const botLangBtn = el('button', 'px-2.5 py-1 rounded bg-[#B43F71] text-white font-semibold', getLang() === 'ur' ? 'Switch to English' : 'اردو میں جواب دیکھیں');
    botLangBtn.type = 'button';
    let botLang = getLang();
    botLangBtn.addEventListener('click', () => {
      botLang = botLang === 'ur' ? 'en' : 'ur';
      botLangBtn.textContent = botLang === 'ur' ? 'Switch to English' : 'اردو میں جواب دیکھیں';
      renderBotTopics();
    });
    botTop.appendChild(botLangBtn);

    const botMessages = el('div', 'flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-1');
    const botTopicsWrap = el('div', 'flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pt-1 border-t border-[#E4E2DC]');

    function appendBotBubble(text, isUser, actionObj, escalations) {
      const box = el(
        'div',
        isUser
          ? 'self-end max-w-[85%] rounded-xl px-3 py-2 bg-[#14213D] text-white text-[12px]'
          : 'self-start max-w-[92%] rounded-xl px-3 py-2 bg-[#F3F1EC] text-[#18181B] text-[12px] flex flex-col gap-1.5'
      );
      if (botLang === 'ur' && !isUser) box.setAttribute('dir', 'rtl');
      box.appendChild(el('div', 'whitespace-pre-line leading-relaxed', text));
      if (!isUser && actionObj && actionObj.url) {
        const link = el('a', 'inline-flex self-start items-center gap-1 px-2.5 py-1 rounded bg-[#14213D] text-white text-[11px] font-semibold', actionObj.label || 'Open Guide');
        link.href = actionObj.url;
        box.appendChild(link);
      }
      if (!isUser && escalations) {
        const escRow = el('div', 'flex flex-wrap gap-1.5 pt-1');
        const liveBtn = el('button', 'px-2 py-1 rounded bg-[#B43F71] text-white text-[10px] font-semibold', botLang === 'ur' ? 'لائیو چیٹ' : 'Live Chat');
        liveBtn.type = 'button';
        liveBtn.addEventListener('click', () => switchTab('chat'));
        const tktBtn = el('button', 'px-2 py-1 rounded border border-[#D4D0C8] bg-white text-[#14213D] text-[10px] font-semibold', botLang === 'ur' ? 'سپورٹ ٹکٹ' : 'Create Ticket');
        tktBtn.type = 'button';
        tktBtn.addEventListener('click', () => switchTab('ticket'));
        escRow.append(liveBtn, tktBtn);
        if (escalations.whatsapp_url) {
          const waA = el('a', 'px-2 py-1 rounded bg-[#15803D] text-white text-[10px] font-semibold', 'WhatsApp');
          waA.href = escalations.whatsapp_url;
          waA.target = '_blank';
          waA.rel = 'noopener noreferrer';
          escRow.appendChild(waA);
        }
        box.appendChild(escRow);
      }
      botMessages.appendChild(box);
      botMessages.scrollTop = botMessages.scrollHeight;
    }

    appendBotBubble(
      botLang === 'ur'
        ? 'السلام علیکم! دی گریپس انسٹی ٹیوٹ گائیڈ بوٹ میں خوش آمدید۔ نیچے سے موضوع منتخب کریں یا سوال لکھیں۔'
        : 'Assalam-o-Alaikum! Ask any question about admissions, 2-week advance fees, credit services, withdrawals, or referrals below.',
      false
    );

    async function askBot({ message = '', topicKey = '' }) {
      if (message) appendBotBubble(message, true);
      try {
        const res = await window.TGIApi.askChatbot({ message, topic_key: topicKey, language: botLang });
        const d = res?.data || {};
        appendBotBubble(d.reply || 'Please contact support for details.', false, d.action, d.escalations);
      } catch (err) {
        appendBotBubble(err.message || 'Unable to query chatbot.', false);
      }
    }

    function renderBotTopics() {
      clear(botTopicsWrap);
      const topics = widgetCfg?.chatbot?.topics || [];
      for (const tp of topics.slice(0, 15)) {
        const chip = el('button', 'px-2 py-1 rounded bg-[#FAF9F6] hover:bg-[#ECE8DF] border border-[#D4D0C8] text-[11px] text-[#14213D] text-left', botLang === 'ur' ? (tp.question_ur || tp.topic_key) : (tp.topic_key.replace(/_/g, ' ')));
        chip.type = 'button';
        chip.title = botLang === 'ur' ? tp.question_ur : tp.question_en;
        chip.addEventListener('click', () => {
          appendBotBubble(botLang === 'ur' ? tp.question_ur : tp.question_en, true);
          askBot({ topicKey: tp.topic_key });
        });
        botTopicsWrap.appendChild(chip);
      }
    }
    renderBotTopics();

    const botForm = el('form', 'flex gap-1.5 pt-1 border-t border-[#E4E2DC]');
    const botInput = el('input', 'flex-1 px-2.5 py-1.5 rounded border border-[#D4D0C8] text-[12px]');
    botInput.type = 'text';
    botInput.placeholder = 'Ask about fees, wallet, services, courses...';
    const botSend = el('button', 'px-3 py-1.5 rounded bg-[#14213D] text-white text-[12px] font-semibold', 'Ask');
    botSend.type = 'submit';
    botForm.append(botInput, botSend);
    botForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = botInput.value.trim();
      if (!q) return;
      botInput.value = '';
      askBot({ message: q });
    });

    botView.append(botTop, botMessages, botTopicsWrap, botForm);
    tabViews.bot = botView;

    // ── TAB 2: LIVE CHAT WITH PERSISTENCE & WEBSOCKET/SSE ─────────────────────
    const chatView = el('div', 'hidden flex-1 min-h-0 flex-col p-3 gap-2');
    let activeConv = null;

    async function loadWidgetLiveChat() {
      clear(chatView);
      if (!currentUser) {
        chatView.appendChild(el('div', 'p-3 rounded-lg bg-[#FAF9F6] border border-[#E4E2DC] text-[12px] text-[#18181B]', 'Sign in with your Student, Agent, Faculty, or Admin account to start a real-time persisted live chat with Institute Support.'));
        const loginA = el('a', 'self-start px-3 py-2 rounded bg-[#14213D] text-white text-[12px] font-semibold', 'Sign In for Live Chat');
        loginA.href = isMobilePath() ? '/login-mobile/LoginMobile.html' : '/login/Login.html';
        chatView.appendChild(loginA);
        return;
      }

      if (currentUser.role === 'ADMIN') {
        chatView.appendChild(el('div', 'p-3 rounded-lg bg-[#FAF9F6] border border-[#E4E2DC] text-[12px]', 'Manage all Student, Agent & Faculty live chat conversations in the SuperAdmin Live Chat Desk.'));
        const admBtn = el('a', 'self-start px-3 py-2 rounded bg-[#B43F71] text-white text-[12px] font-semibold', 'Open Admin Live Chat Desk');
        admBtn.href = isMobilePath() ? '/admin-dashboard-mobile/AdminDashboardMobile.html#live_chat' : '/admin-dashboard/AdminDashboard.html#live_chat';
        chatView.appendChild(admBtn);
        return;
      }

      const topInfo = el('div', 'flex items-center justify-between text-[11px] text-[#52525B]');
      topInfo.appendChild(el('span', 'font-semibold text-[#14213D]', widgetCfg?.live_chat?.support_online ? 'Advisor Online' : 'Support Queue Active'));
      const convertBtn = el('button', 'px-2 py-1 rounded border border-[#D4D0C8] bg-[#FAF9F6] text-[10px] font-semibold text-[#14213D]', 'Convert to Ticket');
      convertBtn.type = 'button';
      topInfo.appendChild(convertBtn);

      const msgBox = el('div', 'flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 p-2 rounded border border-[#E4E2DC] bg-[#FAF9F6]');
      const typingLine = el('div', 'hidden text-[11px] italic text-[#B43F71]');
      const form = el('form', 'flex flex-col gap-1.5');
      const inputRow = el('div', 'flex gap-1.5');
      const txtInput = el('input', 'flex-1 px-2.5 py-1.5 rounded border border-[#D4D0C8] text-[12px]');
      txtInput.type = 'text';
      txtInput.placeholder = 'Message Institute Support...';
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.jpg,.jpeg,.png,.webp,.pdf';
      fileInput.className = 'text-[10px] w-36';
      const sendBtn = el('button', 'px-3 py-1.5 rounded bg-[#14213D] text-white text-[12px] font-semibold shrink-0', 'Send');
      sendBtn.type = 'submit';
      inputRow.append(txtInput, sendBtn);
      form.append(inputRow, fileInput);
      chatView.append(topInfo, msgBox, typingLine, form);

      async function refreshMessages() {
        if (!activeConv) return;
        const mRes = await window.TGIApi.getChatMessages(activeConv.id);
        activeConv = mRes.data.conversation;
        const msgs = mRes.data.messages || [];
        clear(msgBox);
        if (!msgs.length) {
          msgBox.appendChild(el('div', 'text-[12px] text-[#52525B]', 'Start typing below — our support team sees your message immediately.'));
        }
        for (const m of msgs) {
          const mine = m.sender_user_id === currentUser.id;
          const b = el('div', mine ? 'self-end max-w-[85%] px-2.5 py-1.5 rounded-lg bg-[#14213D] text-white text-[12px]' : 'self-start max-w-[85%] px-2.5 py-1.5 rounded-lg bg-white border border-[#E4E2DC] text-[#18181B] text-[12px]');
          b.appendChild(el('div', 'text-[10px] opacity-75 font-semibold', `${m.sender_name} • ${new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`));
          b.appendChild(el('div', 'whitespace-pre-line', m.body));
          if (m.attachment_url) {
            const a = el('a', 'underline text-[11px] block mt-0.5', m.attachment_name || 'View Attachment');
            a.href = m.attachment_url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            b.appendChild(a);
          }
          msgBox.appendChild(b);
        }
        msgBox.scrollTop = msgBox.scrollHeight;
        window.TGIApi.markChatRead(activeConv.id).catch(() => {});
      }

      try {
        const listRes = await window.TGIApi.getChatConversations();
        const openConv = (listRes.data?.conversations || []).find((c) => ['OPEN', 'ASSIGNED'].includes(c.status));
        if (openConv) {
          activeConv = openConv;
        } else {
          const cr = await window.TGIApi.createChatConversation({ subject: 'Quick Support Live Chat', category: 'GENERAL' });
          activeConv = cr.data.conversation;
        }
        window.TGIRealtime?.joinChatRoom(activeConv.id);
        await refreshMessages();
      } catch (err) {
        msgBox.appendChild(el('div', 'text-[12px] text-red-700', err.message));
      }

      txtInput.addEventListener('input', () => {
        if (activeConv) window.TGIRealtime?.sendTyping(activeConv.id, Boolean(txtInput.value.trim()));
      });

      convertBtn.addEventListener('click', async () => {
        if (!activeConv) return;
        try {
          const out = await window.TGIApi.convertChatToTicket(activeConv.id, {});
          typingLine.textContent = out.message;
          typingLine.classList.remove('hidden');
          await refreshMessages();
        } catch (err) {
          typingLine.textContent = err.message;
          typingLine.classList.remove('hidden');
        }
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!activeConv) return;
        const msgText = txtInput.value.trim();
        const file = fileInput.files?.[0] || null;
        if (!msgText && !file) return;
        sendBtn.disabled = true;
        try {
          let attachment_url = '';
          let attachment_name = '';
          if (file) {
            const b64 = await readFileAsDataUrl(file);
            const up = await window.TGIApi.uploadChatAttachment(file.name, b64);
            attachment_url = up.data.file_url;
            attachment_name = up.data.file_name;
          }
          await window.TGIApi.sendChatMessage(activeConv.id, {
            message: msgText,
            attachment_url,
            attachment_name,
            reopen: true
          });
          txtInput.value = '';
          fileInput.value = '';
          window.TGIRealtime?.sendTyping(activeConv.id, false);
          await refreshMessages();
        } catch (err) {
          typingLine.textContent = err.message;
          typingLine.classList.remove('hidden');
        } finally {
          sendBtn.disabled = false;
        }
      });

      const unsubMsg = window.TGIRealtime?.on('chat:message', (p) => {
        if (activeConv && Number(p?.conversation_id || p?.message?.conversation_id) === activeConv.id) {
          refreshMessages().catch(() => {});
        }
      });
      const unsubType = window.TGIRealtime?.on('chat:typing', (p) => {
        if (activeConv && Number(p?.conversation_id) === activeConv.id && p.user_id !== currentUser.id) {
          typingLine.textContent = `${p.full_name} is typing...`;
          typingLine.classList.toggle('hidden', !p.is_typing);
        }
      });
      chatView.dataset.wired = '1';
      void unsubMsg;
      void unsubType;
    }

    tabViews.chat = chatView;

    // ── TAB 3: WHATSAPP SUPPORT INTEGRATION ───────────────────────────────────
    const waView = el('div', 'hidden flex-1 min-h-0 flex-col p-4 gap-3 overflow-y-auto');
    const wa = widgetCfg?.whatsapp || {};
    waView.appendChild(el('div', 'px-2.5 py-1 self-start rounded-full text-[11px] font-semibold ' + (wa.whatsapp_support_available ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'), wa.whatsapp_support_available ? 'WhatsApp Advisors Available' : 'After-Hours — Leave a Message'));
    waView.appendChild(el('div', 'font-semibold text-[13px] text-[#14213D]', wa.whatsapp_welcome_message || 'Welcome to The Grapes Institute WhatsApp Support.'));
    waView.appendChild(el('div', 'text-[12px] text-[#52525B]', `Support Number: ${wa.whatsapp_display || '+923309996272'} • ${wa.whatsapp_business_hours || ''}`));
    const waMsgInput = el('textarea', 'w-full p-2.5 rounded border border-[#D4D0C8] text-[12px]');
    waMsgInput.rows = 3;
    waMsgInput.value = wa.whatsapp_default_message || 'Assalam-o-Alaikum! I need help with The Grapes Institute.';
    const waLink = el('a', 'w-full py-2.5 rounded bg-[#15803D] hover:bg-[#166534] text-white text-center font-semibold text-[13px]', 'Start Chat on WhatsApp');
    waLink.target = '_blank';
    waLink.rel = 'noopener noreferrer';
    const syncWaHref = () => {
      const digits = wa.whatsapp_number || '923309996272';
      waLink.href = `https://wa.me/${digits}?text=${encodeURIComponent(waMsgInput.value.trim() || wa.whatsapp_default_message || '')}`;
    };
    syncWaHref();
    waMsgInput.addEventListener('input', syncWaHref);
    waView.append(waMsgInput, waLink);
    tabViews.wa = waView;

    // ── TAB 4: QUICK TICKET ESCALATION ────────────────────────────────────────
    const tktView = el('div', 'hidden flex-1 min-h-0 flex-col p-4 gap-2.5 overflow-y-auto');
    if (currentUser) {
      tktView.appendChild(el('div', 'font-semibold text-[13px] text-[#14213D]', 'Open Formal Support Ticket'));
      const tktForm = el('form', 'flex flex-col gap-2');
      const tSub = el('input', 'px-2.5 py-2 rounded border border-[#D4D0C8] text-[12px]');
      tSub.placeholder = 'Ticket Subject *';
      tSub.required = true;
      const tCat = document.createElement('select');
      tCat.className = 'px-2.5 py-2 rounded border border-[#D4D0C8] text-[12px] bg-white';
      ['GENERAL', 'FEES_CREDITS', 'ADMISSIONS', 'TECHNICAL', 'BATCH_SCHEDULE'].forEach((c) => {
        const o = document.createElement('option');
        o.value = c;
        o.textContent = c;
        tCat.appendChild(o);
      });
      const tBody = el('textarea', 'px-2.5 py-2 rounded border border-[#D4D0C8] text-[12px]');
      tBody.rows = 3;
      tBody.placeholder = 'Describe your issue or payment query...';
      tBody.required = true;
      const tBtn = el('button', 'py-2 rounded bg-[#14213D] text-white text-[12px] font-semibold', 'Submit Support Ticket');
      tBtn.type = 'submit';
      const tMsg = el('div', 'hidden text-[12px] font-semibold');
      tForm.append(tSub, tCat, tBody, tBtn, tMsg);
      tForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        tBtn.disabled = true;
        try {
          const out = await window.TGIApi.createTicket({
            subject: tSub.value.trim(),
            category: tCat.value,
            priority: 'HIGH',
            message: tBody.value.trim()
          });
          tMsg.textContent = out.message;
          tMsg.className = 'text-[12px] font-semibold text-green-700';
          tForm.reset();
        } catch (err) {
          tMsg.textContent = err.message;
          tMsg.className = 'text-[12px] font-semibold text-red-700';
        } finally {
          tBtn.disabled = false;
        }
      });
      tktView.appendChild(tktForm);
    } else {
      tktView.appendChild(el('div', 'text-[12px] text-[#52525B]', 'Guests can submit an inquiry on our Contact Desk or sign in to track formal Support Tickets.'));
      const contactA = el('a', 'self-start px-3 py-2 rounded bg-[#14213D] text-white text-[12px] font-semibold', 'Open Contact & FAQ Desk');
      contactA.href = isMobilePath() ? '/resources-faq-contact-mobile/ResourcesFaqContactMobile.html' : '/resources-faq-contact/ResourcesFaqContact.html';
      tktView.appendChild(contactA);
    }
    tabViews.ticket = tktView;

    bodyWrap.append(botView, chatView, waView, tktView);
    switchTab('bot');

    // Floating Launcher Button
    const launcherBtn = el(
      'button',
      'flex items-center gap-2 px-4 py-3 rounded-full bg-[#15803D] hover:bg-[#166534] text-white shadow-xl font-["Archivo",sans-serif] text-[13px] font-bold border-2 border-white'
    );
    launcherBtn.type = 'button';
    const dot = el('span', 'w-2.5 h-2.5 rounded-full bg-[#86EFAC] inline-block');
    const lbl = el('span', '', 'Help • Chat & WhatsApp');
    launcherBtn.append(dot, lbl);

    launcherBtn.addEventListener('click', () => {
      const opening = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !opening);
      if (opening && currentUser && !tabViews.chat.classList.contains('hidden')) {
        loadWidgetLiveChat();
      }
    });
    closeBtn.addEventListener('click', () => panel.classList.add('hidden'));

    root.append(panel, launcherBtn);
    document.body.appendChild(root);

    window.TGISupportWidget = {
      openTab: (tabId) => {
        panel.classList.remove('hidden');
        switchTab(tabId || 'bot');
      }
    };
  }

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(initSupportWidget, 250);
  });
})();
