import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  db,
  findUserById,
  findCourseById,
  findPackageById,
  persistCmsState,
  appendAuditLog,
  recordSystemActivity,
  pushUnifiedNotification
} from './db.js';
import {
  sanitizeText,
  safePositiveInt,
  safeHttpOrUploadUrl,
  safeResolveInDir,
  UPLOAD_MIME_BY_EXT,
  verifyMagicBytesForExt,
  isValidEmail,
  verifySameOriginMutation,
  rateLimit
} from './security.js';
import {
  getAuthUserFromRequest,
  requireAdminPermission
} from './rbacMiddleware.js';
import { broadcastCampaignUpdate, broadcastToUser } from './realtimeHub.js';

const PRIVATE_MEDIA_DIR = path.resolve(process.cwd(), 'data', 'private_media');
const PUBLIC_UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const router = express.Router();

function sendOk(res, message, data = null, status = 200) {
  return res.status(status).json({ success: true, message, data, errors: [] });
}

function sendErr(res, message, status = 400, errors = []) {
  return res.status(status).json({ success: false, message, data: null, errors });
}

function requireSignedIn(req, res, next) {
  const user = getAuthUserFromRequest(req);
  if (!user) return sendErr(res, 'Authentication required.', 401, ['UNAUTHORIZED']);
  req.user = user;
  next();
}

