import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import apiRoutes from './src/apiRoutes.js';
import packRoutes from './src/packRoutes.js';
import teacherHealthRoutes from './src/teacherHealthRoutes.js';
import billingRoutes from './src/billingRoutes.js';
import chatSupportRoutes from './src/chatSupportRoutes.js';
import platformControlRoutes from './src/platformControlRoutes.js';
import mobileApiRoutes from './src/mobileApiRoutes.js';
import heroMediaJobsRoutes from './src/heroMediaJobsRoutes.js';
import realtimeRouter, { attachRealtimeServer } from './src/realtimeHub.js';
import seoRoutes, { resolveOrigin } from './src/seoRoutes.js';
import { db, applySnapshotToDb, findUserById } from './src/db.js';
import { initMysqlAdapter, getMysqlStatus } from './src/mysqlAdapter.js';
import { startBackgroundBillingScheduler } from './src/billingEngine.js';
import { startBackupScheduler } from './src/backupUpdateService.js';
import {
  escapeXml,
  parseCookies,
  safeResolveInDir,
  sanitizeCss,
  sha256,
  UPLOAD_MIME_BY_EXT,
  verifySessionToken,
  getEncryptionKeyStatus
} from './src/security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = http.createServer(app);
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const PRIVATE_MEDIA_DIR = path.resolve(process.cwd(), 'data', 'private_media');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PRIVATE_MEDIA_DIR, { recursive: true });

// Compute deterministic content-hash cache busters for /assets/js/*.js
const jsAssetHashCache = new Map();
function getJsAssetVersion(relAssetPath) {
  const cleanRel = String(relAssetPath || '').replace(/^\/+/, '');
  const diskPath = path.resolve(PUBLIC_DIR, cleanRel);
  if (!diskPath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(diskPath)) {
    return 'v4';
  }
  const stat = fs.statSync(diskPath);
  const cached = jsAssetHashCache.get(cleanRel);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.hash;
  }
  const hash = sha256(fs.readFileSync(diskPath)).slice(0, 8);
  jsAssetHashCache.set(cleanRel, { mtimeMs: stat.mtimeMs, hash });
  return hash;
}

// Required behind Hostinger / AI Studio reverse proxy for Secure cookies & origin checks
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '60mb' }));

// Assign per-request trace ID and CORS support for custom domain / preview origins
const CONFIGURED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
if (process.env.APP_URL) {
  CONFIGURED_ORIGINS.add(String(process.env.APP_URL).trim().replace(/\/+$/, ''));
}

app.use((req, res, next) => {
  const reqId = req.get('x-request-id') || crypto.randomBytes(6).toString('hex');
  req.id = reqId;
  res.setHeader('X-Request-Id', reqId);

  const origin = req.get('origin');
  const fwdHost = String(req.get('x-forwarded-host') || '').split(',')[0].trim().toLowerCase();
  const rawHost = String(req.get('host') || '').split(',')[0].trim().toLowerCase();
  let allowCors = false;
  if (origin && (fwdHost || rawHost)) {
    try {
      const originObj = new URL(origin);
      const oHost = originObj.host.toLowerCase();
      if ((fwdHost && oHost === fwdHost) || (rawHost && oHost === rawHost) || CONFIGURED_ORIGINS.has(origin.replace(/\/+$/, ''))) {
        allowCors = true;
      }
    } catch {}
  }
  if (allowCors && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-HTTP-Method-Override, X-API-Key, X-Device-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

// Support proxy-safe method override for hosts/WAFs that block PATCH/PUT/DELETE
app.use('/api/v1', (req, _res, next) => {
  if (req.method === 'POST') {
    const override = String(req.get('x-http-method-override') || req.query?._method || '').trim().toUpperCase();
    if (override === 'PATCH' || override === 'PUT' || override === 'DELETE') {
      req.method = override;
    }
  }
  next();
});

// Security headers (iframe-compatible: never emit X-Frame-Options)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Safe static serving ONLY for public admin-uploaded marketing media, logos, and profile images (never private_media!)
app.get('/uploads/:filename', (req, res) => {
  const baseName = path.basename(String(req.params.filename || ''));
  if (baseName.startsWith('prv_')) {
    return res.status(403).type('text/plain').send('Private media must be streamed through authorized endpoint.');
  }
  const safePath = safeResolveInDir(UPLOADS_DIR, baseName);
  if (!safePath || !fs.existsSync(safePath)) {
    return res.status(404).type('text/plain').send('File not found.');
  }
  const ext = path.extname(safePath).toLowerCase();
  const meta = UPLOAD_MIME_BY_EXT[ext];
  if (!meta) {
    return res.status(403).type('text/plain').send('Unsupported file type.');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', meta.mime);
  res.setHeader(
    'Content-Disposition',
    `${meta.inline ? 'inline' : 'attachment'}; filename="${path.basename(safePath)}"`
  );
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.sendFile(safePath);
});

// Redirect root to main Home & Course Catalogue page
app.get('/', (_req, res) => {
  res.redirect(302, '/home/Home.html');
});

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'the-grapes-institute',
    uptime_sec: Math.round(process.uptime())
  });
});

