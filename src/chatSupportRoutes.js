import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  db,
  findUserById,
  getCreditRatePkr,
  persistCmsState,
  pushUnifiedNotification,
  recordSystemActivity,
  appendAuditLog
} from './db.js';
import {
  verifySessionToken,
  parseCookies,
  sanitizeText,
  safePositiveInt,
  safeResolveInDir,
  safeHttpOrUploadUrl,
  rateLimit,
  verifySameOriginMutation
} from './security.js';
import { requireAdminPermission } from './rbacMiddleware.js';
import {
  broadcastToUser,
  broadcastToRole,
  broadcastToChatRoom,
  getOnlineUsersSummary
} from './realtimeHub.js';
import { getMysqlStatus } from './mysqlAdapter.js';

const router = express.Router();
router.use(verifySameOriginMutation);

const COOKIE_NAME = 'tgi_session';
const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, data: null, errors });
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[COOKIE_NAME];
  if (!token) {
    const auth = req.get('authorization') || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  }
  const payload = verifySessionToken(token);
  if (!payload || !payload.uid || payload.typ) return null;
  const user = findUserById(payload.uid);
  if (!user || user.status !== 'ACTIVE') return null;
  return user;
}

function requireAuth(req, res, next) {
  const user = getAuthenticatedUser(req);
  if (!user) return sendErr(res, 'Authentication required. Please sign in.', 401, ['UNAUTHORIZED']);
  req.user = user;
  next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return sendErr(res, 'Authentication required.', 401, ['UNAUTHORIZED']);
    if (!allowedRoles.includes(req.user.role)) {
      return sendErr(res, 'Forbidden resource.', 403, ['FORBIDDEN']);
    }
    next();
  };
}

function verifyChatUploadMagic(ext, buffer) {
  if (!buffer || buffer.length < 4) return false;
  if (ext === '.pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (ext === '.jpg' || ext === '.jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === '.png') return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  if (ext === '.webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function enrichConversation(conv) {
  const participant = findUserById(conv.participant_user_id);
  const assignedAdmin = conv.assigned_admin_id ? findUserById(conv.assigned_admin_id) : null;
  return {
    ...conv,
    participant_name: participant?.full_name || conv.participant_name || 'Member',
    participant_static_id: participant?.static_id || '',
    participant_role: participant?.role || conv.participant_role || 'STUDENT',
    participant_dp: participant?.dp_url || '',
    assigned_admin_name: assignedAdmin?.full_name || ''
  };
}

// ─── LIVE CHAT UPLOADS & CONVERSATIONS ────────────────────────────────────────

router.post('/chat/uploads', requireAuth, rateLimit({ windowMs: 60_000, max: 25, keyPrefix: 'chat_up' }), (req, res) => {
  const fileName = sanitizeText(req.body?.file_name || 'attachment', 140);
  const base64Raw = typeof req.body?.file_base64 === 'string' ? req.body.file_base64 : '';
  const ext = path.extname(fileName).toLowerCase();
  const allowed = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf']);
  if (!allowed.has(ext)) {
    return sendErr(res, 'Allowed attachment formats: JPG, PNG, WEBP, PDF.', 400);
  }
  const cleanB64 = base64Raw.includes(',') ? base64Raw.split(',')[1] : base64Raw;
  if (!cleanB64) return sendErr(res, 'Missing attachment file data.', 400);

  const buffer = Buffer.from(cleanB64, 'base64');
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
    return sendErr(res, 'Chat attachment must be between 1 byte and 8 MB.', 400);
  }
  if (!verifyChatUploadMagic(ext, buffer)) {
    return sendErr(res, 'Invalid file signature detected. Upload a valid image or PDF.', 400, ['INVALID_FILE_SIGNATURE']);
  }

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const storedName = `chat_${req.user.id}_${crypto.randomBytes(8).toString('hex')}${ext}`;
  const dest = safeResolveInDir(UPLOADS_DIR, storedName);
  if (!dest) return sendErr(res, 'Invalid upload destination.', 400);
  fs.writeFileSync(dest, buffer);

  return sendOk(res, 'Attachment uploaded safely.', {
    file_url: `/uploads/${storedName}`,
    file_name: fileName
  }, 201);
});

