import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.TGI_SKIP_AUTO_LISTEN = '1';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'cms-state.json');
let hadStateBefore = false;
let stateBackup = null;

const { app, httpServer } = await import('../server.js');
const { db } = await import('../src/db.js');
const { signSessionToken } = await import('../src/security.js');

let baseUrl = '';

describe('Static Asset Versioning, Security Headers, Health & TGIApi Contracts', () => {
  before(async () => {
    hadStateBefore = fs.existsSync(STATE_FILE);
    if (hadStateBefore) stateBackup = fs.readFileSync(STATE_FILE);
    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => httpServer.close(resolve));
    if (hadStateBefore && stateBackup) {
      fs.writeFileSync(STATE_FILE, stateBackup);
    } else if (!hadStateBefore && fs.existsSync(STATE_FILE)) {
      fs.unlinkSync(STATE_FILE);
    }
  });

  test('GET /health and /ready return operational JSON responses', async () => {
    const hRes = await fetch(`${baseUrl}/health`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.status, 'ok');
    assert.equal(hJson.service, 'the-grapes-institute');

    const rRes = await fetch(`${baseUrl}/ready`);
    assert.equal(rRes.status, 200);
    const rJson = await rRes.json();
    assert.equal(rJson.ready, true);
    assert.ok(['JSON_FILE_STORE', 'MYSQL_AND_JSON'].includes(rJson.storage_mode));
  });

  test('HTML pages send Cache-Control: no-store and deterministic ?v= asset hashes', async () => {
    const pages = [
      '/home/Home.html',
      '/home-mobile/HomeMobile.html',
      '/admin-dashboard/AdminDashboard.html',
      '/admin-dashboard-mobile/AdminDashboardMobile.html',
      '/student-dashboard/StudentDashboard.html',
      '/agent-dashboard/AgentDashboard.html'
    ];
    for (const p of pages) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
      const cc = res.headers.get('cache-control') || '';
      assert.match(cc, /no-store/i, `Expected no-store Cache-Control on ${p}`);
      const html = await res.text();
      assert.match(html, /\/assets\/js\/api-client\.js\?v=[a-f0-9]{8}/, `Expected hashed api-client.js on ${p}`);
      assert.match(html, /\/assets\/js\/tgi-recruitment-hero-media\.js\?v=[a-f0-9]{8}/, `Expected hashed recruitment-hero-media.js on ${p}`);
    }
  });

  test('Private upload prefix prv_ is blocked from public /uploads/ static route', async () => {
    const res = await fetch(`${baseUrl}/uploads/prv_secret_lecture.mp4`);
    assert.equal(res.status, 403);
  });

  test('All window.TGIApi.* calls in public/ exist in api-client.js including previously missing admin functions', () => {
    const apiClientPath = path.resolve(process.cwd(), 'public/assets/js/api-client.js');
    const apiSrc = fs.readFileSync(apiClientPath, 'utf8');
    const requiredMethods = [
      'adminCreatePromotion',
      'adminUpdateApiConfig',
      'adminVerifySmtp',
      'adminArchivePromotion',
      'adminRestorePromotion',
      'adminGetEmailDiagnostics',
      'getPublicHero',
      'adminGetHero',
      'getAccessibleMediaLibrary',
      'getMediaComments',
      'postMediaComment',
      'rateMediaItem',
      'adminGetRecruitmentOverview',
      'applyPublicOrStudentJob'
    ];
    for (const m of requiredMethods) {
      assert.ok(apiSrc.includes(m), `api-client.js missing method ${m}`);
    }
  });

  test('/api/v1/admin/profile supports GET, PATCH, POST, and POST + X-HTTP-Method-Override: PATCH', async () => {
    const token = signSessionToken({ uid: 1, role: 'ADMIN' });
    const origName = db.users.find((u) => u.id === 1)?.full_name || 'M Awais (Principal Admin)';

    const getRes = await fetch(`${baseUrl}/api/v1/admin/profile`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(getRes.status, 200);

    const patchRes = await fetch(`${baseUrl}/api/v1/admin/profile`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({ short_bio: 'Updated via PATCH' })
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).data.profile.short_bio, 'Updated via PATCH');

    const postRes = await fetch(`${baseUrl}/api/v1/admin/profile`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({ short_bio: 'Updated via POST' })
    });
    assert.equal(postRes.status, 200);
    assert.equal((await postRes.json()).data.profile.short_bio, 'Updated via POST');

    const overrideRes = await fetch(`${baseUrl}/api/v1/admin/profile`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal',
        'X-HTTP-Method-Override': 'PATCH'
      },
      body: JSON.stringify({ full_name: origName, short_bio: 'Updated via header override' })
    });
    assert.equal(overrideRes.status, 200);
    assert.equal((await overrideRes.json()).data.profile.short_bio, 'Updated via header override');

    const queryOverrideRes = await fetch(`${baseUrl}/api/v1/admin/profile?_method=PATCH`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ full_name: origName, short_bio: 'Principal Administrator & Lead E-Commerce Mentor at The Grapes Institute, Mian Channu.' })
    });
    assert.equal(queryOverrideRes.status, 200);
    assert.equal(
      (await queryOverrideRes.json()).data.profile.short_bio,
      'Principal Administrator & Lead E-Commerce Mentor at The Grapes Institute, Mian Channu.'
    );
  });

  test('verifySameOriginMutation accepts comma-separated X-Forwarded-Host matching Origin', async () => {
    const token = signSessionToken({ uid: 1, role: 'ADMIN' });
    const res = await fetch(`${baseUrl}/api/v1/admin/profile?_method=PATCH`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Origin: 'https://thegrapesofficial.com',
        'X-Forwarded-Host': 'thegrapesofficial.com, 10.0.0.1'
      },
      body: JSON.stringify({ short_bio: 'Principal Administrator & Lead E-Commerce Mentor at The Grapes Institute, Mian Channu.' })
    });
    assert.equal(res.status, 200);
  });

  test('PATCH /api/v1/admin/lectures/:id updates ACL fields (not shadowed by duplicate route)', async () => {
    const token = signSessionToken({ uid: 1, role: 'ADMIN' });
    const targetLecture = (db.lectures || [])[0];
    assert.ok(targetLecture, 'Expected at least one seeded lecture');
    const prevScope = targetLecture.visibility_scope || 'ENROLLED_ONLY';
    const prevAllowRating = targetLecture.allow_rating;

    const res = await fetch(`${baseUrl}/api/v1/admin/lectures/${targetLecture.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        visibility_scope: 'ASSIGNED_ONLY',
        allow_rating: 0,
        watch_enabled: 1
      })
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.data.lecture.visibility_scope, 'ASSIGNED_ONLY');
    assert.equal(json.data.lecture.allow_rating, 0);

    // Restore original values
    const restoreRes = await fetch(`${baseUrl}/api/v1/admin/lectures/${targetLecture.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        visibility_scope: prevScope,
        allow_rating: prevAllowRating ?? 1,
        watch_enabled: 1
      })
    });
    assert.equal(restoreRes.status, 200);
  });

  test('Announcement bar edits and site-config topbar changes reflect immediately on public endpoints with no-store', async () => {
    const token = signSessionToken({ uid: 1, role: 'ADMIN' });
    const createRes = await fetch(`${baseUrl}/api/v1/admin/announcement-bars`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({
        title: 'Test Bar',
        message: 'Initial message',
        audiences: ['ALL'],
        page_scope: 'https://thegrapesofficial.com/home/Home.html'
      })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).data.bar;

    const editRes = await fetch(`${baseUrl}/api/v1/admin/announcement-bars/${created.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({
        title: 'Updated Bar',
        message: 'Live updated message on Home',
        bg_color: '#5C244E'
      })
    });
    assert.equal(editRes.status, 200);

    const campRes = await fetch(`${baseUrl}/api/v1/public/campaigns?page=/home/Home.html`);
    assert.equal(campRes.status, 200);
    assert.match(campRes.headers.get('cache-control') || '', /no-store/i);
    const campJson = await campRes.json();
    const matchedBar = (campJson.data?.announcement_bars || []).find((b) => b.id === created.id);
    assert.ok(matchedBar, 'Expected edited bar to appear on /home/Home.html');
    assert.equal(matchedBar.title, 'Updated Bar');
    assert.equal(matchedBar.message, 'Live updated message on Home');

    const prevNotice = db.site_config.topbar_notice_text || '';
    const cfgPatch = await fetch(`${baseUrl}/api/v1/admin/site-config`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({ topbar_notice_text: 'Live Topbar Flash Notice' })
    });
    assert.equal(cfgPatch.status, 200);

    const pubCfgRes = await fetch(`${baseUrl}/api/v1/public/site-config`);
    assert.equal(pubCfgRes.status, 200);
    assert.match(pubCfgRes.headers.get('cache-control') || '', /no-store/i);
    assert.equal((await pubCfgRes.json()).data?.site_config?.topbar_notice_text, 'Live Topbar Flash Notice');

    // Clean up test bar and restore topbar_notice_text
    await fetch(`${baseUrl}/api/v1/admin/announcement-bars/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'TGI-Portal' }
    });
    await fetch(`${baseUrl}/api/v1/admin/site-config`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({ topbar_notice_text: prevNotice })
    });
  });
});
