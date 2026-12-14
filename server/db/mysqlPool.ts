/**
 * Pool de conexiones MySQL/MariaDB basado en `mysql2/promise` (carga dinámica segura).
 * Soporta variables de entorno estándar de Hostinger hPanel:
 *   DB_ENGINE=mysql
 *   MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE, MYSQL_USER, MYSQL_PASSWORD
 */

import { MYSQL_SCHEMA_STATEMENTS } from './schema';

export interface SqlQueryable {
  execute: (sql: string, params?: unknown[]) => Promise<[any, any?]>;
  query: (sql: string, params?: unknown[]) => Promise<[any, any?]>;
}

export interface SqlConnection extends SqlQueryable {
  beginTransaction: () => Promise<void>;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
  release: () => void;
}

export interface SqlPool extends SqlQueryable {
  getConnection: () => Promise<SqlConnection>;
  end: () => Promise<void>;
}

export interface MysqlEnvConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

let sharedPool: SqlPool | null = null;
let schemaReady = false;

export function getMysqlEnvConfig(): MysqlEnvConfig | null {
  const host = String(process.env.MYSQL_HOST || '').trim();
  const database = String(process.env.MYSQL_DATABASE || '').trim();
  const user = String(process.env.MYSQL_USER || '').trim();
  const password = String(process.env.MYSQL_PASSWORD || '');
  const port = Number(process.env.MYSQL_PORT) || 3306;
  if (!host || !database || !user) return null;
  return { host, port, database, user, password };
}

/**
 * Determina si el motor MySQL está habilitado.
 * - DB_ENGINE=json fuerza modo JSON local.
 * - DB_ENGINE=mysql exige credenciales MYSQL_* válidas.
 * - Si DB_ENGINE no está definido, se activa MySQL automáticamente cuando MYSQL_HOST y MYSQL_DATABASE existen.
 */
export function isMysqlEnabled(): boolean {
  const engine = String(process.env.DB_ENGINE || '').trim().toLowerCase();
  if (engine === 'json') return false;
  if (engine === 'mysql') return true;
  return Boolean(getMysqlEnvConfig());
}

export async function getMysqlPool(hostOverride?: string): Promise<SqlPool> {
  if (sharedPool && !hostOverride) return sharedPool;
  const cfg = getMysqlEnvConfig();
  if (!cfg) {
    throw new Error(
      'Faltan variables de entorno MySQL (MYSQL_HOST, MYSQL_DATABASE, MYSQL_USER, MYSQL_PASSWORD).'
    );
  }

  // Importación dinámica para mantener modo JSON funcional sin requerir el módulo en pruebas offline
  const mysqlModuleName = 'mysql2/promise';
  const mysql2: any = await import(mysqlModuleName);
  const createPool = mysql2.createPool || mysql2.default?.createPool;
  if (typeof createPool !== 'function') {
    throw new Error('El paquete mysql2/promise no expone createPool.');
  }

  const pool = createPool({
    host: hostOverride || cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    waitForConnections: true,
    connectionLimit: Math.max(2, Number(process.env.MYSQL_POOL_LIMIT) || 10),
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    charset: 'utf8mb4',
    timezone: 'Z',
  }) as SqlPool;

  sharedPool = pool;
  return pool;
}

export async function initMysqlSchema(pool?: SqlPool): Promise<SqlPool> {
  if (pool) {
    for (const stmt of MYSQL_SCHEMA_STATEMENTS) {
      await pool.query(stmt.sql);
    }
    schemaReady = true;
    return pool;
  }

  const cfg = getMysqlEnvConfig();
  const tryInit = async (hostOverride?: string): Promise<SqlPool> => {
    const activePool = await getMysqlPool(hostOverride);
    for (const stmt of MYSQL_SCHEMA_STATEMENTS) {
      await activePool.query(stmt.sql);
    }
    schemaReady = true;
    return activePool;
  };

  try {
    return await tryInit();
  } catch (err: any) {
    const code = String(err?.code || '');
    const altHost =
      cfg?.host === '127.0.0.1' ? 'localhost' : cfg?.host === 'localhost' ? '127.0.0.1' : null;
    if (altHost && (code === 'ECONNREFUSED' || code === 'ENOENT' || code === 'ETIMEDOUT')) {
      console.warn(`[MySQL] Falló conexión a ${cfg?.host} (${code}); reintentando con ${altHost}...`);
      await closeMysqlPool().catch(() => {});
      return await tryInit(altHost);
    }
    await closeMysqlPool().catch(() => {});
    throw err;
  }
}

export function isMysqlSchemaReady(): boolean {
  return schemaReady;
}

export async function withTransaction<T>(
  pool: SqlPool,
  fn: (conn: SqlConnection) => Promise<T>
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    conn.release();
  }
}

export async function checkMysqlHealth(pool?: SqlPool): Promise<{ ok: boolean; latencyMs: number }> {
  const started = Date.now();
  try {
    const activePool = pool || (await getMysqlPool());
    await activePool.query('SELECT 1 AS ok');
    return { ok: true, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: Date.now() - started };
  }
}

export async function closeMysqlPool(): Promise<void> {
  if (sharedPool) {
    const closing = sharedPool;
    sharedPool = null;
    schemaReady = false;
    await closing.end();
  }
}