router.get('/chat/conversations', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'ADMIN';
  let list = (db.chat_conversations || []).filter((c) => (isAdmin ? true : c.participant_user_id === req.user.id));

  if (isAdmin) {
    const statusFilter = sanitizeText(String(req.query.status || ''), 32).toUpperCase();
    const roleFilter = sanitizeText(String(req.query.role || ''), 24).toUpperCase();
    const searchQ = sanitizeText(String(req.query.q || ''), 80).toLowerCase();
    if (statusFilter && statusFilter !== 'ALL') {
      list = list.filter((c) => c.status === statusFilter);
    }
    if (roleFilter && roleFilter !== 'ALL') {
      list = list.filter((c) => c.participant_role === roleFilter);
    }
    if (searchQ) {
      list = list.filter((c) => {
        const enriched = enrichConversation(c);
        return (
          String(enriched.conversation_code || '').toLowerCase().includes(searchQ) ||
          String(enriched.participant_name || '').toLowerCase().includes(searchQ) ||
          String(enriched.participant_static_id || '').toLowerCase().includes(searchQ) ||
          String(enriched.subject || '').toLowerCase().includes(searchQ)
        );
      });
    }
  }

  const enriched = list
    .slice()
    .sort((a, b) => new Date(b.last_message_at || b.updated_at || b.created_at) - new Date(a.last_message_at || a.updated_at || a.created_at))
    .map(enrichConversation);

  const unreadTotal = enriched.reduce(
    (sum, c) => sum + Number(isAdmin ? c.unread_admin_count || 0 : c.unread_user_count || 0),
    0
  );

  const online = getOnlineUsersSummary();
  return sendOk(res, 'Chat conversations loaded.', {
    conversations: enriched,
    unread_total: unreadTotal,
    support_online: online.counts.ADMIN > 0
  });
});

router.post('/chat/conversations', requireAuth, rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'chat_new' }), (req, res) => {
  const subject = sanitizeText(req.body?.subject, 160) || 'Support Conversation';
  const category = ['GENERAL', 'ADMISSIONS', 'FEES_CREDITS', 'SERVICES', 'TEACHER_HEALTH', 'TECHNICAL'].includes(req.body?.category)
    ? req.body.category
    : 'GENERAL';
  const initialMessage = sanitizeText(req.body?.initial_message || req.body?.message, 1500);
  const attachmentUrl = safeHttpOrUploadUrl(req.body?.attachment_url || '', 300);
  const attachmentName = sanitizeText(req.body?.attachment_name || '', 120);
  const reuseOpen = req.body?.reuse_open !== false;

  // Admin can start a chat with a specific user_id; non-admins always open for themselves
  let targetUser = req.user;
  if (req.user.role === 'ADMIN' && req.body?.participant_user_id) {
    const picked = findUserById(safePositiveInt(req.body.participant_user_id, 0));
    if (!picked) return sendErr(res, 'Target participant not found.', 404);
    targetUser = picked;
  }

  if (reuseOpen && !initialMessage && !attachmentUrl) {
    const existing = (db.chat_conversations || []).find(
      (c) => c.participant_user_id === targetUser.id && ['OPEN', 'ASSIGNED'].includes(c.status)
    );
    if (existing) {
      return sendOk(res, 'Resumed active support conversation.', { conversation: enrichConversation(existing), created: false });
    }
  }

  const now = new Date().toISOString();
  const convId = db.counters.chatConv++;
  const conv = {
    id: convId,
    conversation_code: `CHT-${2000 + convId}`,
    participant_user_id: targetUser.id,
    participant_role: targetUser.role,
    participant_name: targetUser.full_name,
    assigned_admin_id: req.user.role === 'ADMIN' ? req.user.id : null,
    subject,
    category,
    status: req.user.role === 'ADMIN' ? 'ASSIGNED' : 'OPEN',
    unread_admin_count: req.user.role === 'ADMIN' ? 0 : (initialMessage || attachmentUrl ? 1 : 0),
    unread_user_count: req.user.role === 'ADMIN' && (initialMessage || attachmentUrl) ? 1 : 0,
    last_message_preview: initialMessage ? initialMessage.slice(0, 120) : (attachmentName ? `Attachment: ${attachmentName}` : 'Conversation started'),
    last_message_at: now,
    converted_ticket_id: null,
    created_at: now,
    updated_at: now
  };
  db.chat_conversations.unshift(conv);

  let firstMsg = null;
  if (initialMessage || attachmentUrl) {
    firstMsg = {
      id: db.counters.chatMsg++,
      conversation_id: conv.id,
      sender_user_id: req.user.id,
      sender_name: req.user.full_name,
      sender_role: req.user.role,
      body: initialMessage || (attachmentName ? `Sent attachment: ${attachmentName}` : 'Attachment'),
      attachment_url: attachmentUrl,
      attachment_name: attachmentName,
      is_internal_note: false,
      is_read: false,
      created_at: now
    };
    db.chat_messages.push(firstMsg);
  }

  if (req.user.role !== 'ADMIN') {
    for (const adm of db.users.filter((u) => u.role === 'ADMIN' && u.status === 'ACTIVE')) {
      pushUnifiedNotification({
        userId: adm.id,
        notifType: 'LIVE_CHAT',
        title: `New Live Chat ${conv.conversation_code}`,
        titleUr: `نئی لائیو چیٹ ${conv.conversation_code}`,
        message: `${targetUser.full_name} (${targetUser.role}): ${conv.subject}`,
        messageUr: `${targetUser.full_name}: ${conv.subject}`,
        actionTab: 'overview',
        requiresAction: true,
        createdBy: req.user.id
      });
    }
  } else if (targetUser.id !== req.user.id) {
    pushUnifiedNotification({
      userId: targetUser.id,
      notifType: 'LIVE_CHAT',
      title: `Support Advisor Started Live Chat (${conv.conversation_code})`,
      titleUr: `سپورٹ ایڈوائزر نے لائیو چیٹ شروع کی`,
      message: initialMessage ? initialMessage.slice(0, 140) : conv.subject,
      actionTab: 'live_chat',
      requiresAction: true,
      createdBy: req.user.id
    });
  }

  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'LIVE_CHAT_STARTED',
    summary: `${conv.conversation_code} started with ${targetUser.full_name}: ${conv.subject}.`,
    metadata: { conversation_id: conv.id, code: conv.conversation_code }
  });

  persistCmsState();
  const enriched = enrichConversation(conv);
  broadcastToUser(conv.participant_user_id, 'chat:conversation', { conversation: enriched });
  broadcastToRole('ADMIN', 'chat:conversation', { conversation: enriched });
  if (firstMsg) {
    broadcastToChatRoom(conv.id, 'chat:message', { message: firstMsg, conversation: enriched });
  }

  return sendOk(res, `Live chat ${conv.conversation_code} ready.`, {
    conversation: enriched,
    initial_message: firstMsg,
    created: true
  }, 201);
});

