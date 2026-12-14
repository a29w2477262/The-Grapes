import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  db,
  buildSnapshotPayload,
  applySnapshotToDb,
  persistCmsState,
  appendAuditLog,
  recordSystemActivity
} from './db.js';
import { getMysqlPool, getMysqlStatus } from './mysqlAdapter.js';
import { runPendingMigrations, getSchemaInspectionSummary } from './migrationManager.js';
import { sha256, safeResolveInDir, sanitizeText } from './security.js';

const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
const BACKUPS_DIR = path.join(STORAGE_ROOT, 'backups');
const UPDATES_DIR = path.join(STORAGE_ROOT, 'updates');
const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');

function ensureStorageDirs() {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  fs.mkdirSync(UPDATES_DIR, { recursive: true });
}

function getAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
    return String(pkg.version || '1.0.0');
  } catch {
    return '1.0.0';
  }
}

function escapeSqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '0';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

export async function generateSqlDump(tables = []) {
  const pool = getMysqlPool();
  const lines = [
    '-- The Grapes Institute Safe Additive SQL Export',
    `-- Generated At: ${new Date().toISOString()}`,
    '-- Zero destructive DROP TABLE / TRUNCATE statements included',
    'SET NAMES utf8mb4;',
    'SET FOREIGN_KEY_CHECKS = 0;',
    ''
  ];

  if (pool) {
    const schemaInfo = await getSchemaInspectionSummary();
    const targetTables = tables.length
      ? schemaInfo.live_mysql_tables.map((t) => t.table_name).filter((t) => tables.includes(t))
      : schemaInfo.live_mysql_tables.map((t) => t.table_name);

    for (const tbl of targetTables) {
      if (!/^[A-Za-z0-9_]+$/.test(tbl)) continue;
      try {
        const [createRows] = await pool.query(`SHOW CREATE TABLE \`${tbl}\``);
        if (createRows?.[0]?.['Create Table']) {
          const ddl = String(createRows[0]['Create Table']).replace(/^CREATE TABLE/i, 'CREATE TABLE IF NOT EXISTS');
          lines.push(`${ddl};`, '');
        }
        const [rows] = await pool.query(`SELECT * FROM \`${tbl}\` LIMIT 5000`);
        if (Array.isArray(rows) && rows.length) {
          const cols = Object.keys(rows[0]).map((c) => `\`${c}\``).join(', ');
          for (const row of rows) {
            const vals = Object.values(row).map(escapeSqlValue).join(', ');
            lines.push(`INSERT IGNORE INTO \`${tbl}\` (${cols}) VALUES (${vals});`);
          }
          lines.push('');
        }
      } catch {
        lines.push(`-- Skipped table ${tbl} due to query error`, '');
      }
    }
  } else {
    const snap = buildSnapshotPayload();
    lines.push('-- JSON-Store Additive Snapshot Backup Marker');
    lines.push('CREATE TABLE IF NOT EXISTS tgi_runtime_snapshot (id TINYINT UNSIGNED PRIMARY KEY DEFAULT 1, state_json LONGTEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;');
    if (tables.length) {
      const partial = {};
      for (const k of tables) {
        if (snap[k] !== undefined) partial[k] = snap[k];
      }
      lines.push(`-- Selected tables: ${tables.join(', ')}`);
      lines.push(`INSERT INTO tgi_runtime_snapshot (id, state_json) VALUES (1, ${escapeSqlValue(JSON.stringify(partial))}) ON DUPLICATE KEY UPDATE state_json = VALUES(state_json);`);
    } else {
      lines.push(`INSERT INTO tgi_runtime_snapshot (id, state_json) VALUES (1, ${escapeSqlValue(JSON.stringify(snap))}) ON DUPLICATE KEY UPDATE state_json = VALUES(state_json);`);
    }
  }

  lines.push('SET FOREIGN_KEY_CHECKS = 1;', '');
  return lines.join('\n');
}

