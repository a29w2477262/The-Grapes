import crypto from 'node:crypto';
import path from 'node:path';

// In-memory fallback secret when SESSION_SECRET is unset (never hardcoded, never written to disk)
const EPHEMERAL_SECRET = crypto.randomBytes(32);

const DEV_WARNED_KEYS = new Set();

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return Buffer.from(process.env.SESSION_SECRET, 'utf8');
  }
  return EPHEMERAL_SECRET;
}

function getCandidateKeyEntries() {
  const candidates = [];
  const pushKey = (name, raw) => {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean && clean.length >= 8) {
      candidates.push({ name, raw: clean });
    }
  };
  pushKey('SETTINGS_ENCRYPTION_KEY', process.env.SETTINGS_ENCRYPTION_KEY);
  pushKey('CREDENTIAL_SECRET', process.env.CREDENTIAL_SECRET);
  pushKey('SESSION_SECRET', process.env.SESSION_SECRET);
  const legacyList = String(process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS || '').split(',');
  legacyList.forEach((item, idx) => pushKey(`LEGACY_KEY_${idx + 1}`, item));
  return candidates;
}

function deriveKeyV1(raw) {
  const base = raw ? Buffer.from(raw, 'utf8') : EPHEMERAL_SECRET;
  return crypto.scryptSync(base, 'tgi-aes-gcm-v1', 32);
}

function deriveKeyV2(raw) {
  const base = raw ? Buffer.from(raw, 'utf8') : EPHEMERAL_SECRET;
  return crypto.scryptSync(base, 'tgi-aes-gcm-v2-persistent', 32);
}

export function getEncryptionKeyStatus() {
  const hasSettingsKey = Boolean(process.env.SETTINGS_ENCRYPTION_KEY && process.env.SETTINGS_ENCRYPTION_KEY.trim().length >= 16);
  const hasCredentialSecret = Boolean(process.env.CREDENTIAL_SECRET && process.env.CREDENTIAL_SECRET.trim().length >= 16);
  const hasSessionSecret = Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16);
  const legacyKeysCount = String(process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length >= 8).length;
  const activeSource = hasSettingsKey
    ? 'SETTINGS_ENCRYPTION_KEY'
    : hasCredentialSecret
      ? 'CREDENTIAL_SECRET'
      : hasSessionSecret
        ? 'SESSION_SECRET'
        : 'EPHEMERAL_FALLBACK';
  return {
    has_settings_key: hasSettingsKey,
    has_credential_secret: hasCredentialSecret,
    has_session_secret: hasSessionSecret,
    legacy_keys_count: legacyKeysCount,
    active_source: activeSource,
    ephemeral_fallback: activeSource === 'EPHEMERAL_FALLBACK'
  };
}