router.get('/chat/conversations/:id/messages', requireAuth, (req, res) => {
  const convId = safePositiveInt(req.params.id, 0);
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  if (!conv) return sendErr(res, 'Conversation not found.', 404);
  if (req.user.role !== 'ADMIN' && conv.participant_user_id !== req.user.id) {
    return sendErr(res, 'Forbidden conversation access.', 403);
  }
  const messages = (db.chat_messages || [])
    .filter((m) => m.conversation_id === conv.id && (req.user.role === 'ADMIN' ? true : !m.is_internal_note))
    .slice(-200);
  return sendOk(res, 'Conversation messages loaded.', {
    conversation: enrichConversation(conv),
    messages
  });
});

router.post('/chat/conversations/:id/messages', requireAuth, rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'chat_msg' }), (req, res) => {
  const convId = safePositiveInt(req.params.id, 0);
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  if (!conv) return sendErr(res, 'Conversation not found.', 404);
  if (req.user.role !== 'ADMIN' && conv.participant_user_id !== req.user.id) {
    return sendErr(res, 'Forbidden conversation access.', 403);
  }

  const text = sanitizeText(req.body?.message || req.body?.body, 1500);
  const attachmentUrl = safeHttpOrUploadUrl(req.body?.attachment_url || '', 300);
  const attachmentName = sanitizeText(req.body?.attachment_name || '', 120);
  const isInternalNote = req.user.role === 'ADMIN' && Boolean(req.body?.is_internal_note);

  if (!text && !attachmentUrl) {
    return sendErr(res, 'Enter a message or attach a file.', 400);
  }

  if (conv.status === 'CLOSED') {
    if (req.body?.reopen) {
      conv.status = 'OPEN';
    } else {
      return sendErr(res, 'This conversation is closed. Reopen it to send a new message.', 400);
    }
  }

  const now = new Date().toISOString();
  const msg = {
    id: db.counters.chatMsg++,
    conversation_id: conv.id,
    sender_user_id: req.user.id,
    sender_name: req.user.full_name,
    sender_role: req.user.role,
    body: text || (attachmentName ? `Attachment: ${attachmentName}` : 'Attachment'),
    attachment_url: attachmentUrl,
    attachment_name: attachmentName,
    is_internal_note: isInternalNote,
    is_read: false,
    created_at: now
  };
  db.chat_messages.push(msg);

  if (req.user.role === 'ADMIN') {
    if (!conv.assigned_admin_id) conv.assigned_admin_id = req.user.id;
    if (conv.status === 'OPEN') conv.status = 'ASSIGNED';
    if (!isInternalNote) {
      conv.unread_user_count = Number(conv.unread_user_count || 0) + 1;
      conv.last_message_preview = msg.body.slice(0, 120);
      conv.last_message_at = now;
      pushUnifiedNotification({
        userId: conv.participant_user_id,
        notifType: 'LIVE_CHAT',
        title: `New Support Reply (${conv.conversation_code})`,
        titleUr: `سپورٹ کا نیا جواب (${conv.conversation_code})`,
        message: `${req.user.full_name}: ${msg.body.slice(0, 130)}`,
        actionTab: 'live_chat',
        requiresAction: true,
        createdBy: req.user.id
      });
    }
  } else {
    conv.unread_admin_count = Number(conv.unread_admin_count || 0) + 1;
    conv.last_message_preview = msg.body.slice(0, 120);
    conv.last_message_at = now;
  }
  conv.updated_at = now;

  persistCmsState();
  const enrichedConv = enrichConversation(conv);

  if (isInternalNote) {
    broadcastToRole('ADMIN', 'chat:message', { message: msg, conversation: enrichedConv });
  } else {
    broadcastToChatRoom(conv.id, 'chat:message', { message: msg, conversation: enrichedConv });
  }

  return sendOk(res, 'Message sent.', { message: msg, conversation: enrichedConv }, 201);
});

