import mysql from 'mysql2/promise';

let pool = null;
let mysqlReady = false;
let mysqlInitAttempted = false;

export function isMysqlConfigured() {
  return Boolean(
    process.env.DB_HOST &&
    process.env.DB_NAME &&
    process.env.DB_USER
  );
}

export function getMysqlStatus() {
  return {
    configured: isMysqlConfigured(),
    connected: mysqlReady,
    host: process.env.DB_HOST ? String(process.env.DB_HOST) : null,
    database: process.env.DB_NAME ? String(process.env.DB_NAME) : null
  };
}

export function getMysqlPool() {
  return mysqlReady && pool ? pool : null;
}

export async function runMysqlQuery(sql, params = []) {
  if (!mysqlReady || !pool) return null;
  const [rows] = await pool.query(sql, params);
  return rows;
}

export async function initMysqlAdapter({ onHydrateSnapshot } = {}) {
  if (mysqlInitAttempted) return { ready: mysqlReady };
  mysqlInitAttempted = true;
  if (!isMysqlConfigured()) {
    return { ready: false, mode: 'JSON_STORE' };
  }

  try {
    pool = mysql.createPool({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 3306),
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || '',
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      charset: 'utf8mb4',
      decimalNumbers: true
    });

    await pool.query('SELECT 1');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tgi_runtime_snapshot (
        id TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
        state_json LONGTEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    const [rows] = await pool.query('SELECT state_json FROM tgi_runtime_snapshot WHERE id = 1 LIMIT 1');
    if (Array.isArray(rows) && rows.length > 0 && rows[0].state_json && typeof onHydrateSnapshot === 'function') {
      try {
        const parsed = JSON.parse(rows[0].state_json);
        onHydrateSnapshot(parsed);
      } catch {
        // Keep bootstrapped state if snapshot is malformed
      }
    }
    mysqlReady = true;
    return { ready: true, mode: 'MYSQL' };
  } catch (err) {
    console.error('[TGI MySQL] Connection failed, falling back to durable file persistence:', err.message);
    mysqlReady = false;
    return { ready: false, mode: 'JSON_STORE', error: err.message };
  }
}

export async function persistSnapshotToMysql(snapshotObj) {
  if (!mysqlReady || !pool) return false;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const serialized = JSON.stringify(snapshotObj);
    await conn.query(
      `INSERT INTO tgi_runtime_snapshot (id, state_json) VALUES (1, ?)
       ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), updated_at = CURRENT_TIMESTAMP`,
      [serialized]
    );
    await conn.commit();
    return true;
  } catch (err) {
    try { await conn.rollback(); } catch {}
    console.error('[TGI MySQL] Snapshot commit failed:', err.message);
    return false;
  } finally {
    conn.release();
  }
}

export async function withMysqlTransaction(fn) {
  if (!mysqlReady || !pool) return null;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }
}
