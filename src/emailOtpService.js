import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { db, persistCmsState, appendAuditLog, recordSystemActivity } from './db.js';
import {
  encryptSecret,
  decryptSecretDetailed,
  getEncryptionKeyStatus,
  maskSecret,
  sha256,
  sanitizeText,
  isValidEmail,
  getHostSecurityProfile
} from './security.js';

export const PROVIDER_PRESETS = {
  HOSTINGER: {
    label: 'Hostinger Email (smtp.hostinger.com)',
    smtp_host: 'smtp.hostinger.com',
    smtp_port: 465,
    encryption: 'TLS',
    default_sender: 'noreply@thegrapesofficial.com',
    guidance: 'Use your full Hostinger mailbox (e.g., noreply@thegrapesofficial.com) on port 465 SSL/TLS or 587 STARTTLS.'
  },
  TITAN: {
    label: 'Titan Email (smtp.titan.email)',
    smtp_host: 'smtp.titan.email',
    smtp_port: 587,
    encryption: 'STARTTLS',
    default_sender: 'noreply@thegrapesofficial.com',
    guidance: 'Use your full Titan Business mailbox (e.g., noreply@thegrapesofficial.com) on port 587 STARTTLS (or 465 SSL/TLS).'
  },
  GMAIL: {
    label: 'Gmail SMTP (App Password)',
    smtp_host: 'smtp.gmail.com',
    smtp_port: 587,
    encryption: 'STARTTLS',
    default_sender: '',
    guidance: 'Enable 2-Step Verification on Google Account, generate a 16-character App Password, and use your full Gmail address as SMTP Username.'
  },
  GOOGLE_WORKSPACE: {
    label: 'Google Workspace Business Mail',
    smtp_host: 'smtp.gmail.com',
    smtp_port: 587,
    encryption: 'STARTTLS',
    default_sender: 'noreply@thegrapesofficial.com',
    guidance: 'Authenticate with your Google Workspace mailbox + App Password or SMTP Relay host and publish SPF + DKIM TXT records in DNS.'
  },
  CUSTOM_SMTP: {
    label: 'Custom SMTP Provider',
    smtp_host: '',
    smtp_port: 587,
    encryption: 'STARTTLS',
    default_sender: 'noreply@thegrapesofficial.com',
    guidance: 'Enter your mail server hostname, port (465 TLS / 587 STARTTLS), and authenticated mailbox credentials.'
  }
};

function maskRecipient(recipient) {
  const raw = String(recipient || '').trim();
  if (!raw) return '***';
  if (raw.includes('@')) {
    const [local, domain] = raw.split('@');
    return `${local.slice(0, 2)}***@${domain}`;
  }
  return `***${raw.slice(-4)}`;
}

function inspectStoredSmtpPassword(cfg) {
  const enc = String(cfg?.smtp_pass_enc || '');
  if (!enc) {
    return { has_encrypted_secret: false, decryption_ok: false, code: 'EMPTY', sourceKey: null, value: '' };
  }
  const dec = decryptSecretDetailed(enc);
  return {
    has_encrypted_secret: true,
    decryption_ok: dec.ok,
    code: dec.code,
    sourceKey: dec.sourceKey,
    needsReencrypt: Boolean(dec.needsReencrypt),
    value: dec.value
  };
}

