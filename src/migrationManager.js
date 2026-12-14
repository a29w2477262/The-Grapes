import fs from 'node:fs';
import path from 'node:path';
import { db, persistCmsState, recordSystemActivity, appendAuditLog } from './db.js';
import { getMysqlPool, getMysqlStatus } from './mysqlAdapter.js';
import { sha256, safeResolveInDir } from './security.js';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

const FORBIDDEN_DESTRUCTIVE_SQL = [
  /\bDROP\s+DATABASE\b/i,
  /\bDROP\s+SCHEMA\b/i,
  /\bDROP\s+TABLE\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bTRUNCATE\b/i
];

function splitSqlStatements(sqlText) {
  const cleaned = String(sqlText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  const statements = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const prev = i > 0 ? cleaned[i - 1] : '';
    if (ch === '\'' && !inDouble && prev !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    if (ch === ';' && !inSingle && !inDouble) {
      const trimmed = cur.trim();
      if (trimmed) statements.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) statements.push(tail);
  return statements;
}

export function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  const entries = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  return entries.map((fileName) => {
    const fullPath = safeResolveInDir(MIGRATIONS_DIR, fileName);
    const content = fullPath ? fs.readFileSync(fullPath, 'utf8') : '';
    const version = fileName.replace(/\.sql$/i, '');
    const checksum = sha256(content);
    const statements = splitSqlStatements(content);
    const unsafeMatches = [];
    for (const st of statements) {
      for (const rx of FORBIDDEN_DESTRUCTIVE_SQL) {
        if (rx.test(st)) unsafeMatches.push(st.slice(0, 80));
      }
    }
    return {
      file_name: fileName,
      version,
      checksum,
      statement_count: statements.length,
      is_additive_safe: unsafeMatches.length === 0,
      unsafe_matches: unsafeMatches,
      statements
    };
  });
}

export async function getSchemaInspectionSummary() {
  const mysql = getMysqlStatus();
  const files = listMigrationFiles();
  const appliedMap = new Map((db.schema_migrations || []).map((m) => [m.version, m]));

  const migrations = files.map((f) => {
    const rec = appliedMap.get(f.version);
    return {
      version: f.version,
      file_name: f.file_name,
      checksum: f.checksum,
      statement_count: f.statement_count,
      is_additive_safe: f.is_additive_safe,
      applied: Boolean(rec && rec.status === 'APPLIED'),
      applied_at: rec?.applied_at || null,
      checksum_changed: Boolean(rec && rec.checksum && !String(rec.checksum).startsWith('baseline-') && rec.checksum !== f.checksum)
    };
  });

  const pool = getMysqlPool();
  let liveMysqlTables = [];
  if (pool && mysql.database) {
    try {
      const [rows] = await pool.query(
        `SELECT TABLE_NAME AS table_name, TABLE_ROWS AS estimated_rows, ENGINE AS engine
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ?
         ORDER BY TABLE_NAME ASC`,
        [mysql.database]
      );
      liveMysqlTables = Array.isArray(rows) ? rows : [];
    } catch {
      liveMysqlTables = [];
    }
  }

  const jsonCollections = [
    { table_name: 'users', rows: (db.users || []).length },
    { table_name: 'courses', rows: (db.courses || []).length },
    { table_name: 'course_packages', rows: (db.course_packages || []).length },
    { table_name: 'enrollments', rows: (db.enrollments || []).length },
    { table_name: 'transactions', rows: (db.transactions || []).length },
    { table_name: 'wallet_ledger', rows: (db.wallet_ledger || []).length },
    { table_name: 'services_catalog', rows: (db.services_catalog || []).length },
    { table_name: 'service_subscriptions', rows: (db.service_subscriptions || []).length },
    { table_name: 'announcement_bars', rows: (db.announcement_bars || []).length },
    { table_name: 'promotions', rows: (db.promotions || []).length },
    { table_name: 'popup_messages', rows: (db.popup_messages || []).length },
    { table_name: 'api_keys', rows: (db.api_keys || []).length },
    { table_name: 'backup_history', rows: (db.backup_history || []).length }
  ];

  return {
    storage_engine: mysql.connected ? 'MYSQL_AND_JSON_SYNC' : 'JSON_FILE_STORE',
    mysql,
    pending_count: migrations.filter((m) => !m.applied).length,
    applied_count: migrations.filter((m) => m.applied).length,
    migrations,
    migration_history: (db.schema_migrations || []).slice(0, 50),
    live_mysql_tables: liveMysqlTables,
    json_collections: jsonCollections
  };
}

export async function runPendingMigrations({ dryRun = false, actorId = 1 } = {}) {
  const files = listMigrationFiles();
  const appliedVersions = new Set(
    (db.schema_migrations || []).filter((m) => m.status === 'APPLIED').map((m) => m.version)
  );
  const pending = files.filter((f) => !appliedVersions.has(f.version));

  for (const mf of pending) {
    if (!mf.is_additive_safe) {
      throw new Error(`Migration ${mf.file_name} blocked: contains destructive SQL (${mf.unsafe_matches[0]}). Only additive migrations are allowed.`);
    }
  }

  if (dryRun) {
    return {
      dry_run: true,
      pending_versions: pending.map((p) => p.version),
      executed: [],
      mode: getMysqlPool() ? 'MYSQL' : 'JSON_STORE'
    };
  }

  const pool = getMysqlPool();
  const executed = [];

  for (const mf of pending) {
    const startMs = Date.now();
    try {
      if (pool) {
        const conn = await pool.getConnection();
        try {
          for (const stmt of mf.statements) {
            await conn.query(stmt);
          }
        } finally {
          conn.release();
        }
      }

      const durationMs = Math.max(1, Date.now() - startMs);
      const rec = {
        id: db.counters.migration++,
        version: mf.version,
        name: mf.file_name,
        checksum: mf.checksum,
        status: 'APPLIED',
        duration_ms: durationMs,
        applied_by: actorId || 1,
        applied_at: new Date().toISOString()
      };
      db.schema_migrations.push(rec);

      if (pool) {
        try {
          await pool.query(
            `INSERT INTO schema_migrations (version, name, checksum, status, duration_ms, applied_by)
             VALUES (?, ?, ?, 'APPLIED', ?, ?)
             ON DUPLICATE KEY UPDATE checksum = VALUES(checksum), status = 'APPLIED', duration_ms = VALUES(duration_ms)`,
            [rec.version, rec.name, rec.checksum, rec.duration_ms, rec.applied_by]
          );
        } catch {}
      }

      executed.push(rec);
    } catch (err) {
      const failRec = {
        id: db.counters.migration++,
        version: mf.version,
        name: mf.file_name,
        checksum: mf.checksum,
        status: 'FAILED',
        duration_ms: Math.max(1, Date.now() - startMs),
        applied_by: actorId || 1,
        error: err.message,
        applied_at: new Date().toISOString()
      };
      db.schema_migrations.push(failRec);
      persistCmsState();
      throw new Error(`Migration ${mf.file_name} failed cleanly without deleting existing data: ${err.message}`);
    }
  }

  if (executed.length > 0) {
    appendAuditLog({
      actorId: actorId || 1,
      action: 'MIGRATIONS_APPLIED',
      targetTable: 'schema_migrations',
      targetId: executed.map((e) => e.version).join(','),
      details: { count: executed.length },
      ipAddress: 'system'
    });
    recordSystemActivity({
      actorId: actorId || 1,
      actorName: 'Migration Manager',
      actorRole: 'ADMIN',
      eventType: 'MIGRATION_EXECUTED',
      summary: `Applied ${executed.length} additive schema migration(s): ${executed.map((e) => e.version).join(', ')}`
    });
    persistCmsState();
  }

  return {
    dry_run: false,
    pending_versions: [],
    executed,
    mode: pool ? 'MYSQL' : 'JSON_STORE'
  };
}