router.post('/chat/conversations/:id/read', requireAuth, (req, res) => {
  const convId = safePositiveInt(req.params.id, 0);
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  if (!conv) return sendErr(res, 'Conversation not found.', 404);
  if (req.user.role !== 'ADMIN' && conv.participant_user_id !== req.user.id) {
    return sendErr(res, 'Forbidden conversation access.', 403);
  }

  const isAdmin = req.user.role === 'ADMIN';
  let marked = 0;
  for (const m of db.chat_messages || []) {
    if (m.conversation_id !== conv.id) continue;
    const fromOtherSide = isAdmin ? m.sender_role !== 'ADMIN' : m.sender_role === 'ADMIN' && !m.is_internal_note;
    if (fromOtherSide && !m.is_read) {
      m.is_read = true;
      marked += 1;
    }
  }

  if (isAdmin) conv.unread_admin_count = 0;
  else conv.unread_user_count = 0;
  conv.updated_at = new Date().toISOString();

  persistCmsState();
  broadcastToChatRoom(conv.id, 'chat:read', {
    conversation_id: conv.id,
    read_by_role: req.user.role,
    marked_count: marked,
    conversation: enrichConversation(conv)
  });

  return sendOk(res, 'Conversation marked read.', { marked_count: marked, conversation: enrichConversation(conv) });
});

router.patch('/chat/conversations/:id', requireAuth, (req, res) => {
  const convId = safePositiveInt(req.params.id, 0);
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  if (!conv) return sendErr(res, 'Conversation not found.', 404);
  const isAdmin = req.user.role === 'ADMIN';
  if (!isAdmin && conv.participant_user_id !== req.user.id) {
    return sendErr(res, 'Forbidden conversation access.', 403);
  }

  if (req.body?.status !== undefined) {
    const nextStatus = sanitizeText(String(req.body.status), 32).toUpperCase();
    const allowed = isAdmin ? ['OPEN', 'ASSIGNED', 'CLOSED', 'CONVERTED_TO_TICKET'] : ['OPEN', 'CLOSED'];
    if (!allowed.includes(nextStatus)) {
      return sendErr(res, 'Invalid conversation status update.', 400);
    }
    conv.status = nextStatus;
  }

  if (isAdmin && req.body?.assigned_admin_id !== undefined) {
    if (req.body.assigned_admin_id === null || req.body.assigned_admin_id === '') {
      conv.assigned_admin_id = null;
    } else {
      const adm = findUserById(safePositiveInt(req.body.assigned_admin_id, 0));
      if (!adm || adm.role !== 'ADMIN') return sendErr(res, 'Assigned user must be an active Admin.', 400);
      conv.assigned_admin_id = adm.id;
      if (conv.status === 'OPEN') conv.status = 'ASSIGNED';
    }
  }

  if (typeof req.body?.subject === 'string' && req.body.subject.trim()) {
    conv.subject = sanitizeText(req.body.subject, 160);
  }
  conv.updated_at = new Date().toISOString();

  appendAuditLog({
    actorId: req.user.id,
    action: 'CHAT_CONVERSATION_UPDATED',
    targetTable: 'chat_conversations',
    targetId: conv.id,
    details: { status: conv.status, assigned_admin_id: conv.assigned_admin_id },
    ipAddress: req.ip
  });

  persistCmsState();
  const enriched = enrichConversation(conv);
  broadcastToChatRoom(conv.id, 'chat:status', { conversation: enriched });
  return sendOk(res, `Conversation ${conv.conversation_code} updated (${conv.status}).`, { conversation: enriched });
});