app.get('/ready', (_req, res) => {
  const mysql = getMysqlStatus();
  const encStatus = getEncryptionKeyStatus();
  const storageWritable = fs.existsSync(path.resolve(process.cwd(), 'data'));
  const ready = Boolean(storageWritable && (!mysql.configured || mysql.connected));
  res.status(ready ? 200 : 503).json({
    ready,
    service: 'the-grapes-institute',
    storage_mode: mysql.connected ? 'MYSQL_AND_JSON' : 'JSON_FILE_STORE',
    mysql_connected: Boolean(mysql.connected),
    encryption_configured: !encStatus.ephemeral_fallback
  });
});

// SEO, AdSense ads.txt, Search Console sitemap/robots, Webmaster & AI Business Hub endpoints
app.use(seoRoutes);

// Maintenance mode guard on public/student/agent APIs (never locks out admins, auth, health, or campaign status)
app.use('/api/v1', (req, res, next) => {
  if (!db.maintenance_mode?.enabled) return next();
  const p = req.path || '';
  if (
    p.startsWith('/admin/')
    || p.startsWith('/auth/')
    || p.startsWith('/public/campaigns')
    || p.startsWith('/public/site-config')
    || p.startsWith('/public/hero')
    || p.startsWith('/realtime/')
  ) {
    return next();
  }
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies.tgi_session;
  if (!token) {
    const auth = req.get('authorization') || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  }
  const payload = verifySessionToken(token);
  const user = payload && payload.uid ? findUserById(payload.uid) : null;
  if (user && user.role === 'ADMIN' && user.status === 'ACTIVE') return next();
  return res.status(503).json({
    success: false,
    message: db.maintenance_mode?.message || 'Portal is temporarily in scheduled maintenance mode. Please retry shortly.',
    data: { maintenance_mode: db.maintenance_mode },
    errors: ['MAINTENANCE_MODE']
  });
});

// Backend REST API & Real-Time SSE/Polling Endpoints
app.use('/api/v1', apiRoutes);
app.use('/api/v1', packRoutes);
app.use('/api/v1', teacherHealthRoutes);
app.use('/api/v1', billingRoutes);
app.use('/api/v1', chatSupportRoutes);
app.use('/api/v1', platformControlRoutes);
app.use('/api/v1', mobileApiRoutes);
app.use('/api/v1', heroMediaJobsRoutes);
app.use('/api/v1', realtimeRouter);

// Public HTML routes eligible for Search Console verification & AdSense publisher script (never private portals)
const PUBLIC_EDITORIAL_HTML = new Set([
  '/home/Home.html',
  '/home-mobile/HomeMobile.html',
  '/about-faculty/AboutFaculty.html',
  '/about-faculty-mobile/AboutFacultyMobile.html',
  '/resources-faq-contact/ResourcesFaqContact.html',
  '/resources-faq-contact-mobile/ResourcesFaqContactMobile.html',
  '/certificate-verification/CertificateVerification.html',
  '/certificate-verification-mobile/CertificateVerificationMobile.html',
  '/legal/PrivacyPolicy.html',
  '/legal/Terms.html',
  '/legal/CookiePolicy.html',
  '/legal/PoliciesCentre.html'
]);

