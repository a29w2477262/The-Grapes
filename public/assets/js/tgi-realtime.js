(function () {
  const REALTIME_EVENTS = [
    'realtime:connected',
    'wallet:updated',
    'admin:wallet_changed',
    'tx:updated',
    'enrollment:updated',
    'service:updated',
    'notification:new',
    'ticket:updated',
    'chat:conversation',
    'chat:message',
    'chat:read',
    'chat:typing',
    'chat:status',
    'teacher:health',
    'agent:referral',
    'admin:activity',
    'presence:update'
  ];

  const listeners = new Map();
  let socket = null;
  let sseSource = null;
  let pollTimer = null;
  let transportMode = 'idle';
  let authUser = null;
  let lastSyncIso = new Date(Date.now() - 5000).toISOString();
  let refreshDebounceTimer = null;

  function on(eventName, handler) {
    if (!listeners.has(eventName)) listeners.set(eventName, new Set());
    listeners.get(eventName).add(handler);
    return () => listeners.get(eventName)?.delete(handler);
  }

  function showLiveToast(title, body, tone = 'info') {
    let stack = document.getElementById('tgiRealtimeToastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'tgiRealtimeToastStack';
      stack.className = 'fixed top-4 right-4 z-[9990] flex flex-col gap-2 max-w-sm pointer-events-none';
      document.body.appendChild(stack);
    }
    const card = document.createElement('div');
    const cls = tone === 'warn'
      ? 'border-[#C2410C] bg-[#FFF7ED] text-[#7C2D12]'
      : tone === 'success'
        ? 'border-[#15803D] bg-[#F0FDF4] text-[#14532D]'
        : 'border-[#14213D] bg-white text-[#18181B]';
    card.className = `pointer-events-auto p-3 rounded-lg border shadow-lg flex flex-col gap-0.5 transition-opacity ${cls}`;
    const h = document.createElement('div');
    h.className = 'font-semibold text-[13px]';
    h.textContent = String(title || 'Live Update');
    const p = document.createElement('div');
    p.className = 'text-[12px] opacity-90';
    p.textContent = String(body || '');
    card.append(h, p);
    stack.appendChild(card);
    while (stack.childNodes.length > 4) {
      stack.removeChild(stack.firstChild);
    }
    setTimeout(() => {
      card.style.opacity = '0';
      setTimeout(() => card.remove(), 250);
    }, 5200);
  }

  function triggerPortalRefresh(eventName) {
    const refreshEvents = new Set([
      'wallet:updated',
      'admin:wallet_changed',
      'tx:updated',
      'enrollment:updated',
      'service:updated',
      'notification:new',
      'ticket:updated',
      'teacher:health',
      'agent:referral',
      'admin:activity'
    ]);
    if (!refreshEvents.has(eventName)) return;
    clearTimeout(refreshDebounceTimer);
    refreshDebounceTimer = setTimeout(() => {
      if (typeof window.__TGI_PORTAL_REFRESH === 'function') {
        window.__TGI_PORTAL_REFRESH();
      }
      if (typeof window.TGI_UPGRADES_REFRESH === 'function') {
        window.TGI_UPGRADES_REFRESH(eventName);
      }
    }, 180);
  }

  function dispatchRealtime(eventName, data) {
    lastSyncIso = new Date().toISOString();
    const set = listeners.get(eventName);
    if (set) {
      for (const fn of set) {
        try { fn(data, eventName); } catch {}
      }
    }
    window.dispatchEvent(new CustomEvent('tgi:realtime', { detail: { event: eventName, data } }));

    if (eventName === 'notification:new' && data?.notification) {
      const n = data.notification;
      const tone = n.notif_type === 'BILLING_HOLD' || n.notif_type === 'SERVICE_PAYMENT_REQUIRED' || n.notif_type === 'LOW_BALANCE_WARNING'
        ? 'warn'
        : 'success';
      showLiveToast(n.title, n.message, tone);
    } else if (eventName === 'chat:message' && data?.message && authUser && data.message.sender_user_id !== authUser.id) {
      const convCode = data.conversation?.conversation_code || 'Support Chat';
      showLiveToast(`New Message (${convCode})`, `${data.message.sender_name}: ${data.message.body}`, 'info');
    }

    triggerPortalRefresh(eventName);
  }

  function startPollingFallback() {
    if (pollTimer || !authUser) return;
    transportMode = 'polling';
    pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await window.TGIApi?.request(`/realtime/poll?since=${encodeURIComponent(lastSyncIso)}`);
        const d = res?.data;
        if (!d) return;
        lastSyncIso = d.server_time || new Date().toISOString();
        if (Array.isArray(d.new_notifications)) {
          for (const n of d.new_notifications) {
            dispatchRealtime('notification:new', { notification: n });
          }
        }
        if (Array.isArray(d.new_chat_messages)) {
          for (const m of d.new_chat_messages) {
            dispatchRealtime('chat:message', { message: m, conversation_id: m.conversation_id });
          }
        }
        if (d.wallet) {
          dispatchRealtime('wallet:updated', d.wallet);
        }
        if (typeof window.TGI_UPGRADES_REFRESH === 'function') {
          window.TGI_UPGRADES_REFRESH('poll');
        }
      } catch {}
    }, 6000);
  }

  function stopPollingFallback() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startSseFallback() {
    if (sseSource || typeof window.EventSource !== 'function' || !authUser) {
      startPollingFallback();
      return;
    }
    try {
      sseSource = new EventSource('/api/v1/realtime/stream', { withCredentials: true });
      transportMode = 'sse';
      for (const evt of REALTIME_EVENTS) {
        sseSource.addEventListener(evt, (e) => {
          try {
            const payload = JSON.parse(e.data || '{}');
            dispatchRealtime(evt, payload);
          } catch {}
        });
      }
      sseSource.onopen = () => {
        transportMode = 'sse';
        stopPollingFallback();
      };
      sseSource.onerror = () => {
        if (sseSource) {
          sseSource.close();
          sseSource = null;
        }
        startPollingFallback();
      };
    } catch {
      startPollingFallback();
    }
  }

  function connectWebSocket() {
    if (!authUser || typeof window.io !== 'function') {
      startSseFallback();
      return false;
    }
    try {
      socket = window.io({
        path: '/socket.io',
        withCredentials: true,
        transports: ['websocket', 'polling'],
        reconnectionAttempts: 5,
        reconnectionDelay: 1500
      });

      for (const evt of REALTIME_EVENTS) {
        socket.on(evt, (payload) => {
          if (evt === 'realtime:connected') {
            transportMode = 'websocket';
            stopPollingFallback();
            if (sseSource) {
              sseSource.close();
              sseSource = null;
            }
          }
          dispatchRealtime(evt, payload);
        });
      }

      socket.on('reconnect', () => {
        transportMode = 'websocket';
        if (typeof window.__TGI_PORTAL_REFRESH === 'function') window.__TGI_PORTAL_REFRESH();
        if (typeof window.TGI_UPGRADES_REFRESH === 'function') window.TGI_UPGRADES_REFRESH('reconnect');
      });

      socket.on('connect_error', () => {
        if (!sseSource && !pollTimer) {
          startSseFallback();
        }
      });
      return true;
    } catch {
      startSseFallback();
      return false;
    }
  }

  function loadSocketIoClientThenConnect() {
    if (typeof window.io === 'function') {
      connectWebSocket();
      return;
    }
    const script = document.createElement('script');
    script.src = '/socket.io/socket.io.js';
    script.async = true;
    script.onload = () => connectWebSocket();
    script.onerror = () => startSseFallback();
    document.head.appendChild(script);
  }

  async function initRealtime() {
    if (!window.TGIApi) return;
    try {
      const me = await window.TGIApi.me();
      authUser = me?.data?.user || null;
      if (!authUser) return;
      loadSocketIoClientThenConnect();
    } catch {
      // Guest visitor on public page: keep zero console/network noise, support widget uses public endpoints
      authUser = null;
    }
  }

  window.TGIRealtime = {
    on,
    emit: (eventName, payload) => {
      if (socket && socket.connected) socket.emit(eventName, payload);
    },
    joinChatRoom: (conversationId) => {
      if (socket && socket.connected && conversationId) {
        socket.emit('chat:join', { conversation_id: Number(conversationId) });
      }
    },
    sendTyping: (conversationId, isTyping) => {
      if (socket && socket.connected && conversationId) {
        socket.emit('chat:typing', { conversation_id: Number(conversationId), is_typing: Boolean(isTyping) });
      }
    },
    getTransportStatus: () => ({ mode: transportMode, user: authUser }),
    showLiveToast
  };

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(initRealtime, 150);
  });
})();