router.post('/chat/conversations/:id/convert-ticket', requireAuth, (req, res) => {
  const convId = safePositiveInt(req.params.id, 0);
  const conv = (db.chat_conversations || []).find((c) => c.id === convId);
  if (!conv) return sendErr(res, 'Conversation not found.', 404);
  if (req.user.role !== 'ADMIN' && conv.participant_user_id !== req.user.id) {
    return sendErr(res, 'Forbidden conversation conversion.', 403);
  }
  if (conv.converted_ticket_id) {
    const existingTkt = (db.support_tickets || []).find((t) => t.id === conv.converted_ticket_id);
    if (existingTkt) {
      return sendOk(res, `Already converted to Ticket ${existingTkt.ticket_code}.`, { ticket: existingTkt, conversation: enrichConversation(conv) });
    }
  }

  const now = new Date().toISOString();
  const msgs = (db.chat_messages || [])
    .filter((m) => m.conversation_id === conv.id && !m.is_internal_note)
    .slice(-15);
  const transcript = msgs.length
    ? msgs.map((m) => `[${m.sender_role} - ${m.sender_name}]: ${m.body}`).join('\n')
    : `Escalated from live chat ${conv.conversation_code}: ${conv.subject}`;

  const priority = ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(req.body?.priority) ? req.body.priority : 'HIGH';
  const ticket = {
    id: db.counters.ticket++,
    ticket_code: `TKT-${1000 + db.counters.ticket}`,
    user_id: conv.participant_user_id,
    user_role: conv.participant_role,
    category: ['GENERAL', 'ADMISSIONS', 'FEES_CREDITS', 'TECHNICAL', 'BATCH_SCHEDULE', 'JOBS'].includes(conv.category) ? conv.category : 'GENERAL',
    subject: sanitizeText(req.body?.subject || `[Chat Escalation] ${conv.subject}`, 160),
    priority,
    status: 'OPEN',
    linked_conversation_id: conv.id,
    messages: [
      {
        id: db.counters.ticketMsg++,
        sender_id: req.user.id,
        sender_name: req.user.full_name,
        sender_role: req.user.role,
        body: transcript.slice(0, 1500),
        created_at: now
      }
    ],
    created_at: now,
    updated_at: now
  };
  db.support_tickets.unshift(ticket);
  conv.converted_ticket_id = ticket.id;
  conv.status = 'CONVERTED_TO_TICKET';
  conv.updated_at = now;

  const sysMsg = {
    id: db.counters.chatMsg++,
    conversation_id: conv.id,
    sender_user_id: req.user.id,
    sender_name: 'Support System',
    sender_role: 'ADMIN',
    body: `Conversation escalated to Support Ticket ${ticket.ticket_code}. Track full progress in Support Tickets.`,
    attachment_url: '',
    attachment_name: '',
    is_internal_note: false,
    is_read: false,
    created_at: now
  };
  db.chat_messages.push(sysMsg);

  pushUnifiedNotification({
    userId: conv.participant_user_id,
    notifType: 'SUPPORT_RESPONSE',
    title: `Chat Escalated to Ticket ${ticket.ticket_code}`,
    titleUr: `چیٹ کو سپورٹ ٹکٹ ${ticket.ticket_code} میں تبدیل کر دیا گیا`,
    message: `Your live chat (${conv.conversation_code}) was converted to formal Support Ticket ${ticket.ticket_code}.`,
    actionTab: 'tickets',
    requiresAction: false,
    createdBy: req.user.id
  });

  recordSystemActivity({
    actorId: req.user.id,
    actorName: req.user.full_name,
    actorRole: req.user.role,
    eventType: 'CHAT_CONVERTED_TO_TICKET',
    summary: `Live chat ${conv.conversation_code} converted into Support Ticket ${ticket.ticket_code}.`,
    metadata: { conversation_id: conv.id, ticket_id: ticket.id, ticket_code: ticket.ticket_code }
  });

  persistCmsState();
  const enrichedConv = enrichConversation(conv);
  broadcastToUser(conv.participant_user_id, 'ticket:updated', { ticket });
  broadcastToRole('ADMIN', 'ticket:updated', { ticket });
  broadcastToChatRoom(conv.id, 'chat:status', { conversation: enrichedConv });
  broadcastToChatRoom(conv.id, 'chat:message', { message: sysMsg, conversation: enrichedConv });

  return sendOk(res, `Converted live chat to Support Ticket ${ticket.ticket_code}.`, {
    ticket,
    conversation: enrichedConv
  }, 201);
});

// ─── EXPANDED NOTIFICATION FILTERING & SUMMARY ───────────────────────────────

router.get('/notifications/summary', requireAuth, (req, res) => {
  const category = sanitizeText(String(req.query.category || ''), 40).toUpperCase();
  const unreadOnly = req.query.unread_only === '1';

  const mine = (req.user.role === 'ADMIN'
    ? db.notifications
    : db.notifications.filter((n) => n.user_id === req.user.id))
    .slice()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const unreadByCategory = {};
  let unreadTotal = 0;
  for (const n of mine) {
    if (!n.is_read) {
      unreadTotal += 1;
      const cat = n.notif_type || 'SYSTEM';
      unreadByCategory[cat] = (unreadByCategory[cat] || 0) + 1;
    }
  }

  let filtered = mine;
  if (category && category !== 'ALL') {
    filtered = filtered.filter((n) => String(n.notif_type || '').toUpperCase() === category);
  }
  if (unreadOnly) {
    filtered = filtered.filter((n) => !n.is_read);
  }

  return sendOk(res, 'Notification summary loaded.', {
    unread_total: unreadTotal,
    unread_by_category: unreadByCategory,
    notifications: filtered.slice(0, 60)
  });
});