function saveBase64MediaFile({ fileName, contentBase64, isPrivate = true }) {
  const cleanName = path.basename(sanitizeText(fileName || 'upload.bin', 120)).replace(/[^A-Za-z0-9._-]/g, '_');
  const ext = path.extname(cleanName).toLowerCase();
  const meta = UPLOAD_MIME_BY_EXT[ext];
  if (!meta) throw new Error('Unsupported file type. Allowed: MP4, WebM, MP3, WAV, JPG, PNG, WebP, GIF, PDF, TXT, Office docs, ZIP.');
  const rawB64 = String(contentBase64 || '').replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(rawB64, 'base64');
  if (!buffer.length || buffer.length > 45 * 1024 * 1024) {
    throw new Error('File must be between 1 byte and 45 MB.');
  }
  const magic = verifyMagicBytesForExt(ext, buffer);
  if (!magic.valid) {
    throw new Error(magic.reason || 'File signature validation failed.');
  }
  const dir = isPrivate ? PRIVATE_MEDIA_DIR : PUBLIC_UPLOADS_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const storedName = `${isPrivate ? 'prv' : 'pub'}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
  const fullPath = safeResolveInDir(dir, storedName);
  if (!fullPath) throw new Error('Invalid storage filename.');
  fs.writeFileSync(fullPath, buffer);
  return {
    storedName,
    originalName: cleanName,
    mimeType: meta.mime,
    mediaType: meta.type,
    sizeBytes: buffer.length,
    publicUrl: isPrivate ? '' : `/uploads/${storedName}`
  };
}

function isWithinDateWindow(item, nowMs = Date.now()) {
  if (item.starts_at) {
    const s = Date.parse(item.starts_at);
    if (Number.isFinite(s) && s > nowMs) return false;
  }
  if (item.ends_at) {
    const e = Date.parse(item.ends_at);
    if (Number.isFinite(e) && e < nowMs) return false;
  }
  return true;
}

function resolveMediaItem(kind, id) {
  const cleanKind = String(kind || '').toUpperCase();
  const numId = Number(id);
  if (cleanKind === 'LECTURE') {
    return { kind: 'LECTURE', item: (db.lectures || []).find((l) => l.id === numId) || null };
  }
  if (cleanKind === 'MEDIA') {
    return { kind: 'MEDIA', item: (db.media_library || []).find((m) => m.id === numId) || null };
  }
  return { kind: cleanKind, item: null };
}

export function evaluateMediaPermissions({ kind, item, user }) {
  if (!item || item.is_archived) {
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'ARCHIVED_OR_MISSING' };
  }
  if (user && user.role === 'ADMIN') {
    return { can_view: true, can_download: true, can_rate: true, can_comment: true, reason: 'ADMIN' };
  }

  const nowMs = Date.now();
  if (!isWithinDateWindow(item, nowMs)) {
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'OUTSIDE_ACCESS_WINDOW' };
  }

  const scope = String(item.visibility_scope || (item.is_public ? 'PUBLIC' : 'ENROLLED_ONLY')).toUpperCase();
  if (scope === 'HIDDEN') {
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'HIDDEN_BY_ADMIN' };
  }

  const grants = (db.media_access_grants || []).filter(
    (g) => g.target_kind === kind && Number(g.target_id) === Number(item.id) && isWithinDateWindow(g, nowMs)
  );

  // Check matching explicit grants first (Student ID, Agent ID, Role, Course Enrollment)
  const matchingGrants = [];
  if (user) {
    const enrolledCourseIds = new Set(
      (db.enrollments || [])
        .filter((e) => e.student_id === user.id && ['ACTIVE', 'COMPLETED'].includes(e.status))
        .map((e) => Number(e.course_id))
    );
    const assignedCourseIds = new Set(Array.isArray(user.assigned_course_ids) ? user.assigned_course_ids.map(Number) : []);

    for (const g of grants) {
      if ((g.grantee_type === 'STUDENT' || g.grantee_type === 'AGENT') && Number(g.grantee_id) === user.id) {
        matchingGrants.push(g);
      } else if (g.grantee_type === 'ROLE' && String(g.grantee_key || '').toUpperCase() === user.role) {
        matchingGrants.push(g);
      } else if (g.grantee_type === 'COURSE' && (enrolledCourseIds.has(Number(g.grantee_id)) || assignedCourseIds.has(Number(g.grantee_id)))) {
        matchingGrants.push(g);
      } else if (g.grantee_type === 'GROUP' && String(g.grantee_key || '').toUpperCase() === 'ACTIVE_ALL') {
        matchingGrants.push(g);
      }
    }
  }

  // User/Role explicit grants override default course/public checks cleanly
  if (matchingGrants.length > 0) {
    const canView = matchingGrants.some((g) => Boolean(g.can_view)) && item.watch_enabled !== 0;
    const canDownload = canView && matchingGrants.some((g) => Boolean(g.can_download)) && item.download_enabled !== 0;
    const canRate = canView && item.allow_rating !== 0 && matchingGrants.some((g) => g.can_rate !== 0);
    const canComment = canView && item.allow_comments !== 0 && matchingGrants.some((g) => g.can_comment !== 0);
    return {
      can_view: canView,
      can_download: canDownload,
      can_rate: canRate,
      can_comment: canComment,
      reason: canView ? 'EXPLICIT_GRANT' : 'EXPLICIT_DENY'
    };
  }

  if (scope === 'PUBLIC' || (kind === 'MEDIA' && Number(item.is_public) === 1 && scope !== 'ASSIGNED_ONLY')) {
    return {
      can_view: item.watch_enabled !== 0,
      can_download: item.watch_enabled !== 0 && item.download_enabled === 1,
      can_rate: Boolean(user) && item.allow_rating !== 0,
      can_comment: Boolean(user) && item.allow_comments !== 0,
      reason: 'PUBLIC_ACCESS'
    };
  }

  if (!user) {
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'AUTH_REQUIRED' };
  }

  if (scope === 'ASSIGNED_ONLY') {
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'NO_EXPLICIT_GRANT' };
  }

  if (user.role === 'FACULTY') {
    const teachesCourse = Array.isArray(user.assigned_course_ids) && user.assigned_course_ids.map(Number).includes(Number(item.course_id));
    if (teachesCourse || !item.course_id) {
      return {
        can_view: item.watch_enabled !== 0,
        can_download: item.download_enabled === 1,
        can_rate: item.allow_rating !== 0,
        can_comment: item.allow_comments !== 0,
        reason: 'FACULTY_COURSE'
      };
    }
  }

  if (scope === 'ALL_STUDENTS' && user.role === 'STUDENT') {
    return {
      can_view: item.watch_enabled !== 0,
      can_download: item.download_enabled === 1,
      can_rate: item.allow_rating !== 0,
      can_comment: item.allow_comments !== 0,
      reason: 'ALL_STUDENTS'
    };
  }

  if (scope === 'ALL_AGENTS' && user.role === 'AGENT') {
    return {
      can_view: item.watch_enabled !== 0,
      can_download: item.download_enabled === 1,
      can_rate: item.allow_rating !== 0,
      can_comment: item.allow_comments !== 0,
      reason: 'ALL_AGENTS'
    };
  }

  if (scope === 'ENROLLED_ONLY') {
    if (!item.course_id) {
      return {
        can_view: item.watch_enabled !== 0,
        can_download: item.download_enabled === 1,
        can_rate: item.allow_rating !== 0,
        can_comment: item.allow_comments !== 0,
        reason: 'AUTHENTICATED_GENERAL'
      };
    }
    const enrolled = (db.enrollments || []).some(
      (e) => e.student_id === user.id && Number(e.course_id) === Number(item.course_id) && ['ACTIVE', 'COMPLETED'].includes(e.status)
    );
    if (enrolled) {
      return {
        can_view: item.watch_enabled !== 0,
        can_download: item.download_enabled === 1,
        can_rate: item.allow_rating !== 0,
        can_comment: item.allow_comments !== 0,
        reason: 'ENROLLED_STUDENT'
      };
    }
    return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'NOT_ENROLLED' };
  }

  return { can_view: false, can_download: false, can_rate: false, can_comment: false, reason: 'ACCESS_DENIED' };
}

function logMediaAccess({ kind, targetId, userId = null, actionType, allowed, reason, ip }) {
  db.media_access_logs.unshift({
    id: db.counters.mediaAccessLog++,
    target_kind: kind,
    target_id: Number(targetId),
    user_id: userId ? Number(userId) : null,
    action_type: actionType,
    allowed: allowed ? 1 : 0,
    reason: sanitizeText(reason, 200),
    ip_address: String(ip || 'unknown'),
    created_at: new Date().toISOString()
  });
  if (db.media_access_logs.length > 800) db.media_access_logs.length = 800;
}

function attachMediaStats(kind, item, user = null) {
  const ratings = (db.media_ratings || []).filter((r) => r.target_kind === kind && Number(r.target_id) === Number(item.id));
  const avg = ratings.length ? Math.round((ratings.reduce((s, r) => s + Number(r.rating || 0), 0) / ratings.length) * 10) / 10 : 0;
  const userRating = user ? (ratings.find((r) => r.user_id === user.id)?.rating || null) : null;
  const commentsCount = (db.media_comments || []).filter(
    (c) => c.target_kind === kind && Number(c.target_id) === Number(item.id) && c.status === 'APPROVED'
  ).length;
  const course = item.course_id ? findCourseById(item.course_id) : null;
  return {
    avg_rating: avg,
    rating_count: ratings.length,
    user_rating: userRating,
    comment_count: commentsCount,
    course_title: course ? course.title : null
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. HERO SECTION CMS (ADMIN MULTI-SLIDE, DRAFT/PUBLISH, VERSIONING, PUBLIC API)
// ═══════════════════════════════════════════════════════════════════════════════

function syncPrimaryHeroToSiteConfig() {
  const pub = (db.hero_slides || [])
    .filter((s) => s.status === 'PUBLISHED' && s.is_active && !s.is_archived)
    .sort((a, b) => Number(a.sort_order || 1) - Number(b.sort_order || 1))[0];
  if (pub) {
    db.site_config.hero_badge = pub.badge_text || db.site_config.hero_badge;
    db.site_config.hero_title = pub.title || db.site_config.hero_title;
    db.site_config.hero_subtitle = pub.subtitle || db.site_config.hero_subtitle;
    db.site_config.hero_primary_cta = pub.primary_cta_label || db.site_config.hero_primary_cta;
    db.site_config.hero_secondary_cta = pub.secondary_cta_label || db.site_config.hero_secondary_cta;
    db.site_config.hero_caption = pub.caption_text || db.site_config.hero_caption;
  }
}

router.get('/public/hero', (_req, res) => {
  const slides = (db.hero_slides || [])
    .filter((s) => s.status === 'PUBLISHED' && s.is_active && !s.is_archived)
    .sort((a, b) => Number(a.sort_order || 1) - Number(b.sort_order || 1));
  return sendOk(res, 'Hero configuration loaded.', {
    slides,
    settings: db.hero_settings || { autoplay: true, interval_seconds: 7, show_indicators: true },
    fallback: {
      badge_text: db.site_config?.hero_badge || 'Mian Channu • Practical IT & E-Commerce Training',
      title: db.hero_settings?.fallback_title || db.site_config?.hero_title || 'Build Real Digital, E-Commerce & Software Skills',
      subtitle: db.hero_settings?.fallback_subtitle || db.site_config?.hero_subtitle || '',
      primary_cta_label: db.site_config?.hero_primary_cta || 'Start Admission Application',
      primary_cta_url: '../admissions-registration/AdmissionsRegistration.html',
      secondary_cta_label: db.site_config?.hero_secondary_cta || 'Browse 20 Courses',
      secondary_cta_url: '#courses'
    }
  });
});

router.get('/admin/hero', requireAdminPermission('hero', 'view'), (_req, res) => {
  const slides = [...(db.hero_slides || [])].sort((a, b) => Number(a.sort_order || 1) - Number(b.sort_order || 1));
  return sendOk(res, 'Admin hero slides & history loaded.', {
    slides,
    settings: db.hero_settings,
    versions: (db.hero_versions || []).slice(0, 20)
  });
});

router.patch('/admin/hero/settings', verifySameOriginMutation, requireAdminPermission('hero', 'edit'), (req, res) => {
  const b = req.body || {};
  if (b.autoplay !== undefined) db.hero_settings.autoplay = Boolean(b.autoplay);
  if (b.show_indicators !== undefined) db.hero_settings.show_indicators = Boolean(b.show_indicators);
  if (b.interval_seconds !== undefined) {
    db.hero_settings.interval_seconds = Math.max(3, Math.min(30, safePositiveInt(b.interval_seconds, 7, 30)));
  }
  if (typeof b.fallback_title === 'string' && b.fallback_title.trim()) {
    db.hero_settings.fallback_title = sanitizeText(b.fallback_title, 255);
  }
  if (typeof b.fallback_subtitle === 'string') {
    db.hero_settings.fallback_subtitle = sanitizeText(b.fallback_subtitle, 800);
  }
  db.hero_settings.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'SETTINGS_UPDATED' });
  return sendOk(res, 'Hero playback & fallback settings updated.', { settings: db.hero_settings });
});

router.post('/admin/hero/slides', verifySameOriginMutation, requireAdminPermission('hero', 'create'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 255);
  if (!title) return sendErr(res, 'Hero slide title is required.', 400);

  let desktopMedia = safeHttpOrUploadUrl(b.desktop_media_url || '');
  let mobileMedia = safeHttpOrUploadUrl(b.mobile_media_url || '');
  if (b.desktop_media_base64 && b.desktop_media_filename) {
    const saved = saveBase64MediaFile({ fileName: b.desktop_media_filename, contentBase64: b.desktop_media_base64, isPrivate: false });
    desktopMedia = saved.publicUrl;
  }
  if (b.mobile_media_base64 && b.mobile_media_filename) {
    const savedMob = saveBase64MediaFile({ fileName: b.mobile_media_filename, contentBase64: b.mobile_media_base64, isPrivate: false });
    mobileMedia = savedMob.publicUrl;
  }

  const now = new Date().toISOString();
  const slide = {
    id: db.counters.heroSlide++,
    slug: sanitizeText(b.slug || `slide-${Date.now()}`, 80),
    badge_text: sanitizeText(b.badge_text, 160),
    badge_text_ur: sanitizeText(b.badge_text_ur, 200),
    title,
    title_ur: sanitizeText(b.title_ur, 300),
    subtitle: sanitizeText(b.subtitle, 1000),
    subtitle_ur: sanitizeText(b.subtitle_ur, 1200),
    primary_cta_label: sanitizeText(b.primary_cta_label, 80) || 'Start Admission Application',
    primary_cta_label_ur: sanitizeText(b.primary_cta_label_ur, 100),
    primary_cta_url: sanitizeText(b.primary_cta_url, 300) || '../admissions-registration/AdmissionsRegistration.html',
    secondary_cta_label: sanitizeText(b.secondary_cta_label, 80) || 'Browse Courses',
    secondary_cta_label_ur: sanitizeText(b.secondary_cta_label_ur, 100),
    secondary_cta_url: sanitizeText(b.secondary_cta_url, 300) || '#courses',
    caption_text: sanitizeText(b.caption_text, 255),
    media_type: ['IMAGE', 'VIDEO', 'NONE'].includes(String(b.media_type || 'IMAGE').toUpperCase()) ? String(b.media_type || 'IMAGE').toUpperCase() : 'IMAGE',
    desktop_media_url: desktopMedia || '/assets/images/campus_lab.jpg',
    mobile_media_url: mobileMedia || desktopMedia || '/assets/images/campus_lab.jpg',
    overlay_opacity: Math.max(0, Math.min(0.85, Number(b.overlay_opacity ?? 0.25))),
    alignment: ['LEFT', 'CENTER', 'RIGHT'].includes(String(b.alignment || 'LEFT').toUpperCase()) ? String(b.alignment || 'LEFT').toUpperCase() : 'LEFT',
    sort_order: safePositiveInt(b.sort_order, db.hero_slides.length + 1, 999),
    status: ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(String(b.status || 'PUBLISHED').toUpperCase()) ? String(b.status || 'PUBLISHED').toUpperCase() : 'PUBLISHED',
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    is_archived: 0,
    updated_by: req.user.id,
    created_at: now,
    updated_at: now
  };
  db.hero_slides.push(slide);
  db.hero_versions.unshift({
    id: db.counters.heroVersion++,
    version_label: `Created slide "${title.slice(0, 40)}"`,
    snapshot: JSON.parse(JSON.stringify(db.hero_slides)),
    created_by: req.user.id,
    created_at: now
  });
  syncPrimaryHeroToSiteConfig();
  appendAuditLog({ actorId: req.user.id, action: 'HERO_SLIDE_CREATED', targetTable: 'hero_slides', targetId: String(slide.id), details: { title }, ipAddress: req.ip });
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'CREATED', id: slide.id });
  return sendOk(res, 'Hero slide saved.', { slide }, 201);
});

router.patch('/admin/hero/slides/:id', verifySameOriginMutation, requireAdminPermission('hero', 'edit'), (req, res) => {
  const slide = (db.hero_slides || []).find((s) => s.id === Number(req.params.id));
  if (!slide) return sendErr(res, 'Hero slide not found.', 404);
  const b = req.body || {};
  db.hero_versions.unshift({
    id: db.counters.heroVersion++,
    version_label: `Before update "${slide.title.slice(0, 40)}"`,
    snapshot: JSON.parse(JSON.stringify(db.hero_slides)),
    created_by: req.user.id,
    created_at: new Date().toISOString()
  });

  if (typeof b.title === 'string' && b.title.trim()) slide.title = sanitizeText(b.title, 255);
  if (typeof b.title_ur === 'string') slide.title_ur = sanitizeText(b.title_ur, 300);
  if (typeof b.badge_text === 'string') slide.badge_text = sanitizeText(b.badge_text, 160);
  if (typeof b.badge_text_ur === 'string') slide.badge_text_ur = sanitizeText(b.badge_text_ur, 200);
  if (typeof b.subtitle === 'string') slide.subtitle = sanitizeText(b.subtitle, 1000);
  if (typeof b.subtitle_ur === 'string') slide.subtitle_ur = sanitizeText(b.subtitle_ur, 1200);
  if (typeof b.primary_cta_label === 'string') slide.primary_cta_label = sanitizeText(b.primary_cta_label, 80);
  if (typeof b.primary_cta_label_ur === 'string') slide.primary_cta_label_ur = sanitizeText(b.primary_cta_label_ur, 100);
  if (typeof b.primary_cta_url === 'string') slide.primary_cta_url = sanitizeText(b.primary_cta_url, 300);
  if (typeof b.secondary_cta_label === 'string') slide.secondary_cta_label = sanitizeText(b.secondary_cta_label, 80);
  if (typeof b.secondary_cta_label_ur === 'string') slide.secondary_cta_label_ur = sanitizeText(b.secondary_cta_label_ur, 100);
  if (typeof b.secondary_cta_url === 'string') slide.secondary_cta_url = sanitizeText(b.secondary_cta_url, 300);
  if (typeof b.caption_text === 'string') slide.caption_text = sanitizeText(b.caption_text, 255);
  if (['IMAGE', 'VIDEO', 'NONE'].includes(String(b.media_type || '').toUpperCase())) slide.media_type = String(b.media_type).toUpperCase();
  if (typeof b.desktop_media_url === 'string') slide.desktop_media_url = safeHttpOrUploadUrl(b.desktop_media_url) || slide.desktop_media_url;
  if (typeof b.mobile_media_url === 'string') slide.mobile_media_url = safeHttpOrUploadUrl(b.mobile_media_url) || slide.mobile_media_url;
  if (b.desktop_media_base64 && b.desktop_media_filename) {
    const saved = saveBase64MediaFile({ fileName: b.desktop_media_filename, contentBase64: b.desktop_media_base64, isPrivate: false });
    slide.desktop_media_url = saved.publicUrl;
  }
  if (b.mobile_media_base64 && b.mobile_media_filename) {
    const savedMob = saveBase64MediaFile({ fileName: b.mobile_media_filename, contentBase64: b.mobile_media_base64, isPrivate: false });
    slide.mobile_media_url = savedMob.publicUrl;
  }
  if (b.overlay_opacity !== undefined) slide.overlay_opacity = Math.max(0, Math.min(0.85, Number(b.overlay_opacity)));
  if (['LEFT', 'CENTER', 'RIGHT'].includes(String(b.alignment || '').toUpperCase())) slide.alignment = String(b.alignment).toUpperCase();
  if (b.sort_order !== undefined) slide.sort_order = safePositiveInt(b.sort_order, slide.sort_order, 999);
  if (['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(String(b.status || '').toUpperCase())) slide.status = String(b.status).toUpperCase();
  if (b.is_active !== undefined) slide.is_active = b.is_active ? 1 : 0;
  if (b.is_archived !== undefined) slide.is_archived = b.is_archived ? 1 : 0;
  slide.updated_by = req.user.id;
  slide.updated_at = new Date().toISOString();

  syncPrimaryHeroToSiteConfig();
  appendAuditLog({ actorId: req.user.id, action: 'HERO_SLIDE_UPDATED', targetTable: 'hero_slides', targetId: String(slide.id), details: { status: slide.status }, ipAddress: req.ip });
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'UPDATED', id: slide.id });
  return sendOk(res, 'Hero slide updated.', { slide });
});

router.post('/admin/hero/slides/:id/archive', verifySameOriginMutation, requireAdminPermission('hero', 'edit'), (req, res) => {
  const slide = (db.hero_slides || []).find((s) => s.id === Number(req.params.id));
  if (!slide) return sendErr(res, 'Hero slide not found.', 404);
  slide.is_archived = 1;
  slide.status = 'ARCHIVED';
  slide.is_active = 0;
  slide.updated_at = new Date().toISOString();
  syncPrimaryHeroToSiteConfig();
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'ARCHIVED', id: slide.id });
  return sendOk(res, 'Hero slide archived.', { slide });
});

router.post('/admin/hero/slides/:id/restore', verifySameOriginMutation, requireAdminPermission('hero', 'restore'), (req, res) => {
  const slide = (db.hero_slides || []).find((s) => s.id === Number(req.params.id));
  if (!slide) return sendErr(res, 'Hero slide not found.', 404);
  slide.is_archived = 0;
  slide.status = 'PUBLISHED';
  slide.is_active = 1;
  slide.updated_at = new Date().toISOString();
  syncPrimaryHeroToSiteConfig();
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'RESTORED', id: slide.id });
  return sendOk(res, 'Hero slide restored.', { slide });
});

router.post('/admin/hero/versions/:id/restore', verifySameOriginMutation, requireAdminPermission('hero', 'restore'), (req, res) => {
  const ver = (db.hero_versions || []).find((v) => v.id === Number(req.params.id));
  if (!ver || !Array.isArray(ver.snapshot)) return sendErr(res, 'Hero snapshot version not found.', 404);
  db.hero_slides = JSON.parse(JSON.stringify(ver.snapshot));
  syncPrimaryHeroToSiteConfig();
  persistCmsState();
  broadcastCampaignUpdate('hero:updated', { action: 'VERSION_RESTORED', version_id: ver.id });
  return sendOk(res, `Restored hero layout from snapshot "${ver.version_label}".`, { slides: db.hero_slides });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. PRIVATE MEDIA LIBRARY, RECORDED LECTURES, ACL, STREAM/DOWNLOAD & COMMENTS
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/media/library', (req, res) => {
  const user = getAuthUserFromRequest(req);
  const kindFilter = String(req.query.kind || 'ALL').toUpperCase();
  const courseId = req.query.course_id ? Number(req.query.course_id) : null;
  const mediaItems = [];

  if (kindFilter === 'ALL' || kindFilter === 'MEDIA') {
    for (const m of db.media_library || []) {
      if (courseId && Number(m.course_id) !== courseId) continue;
      const perm = evaluateMediaPermissions({ kind: 'MEDIA', item: m, user });
      if (!perm.can_view) continue;
      mediaItems.push({
        kind: 'MEDIA',
        id: m.id,
        course_id: m.course_id || null,
        category: m.category || 'GENERAL',
        media_type: m.media_type,
        title: m.title,
        description: m.description || '',
        file_name: m.file_name,
        mime_type: m.mime_type,
        size_bytes: m.size_bytes || 0,
        stream_url: `/api/v1/media/MEDIA/${m.id}/stream`,
        download_url: perm.can_download ? `/api/v1/media/MEDIA/${m.id}/download` : null,
        ...perm,
        ...attachMediaStats('MEDIA', m, user),
        created_at: m.created_at
      });
    }
  }

  if (kindFilter === 'ALL' || kindFilter === 'LECTURE') {
    for (const l of db.lectures || []) {
      if (courseId && Number(l.course_id) !== courseId) continue;
      const perm = evaluateMediaPermissions({ kind: 'LECTURE', item: l, user });
      if (!perm.can_view) continue;
      mediaItems.push({
        kind: 'LECTURE',
        id: l.id,
        course_id: l.course_id || null,
        batch_label: l.batch_label || '',
        media_type: 'VIDEO',
        title: l.title,
        description: l.description || '',
        duration_seconds: l.duration_seconds || 0,
        stream_url: `/api/v1/media/LECTURE/${l.id}/stream`,
        download_url: perm.can_download ? `/api/v1/media/LECTURE/${l.id}/download` : null,
        ...perm,
        ...attachMediaStats('LECTURE', l, user),
        created_at: l.created_at
      });
    }
  }

  return sendOk(res, 'Authorized media & lectures loaded.', { items: mediaItems });
});

router.get('/media/:kind/:id/stream', (req, res) => {
  const user = getAuthUserFromRequest(req);
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Media item not found.', 404, ['NOT_FOUND']);

  const perm = evaluateMediaPermissions({ kind, item, user });
  if (!perm.can_view) {
    logMediaAccess({ kind, targetId: item.id, userId: user?.id, actionType: 'VIEW_DENIED', allowed: false, reason: perm.reason, ip: req.ip });
    persistCmsState();
    return sendErr(res, `Access denied (${perm.reason}).`, user ? 403 : 401, ['MEDIA_ACCESS_DENIED']);
  }

  logMediaAccess({ kind, targetId: item.id, userId: user?.id, actionType: 'STREAM', allowed: true, reason: perm.reason, ip: req.ip });
  persistCmsState();

  const privFile = item.private_file_name || item.video_path || '';
  if (privFile && !/^https?:\/\//i.test(privFile)) {
    const privPath = safeResolveInDir(PRIVATE_MEDIA_DIR, path.basename(privFile))
      || safeResolveInDir(PUBLIC_UPLOADS_DIR, path.basename(privFile));
    if (privPath && fs.existsSync(privPath)) {
      const stat = fs.statSync(privPath);
      const ext = path.extname(privPath).toLowerCase();
      const mime = item.mime_type || UPLOAD_MIME_BY_EXT[ext]?.mime || 'application/octet-stream';
      const range = req.headers.range;
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Accept-Ranges', 'bytes');
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = Number.parseInt(parts[0], 10) || 0;
        const end = parts[1] ? Math.min(stat.size - 1, Number.parseInt(parts[1], 10)) : stat.size - 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', end - start + 1);
        res.setHeader('Content-Type', mime);
        return fs.createReadStream(privPath, { start, end }).pipe(res);
      }
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `inline; filename="${path.basename(privPath)}"`);
      return fs.createReadStream(privPath).pipe(res);
    }
  }

  const externalUrl = item.file_url || item.video_url || '';
  if (externalUrl.startsWith('/assets/')) {
    const assetPath = path.resolve(process.cwd(), 'public', externalUrl.replace(/^\/+/, ''));
    if (fs.existsSync(assetPath)) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.sendFile(assetPath);
    }
  }
  if (/^https?:\/\//i.test(externalUrl)) {
    return res.redirect(302, externalUrl);
  }
  return sendErr(res, 'Media binary stream source is unavailable on disk.', 404, ['SOURCE_MISSING']);
});

router.get('/media/:kind/:id/download', (req, res) => {
  const user = getAuthUserFromRequest(req);
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Media item not found.', 404, ['NOT_FOUND']);

  const perm = evaluateMediaPermissions({ kind, item, user });
  if (!perm.can_view || !perm.can_download) {
    const reason = !perm.can_view ? perm.reason : 'DOWNLOAD_DISABLED';
    logMediaAccess({ kind, targetId: item.id, userId: user?.id, actionType: 'DOWNLOAD_DENIED', allowed: false, reason, ip: req.ip });
    persistCmsState();
    return sendErr(res, `Download not permitted (${reason}).`, user ? 403 : 401, ['DOWNLOAD_DENIED']);
  }

  logMediaAccess({ kind, targetId: item.id, userId: user?.id, actionType: 'DOWNLOAD', allowed: true, reason: perm.reason, ip: req.ip });
  persistCmsState();

  const privFile = item.private_file_name || item.video_path || '';
  if (privFile && !/^https?:\/\//i.test(privFile)) {
    const privPath = safeResolveInDir(PRIVATE_MEDIA_DIR, path.basename(privFile))
      || safeResolveInDir(PUBLIC_UPLOADS_DIR, path.basename(privFile));
    if (privPath && fs.existsSync(privPath)) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.download(privPath, item.file_name || path.basename(privPath));
    }
  }
  const externalUrl = item.file_url || item.video_url || '';
  if (/^https?:\/\//i.test(externalUrl)) {
    return res.redirect(302, externalUrl);
  }
  return sendErr(res, 'Media download file not found on disk.', 404, ['SOURCE_MISSING']);
});

// Ratings & Comments
router.post('/media/:kind/:id/rating', verifySameOriginMutation, requireSignedIn, (req, res) => {
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Media item not found.', 404);
  const perm = evaluateMediaPermissions({ kind, item, user: req.user });
  if (!perm.can_view || !perm.can_rate) {
    return sendErr(res, 'Rating is not allowed for your account on this item.', 403, ['RATING_FORBIDDEN']);
  }
  const rating = Number.parseInt(String(req.body?.rating || ''), 10);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return sendErr(res, 'Rating must be between 1 and 5 stars.', 400);
  }
  const now = new Date().toISOString();
  const existing = (db.media_ratings || []).find((r) => r.target_kind === kind && Number(r.target_id) === Number(item.id) && r.user_id === req.user.id);
  if (existing) {
    existing.rating = rating;
    existing.updated_at = now;
  } else {
    db.media_ratings.push({
      id: db.counters.mediaRating++,
      target_kind: kind,
      target_id: Number(item.id),
      user_id: req.user.id,
      rating,
      created_at: now,
      updated_at: now
    });
  }
  persistCmsState();
  return sendOk(res, 'Rating saved.', attachMediaStats(kind, item, req.user));
});

router.get('/media/:kind/:id/comments', (req, res) => {
  const user = getAuthUserFromRequest(req);
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Media item not found.', 404);
  const perm = evaluateMediaPermissions({ kind, item, user });
  if (!perm.can_view) return sendErr(res, 'Access denied.', user ? 403 : 401);

  const isAdmin = user?.role === 'ADMIN';
  const rows = (db.media_comments || [])
    .filter((c) => c.target_kind === kind && Number(c.target_id) === Number(item.id))
    .filter((c) => isAdmin || c.status === 'APPROVED' || (user && c.user_id === user.id && c.status !== 'DELETED'))
    .map((c) => {
      const author = findUserById(c.user_id);
      return {
        ...c,
        author_name: author?.full_name || 'Portal User',
        author_role: author?.role || 'STUDENT'
      };
    });
  return sendOk(res, 'Comments loaded.', { comments: rows, can_comment: perm.can_comment });
});

router.post('/media/:kind/:id/comments', verifySameOriginMutation, requireSignedIn, (req, res) => {
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Media item not found.', 404);
  const perm = evaluateMediaPermissions({ kind, item, user: req.user });
  if (!perm.can_view || !perm.can_comment) {
    return sendErr(res, 'Commenting is disabled or not permitted for your account.', 403, ['COMMENT_FORBIDDEN']);
  }
  const body = sanitizeText(req.body?.body || '', 1500);
  if (!body) return sendErr(res, 'Comment text is required.', 400);
  const parentId = req.body?.parent_id ? Number(req.body.parent_id) : null;
  const now = new Date().toISOString();
  const comment = {
    id: db.counters.mediaComment++,
    target_kind: kind,
    target_id: Number(item.id),
    user_id: req.user.id,
    parent_id: parentId,
    body,
    status: 'APPROVED',
    moderated_by: null,
    moderation_note: '',
    created_at: now,
    updated_at: now
  };
  db.media_comments.unshift(comment);
  persistCmsState();
  return sendOk(res, 'Comment posted.', {
    comment: { ...comment, author_name: req.user.full_name, author_role: req.user.role }
  }, 201);
});

router.patch('/media/:kind/:id/comments/:commentId', verifySameOriginMutation, requireSignedIn, (req, res) => {
  const comment = (db.media_comments || []).find((c) => c.id === Number(req.params.commentId));
  if (!comment) return sendErr(res, 'Comment not found.', 404);
  const isAdmin = req.user.role === 'ADMIN';
  if (!isAdmin && comment.user_id !== req.user.id) {
    return sendErr(res, 'Only the author or an administrator may edit this comment.', 403);
  }
  if (typeof req.body?.body === 'string' && req.body.body.trim()) {
    comment.body = sanitizeText(req.body.body, 1500);
  }
  if (isAdmin && ['APPROVED', 'PENDING', 'HIDDEN', 'DELETED'].includes(String(req.body?.status || '').toUpperCase())) {
    comment.status = String(req.body.status).toUpperCase();
    comment.moderated_by = req.user.id;
    comment.moderation_note = sanitizeText(req.body?.moderation_note || '', 255);
  }
  comment.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Comment updated.', { comment });
});

router.delete('/media/:kind/:id/comments/:commentId', verifySameOriginMutation, requireSignedIn, (req, res) => {
  const comment = (db.media_comments || []).find((c) => c.id === Number(req.params.commentId));
  if (!comment) return sendErr(res, 'Comment not found.', 404);
  if (req.user.role !== 'ADMIN' && comment.user_id !== req.user.id) {
    return sendErr(res, 'Permission denied.', 403);
  }
  comment.status = 'DELETED';
  comment.moderated_by = req.user.id;
  comment.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Comment removed.');
});

// Admin Media Library, Recorded Lectures & ACL Management
router.get('/admin/media-library', requireAdminPermission('media', 'view'), (_req, res) => {
  const items = (db.media_library || []).map((m) => ({
    ...m,
    ...attachMediaStats('MEDIA', m),
    grants: (db.media_access_grants || []).filter((g) => g.target_kind === 'MEDIA' && Number(g.target_id) === Number(m.id))
  }));
  const lectures = (db.lectures || []).map((l) => ({
    ...l,
    ...attachMediaStats('LECTURE', l),
    grants: (db.media_access_grants || []).filter((g) => g.target_kind === 'LECTURE' && Number(g.target_id) === Number(l.id))
  }));
  return sendOk(res, 'Admin media library & recorded lectures loaded.', { media_library: items, lectures });
});

router.post('/admin/media-library', verifySameOriginMutation, requireAdminPermission('media', 'create'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 180);
  if (!title) return sendErr(res, 'Media title is required.', 400);
  const storageMode = String(b.storage_mode || (b.is_public ? 'PUBLIC' : 'PRIVATE')).toUpperCase() === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';
  let fileInfo = {
    storedName: '',
    originalName: sanitizeText(b.file_name || 'resource', 120),
    mimeType: sanitizeText(b.mime_type || 'application/octet-stream', 80),
    mediaType: String(b.media_type || 'OTHER').toUpperCase(),
    sizeBytes: Number(b.size_bytes || 0),
    publicUrl: safeHttpOrUploadUrl(b.file_url || '')
  };
  try {
    if (b.content_base64 && b.file_name) {
      fileInfo = saveBase64MediaFile({ fileName: b.file_name, contentBase64: b.content_base64, isPrivate: storageMode === 'PRIVATE' });
    }
  } catch (err) {
    return sendErr(res, err.message, 400);
  }
  const now = new Date().toISOString();
  const item = {
    id: db.counters.media++,
    course_id: b.course_id ? Number(b.course_id) : null,
    category: sanitizeText(b.category || 'GENERAL', 80).toUpperCase(),
    media_type: ['VIDEO', 'PHOTO', 'AUDIO', 'PDF', 'OTHER'].includes(fileInfo.mediaType) ? fileInfo.mediaType : 'OTHER',
    title,
    description: sanitizeText(b.description, 1000),
    file_url: storageMode === 'PRIVATE' ? '' : fileInfo.publicUrl,
    private_file_name: storageMode === 'PRIVATE' ? fileInfo.storedName : '',
    file_name: fileInfo.originalName,
    mime_type: fileInfo.mimeType,
    size_bytes: fileInfo.sizeBytes,
    storage_mode: storageMode,
    visibility_scope: sanitizeText(b.visibility_scope || (storageMode === 'PUBLIC' ? 'PUBLIC' : 'ENROLLED_ONLY'), 40).toUpperCase(),
    is_public: storageMode === 'PUBLIC' ? 1 : 0,
    watch_enabled: b.watch_enabled === false || b.watch_enabled === 0 ? 0 : 1,
    download_enabled: b.download_enabled ? 1 : 0,
    allow_rating: b.allow_rating === false || b.allow_rating === 0 ? 0 : 1,
    allow_comments: b.allow_comments === false || b.allow_comments === 0 ? 0 : 1,
    is_archived: 0,
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    created_at: now,
    updated_at: now
  };
  db.media_library.unshift(item);
  appendAuditLog({ actorId: req.user.id, action: 'MEDIA_ITEM_CREATED', targetTable: 'media_library', targetId: String(item.id), details: { title, storage_mode: storageMode }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, 'Media item created securely.', { item }, 201);
});

router.patch('/admin/media-library/:id', verifySameOriginMutation, requireAdminPermission('media', 'edit'), (req, res) => {
  const item = (db.media_library || []).find((m) => m.id === Number(req.params.id));
  if (!item) return sendErr(res, 'Media item not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) item.title = sanitizeText(b.title, 180);
  if (typeof b.description === 'string') item.description = sanitizeText(b.description, 1000);
  if (typeof b.category === 'string') item.category = sanitizeText(b.category, 80).toUpperCase();
  if (b.course_id !== undefined) item.course_id = b.course_id ? Number(b.course_id) : null;
  if (typeof b.visibility_scope === 'string') item.visibility_scope = sanitizeText(b.visibility_scope, 40).toUpperCase();
  if (b.watch_enabled !== undefined) item.watch_enabled = b.watch_enabled ? 1 : 0;
  if (b.download_enabled !== undefined) item.download_enabled = b.download_enabled ? 1 : 0;
  if (b.allow_rating !== undefined) item.allow_rating = b.allow_rating ? 1 : 0;
  if (b.allow_comments !== undefined) item.allow_comments = b.allow_comments ? 1 : 0;
  if (b.is_archived !== undefined) item.is_archived = b.is_archived ? 1 : 0;
  if (b.starts_at !== undefined) item.starts_at = b.starts_at || null;
  if (b.ends_at !== undefined) item.ends_at = b.ends_at || null;
  item.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Media settings updated.', { item });
});

router.post('/admin/lectures/create', verifySameOriginMutation, requireAdminPermission('lectures', 'create'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 180);
  const courseId = Number(b.course_id || 0);
  if (!title || !findCourseById(courseId)) {
    return sendErr(res, 'Valid course_id and lecture title are required.', 400);
  }
  let storedName = '';
  if (b.content_base64 && b.file_name) {
    try {
      const saved = saveBase64MediaFile({ fileName: b.file_name, contentBase64: b.content_base64, isPrivate: true });
      storedName = saved.storedName;
    } catch (err) {
      return sendErr(res, err.message, 400);
    }
  }
  const now = new Date().toISOString();
  const lec = {
    id: db.counters.lecture++,
    course_id: courseId,
    batch_label: sanitizeText(b.batch_label || 'General Batch', 80),
    title,
    description: sanitizeText(b.description || '', 1000),
    video_path: storedName || sanitizeText(b.video_path || '', 160),
    private_file_name: storedName,
    video_url: safeHttpOrUploadUrl(b.video_url || ''),
    duration_seconds: safePositiveInt(b.duration_seconds, 1800, 36000),
    visibility_scope: sanitizeText(b.visibility_scope || 'ENROLLED_ONLY', 40).toUpperCase(),
    watch_enabled: b.watch_enabled === false || b.watch_enabled === 0 ? 0 : 1,
    download_enabled: b.download_enabled ? 1 : 0,
    allow_rating: b.allow_rating === false || b.allow_rating === 0 ? 0 : 1,
    allow_comments: b.allow_comments === false || b.allow_comments === 0 ? 0 : 1,
    is_archived: 0,
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    created_at: now,
    updated_at: now
  };
  db.lectures.unshift(lec);
  appendAuditLog({ actorId: req.user.id, action: 'LECTURE_CREATED', targetTable: 'lectures', targetId: String(lec.id), details: { title, course_id: courseId }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, 'Recorded lecture added securely.', { lecture: lec }, 201);
});

router.patch('/admin/lectures/:id', verifySameOriginMutation, requireAdminPermission('lectures', 'edit'), (req, res) => {
  const lec = (db.lectures || []).find((l) => l.id === Number(req.params.id));
  if (!lec) return sendErr(res, 'Lecture not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) lec.title = sanitizeText(b.title, 180);
  if (typeof b.description === 'string') lec.description = sanitizeText(b.description, 1000);
  if (typeof b.batch_label === 'string') lec.batch_label = sanitizeText(b.batch_label, 80);
  if (typeof b.visibility_scope === 'string') lec.visibility_scope = sanitizeText(b.visibility_scope, 40).toUpperCase();
  if (b.watch_enabled !== undefined) lec.watch_enabled = b.watch_enabled ? 1 : 0;
  if (b.download_enabled !== undefined) lec.download_enabled = b.download_enabled ? 1 : 0;
  if (b.allow_rating !== undefined) lec.allow_rating = b.allow_rating ? 1 : 0;
  if (b.allow_comments !== undefined) lec.allow_comments = b.allow_comments ? 1 : 0;
  if (b.is_archived !== undefined) lec.is_archived = b.is_archived ? 1 : 0;
  if (b.starts_at !== undefined) lec.starts_at = b.starts_at || null;
  if (b.ends_at !== undefined) lec.ends_at = b.ends_at || null;
  lec.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Lecture updated.', { lecture: lec });
});

router.get('/admin/media/:kind/:id/permissions', requireAdminPermission('media', 'view'), (req, res) => {
  const kind = String(req.params.kind || '').toUpperCase();
  const id = Number(req.params.id);
  const grants = (db.media_access_grants || []).filter((g) => g.target_kind === kind && Number(g.target_id) === id);
  return sendOk(res, 'Media grants loaded.', { grants });
});

router.post('/admin/media/:kind/:id/permissions', verifySameOriginMutation, requireAdminPermission('media', 'manage'), (req, res) => {
  const { kind, item } = resolveMediaItem(req.params.kind, req.params.id);
  if (!item) return sendErr(res, 'Target media/lecture not found.', 404);
  const b = req.body || {};
  const granteeType = ['STUDENT', 'AGENT', 'COURSE', 'ROLE', 'GROUP'].includes(String(b.grantee_type || '').toUpperCase())
    ? String(b.grantee_type).toUpperCase()
    : 'STUDENT';
  const granteeId = b.grantee_id ? Number(b.grantee_id) : null;
  const granteeKey = sanitizeText(b.grantee_key || '', 80).toUpperCase();
  const now = new Date().toISOString();

  const existing = (db.media_access_grants || []).find(
    (g) => g.target_kind === kind && Number(g.target_id) === Number(item.id)
      && g.grantee_type === granteeType && Number(g.grantee_id || 0) === Number(granteeId || 0) && String(g.grantee_key || '') === granteeKey
  );
  if (existing) {
    existing.can_view = b.can_view === false ? 0 : 1;
    existing.can_download = b.can_download ? 1 : 0;
    existing.can_rate = b.can_rate === false ? 0 : 1;
    existing.can_comment = b.can_comment === false ? 0 : 1;
    existing.starts_at = b.starts_at || null;
    existing.ends_at = b.ends_at || null;
    existing.updated_at = now;
    persistCmsState();
    return sendOk(res, 'Media permission updated.', { grant: existing });
  }

  const grant = {
    id: db.counters.mediaGrant++,
    target_kind: kind,
    target_id: Number(item.id),
    grantee_type: granteeType,
    grantee_id: granteeId,
    grantee_key: granteeKey,
    can_view: b.can_view === false ? 0 : 1,
    can_download: b.can_download ? 1 : 0,
    can_rate: b.can_rate === false ? 0 : 1,
    can_comment: b.can_comment === false ? 0 : 1,
    starts_at: b.starts_at || null,
    ends_at: b.ends_at || null,
    created_by: req.user.id,
    created_at: now,
    updated_at: now
  };
  db.media_access_grants.unshift(grant);
  persistCmsState();
  return sendOk(res, 'Custom access grant saved.', { grant }, 201);
});

router.delete('/admin/media-grants/:grantId', verifySameOriginMutation, requireAdminPermission('media', 'manage'), (req, res) => {
  const idx = (db.media_access_grants || []).findIndex((g) => g.id === Number(req.params.grantId));
  if (idx === -1) return sendErr(res, 'Permission grant not found.', 404);
  db.media_access_grants.splice(idx, 1);
  persistCmsState();
  return sendOk(res, 'Access grant revoked.');
});

router.get('/admin/media-access-logs', requireAdminPermission('media', 'view'), (_req, res) => {
  return sendOk(res, 'Media access audit logs loaded.', { logs: (db.media_access_logs || []).slice(0, 150) });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. COURSES CUSTOM FIELDS / INVENTORY & TIERS LIFECYCLE
// ═══════════════════════════════════════════════════════════════════════════════

router.patch('/admin/courses/:id/details', verifySameOriginMutation, requireAdminPermission('courses', 'edit'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  const b = req.body || {};
  if (typeof b.title === 'string' && b.title.trim()) course.title = sanitizeText(b.title, 180);
  if (typeof b.description === 'string') course.description = sanitizeText(b.description, 1500);
  if (Array.isArray(b.custom_fields)) {
    course.custom_fields = b.custom_fields.slice(0, 20).map((f) => ({
      key: sanitizeText(f?.key || '', 60),
      label: sanitizeText(f?.label || '', 80),
      value: sanitizeText(f?.value || '', 240)
    })).filter((f) => f.label);
  }
  if (b.seat_capacity !== undefined) {
    course.seat_capacity = b.seat_capacity === null ? null : safePositiveInt(b.seat_capacity, 30, 5000);
  }
  if (b.is_archived !== undefined) course.is_archived = b.is_archived ? 1 : 0;
  course.updated_at = new Date().toISOString();
  persistCmsState();
  broadcastCampaignUpdate('courses:updated', { action: 'UPDATED', id: course.id });
  return sendOk(res, 'Course details & custom fields updated.', { course });
});

router.post('/admin/courses/:id/archive', verifySameOriginMutation, requireAdminPermission('courses', 'edit'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  course.is_archived = 1;
  course.is_active = 0;
  course.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Course archived safely (existing enrollments preserved).', { course });
});

router.post('/admin/courses/:id/restore', verifySameOriginMutation, requireAdminPermission('courses', 'restore'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  course.is_archived = 0;
  course.is_active = 1;
  course.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Course restored.', { course });
});

router.delete('/admin/courses/:id', verifySameOriginMutation, requireAdminPermission('courses', 'delete'), (req, res) => {
  const course = findCourseById(req.params.id);
  if (!course) return sendErr(res, 'Course not found.', 404);
  const activeEnrCount = (db.enrollments || []).filter((e) => Number(e.course_id) === course.id && ['ACTIVE', 'PAUSED', 'PENDING_FEE'].includes(e.status)).length;
  if (activeEnrCount > 0) {
    return sendErr(res, `Cannot permanently delete course with ${activeEnrCount} active enrollment(s). Archive it instead.`, 409, ['ACTIVE_ENROLLMENTS_EXIST']);
  }
  db.courses = db.courses.filter((c) => c.id !== course.id);
  persistCmsState();
  return sendOk(res, 'Course removed.');
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. EXPANDED JOBS & RECRUITMENT (EMPLOYERS, ELIGIBILITY ENGINE, INTERVIEWS)
// ═══════════════════════════════════════════════════════════════════════════════

export function evaluateJobEligibility(job, user) {
  const elig = job?.eligibility || {};
  const reqCourses = Array.isArray(elig.required_course_ids) && elig.required_course_ids.length
    ? elig.required_course_ids.map(Number)
    : (job?.course_id ? [Number(job.course_id)] : []);
  const matched = [];
  const missing = [];

  if (!user) {
    return {
      status: 'SIGN_IN_FOR_FULL_CHECK',
      score_pct: null,
      matched_reasons: [],
      missing_reasons: reqCourses.length ? ['Course enrollment / completion check requires student sign-in'] : [],
      criteria_summary: {
        required_courses: reqCourses.map((id) => findCourseById(id)?.title || `Course #${id}`),
        required_skills: elig.required_skills || [],
        education_level: elig.education_level || 'Any',
        min_experience_years: Number(elig.min_experience_years || 0),
        work_mode: elig.work_mode || job?.work_mode || 'ANY',
        allowed_gender: elig.allowed_gender || 'ANY'
      }
    };
  }

  let totalChecks = 0;
  let passedChecks = 0;

  if (reqCourses.length) {
    totalChecks += 1;
    const userCourseIds = new Set(
      (db.enrollments || [])
        .filter((e) => e.student_id === user.id && ['ACTIVE', 'COMPLETED'].includes(e.status))
        .map((e) => Number(e.course_id))
    );
    const hasCourse = reqCourses.some((cid) => userCourseIds.has(cid));
    if (hasCourse) {
      passedChecks += 1;
      matched.push('Enrolled or completed required course track');
    } else {
      const names = reqCourses.map((id) => findCourseById(id)?.title || `#${id}`).join(', ');
      missing.push(`Required course track not active/completed: ${names}`);
    }
  }

  const reqCerts = Array.isArray(elig.certifications_required) ? elig.certifications_required.filter(Boolean) : [];
  if (reqCerts.length) {
    totalChecks += 1;
    const userCerts = (db.certificates || []).filter((c) => c.student_id === user.id && c.status === 'VERIFIED');
    if (userCerts.length > 0) {
      passedChecks += 1;
      matched.push('Verified institute certificate on record');
    } else {
      missing.push(`Verified certificate required (${reqCerts.join(', ')})`);
    }
  }

  if (elig.allowed_gender && elig.allowed_gender !== 'ANY') {
    totalChecks += 1;
    if (String(user.gender || '').toUpperCase() === String(elig.allowed_gender).toUpperCase()) {
      passedChecks += 1;
      matched.push(`Meets gender criterion (${elig.allowed_gender})`);
    } else {
      missing.push(`Position restricted to ${elig.allowed_gender}`);
    }
  }

  if (totalChecks === 0) {
    return { status: 'ELIGIBLE', score_pct: 100, matched_reasons: ['Open to all registered learners'], missing_reasons: [] };
  }

  const scorePct = Math.round((passedChecks / totalChecks) * 100);
  const status = passedChecks === totalChecks ? 'ELIGIBLE' : passedChecks > 0 ? 'PARTIALLY_MATCHED' : 'NOT_ELIGIBLE';
  return { status, score_pct: scorePct, matched_reasons: matched, missing_reasons: missing };
}