app.get('/*.html', (req, res, next) => {
  const relPath = req.path.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, relPath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(resolved)) {
    return next();
  }

  let html = fs.readFileSync(resolved, 'utf8');
  const origin = resolveOrigin(req);
  const cfg = db.site_config;
  const canonicalOrigin = (cfg.seo_canonical_base || '').trim().replace(/\/+$/, '') || origin;

  // Inject dynamic canonical & og:url origin placeholder if present
  html = html.replace(/__APP_ORIGIN__/g, escapeXml(canonicalOrigin));

  const globalInjections = [];
  const safeCss = sanitizeCss(cfg.custom_css || '');
  if (safeCss) {
    globalInjections.push(`<style id="tgi-custom-css">\n${safeCss}\n</style>`);
  }

  if (PUBLIC_EDITORIAL_HTML.has(req.path)) {
    const injections = [...globalInjections];
    if ((req.path === '/home/Home.html' || req.path === '/home-mobile/HomeMobile.html') && cfg.seo_meta_title) {
      html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeXml(cfg.seo_meta_title)}</title>`);
    }
    if (cfg.seo_meta_keywords) {
      injections.push(`<meta name="keywords" content="${escapeXml(cfg.seo_meta_keywords)}" />`);
    }
    if (cfg.seo_meta_description && (req.path === '/home/Home.html' || req.path === '/home-mobile/HomeMobile.html')) {
      html = html.replace(
        /<meta name="description" content="[^"]*"\s*\/?>/i,
        `<meta name="description" content="${escapeXml(cfg.seo_meta_description)}" />`
      );
    }
    if (cfg.seo_robots) {
      html = html.replace(
        /<meta name="robots" content="[^"]*"\s*\/?>/i,
        `<meta name="robots" content="${escapeXml(cfg.seo_robots)}" />`
      );
    }
    if (cfg.seo_og_image || cfg.logo_url) {
      const ogImg = cfg.seo_og_image || cfg.logo_url;
      const absImg = ogImg.startsWith('/') ? `${canonicalOrigin}${ogImg}` : ogImg;
      if (/^https?:\/\//i.test(absImg)) {
        injections.push(`<meta property="og:image" content="${escapeXml(absImg)}" />`);
      }
    }
    if (cfg.custom_head_meta) {
      for (const line of String(cfg.custom_head_meta).split('\n').slice(0, 12)) {
        const m = line.trim().match(/^([A-Za-z0-9._:-]{2,64})\s*=\s*(.{1,255})$/);
        if (m) {
          injections.push(`<meta name="${escapeXml(m[1])}" content="${escapeXml(m[2].trim())}" />`);
        }
      }
    }

    const gsc = (db.integrations.google_site_verification || process.env.GOOGLE_SITE_VERIFICATION || '').trim();
    if (gsc && /^[A-Za-z0-9_-]{8,128}$/.test(gsc)) {
      injections.push(`<meta name="google-site-verification" content="${escapeXml(gsc)}" />`);
    }
    const bing = (db.integrations.bing_site_verification || process.env.BING_SITE_VERIFICATION || '').trim();
    if (bing && /^[A-Za-z0-9_-]{8,128}$/.test(bing)) {
      injections.push(`<meta name="msvalidate.01" content="${escapeXml(bing)}" />`);
    }
    const pubId = (db.integrations.adsense_publisher_id || process.env.ADSENSE_PUBLISHER_ID || '').trim().replace(/^ca-/, '');
    if (pubId && /^pub-[0-9]{10,20}$/.test(pubId)) {
      injections.push(`<meta name="google-adsense-account" content="ca-${escapeXml(pubId)}" />`);
      if (db.integrations.adsense_auto_ads || process.env.ADSENSE_PUBLISHER_ID) {
        injections.push(`<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-${escapeXml(pubId)}" crossorigin="anonymous"></script>`);
      }
    }
    const ga4 = (db.integrations.ga4_measurement_id || '').trim();
    if (db.integrations.ga4_enabled && /^G-[A-Z0-9]{6,16}$/.test(ga4)) {
      injections.push(`<script async src="https://www.googletagmanager.com/gtag/js?id=${escapeXml(ga4)}"></script>`);
      injections.push(`<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${escapeXml(ga4)}');</script>`);
    }
    const gtm = (db.integrations.gtm_container_id || '').trim();
    if (db.integrations.gtm_enabled && /^GTM-[A-Z0-9]{5,12}$/.test(gtm)) {
      injections.push(`<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${escapeXml(gtm)}');</script>`);
    }
    if (injections.length > 0) {
      html = html.replace('</head>', `  ${injections.join('\n  ')}\n</head>`);
    }
  } else if (globalInjections.length > 0) {
    html = html.replace('</head>', `  ${globalInjections.join('\n  ')}\n</head>`);
  }

  // Auto-inject core runtime modules if missing from static HTML
  const isAdminPage = req.path.includes('admin-dashboard');
  const scriptTags = [];
  if (!html.includes('tgi-realtime.js')) {
    scriptTags.push('<script src="/assets/js/tgi-realtime.js" defer></script>');
  }
  if (!isAdminPage && !html.includes('tgi-public-campaigns.js')) {
    scriptTags.push('<script src="/assets/js/tgi-public-campaigns.js" defer></script>');
  }
  if (!isAdminPage && !html.includes('tgi-portal-upgrades.js') && (req.path.includes('dashboard') || req.path.includes('Home'))) {
    scriptTags.push('<script src="/assets/js/tgi-portal-upgrades.js" defer></script>');
  }
  if (!html.includes('tgi-support-widget.js')) {
    scriptTags.push('<script src="/assets/js/tgi-support-widget.js" defer></script>');
  }
  if ((isAdminPage || req.path.includes('Home') || req.path.includes('student-dashboard') || req.path.includes('agent-dashboard')) && !html.includes('tgi-recruitment-hero-media.js')) {
    scriptTags.push('<script src="/assets/js/tgi-recruitment-hero-media.js" defer></script>');
  }
  if (isAdminPage && !html.includes('tgi-admin-control-center.js')) {
    scriptTags.push('<script src="/assets/js/tgi-admin-control-center.js" defer></script>');
  }
  if (scriptTags.length > 0 && html.includes('</body>')) {
    html = html.replace('</body>', `  ${scriptTags.join('\n  ')}\n</body>`);
  }

  // Deterministic content-hash versioning on ALL /assets/js/*.js tags to eliminate stale JS cache issues
  html = html.replace(
    /(<script[^>]+src=["'])(\/assets\/js\/[A-Za-z0-9._-]+\.js)(?:\?[^"']*)?(["'])/gi,
    (_full, prefix, assetPath, quote) => {
      const ver = getJsAssetVersion(assetPath);
      return `${prefix}${assetPath}?v=${ver}${quote}`;
    }
  );

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('text/html; charset=utf-8').send(html);
});

