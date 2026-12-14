import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.TGI_SKIP_AUTO_LISTEN = '1';
process.env.SETTINGS_ENCRYPTION_KEY = 'PrimaryTestEncryptionKey_2026_Secure!';
process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS = '';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'cms-state.json');
let hadStateBefore = false;
let stateBackup = null;

const { httpServer } = await import('../server.js');
const { db } = await import('../src/db.js');
const {
  encryptSecret,
  decryptSecretDetailed,
  signSessionToken,
  verifyMagicBytesForExt
} = await import('../src/security.js');
const {
  updateEmailSettings,
  getPublicEmailSettings,
  buildSmtpTransport,
  classifySmtpError
} = await import('../src/emailOtpService.js');

let baseUrl = '';
let tempAdminId = null;
let subAdminToken = '';
let superAdminToken = '';

describe('Security, Credential Encryption, SMTP Presets & RBAC Enforcement', () => {
  before(async () => {
    hadStateBefore = fs.existsSync(STATE_FILE);
    if (hadStateBefore) stateBackup = fs.readFileSync(STATE_FILE);

    const origKey = process.env.SETTINGS_ENCRYPTION_KEY;
    assert.ok(origKey.length >= 16);

    superAdminToken = signSessionToken({ uid: 1, role: 'ADMIN' });

    // Create temporary sub-admin with limited role (FINANCE_AUDITOR -> lacks email_otp & promotions)
    const now = new Date().toISOString();
    tempAdminId = db.counters.user++;
    db.users.push({
      id: tempAdminId,
      static_id: `TGI-ADM-TEST-${tempAdminId}`,
      role: 'ADMIN',
      admin_role_key: 'FINANCE_AUDITOR',
      full_name: 'Audit SubAdmin Test',
      email: `audit.sub.${tempAdminId}@thegrapesofficial.com`,
      status: 'ACTIVE',
      created_at: now,
      updated_at: now
    });
    subAdminToken = signSessionToken({ uid: tempAdminId, role: 'ADMIN' });

    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    db.users = db.users.filter((u) => u.id !== tempAdminId);
    await new Promise((resolve) => httpServer.close(resolve));
    if (hadStateBefore && stateBackup) {
      fs.writeFileSync(STATE_FILE, stateBackup);
    } else if (!hadStateBefore && fs.existsSync(STATE_FILE)) {
      fs.unlinkSync(STATE_FILE);
    }
  });

  test('AES-256-GCM encrypts to enc:v2: and seamlessly migrates legacy key ciphertext', () => {
    const originalEnv = process.env.SETTINGS_ENCRYPTION_KEY;
    const legacyKey = 'OldHostingerSecretKey_2025_Legacy!';

    process.env.SETTINGS_ENCRYPTION_KEY = legacyKey;
    const cipherOld = encryptSecret('HostingerMailSecret#99');
    assert.match(cipherOld, /^enc:v2:/);

    // Rotate primary key while keeping old key in LEGACY_SETTINGS_ENCRYPTION_KEYS
    process.env.SETTINGS_ENCRYPTION_KEY = 'NewPrimaryRotatedKey_2026_Strong!';
    process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS = legacyKey;

    const det = decryptSecretDetailed(cipherOld);
    assert.equal(det.ok, true);
    assert.equal(det.value, 'HostingerMailSecret#99');
    assert.equal(det.needsReencrypt, true);

    // Clear decryption fail diagnostic when wrong key
    process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS = '';
    const bad = decryptSecretDetailed(cipherOld);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'KEY_MISMATCH');

    process.env.SETTINGS_ENCRYPTION_KEY = originalEnv;
    process.env.LEGACY_SETTINGS_ENCRYPTION_KEYS = '';
  });

  test('Hostinger & Titan SMTP presets, password retention, and explicit clear work cleanly', () => {
    const savedHostinger = updateEmailSettings({
      provider: 'HOSTINGER',
      smtp_host: 'smtp.hostinger.com',
      smtp_port: 465,
      encryption: 'TLS',
      smtp_user: 'noreply@thegrapesofficial.com',
      smtp_pass: 'SuperSecretMailPass!1',
      sender_name: 'The Grapes Official',
      sender_email: 'noreply@thegrapesofficial.com'
    }, 1);

    assert.equal(savedHostinger.provider, 'HOSTINGER');
    assert.equal(savedHostinger.smtp_host, 'smtp.hostinger.com');
    assert.equal(savedHostinger.smtp_port, 465);
    assert.equal(savedHostinger.has_smtp_pass, true);
    assert.equal(savedHostinger.decryption_ok, true);
    assert.equal(savedHostinger.password_status, 'UPDATED');
    assert.equal(savedHostinger.health_code, 'CONFIGURED_UNVERIFIED');

    // Update sender_name without re-entering password -> password RETAINED
    const retained = updateEmailSettings({
      provider: 'TITAN',
      smtp_host: 'smtp.titan.email',
      smtp_port: 587,
      encryption: 'STARTTLS',
      smtp_pass: '',
      sender_name: 'The Grapes Admissions'
    }, 1);
    assert.equal(retained.provider, 'TITAN');
    assert.equal(retained.smtp_host, 'smtp.titan.email');
    assert.equal(retained.smtp_port, 587);
    assert.equal(retained.has_smtp_pass, true);
    assert.equal(retained.decryption_ok, true);
    assert.equal(retained.password_status, 'RETAINED');

    const transportBuild = buildSmtpTransport();
    assert.ok(transportBuild.transporter, 'Expected valid nodemailer transporter from retained encrypted password');

    // Explicit clear wipes stored secret
    const cleared = updateEmailSettings({ clear_password: true }, 1);
    assert.equal(cleared.has_smtp_pass, false);
    assert.equal(cleared.password_status, 'CLEARED');
    assert.equal(cleared.health_code, 'NOT_CONFIGURED');

    const diag535 = classifySmtpError({ responseCode: 535, message: '535 5.7.8 Authentication failed' });
    assert.equal(diag535.category, 'AUTH_FAILED');
    const diagDns = classifySmtpError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND smtp.bad' });
    assert.equal(diagDns.category, 'DNS_FAILED');
    const diagTls = classifySmtpError({ message: 'wrong version number TLS handshake' });
    assert.equal(diagTls.category, 'TLS_ERROR');
  });

  test('RBAC blocks unauthenticated and unauthorized sub-admin access while allowing Super Admin', async () => {
    const anonRes = await fetch(`${baseUrl}/api/v1/admin/email-settings/diagnostics`);
    assert.equal(anonRes.status, 401);

    const subDiag = await fetch(`${baseUrl}/api/v1/admin/email-settings/diagnostics`, {
      headers: { Authorization: `Bearer ${subAdminToken}` }
    });
    assert.equal(subDiag.status, 403);

    const subPromo = await fetch(`${baseUrl}/api/v1/admin/promotions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${subAdminToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'TGI-Portal'
      },
      body: JSON.stringify({ promo_code: 'UNAUTH', title: 'Blocked' })
    });
    assert.equal(subPromo.status, 403);

    const superDiag = await fetch(`${baseUrl}/api/v1/admin/email-settings/diagnostics`, {
      headers: { Authorization: `Bearer ${superAdminToken}` }
    });
    assert.equal(superDiag.status, 200);
    const diagJson = await superDiag.json();
    assert.equal(diagJson.success, true);
    assert.ok(diagJson.data.encryption_status);
  });

  test('Magic-byte upload validator blocks forged SVG/HTML scripts disguised as PNG', () => {
    const forged = verifyMagicBytesForExt('.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    assert.equal(forged.valid, false);

    const validPng = verifyMagicBytesForExt('.png', Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00]));
    assert.equal(validPng.valid, true);

    const validMp4 = verifyMagicBytesForExt('.mp4', Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D]));
    assert.equal(validMp4.valid, true);
  });
});
