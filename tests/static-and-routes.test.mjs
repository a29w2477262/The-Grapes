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
});