// ─── FLOATING WIDGET CONFIG, WHATSAPP SUPPORT & BILINGUAL CHATBOT (15 TOPICS) ─

function buildWhatsAppPayload() {
  const integ = db.integrations || {};
  const digits = String(integ.whatsapp_number || '923309996272').replace(/[^0-9]/g, '') || '923309996272';
  const defaultMsg = integ.whatsapp_default_message || 'Assalam-o-Alaikum! I would like support regarding The Grapes Institute admissions / courses.';
  const waUrl = `https://wa.me/${digits}?text=${encodeURIComponent(defaultMsg)}`;
  return {
    whatsapp_enabled: Boolean(integ.whatsapp_enabled !== false),
    whatsapp_number: digits,
    whatsapp_display: `+${digits}`,
    whatsapp_support_available: Boolean(integ.whatsapp_support_available !== false),
    whatsapp_business_hours: integ.whatsapp_business_hours || 'Mon–Sat • 09:00 AM – 09:00 PM PKT',
    whatsapp_welcome_message: integ.whatsapp_welcome_message || 'Assalam-o-Alaikum! Welcome to The Grapes Institute Support Desk.',
    whatsapp_default_message: defaultMsg,
    whatsapp_url: waUrl
  };
}

router.get('/support/widget-config', (_req, res) => {
  const online = getOnlineUsersSummary();
  const activeFaqs = (db.chatbot_faqs || [])
    .filter((f) => Boolean(f.is_active))
    .map((f) => ({
      id: f.id,
      topic_key: f.topic_key,
      question_en: f.question_en,
      question_ur: f.question_ur,
      action_url: f.action_url,
      action_label_en: f.action_label_en,
      action_label_ur: f.action_label_ur
    }));

  return sendOk(res, 'Support widget config loaded.', {
    whatsapp: buildWhatsAppPayload(),
    live_chat: {
      enabled: true,
      support_online: online.counts.ADMIN > 0
    },
    chatbot: {
      enabled: true,
      read_only_safety: true,
      topics_count: activeFaqs.length,
      topics: activeFaqs
    }
  });
});

router.post('/support/chatbot', rateLimit({ windowMs: 60_000, max: 50, keyPrefix: 'bot_ask' }), (req, res) => {
  const rawMessage = sanitizeText(req.body?.message || '', 300);
  const topicKey = sanitizeText(req.body?.topic_key || '', 50).toLowerCase();
  const lang = req.body?.language === 'ur' ? 'ur' : 'en';
  const activeFaqs = (db.chatbot_faqs || []).filter((f) => Boolean(f.is_active));

  let matched = null;
  if (topicKey) {
    matched = activeFaqs.find((f) => String(f.topic_key || '').toLowerCase() === topicKey) || null;
  }

  if (!matched && rawMessage) {
    const q = rawMessage.toLowerCase();
    const tokens = q.split(/[\s,?.!؛،]+/).filter((w) => w.length >= 2);
    let bestScore = 0;

    for (const faq of activeFaqs) {
      let score = 0;
      const keywords = Array.isArray(faq.keywords) ? faq.keywords : [];
      for (const kw of keywords) {
        const cleanKw = String(kw || '').toLowerCase().trim();
        if (!cleanKw) continue;
        if (q.includes(cleanKw)) score += cleanKw.includes(' ') ? 6 : 4;
      }
      const hay = `${faq.question_en} ${faq.question_ur} ${faq.topic_key}`.toLowerCase();
      for (const tk of tokens) {
        if (hay.includes(tk)) score += 1.5;
      }
      if (score > bestScore) {
        bestScore = score;
        matched = faq;
      }
    }
    if (bestScore < 2) matched = null;
  }

  const wa = buildWhatsAppPayload();
  if (matched) {
    return sendOk(res, 'Chatbot answer matched.', {
      matched: true,
      read_only: true,
      topic_key: matched.topic_key,
      language: lang,
      question: lang === 'ur' ? (matched.question_ur || matched.question_en) : matched.question_en,
      reply: lang === 'ur' ? (matched.answer_ur || matched.answer_en) : matched.answer_en,
      action: matched.action_url
        ? {
            label: lang === 'ur' ? (matched.action_label_ur || matched.action_label_en) : matched.action_label_en,
            url: matched.action_url
          }
        : null,
      escalations: {
        live_chat: true,
        ticket: true,
        whatsapp_url: wa.whatsapp_enabled ? wa.whatsapp_url : ''
      }
    });
  }

  const fallbackReply = lang === 'ur'
    ? 'معذرت، مجھے آپ کے سوال کا درست موضوع نہیں ملا۔ براہِ کرم نیچے دیے گئے فوری موضوعات میں سے انتخاب کریں یا لائیو چیٹ / واٹس ایپ سپورٹ پر رابطہ کریں۔'
    : 'I could not match that to a specific topic yet. Pick one of our quick help topics below, or escalate straight to Live Chat, Support Ticket, or WhatsApp advisor.';

  return sendOk(res, 'Chatbot guidance ready.', {
    matched: false,
    read_only: true,
    language: lang,
    reply: fallbackReply,
    suggested_topics: activeFaqs.slice(0, 6).map((f) => ({
      topic_key: f.topic_key,
      label: lang === 'ur' ? (f.question_ur || f.question_en) : f.question_en
    })),
    escalations: {
      live_chat: true,
      ticket: true,
      whatsapp_url: wa.whatsapp_enabled ? wa.whatsapp_url : ''
    }
  });
});