function getPrimaryKeyConfig() {
  const raw = (process.env.SETTINGS_ENCRYPTION_KEY || '').trim()
    || (process.env.CREDENTIAL_SECRET || '').trim()
    || (process.env.SESSION_SECRET || '').trim();
  if (!raw && !DEV_WARNED_KEYS.has('EPHEMERAL')) {
    DEV_WARNED_KEYS.add('EPHEMERAL');
    console.warn('[TGI Security] SETTINGS_ENCRYPTION_KEY is not configured; using ephemeral process key (secrets will not survive restart).');
  }
  return {
    hasPersistentKey: Boolean(raw && raw.length >= 16),
    v2Key: deriveKeyV2(raw),
    v1Key: deriveKeyV1(raw)
  };
}

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function encryptSecret(plaintext) {
  if (typeof plaintext !== 'string' || !plaintext) return '';
  if (plaintext.startsWith('enc:v2:')) return plaintext;
  const cleanPlain = plaintext.startsWith('enc:v1:') ? decryptSecret(plaintext) : plaintext;
  if (!cleanPlain) return '';
  const { v2Key } = getPrimaryKeyConfig();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', v2Key, iv);
  const enc = Buffer.concat([cipher.update(cleanPlain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v2:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

export function decryptSecretDetailed(stored) {
  if (typeof stored !== 'string' || !stored) {
    return { ok: false, value: '', code: 'EMPTY', sourceKey: null, needsReencrypt: false };
  }
  if (!stored.startsWith('enc:v1:') && !stored.startsWith('enc:v2:')) {
    return { ok: true, value: stored, code: 'PLAINTEXT_LEGACY', sourceKey: 'PLAINTEXT', needsReencrypt: true };
  }
  const parts = stored.split(':');
  if (parts.length !== 5) {
    return { ok: false, value: '', code: 'MALFORMED', sourceKey: null, needsReencrypt: false };
  }
  const version = parts[1];
  let iv;
  let tag;
  let enc;
  try {
    iv = Buffer.from(parts[2], 'base64url');
    tag = Buffer.from(parts[3], 'base64url');
    enc = Buffer.from(parts[4], 'base64url');
  } catch {
    return { ok: false, value: '', code: 'MALFORMED', sourceKey: null, needsReencrypt: false };
  }

  const candidates = getCandidateKeyEntries();
  if (!candidates.length && !process.env.SETTINGS_ENCRYPTION_KEY && !process.env.SESSION_SECRET && !process.env.CREDENTIAL_SECRET) {
    // Still attempt EPHEMERAL_SECRET in case encrypted during the current runtime
    candidates.push({ name: 'EPHEMERAL_FALLBACK', raw: '' });
  } else {
    candidates.push({ name: 'EPHEMERAL_FALLBACK', raw: '' });
  }

  const primarySource = candidates[0]?.name || 'EPHEMERAL_FALLBACK';
  for (const cand of candidates) {
    const keysToTry = version === 'v2'
      ? [deriveKeyV2(cand.raw), deriveKeyV1(cand.raw)]
      : [deriveKeyV1(cand.raw), deriveKeyV2(cand.raw)];
    for (const k of keysToTry) {
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', k, iv);
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
        const needsReencrypt = version !== 'v2' || cand.name !== primarySource;
        return {
          ok: true,
          value: plain,
          code: 'OK',
          sourceKey: cand.name,
          needsReencrypt
        };
      } catch {
        // try next key candidate
      }
    }
  }

  const keyStatus = getEncryptionKeyStatus();
  return {
    ok: false,
    value: '',
    code: keyStatus.ephemeral_fallback ? 'MISSING_KEY' : 'KEY_MISMATCH',
    sourceKey: null,
    needsReencrypt: false
  };
}

export function decryptSecret(stored) {
  const res = decryptSecretDetailed(stored);
  return res.ok ? res.value : '';
}

export function maskSecret(value) {
  if (!value) return '';
  return '••••••••••••';
}

export function signSessionToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'TGI' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12 // 12 hours
  })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifySessionToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${header}.${body}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const result = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        result[k] = decodeURIComponent(v);
      } catch {
        result[k] = v;
      }
    }
  }
  return result;
}

export function sanitizeText(value, maxLen = 255) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

export function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

export function isValidPhone(phone) {
  return typeof phone === 'string' && /^[0-9+\-\s()]{7,24}$/.test(phone.trim());
}

export function safePositiveInt(value, fallback = 0, max = 10000000) {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, max);
}

export function safeResolveInDir(baseDir, untrustedName) {
  const clean = path.basename(String(untrustedName || '').replace(/\0/g, ''));
  if (!clean) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, clean);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return null;
  return resolvedTarget;
}

