import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { db, findUserById, registerRealtimeHooks } from './db.js';
import { verifySessionToken, parseCookies, safePositiveInt } from './security.js';
import { getMysqlStatus } from './mysqlAdapter.js';

const COOKIE_NAME = 'tgi_session';

let io = null;
const sseClientsByUser = new Map(); // userId -> Set<{ res, role, id }>
const sseClientsByRole = new Map(); // role -> Set<{ res, userId, id }>
const publicSseClients = new Set(); // { id, res }
const onlineUsers = new Map(); // userId -> { user_id, static_id, full_name, role, socketIds: Set, sseIds: Set, last_seen }

function extractAuthUserFromParts({ cookieHeader = '', authToken = '', bearerHeader = '' }) {
  const cookies = parseCookies(cookieHeader);
  let token = cookies[COOKIE_NAME] || authToken || '';
  if (!token && bearerHeader.startsWith('Bearer ')) {
    token = bearerHeader.slice(7).trim();
  }
  const payload = verifySessionToken(token);
  if (!payload || !payload.uid || payload.typ) return null;
  const user = findUserById(payload.uid);
  if (!user || user.status !== 'ACTIVE') return null;
  return user;
}

function trackPresenceConnect(user, transport, connId) {
  let rec = onlineUsers.get(user.id);
  if (!rec) {
    rec = {
      user_id: user.id,
      static_id: user.static_id || '',
      full_name: user.full_name,
      role: user.role,
      socketIds: new Set(),
      sseIds: new Set(),
      last_seen: new Date().toISOString()
    };
    onlineUsers.set(user.id, rec);
  }
  if (transport === 'ws') rec.socketIds.add(connId);
  else rec.sseIds.add(connId);
  rec.last_seen = new Date().toISOString();
  emitPresenceSummary();
}

function trackPresenceDisconnect(userId, transport, connId) {
  const rec = onlineUsers.get(Number(userId));
  if (!rec) return;
  if (transport === 'ws') rec.socketIds.delete(connId);
  else rec.sseIds.delete(connId);
  rec.last_seen = new Date().toISOString();
  if (rec.socketIds.size === 0 && rec.sseIds.size === 0) {
    onlineUsers.delete(Number(userId));
  }
  emitPresenceSummary();
}

export function getOnlineUsersSummary() {
  const list = [];
  const counts = { TOTAL: 0, STUDENT: 0, AGENT: 0, FACULTY: 0, ADMIN: 0 };
  for (const rec of onlineUsers.values()) {
    counts.TOTAL += 1;
    if (counts[rec.role] !== undefined) counts[rec.role] += 1;
    list.push({
      user_id: rec.user_id,
      static_id: rec.static_id,
      full_name: rec.full_name,
      role: rec.role,
      transports: [
        ...(rec.socketIds.size ? ['websocket'] : []),
        ...(rec.sseIds.size ? ['sse'] : [])
      ],
      last_seen: rec.last_seen
    });
  }
  return { counts, online_users: list };
}

function sendSseFrame(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch {
    // Ignore closed stream errors; cleanup handler removes stale sockets
  }
}

export function broadcastToUser(userId, eventName, data = {}) {
  const uid = Number(userId);
  if (!uid) return;
  const envelope = {
    event: eventName,
    ts: new Date().toISOString(),
    ...data
  };
  if (io) {
    io.to(`user:${uid}`).emit(eventName, envelope);
  }
  const clients = sseClientsByUser.get(uid);
  if (clients) {
    for (const c of clients) {
      sendSseFrame(c.res, eventName, envelope);
    }
  }
}

export function broadcastToRole(role, eventName, data = {}) {
  const r = String(role || '').toUpperCase();
  if (!r) return;
  const envelope = {
    event: eventName,
    ts: new Date().toISOString(),
    ...data
  };
  if (io) {
    io.to(`role:${r}`).emit(eventName, envelope);
  }
  const clients = sseClientsByRole.get(r);
  if (clients) {
    for (const c of clients) {
      sendSseFrame(c.res, eventName, envelope);
    }
  }
}