router.get('/public/jobs', (req, res) => {
  const user = getAuthUserFromRequest(req);
  const nowMs = Date.now();
  const jobs = (db.job_opportunities || [])
    .filter((j) => j.is_active && !j.is_archived)
    .filter((j) => !j.deadline_at || Date.parse(j.deadline_at) >= nowMs)
    .map((j) => {
      const employer = (db.employers || []).find((e) => e.id === Number(j.employer_id));
      return {
        id: j.id,
        title: j.title,
        company: j.company || employer?.name || 'Partner Employer',
        location: j.location,
        work_mode: j.work_mode || j.eligibility?.work_mode || 'ONSITE',
        job_type: j.job_type,
        salary_pkr: j.salary_pkr,
        description: j.description,
        deadline_at: j.deadline_at || null,
        course_id: j.course_id || null,
        course_title: j.course_id ? (findCourseById(j.course_id)?.title || null) : null,
        eligibility: j.eligibility || {},
        form_schema: Array.isArray(j.form_schema) ? j.form_schema : [],
        eligibility_evaluation: evaluateJobEligibility(j, user),
        created_at: j.created_at
      };
    });
  return sendOk(res, 'Public & student job board loaded.', { jobs });
});

router.post('/public/jobs/:id/apply', verifySameOriginMutation, rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'pub-job-apply' }), (req, res) => {
  const b = req.body || {};
  if (b.website_honeypot) {
    return sendErr(res, 'Spam protection triggered.', 400, ['SPAM_BLOCKED']);
  }
  const job = (db.job_opportunities || []).find((j) => j.id === Number(req.params.id) && j.is_active && !j.is_archived);
  if (!job) return sendErr(res, 'Job listing not found or closed.', 404);
  if (job.deadline_at && Date.parse(job.deadline_at) < Date.now()) {
    return sendErr(res, 'Application deadline for this position has passed.', 400);
  }

  const user = getAuthUserFromRequest(req);
  const name = sanitizeText(user?.full_name || b.full_name || '', 160);
  const email = sanitizeText(user?.email || b.email || '', 160).toLowerCase();
  const phone = sanitizeText(user?.phone || b.phone || '', 40);
  if (!name || !isValidEmail(email)) {
    return sendErr(res, 'Full name and valid email are required to apply.', 400);
  }

  const duplicate = (db.job_applications || []).some(
    (a) => Number(a.job_id) === job.id && ((user && a.student_id === user.id) || (a.applicant_email && a.applicant_email.toLowerCase() === email))
  );
  if (duplicate) {
    return sendErr(res, 'You have already submitted an application for this position.', 409);
  }

  const eligEval = evaluateJobEligibility(job, user);
  const now = new Date().toISOString();
  const app = {
    id: db.counters.jobApp++,
    job_id: job.id,
    student_id: user ? user.id : null,
    applicant_name: name,
    applicant_email: email,
    applicant_phone: phone,
    cover_note: sanitizeText(b.cover_note || '', 1500),
    cv_url: safeHttpOrUploadUrl(b.cv_url || ''),
    custom_answers: b.custom_answers && typeof b.custom_answers === 'object' ? b.custom_answers : {},
    eligibility_snapshot: eligEval,
    admin_override: false,
    status: 'RECEIVED',
    status_note: '',
    applied_at: now,
    updated_at: now
  };
  db.job_applications.unshift(app);
  persistCmsState();
  return sendOk(res, `Application #${app.id} submitted for ${job.title}.`, {
    application: {
      id: app.id,
      job_id: app.job_id,
      status: app.status,
      eligibility_snapshot: app.eligibility_snapshot,
      applied_at: app.applied_at
    }
  }, 201);
});