export function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeCss(cssText, maxLen = 12000) {
  if (typeof cssText !== 'string') return '';
  return cssText
    .replace(/\0/g, '')
    .replace(/<\s*\/?\s*style[^>]*>/gi, '')
    .replace(/[<>]/g, '')
    .replace(/@import\b/gi, '/* blocked-import */')
    .replace(/expression\s*\(/gi, '/* blocked */(')
    .replace(/behavior\s*:/gi, '/* blocked */:')
    .replace(/-moz-binding\s*:/gi, '/* blocked */:')
    .replace(/javascript\s*:/gi, 'blocked:')
    .replace(/vbscript\s*:/gi, 'blocked:')
    .trim()
    .slice(0, maxLen);
}

export function safeHttpOrUploadUrl(url, maxLen = 400) {
  if (typeof url !== 'string') return '';
  const clean = url.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
  if (!clean) return '';
  if (/^\/(uploads|assets\/images|api\/v1\/media)\/[A-Za-z0-9._/-]+$/.test(clean)) return clean;
  if (/^https?:\/\/[^\s"'<>]+$/i.test(clean)) return clean;
  return '';
}

export const UPLOAD_MIME_BY_EXT = {
  '.mp4': { mime: 'video/mp4', type: 'VIDEO', inline: true },
  '.webm': { mime: 'video/webm', type: 'VIDEO', inline: true },
  '.mp3': { mime: 'audio/mpeg', type: 'AUDIO', inline: true },
  '.wav': { mime: 'audio/wav', type: 'AUDIO', inline: true },
  '.jpg': { mime: 'image/jpeg', type: 'PHOTO', inline: true },
  '.jpeg': { mime: 'image/jpeg', type: 'PHOTO', inline: true },
  '.png': { mime: 'image/png', type: 'PHOTO', inline: true },
  '.webp': { mime: 'image/webp', type: 'PHOTO', inline: true },
  '.gif': { mime: 'image/gif', type: 'PHOTO', inline: true },
  '.pdf': { mime: 'application/pdf', type: 'PDF', inline: true },
  '.txt': { mime: 'text/plain; charset=utf-8', type: 'OTHER', inline: false },
  '.doc': { mime: 'application/msword', type: 'OTHER', inline: false },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', type: 'OTHER', inline: false },
  '.xls': { mime: 'application/vnd.ms-excel', type: 'OTHER', inline: false },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', type: 'OTHER', inline: false },
  '.ppt': { mime: 'application/vnd.ms-powerpoint', type: 'OTHER', inline: false },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', type: 'OTHER', inline: false },
  '.zip': { mime: 'application/zip', type: 'OTHER', inline: false }
};

export function verifyMagicBytesForExt(ext, buffer) {
  const cleanExt = String(ext || '').toLowerCase();
  if (!UPLOAD_MIME_BY_EXT[cleanExt]) return { valid: false, reason: 'Unsupported file extension.' };
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return { valid: false, reason: 'Empty or corrupted file buffer.' };
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<svg') || headText.startsWith('<!doctype html') || headText.startsWith('<html') || headText.startsWith('<script')) {
    return { valid: false, reason: 'Active HTML/SVG/Script files are blocked for security.' };
  }
  if (cleanExt === '.jpg' || cleanExt === '.jpeg') {
    return (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF)
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match JPEG image.' };
  }
  if (cleanExt === '.png') {
    return (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47)
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match PNG image.' };
  }
  if (cleanExt === '.gif') {
    const hdr = buffer.subarray(0, 6).toString('ascii');
    return (hdr === 'GIF87a' || hdr === 'GIF89a')
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match GIF image.' };
  }
  if (cleanExt === '.webp') {
    return (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP')
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match WebP image.' };
  }
  if (cleanExt === '.pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-'
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match PDF document.' };
  }
  if (cleanExt === '.mp4') {
    return (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp')
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match MP4 video.' };
  }
  if (cleanExt === '.webm') {
    return (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3)
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match WebM video.' };
  }
  if (cleanExt === '.wav') {
    return (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE')
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match WAV audio.' };
  }
  if (cleanExt === '.mp3') {
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isFrame = buffer[0] === 0xFF && (buffer[1] & 0xE0) === 0xE0;
    return (isId3 || isFrame) ? { valid: true } : { valid: false, reason: 'File signature does not match MP3 audio.' };
  }
  if (['.zip', '.docx', '.xlsx', '.pptx'].includes(cleanExt)) {
    return (buffer[0] === 0x50 && buffer[1] === 0x4B)
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match compressed Office/ZIP archive.' };
  }
  if (['.doc', '.xls', '.ppt'].includes(cleanExt)) {
    return (buffer[0] === 0xD0 && buffer[1] === 0xCF && buffer[2] === 0x11 && buffer[3] === 0xE0)
      ? { valid: true }
      : { valid: false, reason: 'File signature does not match legacy Office binary document.' };
  }
  if (cleanExt === '.txt') {
    return { valid: !buffer.includes(0x00), reason: 'Binary content rejected in text file.' };
  }
  return { valid: true };
}

export function redactLogObject(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const sensitiveKeys = /pass|secret|token|authorization|cookie|smtp_pass|api_key|base64/i;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (sensitiveKeys.test(k)) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string' && v.length > 300) {
      out[k] = `${v.slice(0, 120)}...[${v.length} chars]`;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redactLogObject(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Simple in-memory sliding-window rate limiter
const rateBuckets = new Map();
export function rateLimit({ windowMs = 60_000, max = 60, keyPrefix = 'rl' } = {}) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < windowMs);
    if (recent.length >= max) {
      return res.status(429).json({
        success: false,
        message: 'Too many requests. Please wait a moment before trying again.',
        data: null,
        errors: ['RATE_LIMITED']
      });
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (!v.length || now - v[v.length - 1] > windowMs) rateBuckets.delete(k);
      }
    }
    next();
  };
}

// CSRF / Origin guard for cookie-authenticated mutations
function getAllowedOriginHosts() {
  const hosts = new Set();
  const addUrl = (raw) => {
    try {
      if (raw) hosts.add(new URL(raw).host.toLowerCase());
    } catch {}
  };
  addUrl(process.env.APP_URL);
  String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).forEach(addUrl);
  return hosts;
}

export function verifySameOriginMutation(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const fwdHost = String(req.get('x-forwarded-host') || '').split(',')[0].trim().toLowerCase();
  const rawHost = String(req.get('host') || '').split(',')[0].trim().toLowerCase();
  const requestedWith = req.get('x-requested-with');
  if (origin && (fwdHost || rawHost)) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const allowedHosts = getAllowedOriginHosts();
      const matchesHost = (fwdHost && originHost === fwdHost)
        || (rawHost && originHost === rawHost)
        || allowedHosts.has(originHost);
      if (!matchesHost) {
        return res.status(403).json({
          success: false,
          message: 'Cross-origin mutation blocked.',
          data: null,
          errors: ['CSRF_ORIGIN_MISMATCH']
        });
      }
      return next();
    } catch {
      return res.status(403).json({
        success: false,
        message: 'Invalid request origin.',
        data: null,
        errors: ['CSRF_INVALID_ORIGIN']
      });
    }
  }
  if (requestedWith === 'XMLHttpRequest' || requestedWith === 'TGI-Portal') {
    return next();
  }
  // Allow non-browser API clients without cookies, reject cookie-bearing requests lacking origin or custom header
  if (req.headers.cookie && parseCookies(req.headers.cookie).tgi_session) {
    return res.status(403).json({
      success: false,
      message: 'Missing required CSRF verification header.',
      data: null,
      errors: ['CSRF_HEADER_REQUIRED']
    });
  }
  next();
}