export function broadcastToChatRoom(conversationId, eventName, data = {}) {
  const convId = Number(conversationId);
  if (!convId) return;
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  const envelope = {
    event: eventName,
    conversation_id: convId,
    ts: new Date().toISOString(),
    ...data
  };
  if (io) {
    io.to(`chat:${convId}`).emit(eventName, envelope);
  }
  // Ensure SSE users & role:ADMIN also receive live chat updates even if not explicitly joined to WS room
  if (conv && conv.participant_user_id) {
    const clients = sseClientsByUser.get(Number(conv.participant_user_id));
    if (clients) {
      for (const c of clients) sendSseFrame(c.res, eventName, envelope);
    }
  }
  const adminSse = sseClientsByRole.get('ADMIN');
  if (adminSse) {
    for (const c of adminSse) sendSseFrame(c.res, eventName, envelope);
  }
  // Also emit to ADMIN WS room & participant WS room so dashboard counters update even outside chat window
  if (io && conv) {
    io.to('role:ADMIN').emit(eventName, envelope);
    if (conv.participant_user_id) {
      io.to(`user:${conv.participant_user_id}`).emit(eventName, envelope);
    }
  }
}

function emitPresenceSummary() {
  broadcastToRole('ADMIN', 'presence:update', getOnlineUsersSummary());
}

export function broadcastActivity(activityItem) {
  broadcastToRole('ADMIN', 'admin:activity', { activity: activityItem });
}

export function broadcastCampaignUpdate(eventName, data = {}) {
  const envelope = {
    event: eventName,
    ts: new Date().toISOString(),
    ...data
  };
  if (io) {
    io.emit(eventName, envelope);
  }
  for (const clients of sseClientsByRole.values()) {
    for (const c of clients) sendSseFrame(c.res, eventName, envelope);
  }
  for (const pc of publicSseClients) {
    sendSseFrame(pc.res, eventName, envelope);
  }
}

export function emitWalletRefresh(userId, extra = {}) {
  const user = findUserById(userId);
  if (!user) return;
  broadcastToUser(user.id, 'wallet:updated', {
    user_id: user.id,
    credit_balance: Number(user.credit_balance || 0),
    service_credits: Number(user.service_credits || 0),
    prepaid_fee_pkr: Number(user.prepaid_fee_pkr || 0),
    hold_status: user.hold_status || 'NONE',
    ...extra
  });
  broadcastToRole('ADMIN', 'admin:wallet_changed', {
    user_id: user.id,
    static_id: user.static_id || '',
    full_name: user.full_name,
    role: user.role,
    credit_balance: Number(user.credit_balance || 0),
    prepaid_fee_pkr: Number(user.prepaid_fee_pkr || 0),
    ...extra
  });
}

// Register DB hooks once so every pushUnifiedNotification / recordSystemActivity auto-broadcasts
registerRealtimeHooks({
  onNotify: (notif) => {
    broadcastToUser(notif.user_id, 'notification:new', { notification: notif });
  },
  onActivity: (activity) => {
    broadcastActivity(activity);
  }
});

export function attachRealtimeServer(httpServer) {
  if (io) return io;

  io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    cors: {
      origin: true,
      credentials: true
    },
    transports: ['websocket', 'polling']
  });

  io.use((socket, next) => {
    const user = extractAuthUserFromParts({
      cookieHeader: socket.handshake.headers?.cookie || '',
      authToken: socket.handshake.auth?.token || '',
      bearerHeader: socket.handshake.headers?.authorization || ''
    });
    if (!user) {
      return next(new Error('UNAUTHORIZED'));
    }
    socket.data.user = {
      id: user.id,
      role: user.role,
      full_name: user.full_name,
      static_id: user.static_id || ''
    };
    return next();
  });

  io.on('connection', (socket) => {
    const authUser = socket.data.user;
    socket.join(`user:${authUser.id}`);
    socket.join(`role:${authUser.role}`);
    trackPresenceConnect(authUser, 'ws', socket.id);

    socket.emit('realtime:connected', {
      transport: 'websocket',
      user_id: authUser.id,
      role: authUser.role,
      mysql: getMysqlStatus(),
      ts: new Date().toISOString()
    });

    socket.on('chat:join', (payload) => {
      const convId = safePositiveInt(payload?.conversation_id, 0);
      if (!convId) return;
      const conv = (db.chat_conversations || []).find((c) => c.id === convId);
      if (!conv) return;
      if (authUser.role !== 'ADMIN' && conv.participant_user_id !== authUser.id) {
        socket.emit('chat:error', { message: 'Forbidden chat room access.' });
        return;
      }
      socket.join(`chat:${conv.id}`);
      socket.emit('chat:joined', { conversation_id: conv.id });
    });

    socket.on('chat:typing', (payload) => {
      const convId = safePositiveInt(payload?.conversation_id, 0);
      if (!convId) return;
      const conv = (db.chat_conversations || []).find((c) => c.id === convId);
      if (!conv) return;
      if (authUser.role !== 'ADMIN' && conv.participant_user_id !== authUser.id) return;
      socket.to(`chat:${conv.id}`).emit('chat:typing', {
        conversation_id: conv.id,
        user_id: authUser.id,
        full_name: authUser.full_name,
        role: authUser.role,
        is_typing: Boolean(payload?.is_typing),
        ts: new Date().toISOString()
      });
    });

    socket.on('disconnect', () => {
      trackPresenceDisconnect(authUser.id, 'ws', socket.id);
    });
  });

  return io;
}