router.get('/student/interviews', requireSignedIn, (req, res) => {
  const rows = (db.job_interviews || []).filter((i) => Number(i.candidate_user_id) === req.user.id);
  return sendOk(res, 'Your interview schedules loaded.', { interviews: rows });
});

router.get('/admin/employers', requireAdminPermission('employers', 'view'), (_req, res) => {
  return sendOk(res, 'Employers loaded.', { employers: db.employers || [] });
});

router.post('/admin/employers', verifySameOriginMutation, requireAdminPermission('employers', 'create'), (req, res) => {
  const b = req.body || {};
  const name = sanitizeText(b.name, 160);
  if (!name) return sendErr(res, 'Employer name is required.', 400);
  const now = new Date().toISOString();
  const employer = {
    id: db.counters.employer++,
    name,
    industry: sanitizeText(b.industry || '', 120),
    city: sanitizeText(b.city || '', 80),
    website: safeHttpOrUploadUrl(b.website || ''),
    contact_person: sanitizeText(b.contact_person || '', 120),
    contact_email: sanitizeText(b.contact_email || '', 160),
    contact_phone: sanitizeText(b.contact_phone || '', 40),
    status: 'ACTIVE',
    is_archived: 0,
    created_at: now,
    updated_at: now
  };
  db.employers.unshift(employer);
  persistCmsState();
  return sendOk(res, 'Employer added.', { employer }, 201);
});