app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
  }
}));

// Global JSON API error handler (redacts sensitive stacks from client)
app.use((err, req, res, next) => {
  if (!err) return next();
  console.error(`[TGI Error] req=${req.id || '-'} ${req.method} ${req.originalUrl}: ${err.message}`);
  if (res.headersSent) return next(err);
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(err.status || 500).json({
      success: false,
      message: err.status && err.status < 500 ? err.message : 'Internal server error. Please retry.',
      data: { request_id: req.id },
      errors: [err.code || 'INTERNAL_ERROR']
    });
  }
  return res.status(err.status || 500).type('text/plain').send('Server error.');
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, message: 'API route not found.', data: { request_id: req.id }, errors: ['NOT_FOUND'] });
  }
  if (req.path.startsWith('/storage') || req.path.startsWith('/data')) {
    return res.status(404).type('text/plain').send('Not found.');
  }
  return res.redirect(302, '/home/Home.html');
});

async function startServer() {
  await initMysqlAdapter({
    onHydrateSnapshot: (snapshot) => applySnapshotToDb(snapshot)
  });
  attachRealtimeServer(httpServer);
  startBackgroundBillingScheduler();
  startBackupScheduler();
  httpServer.listen(PORT, HOST, () => {
    console.log(`The Grapes Institute server running on http://${HOST}:${PORT}`);
  });
}

if (process.env.TGI_SKIP_AUTO_LISTEN !== '1') {
  process.on('unhandledRejection', (reason) => {
    console.error('[TGI UnhandledRejection]', reason instanceof Error ? reason.message : String(reason));
  });
  process.on('uncaughtException', (err) => {
    console.error('[TGI UncaughtException]', err?.message || err);
  });
  startServer().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
  });
}

export { app, httpServer, startServer };