export function classifySmtpError(err, passInspection = null) {
  if (passInspection && passInspection.has_encrypted_secret && !passInspection.decryption_ok) {
    if (passInspection.code === 'MISSING_KEY') {
      return {
        category: 'MISSING_ENCRYPTION_KEY',
        message: 'SETTINGS_ENCRYPTION_KEY is missing in environment variables, so the stored SMTP password cannot be decrypted. Set SETTINGS_ENCRYPTION_KEY and re-save SMTP password.'
      };
    }
    return {
      category: 'DECRYPTION_FAILED',
      message: 'Stored SMTP password could not be decrypted with the active SETTINGS_ENCRYPTION_KEY (likely saved before SETTINGS_ENCRYPTION_KEY was added/changed). Re-enter your SMTP password/App Password and click Save SMTP Settings, or add the previous key to LEGACY_SETTINGS_ENCRYPTION_KEYS.'
    };
  }
  const msg = sanitizeText(err?.message || '', 450);
  const code = String(err?.code || '').toUpperCase();
  const responseCode = Number(err?.responseCode || 0);
  const lower = msg.toLowerCase();

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || lower.includes('enotfound') || lower.includes('getaddrinfo')) {
    return { category: 'DNS_FAILED', message: `SMTP host DNS lookup failed (${msg}). Verify SMTP Host (e.g., smtp.hostinger.com or smtp.titan.email).` };
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNREFUSED' || lower.includes('timed out') || lower.includes('econnrefused')) {
    return { category: 'CONNECTION_TIMEOUT', message: `Could not reach SMTP server/port (${msg}). Verify host, port (465 TLS / 587 STARTTLS), and outbound firewall.` };
  }
  if (lower.includes('ssl') || lower.includes('tls') || lower.includes('wrong version number') || lower.includes('certificate')) {
    return { category: 'TLS_ERROR', message: `TLS/SSL handshake mismatch (${msg}). For port 465 choose SSL/TLS; for port 587 choose STARTTLS.` };
  }
  if (responseCode === 535 || code === 'EAUTH' || lower.includes('535') || lower.includes('authentication failed') || lower.includes('invalid login') || lower.includes('username and password not accepted')) {
    return { category: 'AUTH_FAILED', message: `SMTP authentication rejected (${msg}). Verify full mailbox email as username and exact mailbox/app password.` };
  }
  if (responseCode === 550 || responseCode === 553 || lower.includes('sender') && lower.includes('reject')) {
    return { category: 'SENDER_REJECTED', message: `Sender address rejected by mail server (${msg}). Match From Email to authenticated mailbox (e.g., noreply@thegrapesofficial.com).` };
  }
  if (responseCode === 421 || responseCode === 454 || lower.includes('rate limit') || lower.includes('too many')) {
    return { category: 'RATE_LIMITED', message: `SMTP provider rate limit reached (${msg}). Retry after a short wait.` };
  }
  return { category: 'SMTP_ERROR', message: msg || 'SMTP connection failed.' };
}

export function getPublicEmailSettings() {
  const cfg = db.email_settings || {};
  const passState = inspectStoredSmtpPassword(cfg);
  const hasPass = passState.has_encrypted_secret;
  const senderDomain = (cfg.sender_email && cfg.sender_email.includes('@')) ? cfg.sender_email.split('@')[1] : '';
  const domain = sanitizeText(cfg.dns_domain || senderDomain, 120) || 'thegrapesofficial.com';
  const selector = sanitizeText(cfg.dkim_selector || 'tgi', 40) || 'tgi';
  const spfInclude = cfg.provider === 'HOSTINGER'
    ? 'v=spf1 include:_spf.mail.hostinger.com ~all'
    : cfg.provider === 'TITAN'
      ? 'v=spf1 include:spf.titan.email ~all'
      : (cfg.provider === 'GMAIL' || cfg.provider === 'GOOGLE_WORKSPACE')
        ? 'v=spf1 include:_spf.google.com ~all'
        : 'v=spf1 a mx ~all';

  let healthCode = 'NOT_CONFIGURED';
  if (cfg.smtp_host && cfg.smtp_user && hasPass) {
    if (!passState.decryption_ok) {
      healthCode = passState.code === 'MISSING_KEY' ? 'MISSING_ENCRYPTION_KEY' : 'DECRYPTION_FAILED';
    } else if (cfg.is_verified) {
      healthCode = 'VERIFIED';
    } else {
      healthCode = 'CONFIGURED_UNVERIFIED';
    }
  }

  return {
    provider: cfg.provider || 'NONE',
    smtp_host: cfg.smtp_host || '',
    smtp_port: Number(cfg.smtp_port || 587),
    encryption: cfg.encryption || 'STARTTLS',
    smtp_user: cfg.smtp_user || '',
    has_smtp_pass: hasPass,
    decryption_ok: hasPass ? passState.decryption_ok : false,
    decryption_code: passState.code,
    health_code: healthCode,
    smtp_pass_masked: hasPass ? maskSecret('configured') : '',
    sender_name: cfg.sender_name || 'The Grapes Institute',
    sender_email: cfg.sender_email || 'noreply@thegrapesofficial.com',
    reply_to: cfg.reply_to || cfg.sender_email || 'noreply@thegrapesofficial.com',
    dns_domain: domain,
    dkim_selector: selector,
    is_configured: Boolean(cfg.is_configured && cfg.smtp_host && cfg.smtp_user && hasPass),
    is_verified: Boolean(cfg.is_verified && cfg.is_configured && cfg.smtp_host && cfg.smtp_user && hasPass && passState.decryption_ok),
    last_verified_at: cfg.last_verified_at || null,
    last_error: cfg.last_error || '',
    password_status: cfg.last_password_status || (hasPass ? 'RETAINED' : 'UNSET'),
    encryption_status: getEncryptionKeyStatus(),
    updated_at: cfg.updated_at || null,
    presets: PROVIDER_PRESETS,
    dns_checklist: [
      { type: 'TXT (SPF)', host: '@', value: spfInclude, note: 'Authorize outgoing mail servers for your custom domain.' },
      { type: 'TXT (DKIM)', host: `${selector}._domainkey`, value: 'Copy public key TXT value from Hostinger hPanel / Titan Email / Google Admin DKIM panel', note: 'Cryptographically signs outgoing OTP and transactional emails.' },
      { type: 'TXT (DMARC)', host: '_dmarc', value: `v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`, note: 'Protects domain reputation against spoofing.' }
    ]
  };
}