// ─── SUPERADMIN CHATBOT FAQ CRUD & REAL-TIME LIVE OPERATIONS ─────────────────

router.get('/admin/chatbot-faqs', requireAdminPermission('support', 'view'), (_req, res) => {
  return sendOk(res, 'Chatbot FAQs loaded.', { faqs: db.chatbot_faqs || [] });
});

router.post('/admin/chatbot-faqs', requireAdminPermission('support', 'edit'), (req, res) => {
  const topicKey = sanitizeText(req.body?.topic_key || '', 48).toLowerCase().replace(/[^a-z0-9_]+/g, '_') || `topic_${db.counters.chatbotFaq}`;
  const questionEn = sanitizeText(req.body?.question_en, 240);
  const answerEn = sanitizeText(req.body?.answer_en, 1200);
  if (!questionEn || !answerEn) {
    return sendErr(res, 'English question and answer are required.', 400);
  }
  const kwRaw = Array.isArray(req.body?.keywords)
    ? req.body.keywords
    : String(req.body?.keywords || '').split(',').map((s) => s.trim());
  const faq = {
    id: db.counters.chatbotFaq++,
    topic_key: topicKey,
    keywords: kwRaw.map((k) => sanitizeText(k, 40)).filter(Boolean).slice(0, 20),
    question_en: questionEn,
    question_ur: sanitizeText(req.body?.question_ur, 240) || questionEn,
    answer_en: answerEn,
    answer_ur: sanitizeText(req.body?.answer_ur, 1200) || answerEn,
    action_label_en: sanitizeText(req.body?.action_label_en, 60) || 'Open Page',
    action_label_ur: sanitizeText(req.body?.action_label_ur, 60) || 'صفحہ کھولیں',
    action_url: sanitizeText(req.body?.action_url, 200),
    is_active: req.body?.is_active === false || req.body?.is_active === 0 ? 0 : 1
  };
  db.chatbot_faqs.push(faq);
  persistCmsState();
  return sendOk(res, `Chatbot FAQ "${faq.topic_key}" added.`, { faq }, 201);
});

router.patch('/admin/chatbot-faqs/:id', requireAdminPermission('support', 'edit'), (req, res) => {
  const faq = (db.chatbot_faqs || []).find((f) => f.id === safePositiveInt(req.params.id, 0));
  if (!faq) return sendErr(res, 'Chatbot FAQ not found.', 404);
  if (typeof req.body?.question_en === 'string' && req.body.question_en.trim()) faq.question_en = sanitizeText(req.body.question_en, 240);
  if (typeof req.body?.question_ur === 'string') faq.question_ur = sanitizeText(req.body.question_ur, 240) || faq.question_en;
  if (typeof req.body?.answer_en === 'string' && req.body.answer_en.trim()) faq.answer_en = sanitizeText(req.body.answer_en, 1200);
  if (typeof req.body?.answer_ur === 'string') faq.answer_ur = sanitizeText(req.body.answer_ur, 1200) || faq.answer_en;
  if (typeof req.body?.action_url === 'string') faq.action_url = sanitizeText(req.body.action_url, 200);
  if (typeof req.body?.action_label_en === 'string') faq.action_label_en = sanitizeText(req.body.action_label_en, 60);
  if (typeof req.body?.action_label_ur === 'string') faq.action_label_ur = sanitizeText(req.body.action_label_ur, 60);
  if (req.body?.keywords !== undefined) {
    const kwRaw = Array.isArray(req.body.keywords) ? req.body.keywords : String(req.body.keywords || '').split(',');
    faq.keywords = kwRaw.map((k) => sanitizeText(k, 40)).filter(Boolean).slice(0, 20);
  }
  if (req.body?.is_active !== undefined) faq.is_active = req.body.is_active ? 1 : 0;
  persistCmsState();
  return sendOk(res, `Chatbot FAQ "${faq.topic_key}" updated.`, { faq });
});

router.delete('/admin/chatbot-faqs/:id', requireAdminPermission('support', 'delete'), (req, res) => {
  const idx = (db.chatbot_faqs || []).findIndex((f) => f.id === safePositiveInt(req.params.id, 0));
  if (idx === -1) return sendErr(res, 'Chatbot FAQ not found.', 404);
  const [removed] = db.chatbot_faqs.splice(idx, 1);
  persistCmsState();
  return sendOk(res, `Chatbot FAQ "${removed.topic_key}" removed.`);
});

