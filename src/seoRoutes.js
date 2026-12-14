import express from 'express';
import { db } from './db.js';
import { escapeXml } from './security.js';

const router = express.Router();

export function resolveOrigin(req) {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = (req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

const PUBLIC_SITEMAP_PAGES = [
  { loc: '/home/Home.html', mobile: '/home-mobile/HomeMobile.html', changefreq: 'daily', priority: '1.0' },
  { loc: '/about-faculty/AboutFaculty.html', mobile: '/about-faculty-mobile/AboutFacultyMobile.html', changefreq: 'weekly', priority: '0.9' },
  { loc: '/resources-faq-contact/ResourcesFaqContact.html', mobile: '/resources-faq-contact-mobile/ResourcesFaqContactMobile.html', changefreq: 'weekly', priority: '0.8' },
  { loc: '/certificate-verification/CertificateVerification.html', mobile: '/certificate-verification-mobile/CertificateVerificationMobile.html', changefreq: 'weekly', priority: '0.8' },
  { loc: '/legal/PrivacyPolicy.html', changefreq: 'monthly', priority: '0.5' },
  { loc: '/legal/Terms.html', changefreq: 'monthly', priority: '0.5' },
  { loc: '/legal/CookiePolicy.html', changefreq: 'monthly', priority: '0.5' },
  { loc: '/legal/PoliciesCentre.html', changefreq: 'weekly', priority: '0.7' }
];

// Google Search Console & Webmaster Crawling Directives
router.get('/robots.txt', (req, res) => {
  const origin = resolveOrigin(req);
  const lines = [
    '# The Grapes Institute of IT & E-Commerce — Crawling & Indexing Directives',
    'User-agent: *',
    'Allow: /home/',
    'Allow: /home-mobile/',
    'Allow: /about-faculty/',
    'Allow: /about-faculty-mobile/',
    'Allow: /resources-faq-contact/',
    'Allow: /resources-faq-contact-mobile/',
    'Allow: /certificate-verification/',
    'Allow: /certificate-verification-mobile/',
    'Allow: /legal/',
    'Allow: /llms.txt',
    'Allow: /business-profile.json',
    'Allow: /.well-known/ai-business-hub.json',
    'Allow: /ads.txt',
    'Disallow: /api/',
    'Disallow: /login/',
    'Disallow: /login-mobile/',
    'Disallow: /student-dashboard/',
    'Disallow: /student-dashboard-mobile/',
    'Disallow: /agent-dashboard/',
    'Disallow: /agent-dashboard-mobile/',
    'Disallow: /admin-dashboard/',
    'Disallow: /admin-dashboard-mobile/',
    'Disallow: /fee-checkout/',
    'Disallow: /fee-checkout-mobile/',
    '',
    'User-agent: Mediapartners-Google',
    'Allow: /',
    '',
    'User-agent: Google-InspectionTool',
    'Allow: /',
    '',
    `Sitemap: ${origin}/sitemap.xml`
  ];
  res.type('text/plain; charset=utf-8').send(lines.join('\n'));
});

// XML Sitemap for Google Search Console & Bing Webmaster Tools (with hreflang alternates)
router.get('/sitemap.xml', (req, res) => {
  const origin = resolveOrigin(req);
  const today = new Date().toISOString().slice(0, 10);
  const urlNodes = PUBLIC_SITEMAP_PAGES.map((page) => {
    const fullUrl = `${origin}${page.loc}`;
    const mobileLink = page.mobile
      ? `\n    <xhtml:link rel="alternate" media="only screen and (max-width: 640px)" href="${escapeXml(`${origin}${page.mobile}`)}" />`
      : '';
    return `  <url>
    <loc>${escapeXml(fullUrl)}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${page.changefreq}</changefreq>
    <priority>${page.priority}</priority>
    <xhtml:link rel="alternate" hreflang="en-PK" href="${escapeXml(fullUrl)}" />
    <xhtml:link rel="alternate" hreflang="ur-PK" href="${escapeXml(fullUrl)}" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(fullUrl)}" />${mobileLink}
  </url>`;
  }).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urlNodes}
</urlset>`;
  res.type('application/xml; charset=utf-8').send(xml);
});

// Google AdSense Authorized Digital Sellers (ads.txt)
router.get('/ads.txt', (_req, res) => {
  const pubId = (db.integrations.adsense_publisher_id || process.env.ADSENSE_PUBLISHER_ID || '').trim().replace(/^ca-/, '');
  if (pubId && /^pub-[0-9]{10,20}$/.test(pubId)) {
    return res
      .type('text/plain; charset=utf-8')
      .send(`google.com, ${pubId}, DIRECT, f08c47fec0942fa0\n`);
  }
  return res
    .type('text/plain; charset=utf-8')
    .send('# Google AdSense ads.txt\n# Configure Publisher ID in Admin Dashboard -> Google Site Kit & AdSense (or ADSENSE_PUBLISHER_ID env var).\n');
});

// Bing / IndexNow Webmaster Verification XML
router.get('/BingSiteAuth.xml', (_req, res) => {
  const code = (db.integrations.bing_site_verification || process.env.BING_SITE_VERIFICATION || '').trim();
  if (!code) return res.status(404).type('text/plain').send('BING_SITE_VERIFICATION not configured.');
  const xml = `<?xml version="1.0"?>\n<users>\n  <user>${escapeXml(code)}</user>\n</users>\n`;
  res.type('application/xml; charset=utf-8').send(xml);
});

// Dynamic IndexNow Key Verification File
router.get('/:key([A-Za-z0-9-]{8,128}).txt', (req, res, next) => {
  const configuredKey = (db.integrations.indexnow_key || '').trim();
  if (configuredKey && req.params.key === configuredKey) {
    return res.type('text/plain; charset=utf-8').send(configuredKey);
  }
  return next();
});

// AI Search / LLM Business Indexing Standard (llms.txt)
router.get('/llms.txt', (req, res) => {
  const origin = resolveOrigin(req);
  const cfg = db.site_config;
  const courseList = db.courses
    .filter((c) => c.is_active)
    .map((c) => {
      const pkgs = db.course_packages.filter((p) => p.course_id === c.id && p.is_active);
      const tierLine = pkgs.map((p) => `${p.tier_name} (Rs. ${p.fee_pkr})`).join(' | ');
      const benefits = Array.isArray(c.benefits) && c.benefits.length ? ` Benefits: ${c.benefits.join('; ')}.` : '';
      const who = c.target_audience ? ` For: ${c.target_audience}` : '';
      return `- **${c.title}** (${c.category_label}): ${c.description}${benefits}${who}${tierLine ? ` Tiers: ${tierLine}` : ''}`;
    })
    .join('\n');

  const socials = [
    cfg.social_youtube && `- YouTube: ${cfg.social_youtube}`,
    cfg.social_facebook && `- Facebook: ${cfg.social_facebook}`,
    cfg.social_instagram && `- Instagram: ${cfg.social_instagram}`,
    cfg.social_tiktok && `- TikTok: ${cfg.social_tiktok}`,
    cfg.social_linkedin && `- LinkedIn: ${cfg.social_linkedin}`,
    cfg.social_x && `- X/Twitter: ${cfg.social_x}`
  ].filter(Boolean).join('\n');

  const md = `# ${cfg.brand_title} (${cfg.brand_subtitle})

> ${cfg.footer_about_text}

## Core Pages
- [Home & Course Catalogue](${origin}/home/Home.html)
- [About, Faculty & Scholarships](${origin}/about-faculty/AboutFaculty.html)
- [Resources, FAQ & Contact](${origin}/resources-faq-contact/ResourcesFaqContact.html)
- [Public Certificate Verification](${origin}/certificate-verification/CertificateVerification.html)
- [Admissions & Identity Registration](${origin}/admissions-registration/AdmissionsRegistration.html)
- [Privacy Policy](${origin}/legal/PrivacyPolicy.html)
- [Terms & Conditions](${origin}/legal/Terms.html)

## Campus & Contacts
- Location: ${cfg.topbar_address}
- Contacts: ${cfg.topbar_phone_primary}, ${cfg.topbar_phone_secondary}
- Email: ${cfg.topbar_email}
- Study Modes: ${cfg.topbar_schedule_text}
${socials ? `\n## Social & Official Channels\n${socials}\n` : ''}
## ${db.courses.filter((c) => c.is_active).length} Accredited Training Programs
${courseList}
`;
  res.type('text/markdown; charset=utf-8').send(md);
});

// AI Business Hub & Structured Directory Feed
function buildBusinessProfile(req) {
  const origin = resolveOrigin(req);
  const cfg = db.site_config;
  const sameAs = [
    `${origin}/home/Home.html`,
    `${origin}/about-faculty/AboutFaculty.html`,
    cfg.social_youtube,
    cfg.social_facebook,
    cfg.social_instagram,
    cfg.social_tiktok,
    cfg.social_linkedin,
    cfg.social_x
  ].filter(Boolean);
  const logoAbs = cfg.logo_url
    ? (cfg.logo_url.startsWith('/') ? `${origin}${cfg.logo_url}` : cfg.logo_url)
    : undefined;
  return {
    '@context': 'https://schema.org',
    '@type': ['EducationalOrganization', 'LocalBusiness'],
    name: `${cfg.brand_title} — IT & E-Commerce`,
    alternateName: 'دی گریپس انسٹی ٹیوٹ آف آئی ٹی اینڈ ای کامرس',
    url: `${origin}/home/Home.html`,
    ...(logoAbs ? { logo: logoAbs } : {}),
    description: cfg.footer_about_text,
    email: cfg.topbar_email,
    openingHours: db.integrations.google_business_hours || 'Mon-Sat 09:00-21:00',
    address: {
      '@type': 'PostalAddress',
      streetAddress: cfg.topbar_address,
      addressLocality: 'Mian Channu',
      addressRegion: 'Punjab',
      addressCountry: 'PK'
    },
    areaServed: ['Mian Channu', 'Khanewal', 'Punjab', 'Pakistan', 'Global Online'],
    availableLanguage: ['English', 'Urdu'],
    contactPoint: [
      { '@type': 'ContactPoint', telephone: cfg.topbar_phone_primary, contactType: 'admissions' },
      { '@type': 'ContactPoint', telephone: cfg.topbar_phone_secondary, contactType: 'academic support' }
    ],
    sameAs,
    hasOfferCatalog: {
      '@type': 'OfferCatalog',
      name: `${db.courses.filter((c) => c.is_active).length} Practical IT & E-Commerce Training Programs`,
      itemListElement: db.courses
        .filter((c) => c.is_active)
        .map((c, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': 'Course',
            name: c.title,
            description: c.description,
            audience: c.target_audience ? { '@type': 'EducationalAudience', audienceType: c.target_audience } : undefined,
            provider: {
              '@type': 'EducationalOrganization',
              name: cfg.brand_title
            }
          }
        }))
    }
  };
}

router.get('/business-profile.json', (req, res) => {
  res.json(buildBusinessProfile(req));
});

router.get('/.well-known/ai-business-hub.json', (req, res) => {
  res.json(buildBusinessProfile(req));
});

// Web App Manifest
router.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json; charset=utf-8').json({
    name: 'The Grapes Institute of IT & E-Commerce',
    short_name: 'The Grapes Institute',
    description: 'Practical IT, E-Commerce & Software Training in Mian Channu (Online & Physical Batches).',
    start_url: '/home/Home.html',
    display: 'standalone',
    background_color: '#FAF9F6',
    theme_color: '#14213D',
    lang: 'en-PK'
  });
});

export default router;