router.patch('/admin/employers/:id', verifySameOriginMutation, requireAdminPermission('employers', 'edit'), (req, res) => {
  const emp = (db.employers || []).find((e) => e.id === Number(req.params.id));
  if (!emp) return sendErr(res, 'Employer not found.', 404);
  const b = req.body || {};
  for (const field of ['name', 'industry', 'city', 'contact_person', 'contact_email', 'contact_phone']) {
    if (typeof b[field] === 'string') emp[field] = sanitizeText(b[field], 160);
  }
  if (typeof b.website === 'string') emp.website = safeHttpOrUploadUrl(b.website);
  if (['ACTIVE', 'PAUSED', 'ARCHIVED'].includes(String(b.status || '').toUpperCase())) emp.status = String(b.status).toUpperCase();
  if (b.is_archived !== undefined) emp.is_archived = b.is_archived ? 1 : 0;
  emp.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Employer updated.', { employer: emp });
});

router.get('/admin/recruitment/overview', requireAdminPermission('jobs', 'view'), (_req, res) => {
  const applications = (db.job_applications || []).map((a) => {
    const job = (db.job_opportunities || []).find((j) => j.id === Number(a.job_id));
    const user = a.student_id ? findUserById(a.student_id) : null;
    return {
      ...a,
      job_title: job?.title || `Job #${a.job_id}`,
      student_static_id: user?.static_id || null
    };
  });
  return sendOk(res, 'Recruitment overview loaded.', {
    employers: db.employers || [],
    jobs: db.job_opportunities || [],
    applications,
    interviews: db.job_interviews || []
  });
});