router.get('/admin/live-ops', requireAdminPermission('dashboard', 'view'), (_req, res) => {
  const creditRate = getCreditRatePkr();
  const sevenDaysAgo = Date.now() - 7 * 86400000;

  const totalUsers = db.users.length;
  const activeUsers = db.users.filter((u) => u.status === 'ACTIVE').length;
  const suspendedAccounts = db.users.filter(
    (u) => u.status === 'SUSPENDED' || u.status === 'REJECTED' || u.teacher_account_status === 'SUSPENDED' || u.hold_status !== 'NONE'
  ).length;
  const pendingVerifications = db.users.filter((u) => u.status === 'PENDING_VERIFICATION').length;
  const newRegistrations7d = db.users.filter((u) => Date.parse(u.created_at || 0) >= sevenDaysAgo).length;

  const pendingDepositRequests = db.transactions.filter(
    (t) => t.status === 'PENDING' && ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type)
  ).length;
  const approvedDeposits = db.transactions.filter(
    (t) => t.status === 'VERIFIED' && ['CREDIT_TOPUP', 'PREPAID_TUITION_DEPOSIT', 'COURSE_FEE'].includes(t.tx_type)
  );
  const approvedPaymentsPkr = approvedDeposits.reduce((s, t) => s + Number(t.amount_pkr || 0), 0);

  const totalPrepaidWalletPkr = db.users.reduce((s, u) => s + Number(u.prepaid_fee_pkr || 0), 0);
  const totalCreditBalance = db.users.reduce((s, u) => s + Number(u.credit_balance || 0), 0);
  const totalServiceCredits = db.users.reduce((s, u) => s + Number(u.service_credits || 0), 0);

  const activeEnrollments = db.enrollments.filter((e) => e.status === 'ACTIVE').length;
  const heldEnrollments = (db.weekly_fee_schedules || []).filter((w) => w.billing_hold || w.status === 'BILLING_HOLD').length;
  const activeServices = (db.service_subscriptions || []).filter((s) => s.status === 'ACTIVE').length;
  const heldServices = (db.service_subscriptions || []).filter((s) => ['PAYMENT_REQUIRED', 'SUSPENDED'].includes(s.status)).length;

  const pendingWithdrawalsList = db.transactions.filter((t) => t.status === 'PENDING' && t.tx_type === 'WITHDRAWAL');
  const pendingWithdrawalsPkr = pendingWithdrawalsList.reduce((s, t) => s + Number(t.amount_pkr || 0), 0);

  const openTickets = (db.support_tickets || []).filter((t) => !['RESOLVED', 'CLOSED'].includes(t.status)).length;
  const openLiveChats = (db.chat_conversations || []).filter((c) => ['OPEN', 'ASSIGNED'].includes(c.status)).length;
  const unreadLiveChats = (db.chat_conversations || []).reduce((s, c) => s + Number(c.unread_admin_count || 0), 0);

  const teacherHealthAlerts = (db.teacher_warnings || []).filter((w) => w.status === 'ACTIVE').length +
    (db.teacher_appeals || []).filter((a) => ['PENDING', 'UNDER_REVIEW'].includes(a.status)).length;
  const openObligations = (db.outstanding_obligations || []).filter((o) => o.status === 'OPEN').length;

  return sendOk(res, 'Live operations snapshot loaded.', {
    metrics: {
      total_users: totalUsers,
      active_users: activeUsers,
      suspended_accounts: suspendedAccounts,
      pending_verifications: pendingVerifications,
      new_registrations_7d: newRegistrations7d,
      pending_deposit_requests: pendingDepositRequests,
      approved_payments_count: approvedDeposits.length,
      approved_payments_pkr: approvedPaymentsPkr,
      total_prepaid_wallet_pkr: totalPrepaidWalletPkr,
      total_credit_balance: totalCreditBalance,
      total_service_credits: totalServiceCredits,
      total_credit_value_pkr: totalCreditBalance * creditRate,
      active_enrollments: activeEnrollments,
      held_enrollments: heldEnrollments,
      active_services: activeServices,
      held_services: heldServices,
      pending_withdrawals: pendingWithdrawalsList.length,
      pending_withdrawals_pkr: pendingWithdrawalsPkr,
      open_tickets: openTickets,
      open_live_chats: openLiveChats,
      unread_live_chats: unreadLiveChats,
      teacher_health_alerts: teacherHealthAlerts,
      open_obligations: openObligations
    },
    online_summary: getOnlineUsersSummary(),
    mysql: getMysqlStatus(),
    whatsapp: buildWhatsAppPayload(),
    recent_activities: (db.system_activity_logs || []).slice(0, 40),
    recent_billing_runs: (db.billing_job_runs || []).slice(0, 15)
  });
});

export default router;