export function isLocalHostname(rawHost = '') {
  let h = String(rawHost || '').split(',')[0].trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    if (end !== -1) h = h.slice(1, end);
  } else {
    h = h.replace(/:\d+$/, '');
  }
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

export function getHostSecurityProfile(req) {
  const modeEnv = (process.env.SECURITY_MODE || '').trim().toLowerCase();
  const strictGateway = process.env.OTP_GATEWAY_STRICT === 'true';
  const envAppUrl = (process.env.APP_URL || '').trim();
  let envHost = '';
  try {
    if (envAppUrl) envHost = new URL(envAppUrl).hostname;
  } catch {}
  const hasRealEnvDomain = Boolean(
    envHost && envHost !== 'yourdomain.com' && envHost !== 'example.com' && !isLocalHostname(envHost)
  );

  const rawReqHost = (req?.get?.('x-forwarded-host') || req?.get?.('host') || '').split(',')[0].trim();
  const reqIsLocal = isLocalHostname(rawReqHost);

  let isHostedDomain;
  if (strictGateway || modeEnv === 'production' || modeEnv === 'hosted') {
    isHostedDomain = true;
  } else if (modeEnv === 'local') {
    isHostedDomain = false;
  } else if (rawReqHost) {
    isHostedDomain = !reqIsLocal;
  } else {
    isHostedDomain = hasRealEnvDomain;
  }

  return {
    hostname: rawReqHost || envHost || 'localhost',
    is_local_host: !isHostedDomain,
    is_hosted_domain: isHostedDomain,
    otp_required: isHostedDomain,
    two_factor_enforced: isHostedDomain,
    security_mode: isHostedDomain ? 'DOMAIN_HOSTED' : 'LOCAL_DEV'
  };
}