function addDirectoryToZip(zip, absDir, zipPrefix, { excludeNames = new Set() } = {}) {
  if (!fs.existsSync(absDir)) return;
  const items = fs.readdirSync(absDir, { withFileTypes: true });
  for (const item of items) {
    if (excludeNames.has(item.name)) continue;
    const full = path.join(absDir, item.name);
    const entryDir = zipPrefix ? `${zipPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      addDirectoryToZip(zip, full, entryDir, { excludeNames });
    } else if (item.isFile()) {
      zip.addLocalFile(full, zipPrefix || undefined);
    }
  }
}

function enforceBackupRetention() {
  const maxKeep = Math.max(2, Math.min(100, Number(db.backup_schedule?.retention_count || 10)));
  const active = (db.backup_history || []).filter((b) => b.status !== 'DELETED');
  const scheduledOrAuto = active.filter((b) => b.trigger_type === 'SCHEDULED');
  if (scheduledOrAuto.length <= maxKeep) return;
  const toPrune = scheduledOrAuto.slice(maxKeep);
  for (const item of toPrune) {
    const filePath = safeResolveInDir(BACKUPS_DIR, item.file_name);
    if (filePath && fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch {}
    }
    item.status = 'DELETED';
  }
}

export async function createBackup({
  scope = 'FULL',
  format = 'zip',
  tables = [],
  trigger = 'MANUAL',
  actorId = 1,
  note = ''
} = {}) {
  ensureStorageDirs();
  const validScopes = ['FULL', 'DATABASE', 'SELECTIVE', 'FILES_COMPLETE', 'FILES_APP', 'FILES_UPLOADS', 'CONFIG'];
  const normScope = validScopes.includes(String(scope).toUpperCase()) ? String(scope).toUpperCase() : 'FULL';
  const validFormats = ['json', 'sql', 'zip'];
  const normFormat = validFormats.includes(String(format).toLowerCase()) ? String(format).toLowerCase() : 'zip';
  const normTrigger = ['MANUAL', 'PRE_UPDATE', 'PRE_RESTORE', 'SCHEDULED'].includes(String(trigger).toUpperCase())
    ? String(trigger).toUpperCase()
    : 'MANUAL';

  const id = db.counters.backup++;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupCode = `BKP-${1000 + id}`;
  const cleanTables = Array.isArray(tables) ? tables.map((t) => sanitizeText(t, 64)).filter(Boolean) : [];
  const fileExt = normScope.startsWith('FILES_') || normScope === 'FULL' ? 'zip' : normFormat;
  const fileName = `tgi_${normScope.toLowerCase()}_${stamp}_${backupCode}.${fileExt}`;
  const outPath = safeResolveInDir(BACKUPS_DIR, fileName);

  const snapshot = buildSnapshotPayload();
  let dbJsonPayload = snapshot;
  if (normScope === 'SELECTIVE' && cleanTables.length > 0) {
    dbJsonPayload = {};
    for (const t of cleanTables) {
      if (snapshot[t] !== undefined) dbJsonPayload[t] = snapshot[t];
    }
  } else if (normScope === 'CONFIG') {
    dbJsonPayload = {
      system_settings: snapshot.system_settings,
      site_config: snapshot.site_config,
      integrations: snapshot.integrations,
      otp_settings: snapshot.otp_settings,
      dashboard_configs: snapshot.dashboard_configs,
      admin_roles: snapshot.admin_roles,
      email_settings_meta: {
        provider: snapshot.email_settings?.provider || 'NONE',
        smtp_host: snapshot.email_settings?.smtp_host || '',
        smtp_port: snapshot.email_settings?.smtp_port || 587,
        sender_email: snapshot.email_settings?.sender_email || ''
      }
    };
  }

  let outBuffer;
  if (fileExt === 'json') {
    outBuffer = Buffer.from(JSON.stringify({ meta: { backup_code: backupCode, scope: normScope, app_version: getAppVersion(), created_at: new Date().toISOString() }, data: dbJsonPayload }, null, 2), 'utf8');
    fs.writeFileSync(outPath, outBuffer);
  } else if (fileExt === 'sql') {
    const sqlText = await generateSqlDump(normScope === 'SELECTIVE' ? cleanTables : []);
    outBuffer = Buffer.from(sqlText, 'utf8');
    fs.writeFileSync(outPath, outBuffer);
  } else {
    const zip = new AdmZip();
    const manifest = {
      backup_code: backupCode,
      scope: normScope,
      trigger: normTrigger,
      app_version: getAppVersion(),
      created_at: new Date().toISOString(),
      tables: cleanTables
    };
    zip.addFile('backup-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

    if (['FULL', 'DATABASE', 'SELECTIVE', 'CONFIG'].includes(normScope)) {
      zip.addFile('database/snapshot.json', Buffer.from(JSON.stringify(dbJsonPayload, null, 2), 'utf8'));
      const sqlText = await generateSqlDump(normScope === 'SELECTIVE' ? cleanTables : []);
      zip.addFile('database/dump.sql', Buffer.from(sqlText, 'utf8'));
    }

    const rootDir = process.cwd();
    const excludeRoot = new Set(['node_modules', '.git', 'storage', 'the-grapes-institute-hostinger.zip']);
    if (normScope === 'FULL' || normScope === 'FILES_COMPLETE' || normScope === 'FILES_APP') {
      for (const relDir of ['src', 'public', 'migrations']) {
        addDirectoryToZip(zip, path.join(rootDir, relDir), `app/${relDir}`, { excludeNames: excludeRoot });
      }
      for (const rootFile of ['server.js', 'package.json', '.env.example', 'database.sql']) {
        const rfPath = path.join(rootDir, rootFile);
        if (fs.existsSync(rfPath)) zip.addLocalFile(rfPath, 'app');
      }
    }

    if (normScope === 'FULL' || normScope === 'FILES_COMPLETE' || normScope === 'FILES_UPLOADS') {
      addDirectoryToZip(zip, UPLOADS_DIR, 'uploads');
    }

    if (normScope === 'CONFIG') {
      const envEx = path.join(rootDir, '.env.example');
      if (fs.existsSync(envEx)) zip.addLocalFile(envEx, 'config');
    }

    zip.writeZip(outPath);
    outBuffer = fs.readFileSync(outPath);
  }

  const checksum = sha256(outBuffer);
  const record = {
    id,
    backup_code: backupCode,
    scope: normScope,
    format: fileExt,
    trigger_type: normTrigger,
    file_name: fileName,
    size_bytes: outBuffer.length,
    checksum,
    tables: cleanTables,
    note: sanitizeText(note, 240),
    status: 'READY',
    created_by: actorId || 1,
    created_at: new Date().toISOString()
  };
  db.backup_history.unshift(record);
  enforceBackupRetention();

  appendAuditLog({
    actorId: actorId || 1,
    action: 'BACKUP_CREATED',
    targetTable: 'backup_history',
    targetId: backupCode,
    details: { scope: normScope, format: fileExt, size_bytes: outBuffer.length },
    ipAddress: 'system'
  });
  recordSystemActivity({
    actorId: actorId || 1,
    actorName: 'Backup Engine',
    actorRole: 'ADMIN',
    eventType: 'BACKUP_CREATED',
    summary: `Created ${normScope} (${fileExt.toUpperCase()}) backup ${backupCode} — ${(outBuffer.length / 1024).toFixed(1)} KB`
  });
  persistCmsState();
  return record;
}

export function getBackupDownloadPath(backupId) {
  const rec = (db.backup_history || []).find((b) => (b.id === Number(backupId) || b.backup_code === String(backupId)) && b.status !== 'DELETED');
  if (!rec) return null;
  const safePath = safeResolveInDir(BACKUPS_DIR, rec.file_name);
  if (!safePath || !fs.existsSync(safePath)) return null;
  return { record: rec, filePath: safePath };
}

export function verifyBackupIntegrity(backupId) {
  const rec = (db.backup_history || []).find((b) => b.id === Number(backupId) || b.backup_code === String(backupId));
  if (!rec || rec.status === 'DELETED') {
    throw new Error('Backup record not found.');
  }
  const safePath = safeResolveInDir(BACKUPS_DIR, rec.file_name);
  if (!safePath || !fs.existsSync(safePath)) {
    rec.status = 'CORRUPTED';
    persistCmsState();
    throw new Error('Backup archive missing from secure storage directory.');
  }
  const actualChecksum = sha256(fs.readFileSync(safePath));
  const ok = actualChecksum === rec.checksum;
  rec.status = ok ? 'VERIFIED' : 'CORRUPTED';
  rec.last_verified_at = new Date().toISOString();
  persistCmsState();
  return { valid: ok, expected_checksum: rec.checksum, actual_checksum: actualChecksum, record: rec };
}

export function deleteBackupRecord(backupId, { confirm = false, actorId = 1 } = {}) {
  if (!confirm) {
    throw new Error('Explicit delete confirmation is required before removing a backup.');
  }
  const rec = (db.backup_history || []).find((b) => b.id === Number(backupId) || b.backup_code === String(backupId));
  if (!rec || rec.status === 'DELETED') {
    throw new Error('Backup not found.');
  }
  const safePath = safeResolveInDir(BACKUPS_DIR, rec.file_name);
  if (safePath && fs.existsSync(safePath)) {
    fs.unlinkSync(safePath);
  }
  rec.status = 'DELETED';
  appendAuditLog({
    actorId: actorId || 1,
    action: 'BACKUP_DELETED',
    targetTable: 'backup_history',
    targetId: rec.backup_code,
    details: { file_name: rec.file_name },
    ipAddress: 'system'
  });
  persistCmsState();
  return rec;
}

export async function restoreFromBackup({ backupId, confirmRestore = false, restoreMode = 'MERGE_ADDITIVE', actorId = 1 } = {}) {
  if (!confirmRestore) {
    throw new Error('Explicit restore confirmation is required. A fresh safety backup will be generated automatically first.');
  }
  const found = getBackupDownloadPath(backupId);
  if (!found) {
    throw new Error('Backup file not found in secure storage.');
  }
  const integrity = verifyBackupIntegrity(backupId);
  if (!integrity.valid) {
    throw new Error('Backup checksum verification failed. Restore aborted to protect live data.');
  }

  // Mandatory fresh safety backup before any restore mutates live state
  const preRestoreBackup = await createBackup({
    scope: 'FULL',
    format: 'zip',
    trigger: 'PRE_RESTORE',
    actorId,
    note: `Safety snapshot before restoring ${found.record.backup_code}`
  });

  let restoredSummary = { tables_restored: 0, files_restored: 0, mode: restoreMode };
  if (found.record.format === 'json') {
    const parsed = JSON.parse(fs.readFileSync(found.filePath, 'utf8'));
    const snap = parsed?.data || parsed;
    if (snap && typeof snap === 'object') {
      if (restoreMode === 'MERGE_ADDITIVE') {
        const current = buildSnapshotPayload();
        const merged = { ...current };
        if (Array.isArray(snap.users)) {
          const seenEmails = new Set((current.users || []).map((u) => u.email.toLowerCase()));
          merged.users = [...(current.users || [])];
          for (const u of snap.users) {
            if (u?.email && !seenEmails.has(u.email.toLowerCase())) {
              merged.users.push(u);
              seenEmails.add(u.email.toLowerCase());
            }
          }
        }
        applySnapshotToDb(merged);
      } else {
        applySnapshotToDb(snap);
      }
      restoredSummary.tables_restored = Object.keys(snap).length;
    }
  } else if (found.record.format === 'zip') {
    const zip = new AdmZip(found.filePath);
    const snapEntry = zip.getEntry('database/snapshot.json');
    if (snapEntry) {
      const snap = JSON.parse(snapEntry.getData().toString('utf8'));
      if (restoreMode === 'EXACT_SNAPSHOT') {
        applySnapshotToDb(snap);
      } else {
        const current = buildSnapshotPayload();
        const merged = { ...current };
        for (const [k, v] of Object.entries(snap)) {
          if (Array.isArray(v) && Array.isArray(current[k])) {
            const byId = new Map(current[k].map((item) => [item?.id, item]));
            for (const row of v) {
              if (row && row.id !== undefined && !byId.has(row.id)) byId.set(row.id, row);
            }
            merged[k] = Array.from(byId.values());
          }
        }
        applySnapshotToDb(merged);
      }
      restoredSummary.tables_restored = Object.keys(snap || {}).length;
    }

    // Restore uploads safely without removing existing files or overwriting .env
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      if (entry.entryName.startsWith('uploads/')) {
        const relName = entry.entryName.slice('uploads/'.length);
        const safeDest = safeResolveInDir(UPLOADS_DIR, path.basename(relName));
        if (safeDest && (!fs.existsSync(safeDest) || restoreMode === 'EXACT_SNAPSHOT')) {
          fs.mkdirSync(UPLOADS_DIR, { recursive: true });
          fs.writeFileSync(safeDest, entry.getData());
          restoredSummary.files_restored += 1;
        }
      }
    }
  } else {
    throw new Error('Raw .sql backups are intended for phpMyAdmin/MySQL CLI import so running transactions remain safe.');
  }

  persistCmsState();
  appendAuditLog({
    actorId: actorId || 1,
    action: 'BACKUP_RESTORED',
    targetTable: 'backup_history',
    targetId: found.record.backup_code,
    details: { safety_backup: preRestoreBackup.backup_code, ...restoredSummary },
    ipAddress: 'system'
  });
  recordSystemActivity({
    actorId: actorId || 1,
    actorName: 'Backup Engine',
    actorRole: 'ADMIN',
    eventType: 'BACKUP_RESTORED',
    summary: `Restored ${found.record.backup_code} (${restoreMode}) with safety backup ${preRestoreBackup.backup_code}`
  });

  return {
    restored_from: found.record.backup_code,
    safety_backup: preRestoreBackup,
    summary: restoredSummary
  };
}

// ── 6-STAGE SAFE WEBSITE UPDATE & HOSTINGER DEPLOYMENT ENGINE ───────────────
let stagedUpdateState = {
  update_code: null,
  stage: 'IDLE', // IDLE | PRECHECK_OK | BACKED_UP | STAGED | MIGRATED | VERIFIED | ACTIVATED | ROLLED_BACK
  pre_backup_id: null,
  staging_dir: null,
  target_version: null,
  files_count: 0,
  safe_files: [],
  protected_skipped: [],
  manifest: null,
  last_health: null
};

const PROTECTED_PATHS = [
  '.env',
  '.env.local',
  '.env.production',
  'data/cms-state.json',
  'data/uploads',
  'storage'
];

function isProtectedTarget(relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return PROTECTED_PATHS.some((p) => norm === p || norm.startsWith(`${p}/`));
}

export async function runUpdatePrecheck() {
  ensureStorageDirs();
  const mysql = getMysqlStatus();
  const schema = await getSchemaInspectionSummary();
  const dataWritable = (() => {
    try {
      fs.mkdirSync(path.resolve(process.cwd(), 'data'), { recursive: true });
      const probe = path.resolve(process.cwd(), 'data', '.write-probe');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return true;
    } catch {
      return false;
    }
  })();

  const result = {
    current_version: getAppVersion(),
    node_version: process.version,
    mysql_configured: mysql.configured,
    mysql_connected: mysql.connected,
    storage_engine: schema.storage_engine,
    pending_migrations: schema.pending_count,
    data_writable: dataWritable,
    storage_writable: fs.existsSync(BACKUPS_DIR),
    maintenance_enabled: Boolean(db.maintenance_mode?.enabled),
    ready_for_update: dataWritable && fs.existsSync(BACKUPS_DIR),
    checked_at: new Date().toISOString()
  };

  if (stagedUpdateState.stage === 'IDLE') stagedUpdateState.stage = 'PRECHECK_OK';
  return { precheck: result, workflow: stagedUpdateState };
}

export async function createPreUpdateBackup({ actorId = 1 } = {}) {
  const bkp = await createBackup({
    scope: 'FULL',
    format: 'zip',
    trigger: 'PRE_UPDATE',
    actorId,
    note: `Mandatory pre-update checkpoint before upgrade from v${getAppVersion()}`
  });
  stagedUpdateState.pre_backup_id = bkp.id;
  stagedUpdateState.stage = 'BACKED_UP';
  return { backup: bkp, workflow: stagedUpdateState };
}

export function stageUpdatePackage({ fileName = 'update.zip', contentBase64 = '', targetVersion = '', actorId = 1 } = {}) {
  ensureStorageDirs();
  if (!stagedUpdateState.pre_backup_id) {
    throw new Error('Mandatory Step 2 required: Please create a Pre-Update Full Backup before staging an update package.');
  }
  if (!contentBase64 || typeof contentBase64 !== 'string') {
    throw new Error('Please upload a valid .zip update package.');
  }
  const cleanB64 = contentBase64.includes('base64,') ? contentBase64.split('base64,')[1] : contentBase64;
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('Uploaded file is not a valid ZIP archive.');
  }
  if (buf.length > 50 * 1024 * 1024) {
    throw new Error('Update package exceeds maximum 50MB staging limit.');
  }

  const updateId = db.counters.updateLog++;
  const updateCode = `UPD-${1000 + updateId}`;
  const stageDir = path.join(UPDATES_DIR, updateCode);
  fs.mkdirSync(stageDir, { recursive: true });

  const zipPath = path.join(stageDir, 'package.zip');
  fs.writeFileSync(zipPath, buf);

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  const safeFiles = [];
  const protectedSkipped = [];
  let manifest = null;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const rawName = String(entry.entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rawName || rawName.includes('..') || path.isAbsolute(rawName)) {
      throw new Error(`Security rejection: Update ZIP contains unsafe path traversal entry (${rawName}).`);
    }
    const cleanRel = rawName.startsWith('app/') ? rawName.slice(4) : rawName;
    if (cleanRel === 'update-manifest.json') {
      try { manifest = JSON.parse(entry.getData().toString('utf8')); } catch {}
    }
    if (isProtectedTarget(cleanRel)) {
      protectedSkipped.push(cleanRel);
      continue;
    }
    const destInStage = path.resolve(stageDir, 'files', cleanRel);
    if (!destInStage.startsWith(path.resolve(stageDir, 'files') + path.sep)) {
      throw new Error(`Invalid entry path: ${cleanRel}`);
    }
    fs.mkdirSync(path.dirname(destInStage), { recursive: true });
    fs.writeFileSync(destInStage, entry.getData());
    safeFiles.push(cleanRel);
  }

  const resolvedVersion = sanitizeText(targetVersion || manifest?.version || 'staged', 40);
  stagedUpdateState = {
    ...stagedUpdateState,
    update_code: updateCode,
    stage: 'STAGED',
    staging_dir: stageDir,
    target_version: resolvedVersion,
    files_count: safeFiles.length,
    safe_files: safeFiles.slice(0, 120),
    protected_skipped: protectedSkipped,
    manifest,
    source_file: sanitizeText(fileName, 120),
    checksum: sha256(buf)
  };

  db.system_update_logs.unshift({
    id: updateId,
    update_code: updateCode,
    target_version: resolvedVersion,
    stage: 'STAGE',
    status: 'STAGED',
    pre_backup_id: stagedUpdateState.pre_backup_id,
    manifest: manifest || { files_count: safeFiles.length },
    summary: `Staged ${safeFiles.length} update files (${protectedSkipped.length} protected paths preserved).`,
    actor_id: actorId || 1,
    created_at: new Date().toISOString()
  });
  persistCmsState();
  return stagedUpdateState;
}

export async function runUpdateMigrationStage({ actorId = 1 } = {}) {
  const mig = await runPendingMigrations({ dryRun: false, actorId });
  if (stagedUpdateState.stage === 'STAGED' || stagedUpdateState.stage === 'BACKED_UP') {
    stagedUpdateState.stage = 'MIGRATED';
  }
  return { migration_result: mig, workflow: stagedUpdateState };
}

export async function runUpdateHealthCheck() {
  const schema = await getSchemaInspectionSummary();
  const keyFiles = ['server.js', 'src/db.js', 'src/apiRoutes.js', 'public/home/Home.html', 'public/admin-dashboard/AdminDashboard.html'];
  const missingFiles = keyFiles.filter((f) => !fs.existsSync(path.resolve(process.cwd(), f)));
  const snap = buildSnapshotPayload();
  const health = {
    healthy: missingFiles.length === 0 && schema.pending_count === 0 && Array.isArray(snap.users) && snap.users.length > 0,
    missing_core_files: missingFiles,
    pending_migrations: schema.pending_count,
    users_count: (snap.users || []).length,
    courses_count: (snap.courses || []).length,
    checked_at: new Date().toISOString()
  };
  stagedUpdateState.last_health = health;
  if (health.healthy && stagedUpdateState.stage !== 'IDLE') {
    stagedUpdateState.stage = 'VERIFIED';
  }
  return { health, workflow: stagedUpdateState };
}

export async function activateStagedUpdate({ actorId = 1 } = {}) {
  if (!stagedUpdateState.staging_dir || !['STAGED', 'MIGRATED', 'VERIFIED'].includes(stagedUpdateState.stage)) {
    throw new Error('No validated update package is currently staged.');
  }
  const filesRoot = path.join(stagedUpdateState.staging_dir, 'files');
  let copied = 0;
  if (fs.existsSync(filesRoot)) {
    const walk = (dir, relBase = '') => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        const src = path.join(dir, ent.name);
        if (isProtectedTarget(rel)) continue;
        if (ent.isDirectory()) {
          walk(src, rel);
        } else if (ent.isFile()) {
          const dest = path.resolve(process.cwd(), rel);
          if (!dest.startsWith(process.cwd() + path.sep)) continue;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          copied += 1;
        }
      }
    };
    walk(filesRoot);
  }

  db.system_update_logs.unshift({
    id: db.counters.updateLog++,
    update_code: stagedUpdateState.update_code || `UPD-${1000 + db.counters.updateLog}`,
    target_version: stagedUpdateState.target_version || getAppVersion(),
    stage: 'ACTIVATE',
    status: 'ACTIVATED',
    pre_backup_id: stagedUpdateState.pre_backup_id,
    manifest: stagedUpdateState.manifest,
    summary: `Activated update (${copied} files applied; .env, uploads, and live data preserved).`,
    actor_id: actorId || 1,
    created_at: new Date().toISOString()
  });

  stagedUpdateState.stage = 'ACTIVATED';
  persistCmsState();
  return { files_applied: copied, workflow: stagedUpdateState };
}

export async function rollbackLastUpdate({ confirmRollback = false, actorId = 1 } = {}) {
  if (!confirmRollback) {
    throw new Error('Explicit rollback confirmation is required.');
  }
  const targetBackupId = stagedUpdateState.pre_backup_id
    || (db.backup_history || []).find((b) => b.trigger_type === 'PRE_UPDATE' && b.status !== 'DELETED')?.id;
  if (!targetBackupId) {
    throw new Error('No pre-update backup snapshot found to roll back to.');
  }
  const restored = await restoreFromBackup({
    backupId: targetBackupId,
    confirmRestore: true,
    restoreMode: 'EXACT_SNAPSHOT',
    actorId
  });
  db.system_update_logs.unshift({
    id: db.counters.updateLog++,
    update_code: `RBK-${1000 + db.counters.updateLog}`,
    target_version: getAppVersion(),
    stage: 'ROLLBACK',
    status: 'ROLLED_BACK',
    pre_backup_id: targetBackupId,
    manifest: null,
    summary: `Rolled back cleanly to pre-update backup ${restored.restored_from}.`,
    actor_id: actorId || 1,
    created_at: new Date().toISOString()
  });
  stagedUpdateState.stage = 'ROLLED_BACK';
  persistCmsState();
  return { restored, workflow: stagedUpdateState };
}

export function getUpdateCenterStatus() {
  ensureStorageDirs();
  return {
    app_version: getAppVersion(),
    maintenance_mode: db.maintenance_mode,
    workflow: stagedUpdateState,
    recent_updates: (db.system_update_logs || []).slice(0, 30),
    protected_paths: PROTECTED_PATHS
  };
}

let backupSchedulerTimer = null;
export function startBackupScheduler() {
  if (backupSchedulerTimer) return;
  backupSchedulerTimer = setInterval(async () => {
    try {
      const sched = db.backup_schedule;
      if (!sched || !sched.enabled) return;
      const now = Date.now();
      const last = sched.last_run_at ? Date.parse(sched.last_run_at) : 0;
      const intervalMs = sched.frequency === 'MONTHLY'
        ? 30 * 86400_000
        : sched.frequency === 'WEEKLY'
          ? 7 * 86400_000
          : 86400_000;
      if (now - last < intervalMs) return;

      const scope = sched.include_db && sched.include_files
        ? 'FULL'
        : sched.include_db
          ? 'DATABASE'
          : 'FILES_UPLOADS';
      await createBackup({ scope, format: scope === 'DATABASE' ? 'json' : 'zip', trigger: 'SCHEDULED', actorId: 1 });
      sched.last_run_at = new Date(now).toISOString();
      sched.next_run_at = new Date(now + intervalMs).toISOString();
      persistCmsState();
    } catch {
      // Do not crash background scheduler
    }
  }, 15 * 60 * 1000);
}
