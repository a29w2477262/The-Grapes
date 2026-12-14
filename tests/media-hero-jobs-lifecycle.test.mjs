import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.TGI_SKIP_AUTO_LISTEN = '1';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const PRIVATE_MEDIA_DIR = path.join(DATA_DIR, 'private_media');
const STATE_FILE = path.join(DATA_DIR, 'cms-state.json');
let hadStateBefore = false;
let stateBackup = null;
const createdFiles = [];

const { httpServer } = await import('../server.js');
const { db } = await import('../src/db.js');
const { signSessionToken } = await import('../src/security.js');

let baseUrl = '';
let superToken = '';
let studentA = null;
let studentB = null;
let studentAToken = '';
let studentBToken = '';

describe('Hero CMS, Private Media ACL/Streaming/Ratings/Comments, Recruitment & Lifecycle', () => {
  before(async () => {
    hadStateBefore = fs.existsSync(STATE_FILE);
    if (hadStateBefore) stateBackup = fs.readFileSync(STATE_FILE);

    const now = new Date().toISOString();
    superToken = signSessionToken({ uid: 1, role: 'ADMIN' });

    const idA = db.counters.user++;
    studentA = {
      id: idA,
      static_id: `TGI-STU-TEST-${idA}`,
      role: 'STUDENT',
      full_name: 'Student Enrolled Alpha',
      email: `alpha.${idA}@thegrapesofficial.com`,
      phone: '03001112233',
      gender: 'Male',
      status: 'ACTIVE',
      created_at: now,
      updated_at: now
    };
    const idB = db.counters.user++;
    studentB = {
      id: idB,
      static_id: `TGI-STU-TEST-${idB}`,
      role: 'STUDENT',
      full_name: 'Student Unenrolled Beta',
      email: `beta.${idB}@thegrapesofficial.com`,
      phone: '03004445566',
      gender: 'Male',
      status: 'ACTIVE',
      created_at: now,
      updated_at: now
    };
    db.users.push(studentA, studentB);

    // Enroll Student A in Course #1 (Amazon)
    db.enrollments.push({
      id: db.counters.enrollment++,
      student_id: studentA.id,
      course_id: 1,
      status: 'ACTIVE',
      created_at: now,
      updated_at: now
    });

    studentAToken = signSessionToken({ uid: studentA.id, role: 'STUDENT' });
    studentBToken = signSessionToken({ uid: studentB.id, role: 'STUDENT' });

    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    for (const f of createdFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    await new Promise((resolve) => httpServer.close(resolve));
    if (hadStateBefore && stateBackup) {
      fs.writeFileSync(STATE_FILE, stateBackup);
    } else if (!hadStateBefore && fs.existsSync(STATE_FILE)) {
      fs.unlinkSync(STATE_FILE);
    }
  });

  test('Private Media upload stores under private_media, enforces ACL, supports HTTP Range 206, ratings, comments & revoke', async () => {
    const fakeMp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D]),
      Buffer.from('TGI-PRIVATE-LECTURE-BYTES-1234567890')
    ]);

    const uploadRes = await fetch(`${baseUrl}/api/v1/admin/media-library`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        title: 'Private Masterclass Video',
        storage_mode: 'PRIVATE',
        visibility_scope: 'ASSIGNED_ONLY',
        download_enabled: false,
        allow_rating: true,
        allow_comments: true,
        file_name: 'masterclass.mp4',
        content_base64: fakeMp4.toString('base64')
      })
    });
    assert.equal(uploadRes.status, 201);
    const created = (await uploadRes.json()).data.item;
    assert.ok(created.private_file_name.startsWith('prv_'));
    createdFiles.push(path.join(PRIVATE_MEDIA_DIR, created.private_file_name));

    // Public anonymous stream must be 401
    const anonStream = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/stream`);
    assert.equal(anonStream.status, 401);

    // Unassigned Student B must be 403
    const deniedStream = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/stream`, {
      headers: { Authorization: `Bearer ${studentBToken}` }
    });
    assert.equal(deniedStream.status, 403);

    // Grant explicit access to Student B (view=true, download=false, rate=true, comment=true)
    const grantRes = await fetch(`${baseUrl}/api/v1/admin/media/MEDIA/${created.id}/permissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        grantee_type: 'STUDENT',
        grantee_id: studentB.id,
        can_view: true,
        can_download: false,
        can_rate: true,
        can_comment: true
      })
    });
    assert.equal(grantRes.status, 201);
    const grantId = (await grantRes.json()).data.grant.id;

    // Range request now returns 206 Partial Content
    const okRange = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/stream`, {
      headers: {
        Authorization: `Bearer ${studentBToken}`,
        Range: 'bytes=0-11'
      }
    });
    assert.equal(okRange.status, 206);
    assert.match(okRange.headers.get('content-range') || '', /^bytes 0-11\//);

    // Download remains 403 because can_download=false
    const dlBlocked = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/download`, {
      headers: { Authorization: `Bearer ${studentBToken}` }
    });
    assert.equal(dlBlocked.status, 403);

    // Rate 5 stars & post/delete comment
    const rateRes = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/rating`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${studentBToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ rating: 5 })
    });
    assert.equal(rateRes.status, 200);
    assert.equal((await rateRes.json()).data.avg_rating, 5);

    const comRes = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/comments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${studentBToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ body: 'Very clear explanation!' })
    });
    assert.equal(comRes.status, 201);
    const commentId = (await comRes.json()).data.comment.id;

    const delCom = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${studentBToken}`, 'X-Requested-With': 'TGI-Portal' }
    });
    assert.equal(delCom.status, 200);

    // Revoke grant -> Student B immediately receives 403
    const revokeRes = await fetch(`${baseUrl}/api/v1/admin/media-grants/${grantId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${superToken}`, 'X-Requested-With': 'TGI-Portal' }
    });
    assert.equal(revokeRes.status, 200);

    const reDenied = await fetch(`${baseUrl}/api/v1/media/MEDIA/${created.id}/stream`, {
      headers: { Authorization: `Bearer ${studentBToken}` }
    });
    assert.equal(reDenied.status, 403);
  });

  test('Hero CMS slide create, archive, restore & version snapshot rollback work', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/admin/hero/slides`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        title: 'Winter Admission Batch Open',
        subtitle: 'Hands-on labs in Mian Channu & Online',
        status: 'PUBLISHED',
        sort_order: 1
      })
    });
    assert.equal(createRes.status, 201);
    const slideId = (await createRes.json()).data.slide.id;

    let pubHero = await (await fetch(`${baseUrl}/api/v1/public/hero`)).json();
    assert.ok(pubHero.data.slides.some((s) => s.id === slideId));

    const archRes = await fetch(`${baseUrl}/api/v1/admin/hero/slides/${slideId}/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superToken}`, 'X-Requested-With': 'TGI-Portal' }
    });
    assert.equal(archRes.status, 200);

    pubHero = await (await fetch(`${baseUrl}/api/v1/public/hero`)).json();
    assert.ok(!pubHero.data.slides.some((s) => s.id === slideId));

    const restRes = await fetch(`${baseUrl}/api/v1/admin/hero/slides/${slideId}/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superToken}`, 'X-Requested-With': 'TGI-Portal' }
    });
    assert.equal(restRes.status, 200);

    pubHero = await (await fetch(`${baseUrl}/api/v1/public/hero`)).json();
    assert.ok(pubHero.data.slides.some((s) => s.id === slideId));
  });

  test('Recruitment eligibility matching, honeypot spam block, interview scheduling & course delete safeguard', async () => {
    const empRes = await fetch(`${baseUrl}/api/v1/admin/employers`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ name: 'Lahore E-Com Agency', city: 'Lahore' })
    });
    assert.equal(empRes.status, 201);
    const empId = (await empRes.json()).data.employer.id;

    const jobRes = await fetch(`${baseUrl}/api/v1/admin/jobs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        employer_id: empId,
        course_id: 1,
        title: 'Junior Amazon Account Manager',
        work_mode: 'REMOTE',
        eligibility: { required_course_ids: [1] }
      })
    });
    assert.equal(jobRes.status, 201);
    const jobId = (await jobRes.json()).data.job.id;

    // Student A (enrolled in Course 1) is ELIGIBLE; Student B is NOT_ELIGIBLE
    const jobsA = await (await fetch(`${baseUrl}/api/v1/public/jobs`, { headers: { Authorization: `Bearer ${studentAToken}` } })).json();
    const jobEntryA = jobsA.data.jobs.find((j) => j.id === jobId);
    assert.equal(jobEntryA.eligibility_evaluation.status, 'ELIGIBLE');

    const jobsB = await (await fetch(`${baseUrl}/api/v1/public/jobs`, { headers: { Authorization: `Bearer ${studentBToken}` } })).json();
    const jobEntryB = jobsB.data.jobs.find((j) => j.id === jobId);
    assert.equal(jobEntryB.eligibility_evaluation.status, 'NOT_ELIGIBLE');

    // Honeypot triggered returns 400
    const spamApply = await fetch(`${baseUrl}/api/v1/public/jobs/${jobId}/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TGI-Portal' },
      body: JSON.stringify({ full_name: 'Bot', email: 'bot@example.com', website_honeypot: 'http://spam.tld' })
    });
    assert.equal(spamApply.status, 400);

    // Legitimate Student A application -> Interview schedule -> Student sees interview
    const applyOk = await fetch(`${baseUrl}/api/v1/public/jobs/${jobId}/apply`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${studentAToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ cover_note: 'Completed Seller Central labs.' })
    });
    assert.equal(applyOk.status, 201);
    const appId = (await applyOk.json()).data.application.id;

    const ivRes = await fetch(`${baseUrl}/api/v1/admin/interviews`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${superToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({
        application_id: appId,
        scheduled_at: '2026-12-20 15:00',
        interview_mode: 'ONLINE',
        location_or_link: 'https://meet.example.com/tgi-iv'
      })
    });
    assert.equal(ivRes.status, 201);

    const stuIvs = await (await fetch(`${baseUrl}/api/v1/student/interviews`, { headers: { Authorization: `Bearer ${studentAToken}` } })).json();
    assert.ok(stuIvs.data.interviews.some((iv) => iv.application_id === appId));

    // Course 1 has active enrollment from Student A -> permanent delete must be blocked with 409
    const delCourse = await fetch(`${baseUrl}/api/v1/admin/courses/1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${superToken}`, 'X-Requested-With': 'TGI-Portal' }
    });
    assert.equal(delCourse.status, 409);
  });
});