const router = express.Router();

let sseSeq = 1;
router.get('/realtime/stream', (req, res) => {
  const user = extractAuthUserFromParts({
    cookieHeader: req.headers.cookie || '',
    bearerHeader: req.get('authorization') || ''
  });
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.', data: null, errors: ['UNAUTHORIZED'] });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const clientId = `sse_${sseSeq++}`;
  const clientRec = { id: clientId, userId: user.id, role: user.role, res };

  if (!sseClientsByUser.has(user.id)) sseClientsByUser.set(user.id, new Set());
  sseClientsByUser.get(user.id).add(clientRec);

  if (!sseClientsByRole.has(user.role)) sseClientsByRole.set(user.role, new Set());
  sseClientsByRole.get(user.role).add(clientRec);

  trackPresenceConnect(user, 'sse', clientId);

  res.write('retry: 3000\n');
  sendSseFrame(res, 'realtime:connected', {
    transport: 'sse',
    user_id: user.id,
    role: user.role,
    mysql: getMysqlStatus(),
    ts: new Date().toISOString()
  });

  const keepAlive = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(keepAlive);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClientsByUser.get(user.id)?.delete(clientRec);
    sseClientsByRole.get(user.role)?.delete(clientRec);
    trackPresenceDisconnect(user.id, 'sse', clientId);
  });
});

router.get('/realtime/public-stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const clientRec = { id: `pub_${sseSeq++}`, res };
  publicSseClients.add(clientRec);
  res.write('retry: 5000\n');
  sendSseFrame(res, 'realtime:public_connected', { ts: new Date().toISOString() });

  const keepAlive = setInterval(() => {
    try { res.write(`: ping ${Date.now()}\n\n`); } catch { clearInterval(keepAlive); }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    publicSseClients.delete(clientRec);
  });
});

router.get('/realtime/poll', (req, res) => {
  const user = extractAuthUserFromParts({
    cookieHeader: req.headers.cookie || '',
    bearerHeader: req.get('authorization') || ''
  });
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.', data: null, errors: ['UNAUTHORIZED'] });
  }

  const sinceRaw = String(req.query.since || '');
  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : 0;
  const safeSince = Number.isFinite(sinceMs) ? sinceMs : 0;

  const newNotifications = (db.notifications || [])
    .filter((n) => n.user_id === user.id && Date.parse(n.created_at) > safeSince)
    .slice(0, 20);

  const relevantConvs = (db.chat_conversations || []).filter((c) =>
    user.role === 'ADMIN' ? true : c.participant_user_id === user.id
  );
  const convIds = new Set(relevantConvs.map((c) => c.id));
  const newChatMessages = (db.chat_messages || [])
    .filter((m) => convIds.has(m.conversation_id) && Date.parse(m.created_at) > safeSince)
    .slice(-30);

  const unreadNotifications = (db.notifications || []).filter((n) => n.user_id === user.id && !n.is_read).length;
  const unreadChatCount = relevantConvs.reduce(
    (sum, c) => sum + Number(user.role === 'ADMIN' ? c.unread_admin_count || 0 : c.unread_user_count || 0),
    0
  );

  return res.json({
    success: true,
    message: 'Realtime sync payload ready.',
    data: {
      server_time: new Date().toISOString(),
      wallet: {
        credit_balance: Number(user.credit_balance || 0),
        service_credits: Number(user.service_credits || 0),
        prepaid_fee_pkr: Number(user.prepaid_fee_pkr || 0),
        hold_status: user.hold_status || 'NONE'
      },
      unread_notifications: unreadNotifications,
      unread_chat_count: unreadChatCount,
      new_notifications: newNotifications,
      new_chat_messages: newChatMessages,
      admin_activities: user.role === 'ADMIN'
        ? (db.system_activity_logs || []).filter((a) => Date.parse(a.created_at) > safeSince).slice(0, 25)
        : [],
      online_summary: user.role === 'ADMIN' ? getOnlineUsersSummary() : null
    },
    errors: []
  });
});

export default router;