router.post('/admin/jobs', verifySameOriginMutation, requireAdminPermission('jobs', 'create'), (req, res) => {
  const b = req.body || {};
  const title = sanitizeText(b.title, 180);
  if (!title) return sendErr(res, 'Job title is required.', 400);
  const emp = b.employer_id ? (db.employers || []).find((e) => e.id === Number(b.employer_id)) : null;
  const now = new Date().toISOString();
  const elig = b.eligibility && typeof b.eligibility === 'object' ? b.eligibility : {};
  const job = {
    id: db.counters.job++,
    employer_id: emp ? emp.id : null,
    course_id: b.course_id ? Number(b.course_id) : null,
    title,
    company: sanitizeText(b.company || emp?.name || '', 160),
    location: sanitizeText(b.location || 'Remote / Mian Channu', 120),
    work_mode: ['REMOTE', 'ONSITE', 'HYBRID'].includes(String(b.work_mode || 'HYBRID').toUpperCase()) ? String(b.work_mode || 'HYBRID').toUpperCase() : 'HYBRID',
    job_type: sanitizeText(b.job_type || 'Full-Time', 80),
    salary_pkr: sanitizeText(b.salary_pkr || '', 80),
    description: sanitizeText(b.description || '', 2000),
    apply_url: safeHttpOrUploadUrl(b.apply_url || ''),
    deadline_at: b.deadline_at || null,
    eligibility: {
      required_course_ids: Array.isArray(elig.required_course_ids) ? elig.required_course_ids.map(Number).filter(Boolean) : (b.course_id ? [Number(b.course_id)] : []),
      required_skills: Array.isArray(elig.required_skills) ? elig.required_skills.map((s) => sanitizeText(s, 60)).filter(Boolean) : [],
      certifications_required: Array.isArray(elig.certifications_required) ? elig.certifications_required.map((s) => sanitizeText(s, 80)).filter(Boolean) : [],
      education_level: sanitizeText(elig.education_level || 'Any', 80),
      min_experience_years: safePositiveInt(elig.min_experience_years, 0, 50),
      languages: Array.isArray(elig.languages) ? elig.languages.map((s) => sanitizeText(s, 40)).filter(Boolean) : ['Urdu', 'English'],
      location_rule: sanitizeText(elig.location_rule || '', 120),
      work_mode: ['REMOTE', 'ONSITE', 'HYBRID'].includes(String(elig.work_mode || b.work_mode || 'HYBRID').toUpperCase()) ? String(elig.work_mode || b.work_mode || 'HYBRID').toUpperCase() : 'HYBRID',
      allowed_gender: ['ANY', 'MALE', 'FEMALE'].includes(String(elig.allowed_gender || 'ANY').toUpperCase()) ? String(elig.allowed_gender || 'ANY').toUpperCase() : 'ANY',
      custom_criteria: Array.isArray(elig.custom_criteria) ? elig.custom_criteria.map((s) => sanitizeText(s, 140)).filter(Boolean) : []
    },
    form_schema: Array.isArray(b.form_schema) ? b.form_schema.slice(0, 15) : [],
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
    is_archived: 0,
    created_at: now,
    updated_at: now
  };
  db.job_opportunities.unshift(job);
  persistCmsState();
  return sendOk(res, 'Job opportunity published.', { job }, 201);
});