export function updateEmailSettings(input = {}, actorId = 1) {
  const cfg = db.email_settings;
  const allowedProviders = ['NONE', 'GMAIL', 'GOOGLE_WORKSPACE', 'HOSTINGER', 'TITAN', 'CUSTOM_SMTP'];
  const provider = allowedProviders.includes(String(input.provider || cfg.provider).toUpperCase())
    ? String(input.provider || cfg.provider).toUpperCase()
    : cfg.provider;
  const encryption = ['TLS', 'STARTTLS', 'NONE'].includes(String(input.encryption || cfg.encryption).toUpperCase())
    ? String(input.encryption || cfg.encryption).toUpperCase()
    : cfg.encryption;

  let nextHost = sanitizeText(input.smtp_host ?? cfg.smtp_host, 160);
  let nextPort = Number.parseInt(String(input.smtp_port ?? cfg.smtp_port), 10);
  if (!Number.isFinite(nextPort) || nextPort < 1 || nextPort > 65535) nextPort = encryption === 'TLS' ? 465 : 587;
  if (!nextHost && PROVIDER_PRESETS[provider]?.smtp_host) nextHost = PROVIDER_PRESETS[provider].smtp_host;

  const nextUser = sanitizeText(input.smtp_user ?? cfg.smtp_user, 160);
  const nextSenderEmail = sanitizeText(input.sender_email ?? cfg.sender_email, 160).toLowerCase();
  if (nextSenderEmail && !isValidEmail(nextSenderEmail)) {
    throw new Error('Please enter a valid Sender Email address.');
  }
  const nextReplyTo = sanitizeText(input.reply_to ?? cfg.reply_to, 160).toLowerCase();
  if (nextReplyTo && !isValidEmail(nextReplyTo)) {
    throw new Error('Please enter a valid Reply-To Email address.');
  }

  let nextPassEnc = cfg.smtp_pass_enc || '';
  let passwordStatus = nextPassEnc ? 'RETAINED' : 'UNSET';
  const rawIncomingPass = typeof input.smtp_pass === 'string' ? input.smtp_pass.trim() : '';
  const isMaskedPlaceholder = rawIncomingPass.includes('••••') || /^\*+$/.test(rawIncomingPass);

  if (input.clear_password === true) {
    nextPassEnc = '';
    passwordStatus = 'CLEARED';
  } else if (rawIncomingPass && !isMaskedPlaceholder) {
    nextPassEnc = encryptSecret(rawIncomingPass);
    passwordStatus = 'UPDATED';
  } else if (nextPassEnc) {
    // Attempt automatic silent migration from legacy/v1 key if decryptable
    const passCheck = decryptSecretDetailed(nextPassEnc);
    if (passCheck.ok && passCheck.needsReencrypt) {
      nextPassEnc = encryptSecret(passCheck.value);
    }
    passwordStatus = 'RETAINED';
  }

  const credentialsChanged = nextHost !== cfg.smtp_host
    || nextPort !== Number(cfg.smtp_port)
    || nextUser !== cfg.smtp_user
    || encryption !== cfg.encryption
    || passwordStatus === 'UPDATED'
    || passwordStatus === 'CLEARED'
    || provider !== cfg.provider;

  cfg.provider = provider;
  cfg.smtp_host = nextHost;
  cfg.smtp_port = nextPort;
  cfg.encryption = encryption;
  cfg.smtp_user = nextUser;
  cfg.smtp_pass_enc = nextPassEnc;
  cfg.last_password_status = passwordStatus;
  cfg.sender_name = sanitizeText(input.sender_name ?? cfg.sender_name, 120) || 'The Grapes Institute';
  cfg.sender_email = nextSenderEmail || (isValidEmail(nextUser) ? nextUser.toLowerCase() : '') || cfg.sender_email || 'noreply@thegrapesofficial.com';
  cfg.reply_to = nextReplyTo || cfg.sender_email || 'noreply@thegrapesofficial.com';
  cfg.dns_domain = sanitizeText(input.dns_domain ?? cfg.dns_domain, 120)
    || (cfg.sender_email.includes('@') ? cfg.sender_email.split('@')[1] : 'thegrapesofficial.com');
  cfg.dkim_selector = sanitizeText(input.dkim_selector ?? cfg.dkim_selector, 40) || 'tgi';
  cfg.is_configured = Boolean(provider !== 'NONE' && nextHost && nextUser && nextPassEnc);

  if (credentialsChanged || !cfg.is_configured) {
    cfg.is_verified = false;
    cfg.last_verified_at = null;
  }

  // If password still cannot decrypt after save, surface that clearly immediately
  const postPassState = inspectStoredSmtpPassword(cfg);
  if (postPassState.has_encrypted_secret && !postPassState.decryption_ok) {
    cfg.last_error = classifySmtpError(null, postPassState).message;
  } else {
    cfg.last_error = '';
  }
  cfg.updated_at = new Date().toISOString();

  appendAuditLog({
    actorId: actorId || 1,
    action: 'EMAIL_SETTINGS_UPDATED',
    targetTable: 'email_settings',
    targetId: provider,
    details: { provider, smtp_host: nextHost, smtp_port: nextPort, is_configured: cfg.is_configured, password_status: passwordStatus },
    ipAddress: 'system'
  });
  persistCmsState();
  return getPublicEmailSettings();
}