router.patch('/admin/jobs/:id', verifySameOriginMutation, requireAdminPermission('jobs', 'edit'), (req, res) => {
  const job = (db.job_opportunities || []).find((j) => j.id === Number(req.params.id));
  if (!job) return sendErr(res, 'Job listing not found.', 404);
  const b = req.body || {};
  for (const field of ['title', 'company', 'location', 'job_type', 'salary_pkr', 'description']) {
    if (typeof b[field] === 'string') job[field] = sanitizeText(b[field], 2000);
  }
  if (['REMOTE', 'ONSITE', 'HYBRID'].includes(String(b.work_mode || '').toUpperCase())) job.work_mode = String(b.work_mode).toUpperCase();
  if (b.course_id !== undefined) job.course_id = b.course_id ? Number(b.course_id) : null;
  if (b.employer_id !== undefined) job.employer_id = b.employer_id ? Number(b.employer_id) : null;
  if (b.deadline_at !== undefined) job.deadline_at = b.deadline_at || null;
  if (b.eligibility && typeof b.eligibility === 'object') job.eligibility = { ...(job.eligibility || {}), ...b.eligibility };
  if (Array.isArray(b.form_schema)) job.form_schema = b.form_schema.slice(0, 15);
  if (b.is_active !== undefined) job.is_active = b.is_active ? 1 : 0;
  if (b.is_archived !== undefined) job.is_archived = b.is_archived ? 1 : 0;
  job.updated_at = new Date().toISOString();
  persistCmsState();
  return sendOk(res, 'Job listing updated.', { job });
});

router.patch('/admin/jobs/applications/:id', verifySameOriginMutation, requireAdminPermission('candidates', 'edit'), (req, res) => {
  const app = (db.job_applications || []).find((a) => a.id === Number(req.params.id));
  if (!app) return sendErr(res, 'Application not found.', 404);
  const allowedStatuses = ['RECEIVED', 'UNDER_REVIEW', 'SHORTLISTED', 'INTERVIEW_SCHEDULED', 'INTERVIEWED', 'OFFERED', 'HIRED', 'REJECTED', 'WITHDRAWN'];
  const nextStatus = String(req.body?.status || '').toUpperCase();
  if (nextStatus && allowedStatuses.includes(nextStatus)) {
    app.status = nextStatus;
  }
  if (req.body?.admin_override !== undefined) app.admin_override = Boolean(req.body.admin_override);
  if (typeof req.body?.status_note === 'string') app.status_note = sanitizeText(req.body.status_note, 300);
  app.updated_at = new Date().toISOString();

  if (app.student_id && nextStatus) {
    pushUnifiedNotification({
      userId: app.student_id,
      notifType: 'JOB_APPLICATION',
      title: `Job Application #${app.id}: ${app.status}`,
      message: app.status_note || `Your recruitment application status changed to ${app.status}.`,
      actionTab: 'jobs',
      createdBy: req.user.id
    });
  }
  persistCmsState();
  return sendOk(res, `Application #${app.id} updated (${app.status}).`, { application: app });
});

router.post('/admin/interviews', verifySameOriginMutation, requireAdminPermission('interviews', 'create'), (req, res) => {
  const b = req.body || {};
  const app = (db.job_applications || []).find((a) => a.id === Number(b.application_id));
  if (!app) return sendErr(res, 'Application not found.', 404);
  const scheduledAt = sanitizeText(b.scheduled_at || '', 60);
  if (!scheduledAt) return sendErr(res, 'Interview date/time is required.', 400);

  const now = new Date().toISOString();
  const interview = {
    id: db.counters.jobInterview++,
    application_id: app.id,
    job_id: app.job_id,
    candidate_user_id: app.student_id || null,
    candidate_name: app.applicant_name || (app.student_id ? findUserById(app.student_id)?.full_name : 'Applicant'),
    scheduled_at: scheduledAt,
    interview_mode: ['ONLINE', 'ONSITE', 'PHONE'].includes(String(b.interview_mode || 'ONLINE').toUpperCase()) ? String(b.interview_mode || 'ONLINE').toUpperCase() : 'ONLINE',
    location_or_link: sanitizeText(b.location_or_link || 'Campus / Zoom', 300),
    interviewer_name: sanitizeText(b.interviewer_name || req.user.full_name, 120),
    status: 'SCHEDULED',
    notes: sanitizeText(b.notes || '', 1000),
    scorecard_score: null,
    feedback_summary: '',
    created_by: req.user.id,
    created_at: now,
    updated_at: now
  };
  db.job_interviews.unshift(interview);
  app.status = 'INTERVIEW_SCHEDULED';
  app.updated_at = now;

  if (app.student_id) {
    const notif = pushUnifiedNotification({
      userId: app.student_id,
      notifType: 'INTERVIEW',
      title: 'Interview Scheduled',
      message: `${interview.interview_mode} interview scheduled for ${interview.scheduled_at} (${interview.location_or_link}).`,
      actionTab: 'jobs',
      requiresAction: true,
      createdBy: req.user.id
    });
    broadcastToUser(app.student_id, 'notification:new', { notification: notif });
  }
  persistCmsState();
  return sendOk(res, 'Interview scheduled & candidate notified.', { interview }, 201);
});

router.patch('/admin/interviews/:id', verifySameOriginMutation, requireAdminPermission('interviews', 'edit'), (req, res) => {
  const iv = (db.job_interviews || []).find((x) => x.id === Number(req.params.id));
  if (!iv) return sendErr(res, 'Interview record not found.', 404);
  const b = req.body || {};
  if (typeof b.scheduled_at === 'string' && b.scheduled_at.trim()) iv.scheduled_at = sanitizeText(b.scheduled_at, 60);
  if (['ONLINE', 'ONSITE', 'PHONE'].includes(String(b.interview_mode || '').toUpperCase())) iv.interview_mode = String(b.interview_mode).toUpperCase();
  if (typeof b.location_or_link === 'string') iv.location_or_link = sanitizeText(b.location_or_link, 300);
  if (typeof b.interviewer_name === 'string') iv.interviewer_name = sanitizeText(b.interviewer_name, 120);
  if (['SCHEDULED', 'RESCHEDULED', 'COMPLETED', 'NO_SHOW', 'CANCELLED'].includes(String(b.status || '').toUpperCase())) {
    iv.status = String(b.status).toUpperCase();
  }
  if (typeof b.notes === 'string') iv.notes = sanitizeText(b.notes, 1000);
  if (b.scorecard_score !== undefined) iv.scorecard_score = b.scorecard_score === null ? null : Math.max(0, Math.min(100, safePositiveInt(b.scorecard_score, 0, 100)));
  if (typeof b.feedback_summary === 'string') iv.feedback_summary = sanitizeText(b.feedback_summary, 1000);
  iv.updated_at = new Date().toISOString();

  if (iv.status === 'COMPLETED') {
    const app = (db.job_applications || []).find((a) => a.id === iv.application_id);
    if (app && app.status === 'INTERVIEW_SCHEDULED') app.status = 'INTERVIEWED';
  }
  persistCmsState();
  return sendOk(res, 'Interview updated.', { interview: iv });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 5. FULL CRUD / ARCHIVE / RESTORE / AUDIT ANNOTATIONS
// ═══════════════════════════════════════════════════════════════════════════════

router.patch('/admin/users/:id/profile-update', verifySameOriginMutation, requireAdminPermission('users', 'edit'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User not found.', 404);
  const b = req.body || {};
  for (const field of ['full_name', 'father_name', 'phone', 'whatsapp', 'address', 'city', 'province', 'country', 'short_bio', 'guardian_name', 'guardian_phone']) {
    if (typeof b[field] === 'string') user[field] = sanitizeText(b[field], 255);
  }
  if (['STUDENT', 'AGENT', 'FACULTY', 'ADMIN', 'OTHER'].includes(String(b.role || '').toUpperCase()) && user.id !== 1) {
    user.role = String(b.role).toUpperCase();
  }
  if (['ACTIVE', 'SUSPENDED', 'PENDING_REVIEW', 'REJECTED', 'ARCHIVED'].includes(String(b.status || '').toUpperCase()) && user.id !== 1) {
    user.status = String(b.status).toUpperCase();
  }
  user.updated_at = new Date().toISOString();
  appendAuditLog({ actorId: req.user.id, action: 'ADMIN_USER_UPDATED', targetTable: 'users', targetId: String(user.id), details: { role: user.role, status: user.status }, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, 'User profile updated.', { user: { id: user.id, full_name: user.full_name, role: user.role, status: user.status, static_id: user.static_id } });
});

router.post('/admin/users/:id/archive', verifySameOriginMutation, requireAdminPermission('users', 'delete'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User not found.', 404);
  if (user.id === 1 || user.id === req.user.id) return sendErr(res, 'Cannot archive Principal Admin or yourself.', 400);
  user.is_archived = 1;
  user.status = 'ARCHIVED';
  user.updated_at = new Date().toISOString();
  appendAuditLog({ actorId: req.user.id, action: 'USER_ARCHIVED', targetTable: 'users', targetId: String(user.id), details: {}, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, `${user.full_name} archived safely.`);
});

router.post('/admin/users/:id/restore', verifySameOriginMutation, requireAdminPermission('users', 'restore'), (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return sendErr(res, 'User not found.', 404);
  user.is_archived = 0;
  user.status = 'ACTIVE';
  user.updated_at = new Date().toISOString();
  appendAuditLog({ actorId: req.user.id, action: 'USER_RESTORED', targetTable: 'users', targetId: String(user.id), details: {}, ipAddress: req.ip });
  persistCmsState();
  return sendOk(res, `${user.full_name} restored to ACTIVE.`);
});

router.get('/admin/history/logs', requireAdminPermission('history', 'view'), (req, res) => {
  const q = sanitizeText(req.query.q || '', 80).toLowerCase();
  const actionFilter = sanitizeText(req.query.action || '', 60).toUpperCase();
  let logs = (db.audit_logs || []).map((l) => ({
    ...l,
    annotations: (db.audit_annotations || []).filter((a) => Number(a.audit_log_id) === Number(l.id))
  }));
  if (actionFilter) logs = logs.filter((l) => String(l.action || '').toUpperCase().includes(actionFilter));
  if (q) {
    logs = logs.filter((l) =>
      String(l.action || '').toLowerCase().includes(q)
      || String(l.target_table || '').toLowerCase().includes(q)
      || String(l.details_json || '').toLowerCase().includes(q)
    );
  }
  return sendOk(res, 'Audit & activity history loaded.', {
    audit_logs: logs.slice(0, 200),
    system_activity_logs: (db.system_activity_logs || []).slice(0, 150)
  });
});

router.post('/admin/history/logs/:id/annotate', verifySameOriginMutation, requireAdminPermission('history', 'edit'), (req, res) => {
  const logItem = (db.audit_logs || []).find((l) => l.id === Number(req.params.id));
  if (!logItem) return sendErr(res, 'Audit record not found.', 404);
  const note = sanitizeText(req.body?.note || '', 500);
  if (!note) return sendErr(res, 'Annotation note is required.', 400);
  const ann = {
    id: db.counters.auditAnnotation++,
    audit_log_id: logItem.id,
    actor_id: req.user.id,
    actor_name: req.user.full_name,
    note,
    redacted: Boolean(req.body?.redact),
    created_at: new Date().toISOString()
  };
  db.audit_annotations.unshift(ann);
  persistCmsState();
  recordSystemActivity({ actorId: req.user.id, actorName: req.user.full_name, actorRole: 'ADMIN', eventType: 'AUDIT_ANNOTATED', summary: `Added compliance note on audit #${logItem.id}` });
  return sendOk(res, 'Audit annotation recorded (original event preserved immutably).', { annotation: ann }, 201);
});

export default router;