export function buildSmtpTransport() {
  const cfg = db.email_settings || {};
  const passState = inspectStoredSmtpPassword(cfg);
  if (!cfg.smtp_host || !cfg.smtp_user || !passState.has_encrypted_secret) {
    return {
      transporter: null,
      errorCategory: 'MISSING_CREDENTIALS',
      errorMessage: 'SMTP credentials are incomplete. Save Host, Username, and Password/App Password first.'
    };
  }
  if (!passState.decryption_ok) {
    const classified = classifySmtpError(null, passState);
    return {
      transporter: null,
      errorCategory: classified.category,
      errorMessage: classified.message
    };
  }
  // Auto-upgrade legacy key ciphertext seamlessly when decrypted successfully
  if (passState.needsReencrypt && passState.value) {
    cfg.smtp_pass_enc = encryptSecret(passState.value);
    persistCmsState();
  }
  const secure = cfg.encryption === 'TLS' || Number(cfg.smtp_port) === 465;
  const transporter = nodemailer.createTransport({
    host: cfg.smtp_host,
    port: Number(cfg.smtp_port || (secure ? 465 : 587)),
    secure,
    ignoreTLS: cfg.encryption === 'NONE',
    requireTLS: cfg.encryption === 'STARTTLS',
    auth: {
      user: cfg.smtp_user,
      pass: passState.value
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 12000
  });
  return { transporter, errorCategory: null, errorMessage: '' };
}

function appendEmailLog({ recipient, templateType, flow, provider, status, messageId = '', errorDetail = '' }) {
  db.email_logs.unshift({
    id: db.counters.emailLog++,
    recipient_masked: maskRecipient(recipient),
    template_type: String(templateType || 'OTP'),
    flow: String(flow || 'SYSTEM'),
    provider: String(provider || 'NONE'),
    status,
    message_id: String(messageId || ''),
    error_detail: sanitizeText(errorDetail, 450),
    created_at: new Date().toISOString()
  });
  if (db.email_logs.length > 300) db.email_logs.length = 300;
}

export async function verifySmtpConnection({ actorId = 1 } = {}) {
  const cfg = db.email_settings;
  const built = buildSmtpTransport();
  if (!built.transporter) {
    cfg.is_verified = false;
    cfg.last_error = built.errorMessage;
    persistCmsState();
    return {
      verified: false,
      error: cfg.last_error,
      error_category: built.errorCategory,
      settings: getPublicEmailSettings()
    };
  }
  try {
    await built.transporter.verify();
    cfg.is_verified = true;
    cfg.is_configured = true;
    cfg.last_verified_at = new Date().toISOString();
    cfg.last_error = '';
    appendAuditLog({
      actorId: actorId || 1,
      action: 'SMTP_CONNECTION_VERIFIED',
      targetTable: 'email_settings',
      targetId: cfg.provider,
      details: { smtp_host: cfg.smtp_host, smtp_port: cfg.smtp_port },
      ipAddress: 'system'
    });
    persistCmsState();
    return { verified: true, error: '', error_category: null, settings: getPublicEmailSettings() };
  } catch (err) {
    const classified = classifySmtpError(err);
    cfg.is_verified = false;
    cfg.last_error = classified.message;
    persistCmsState();
    return {
      verified: false,
      error: cfg.last_error,
      error_category: classified.category,
      settings: getPublicEmailSettings()
    };
  }
}

export async function sendTransactionalEmail({ to, subject, text, html, templateType = 'SYSTEM', flow = 'GENERAL' }) {
  const cleanTo = sanitizeText(to, 160).toLowerCase();
  if (!isValidEmail(cleanTo)) {
    return { sent: false, status: 'FAILED', error: 'Invalid recipient email address.', error_category: 'INVALID_RECIPIENT' };
  }
  const cfg = db.email_settings;
  const built = buildSmtpTransport();
  if (!built.transporter) {
    const errMsg = built.errorMessage || 'Email SMTP provider is not configured.';
    appendEmailLog({ recipient: cleanTo, templateType, flow, provider: cfg.provider || 'NONE', status: 'FAILED', errorDetail: errMsg });
    persistCmsState();
    return { sent: false, status: 'UNCONFIGURED', error: errMsg, error_category: built.errorCategory };
  }

  try {
    const fromAddr = cfg.sender_email || cfg.smtp_user;
    const info = await built.transporter.sendMail({
      from: `"${cfg.sender_name || 'The Grapes Institute'}" <${fromAddr}>`,
      to: cleanTo,
      replyTo: cfg.reply_to || fromAddr,
      subject: sanitizeText(subject, 200),
      text: String(text || ''),
      html: html ? String(html) : undefined
    });
    cfg.is_verified = true;
    cfg.is_configured = true;
    cfg.last_verified_at = new Date().toISOString();
    cfg.last_error = '';
    appendEmailLog({
      recipient: cleanTo,
      templateType,
      flow,
      provider: cfg.provider,
      status: 'SENT',
      messageId: info?.messageId || ''
    });
    persistCmsState();
    return { sent: true, status: 'SENT', message_id: info?.messageId || '', error_category: null };
  } catch (err) {
    const classified = classifySmtpError(err);
    cfg.last_error = classified.message;
    appendEmailLog({
      recipient: cleanTo,
      templateType,
      flow,
      provider: cfg.provider,
      status: 'FAILED',
      errorDetail: classified.message
    });
    persistCmsState();
    return { sent: false, status: 'FAILED', error: classified.message, error_category: classified.category };
  }
}

export function getOtpSettings() {
  return db.otp_settings;
}

export function updateOtpSettings(input = {}, actorId = 1) {
  const s = db.otp_settings;
  if (input.otp_length !== undefined) {
    const len = Number.parseInt(String(input.otp_length), 10);
    if (Number.isFinite(len) && len >= 4 && len <= 8) s.otp_length = len;
  }
  if (input.expiry_seconds !== undefined) {
    const sec = Number.parseInt(String(input.expiry_seconds), 10);
    if (Number.isFinite(sec) && sec >= 60 && sec <= 3600) s.expiry_seconds = sec;
  }
  if (input.resend_cooldown_seconds !== undefined) {
    const cd = Number.parseInt(String(input.resend_cooldown_seconds), 10);
    if (Number.isFinite(cd) && cd >= 15 && cd <= 600) s.resend_cooldown_seconds = cd;
  }
  if (input.max_verify_attempts !== undefined) {
    const mv = Number.parseInt(String(input.max_verify_attempts), 10);
    if (Number.isFinite(mv) && mv >= 2 && mv <= 20) s.max_verify_attempts = mv;
  }
  if (input.max_resend_attempts !== undefined) {
    const mr = Number.parseInt(String(input.max_resend_attempts), 10);
    if (Number.isFinite(mr) && mr >= 1 && mr <= 20) s.max_resend_attempts = mr;
  }
  if (input.daily_cap_per_user !== undefined) {
    const dc = Number.parseInt(String(input.daily_cap_per_user), 10);
    if (Number.isFinite(dc) && dc >= 1 && dc <= 100) s.daily_cap_per_user = dc;
  }
  if (input.lockout_minutes !== undefined) {
    const lm = Number.parseInt(String(input.lockout_minutes), 10);
    if (Number.isFinite(lm) && lm >= 1 && lm <= 1440) s.lockout_minutes = lm;
  }
  if (input.auto_require_on_domain !== undefined) s.auto_require_on_domain = Boolean(input.auto_require_on_domain);
  if (input.flows && typeof input.flows === 'object') {
    for (const k of ['student_registration', 'agent_registration', 'login', 'password_reset', 'sensitive_actions']) {
      if (input.flows[k] !== undefined) s.flows[k] = Boolean(input.flows[k]);
    }
  }
  if (input.channels && typeof input.channels === 'object') {
    for (const k of ['email', 'phone', 'whatsapp']) {
      if (input.channels[k] !== undefined) s.channels[k] = Boolean(input.channels[k]);
    }
  }
  if (typeof input.template_en === 'string' && input.template_en.trim()) {
    s.template_en = sanitizeText(input.template_en, 500);
  }
  if (typeof input.template_ur === 'string' && input.template_ur.trim()) {
    s.template_ur = sanitizeText(input.template_ur, 500);
  }
  s.updated_at = new Date().toISOString();

  appendAuditLog({
    actorId: actorId || 1,
    action: 'OTP_SETTINGS_UPDATED',
    targetTable: 'otp_settings',
    targetId: '1',
    details: { flows: s.flows, otp_length: s.otp_length, expiry_seconds: s.expiry_seconds },
    ipAddress: 'system'
  });
  recordSystemActivity({
    actorId: actorId || 1,
    actorName: 'Security Admin',
    actorRole: 'ADMIN',
    eventType: 'OTP_POLICY_UPDATED',
    summary: `OTP configuration updated (${s.otp_length}-digit, ${s.expiry_seconds}s TTL)`
  });
  persistCmsState();
  return s;
}

export function isOtpRequiredForFlow(req, flowKey) {
  const s = db.otp_settings || {};
  const flows = s.flows || {};
  const secProfile = getHostSecurityProfile(req);
  if (flows[flowKey] === true) return true;
  if (s.auto_require_on_domain !== false && secProfile.is_hosted_domain && ['student_registration', 'agent_registration'].includes(flowKey)) {
    return true;
  }
  return false;
}

const otpRateTracker = new Map(); // targetKey -> { resends: [ts], lockedUntil: ms }

export async function issueOtpChallengeWithPolicy({
  req,
  channel = 'EMAIL',
  target,
  flow = 'student_registration',
  userId = null,
  lang = 'en'
}) {
  const cfg = db.otp_settings || {};
  const len = Math.max(4, Math.min(8, Number(cfg.otp_length || 6)));
  const ttlSec = Math.max(60, Number(cfg.expiry_seconds || 600));
  const cooldownSec = Math.max(15, Number(cfg.resend_cooldown_seconds || 60));
  const dailyCap = Math.max(1, Number(cfg.daily_cap_per_user || 15));
  const maxResends = Math.max(1, Number(cfg.max_resend_attempts || 5));
  const lockMinutes = Math.max(1, Number(cfg.lockout_minutes || 15));

  const ch = String(channel || 'EMAIL').toUpperCase();
  if (cfg.channels && cfg.channels[ch.toLowerCase()] === false) {
    throw new Error(`${ch} OTP channel is currently disabled by administrator.`);
  }

  const cleanTarget = String(target || '').trim();
  const trackKey = `${flow}:${ch}:${cleanTarget.toLowerCase()}`;
  const now = Date.now();
  const state = otpRateTracker.get(trackKey) || { sends: [], lockedUntil: 0 };
  if (state.lockedUntil && state.lockedUntil > now) {
    const minsLeft = Math.ceil((state.lockedUntil - now) / 60000);
    throw new Error(`Too many OTP requests for this recipient. Locked for ${minsLeft} more minute(s).`);
  }
  const dayAgo = now - 86400_000;
  state.sends = state.sends.filter((ts) => ts > dayAgo);
  const lastSend = state.sends[state.sends.length - 1] || 0;
  if (lastSend && now - lastSend < cooldownSec * 1000 && state.sends.length >= 2) {
    const waitSec = Math.ceil((cooldownSec * 1000 - (now - lastSend)) / 1000);
    throw new Error(`Please wait ${waitSec}s before resending OTP.`);
  }
  if (state.sends.length >= dailyCap || state.sends.length >= maxResends * 3) {
    state.lockedUntil = now + lockMinutes * 60_000;
    otpRateTracker.set(trackKey, state);
    throw new Error(`Daily OTP cap reached. Please try again after ${lockMinutes} minutes.`);
  }

  const minVal = 10 ** (len - 1);
  const maxVal = 10 ** len;
  const code = String(crypto.randomInt(minVal, maxVal));
  const expiresAt = new Date(now + ttlSec * 1000).toISOString();
  const minutes = Math.max(1, Math.round(ttlSec / 60));

  const tmpl = lang === 'ur' && cfg.template_ur ? cfg.template_ur : (cfg.template_en || 'Your code is {{CODE}} ({{MINUTES}}m).');
  const renderedMessage = tmpl.replace(/\{\{CODE\}\}/g, code).replace(/\{\{MINUTES\}\}/g, String(minutes));

  const challenge = {
    id: `otp_${crypto.randomBytes(8).toString('hex')}`,
    user_id: userId || null,
    flow,
    channel: ch,
    target: cleanTarget,
    code_hash: sha256(code),
    attempts: 0,
    max_attempts: Number(cfg.max_verify_attempts || 5),
    verified: false,
    expires_at: expiresAt,
    created_at: new Date(now).toISOString()
  };

  db.otp_challenges = (db.otp_challenges || []).filter((c) => new Date(c.expires_at).getTime() > now);
  db.otp_challenges.push(challenge);

  state.sends.push(now);
  otpRateTracker.set(trackKey, state);

  let deliveryStatus = 'SANDBOX_FALLBACK';
  let deliveryError = '';
  const secProfile = getHostSecurityProfile(req);

  if (ch === 'EMAIL') {
    const sent = await sendTransactionalEmail({
      to: cleanTarget,
      subject: 'The Grapes Institute — Verification Code',
      text: renderedMessage,
      html: `<div style="font-family:Arial,sans-serif;padding:20px;border:1px solid #e4e2dc;border-radius:8px;max-width:520px;"><h2 style="margin:0 0 12px;color:#14213D;">The Grapes Institute</h2><p style="font-size:15px;color:#18181B;">${renderedMessage}</p><p style="font-size:12px;color:#52525B;margin-top:16px;">If you did not initiate this request, you can ignore this email.</p></div>`,
      templateType: 'OTP',
      flow
    });
    if (sent.sent) {
      deliveryStatus = 'SENT';
    } else {
      deliveryStatus = sent.status === 'UNCONFIGURED' ? 'UNCONFIGURED' : 'FAILED';
      deliveryError = sent.error || '';
    }
  } else {
    const hookUrl = (process.env.OTP_WEBHOOK_URL || '').trim();
    if (hookUrl && /^https?:\/\//i.test(hookUrl)) {
      fetch(hookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: ch, target: cleanTarget, message: renderedMessage, expires_at: expiresAt })
      }).catch(() => {});
      deliveryStatus = 'WEBHOOK_DISPATCHED';
    }
  }

  persistCmsState();
  const allowSandboxPreview = !secProfile.is_hosted_domain && deliveryStatus !== 'SENT';
  return {
    challenge_id: challenge.id,
    channel: ch,
    target_masked: maskRecipient(cleanTarget),
    otp_length: len,
    expires_at: expiresAt,
    delivery_status: deliveryStatus,
    delivery_error: deliveryError,
    sandbox_code: allowSandboxPreview ? code : undefined
  };
}
