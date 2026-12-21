/**
 * Capa de persistencia MySQL para CemenQtime.
 * - Todas las consultas usan placeholders parametrizados `?` (cero inyección SQL).
 * - Escrituras diferenciales por colección dentro de transacciones SQL.
 * - Cola serializada en memoria para evitar condiciones de carrera entre peticiones concurrentes.
 */

import type { AuditEvent } from '../../src/services/serverAudit';
import type { SqlConnection, SqlPool } from './mysqlPool';
import { withTransaction } from './mysqlPool';

const PORTAL_KV_KEYS = [
  'deletedUserIds',
  'notifications',
  'emailLogs',
  'eventosDB',
  'vacacionesDB',
  'reportes',
  'resumen',
  'selectedWeek',
  'horarios',
  'deletedHorarioCodes',
  'asignaciones',
  'config',
  'emailConfig',
  'otpTrustDays',
  'departmentsCatalog',
  'companyFormatTemplates',
  'deletedEmployeeIds',
  'updatedAt',
] as const;

let writeQueue: Promise<void> = Promise.resolve();

/**
 * Encola escrituras asíncronas a MySQL en orden estricto FIFO.
 */
export function enqueueMysqlWrite(label: string, task: () => Promise<void>): Promise<void> {
  writeQueue = writeQueue
    .then(task)
    .catch((err) => {
      console.error(`[MySQL:${label}] Error persistiendo cambios:`, err instanceof Error ? err.message : err);
    });
  return writeQueue;
}

export async function flushMysqlWriteQueue(): Promise<void> {
  await writeQueue;
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function upsertKv(conn: SqlConnection, key: string, value: unknown): Promise<void> {
  await conn.execute(
    `INSERT INTO app_state_kv (state_key, value_json)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE value_json = VALUES(value_json)`,
    [key, JSON.stringify(value ?? null)]
  );
}

async function replaceCollectionRows<T>(
  conn: SqlConnection,
  table: string,
  pkCol: string,
  items: T[],
  buildRow: (item: T) => { pk: string; cols: string[]; vals: unknown[] }
): Promise<void> {
  const rows: Array<{ pk: string; cols: string[]; vals: unknown[] }> = [];
  for (const item of items) {
    const row = buildRow(item);
    if (row.pk) rows.push(row);
  }

  const keepIds = rows.map((r) => r.pk);
  if (rows.length > 0) {
    const cols = rows[0].cols;
    const singlePlaceholder = `(${cols.map(() => '?').join(', ')})`;
    const updates = cols
      .filter((c) => c !== pkCol)
      .map((c) => `${c} = VALUES(${c})`)
      .join(', ');

    // Lotes de 200 filas por INSERT para eliminar N+1 (500 filas = 3 queries en vez de 500)
    const BATCH_SIZE = 200;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const batch = rows.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => singlePlaceholder).join(', ');
      const flatVals: unknown[] = [];
      for (const r of batch) {
        flatVals.push(...r.vals);
      }
      await conn.execute(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${updates}`,
        flatVals
      );
    }
  }

  if (keepIds.length === 0) {
    await conn.execute(`DELETE FROM ${table}`);
  } else {
    // Borrar únicamente los registros que ya no están presentes en la colección actualizada
    const [existingRows] = await conn.query(`SELECT ${pkCol} AS pk FROM ${table}`);
    const keepSet = new Set(keepIds);
    const toDelete = (Array.isArray(existingRows) ? existingRows : [])
      .map((r: any) => String(r.pk || ''))
      .filter((id: string) => id && !keepSet.has(id));
    for (let i = 0; i < toDelete.length; i += 200) {
      const batch = toDelete.slice(i, i + 200);
      const ph = batch.map(() => '?').join(', ');
      await conn.execute(`DELETE FROM ${table} WHERE ${pkCol} IN (${ph})`, batch);
    }
  }
}

/**
 * Carga el estado completo de `portal_db` desde las tablas MySQL al arrancar el servidor.
 */
export async function loadPortalDbFromMysql(pool: SqlPool): Promise<Record<string, any>> {
  const [userRows] = await pool.query('SELECT payload_json FROM users ORDER BY id ASC');
  const [empRows] = await pool.query('SELECT id, payload_json FROM employees ORDER BY id ASC');
  const [incRows] = await pool.query('SELECT payload_json FROM incidents ORDER BY created_at DESC');
  const [dispRows] = await pool.query('SELECT payload_json FROM dispersals ORDER BY created_at DESC');
  const [relRows] = await pool.query('SELECT release_key, payload_json FROM releases');
  const [campRows] = await pool.query('SELECT payload_json FROM evaluation_campaigns ORDER BY anio_emision DESC');
  const [evalRows] = await pool.query('SELECT payload_json FROM evaluation_records');
  const [fcRows] = await pool.query('SELECT payload_json FROM field_checkins ORDER BY fecha DESC');
  const [kvRows] = await pool.query('SELECT state_key, value_json FROM app_state_kv');

  const db: Record<string, any> = {
    users: (Array.isArray(userRows) ? userRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    empleadosDB: {},
    incidents: (Array.isArray(incRows) ? incRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    dispersals: (Array.isArray(dispRows) ? dispRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    releases: {},
    evaluationCampaigns: (Array.isArray(campRows) ? campRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    evaluationRecords: (Array.isArray(evalRows) ? evalRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    fieldCheckins: (Array.isArray(fcRows) ? fcRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
  };

  for (const r of Array.isArray(empRows) ? empRows : []) {
    const parsed = safeParseJson<Record<string, any> | null>((r as any).payload_json, null);
    if (parsed && (r as any).id) {
      db.empleadosDB[String((r as any).id)] = parsed;
    }
  }

  for (const r of Array.isArray(relRows) ? relRows : []) {
    const parsed = safeParseJson<Record<string, any> | null>((r as any).payload_json, null);
    if (parsed && (r as any).release_key) {
      db.releases[String((r as any).release_key)] = parsed;
    }
  }

  const kvAllowed = new Set<string>(PORTAL_KV_KEYS);
  for (const r of Array.isArray(kvRows) ? kvRows : []) {
    const k = String((r as any).state_key || '');
    if (kvAllowed.has(k)) {
      db[k] = safeParseJson((r as any).value_json, undefined);
    }
  }

  return db;
}

/**
 * Sincroniza únicamente las tablas afectadas por `changedKeys` dentro de una transacción MySQL.
 */
export async function syncPortalPartialToMysql(
  pool: SqlPool,
  fullDbOffloaded: Record<string, any>,
  changedKeys?: Iterable<string>
): Promise<void> {
  const keys = changedKeys ? new Set(changedKeys) : null;
  const shouldSync = (k: string) => !keys || keys.has(k);

  await withTransaction(pool, async (conn) => {
    if (shouldSync('users') && Array.isArray(fullDbOffloaded.users)) {
      await replaceCollectionRows(conn, 'users', 'id', fullDbOffloaded.users as any[], (u) => {
        const pk = String(u?.id || '').trim();
        return {
          pk,
          cols: ['id', 'username', 'email', 'employee_id', 'role', 'active', 'payload_json'],
          vals: [
            pk,
            String(u?.username || '').slice(0, 128),
            String(u?.email || '').slice(0, 191),
            String(u?.employeeId || '').slice(0, 64),
            String(u?.role || 'supervisor').slice(0, 32),
            u?.active === false ? 0 : 1,
            JSON.stringify(u),
          ],
        };
      });
    }

    if (shouldSync('empleadosDB') && fullDbOffloaded.empleadosDB && typeof fullDbOffloaded.empleadosDB === 'object') {
      const entries = Object.entries(fullDbOffloaded.empleadosDB as Record<string, any>);
      await replaceCollectionRows(conn, 'employees', 'id', entries, ([k, emp]) => {
        const pk = String(emp?.id || k || '').trim().slice(0, 64);
        return {
          pk,
          cols: ['id', 'nombre', 'jefe', 'departamento', 'gerencia', 'status', 'empresa', 'payload_json'],
          vals: [
            pk,
            String(emp?.nombre || '').slice(0, 191),
            String(emp?.jefe || '').slice(0, 191),
            String(emp?.departamento || '').slice(0, 128),
            String(emp?.gerencia || '').slice(0, 128),
            String(emp?.status || 'activo').slice(0, 32),
            String(emp?.empresa || '').slice(0, 128),
            JSON.stringify(emp),
          ],
        };
      });
    }

    if (shouldSync('incidents') && Array.isArray(fullDbOffloaded.incidents)) {
      await replaceCollectionRows(conn, 'incidents', 'id', fullDbOffloaded.incidents as any[], (inc) => {
        const pk = String(inc?.id || '').trim().slice(0, 128);
        return {
          pk,
          cols: ['id', 'employee_id', 'supervisor_name', 'status', 'created_at', 'payload_json'],
          vals: [
            pk,
            String(inc?.employeeId || inc?.empleadoId || '').slice(0, 64),
            String(inc?.supervisorName || inc?.supervisor || '').slice(0, 191),
            String(inc?.status || '').slice(0, 64),
            String(inc?.createdAt || inc?.fecha || '').slice(0, 64),
            JSON.stringify(inc),
          ],
        };
      });
    }

    if (shouldSync('dispersals') && Array.isArray(fullDbOffloaded.dispersals)) {
      await replaceCollectionRows(conn, 'dispersals', 'id', fullDbOffloaded.dispersals as any[], (d) => {
        const pk = String(d?.id || '').trim().slice(0, 128);
        return {
          pk,
          cols: ['id', 'semana_numero', 'status', 'created_at', 'payload_json'],
          vals: [
            pk,
            String(d?.semanaNumero || d?.weekNumber || '').slice(0, 64),
            String(d?.status || '').slice(0, 64),
            String(d?.createdAt || d?.dispersadoEn || '').slice(0, 64),
            JSON.stringify(d),
          ],
        };
      });
    }

    if (shouldSync('releases') && fullDbOffloaded.releases && typeof fullDbOffloaded.releases === 'object') {
      const entries = Object.entries(fullDbOffloaded.releases as Record<string, any>);
      await replaceCollectionRows(conn, 'releases', 'release_key', entries, ([relKey, rel]) => {
        const pk = String(relKey || '').trim().slice(0, 191);
        return {
          pk,
          cols: ['release_key', 'semana_numero', 'supervisor_name', 'status', 'payload_json'],
          vals: [
            pk,
            String(rel?.semanaNumero || pk.split('__')[0] || '').slice(0, 64),
            String(rel?.supervisorName || rel?.supervisor || pk.split('__')[1] || '').slice(0, 191),
            String(rel?.status || '').slice(0, 64),
            JSON.stringify(rel),
          ],
        };
      });
    }

    if (shouldSync('evaluationCampaigns') && Array.isArray(fullDbOffloaded.evaluationCampaigns)) {
      await replaceCollectionRows(conn, 'evaluation_campaigns', 'id', fullDbOffloaded.evaluationCampaigns as any[], (c) => {
        const pk = String(c?.id || '').trim().slice(0, 128);
        return {
          pk,
          cols: ['id', 'anio_emision', 'status', 'payload_json'],
          vals: [
            pk,
            Number(c?.anioEmision) || 0,
            String(c?.status || '').slice(0, 64),
            JSON.stringify(c),
          ],
        };
      });
    }

    if (shouldSync('evaluationRecords') && Array.isArray(fullDbOffloaded.evaluationRecords)) {
      await replaceCollectionRows(conn, 'evaluation_records', 'id', fullDbOffloaded.evaluationRecords as any[], (r) => {
        const pk = String(r?.id || '').trim().slice(0, 128);
        return {
          pk,
          cols: ['id', 'campaign_id', 'empleado_id', 'supervisor', 'status', 'payload_json'],
          vals: [
            pk,
            String(r?.campaignId || '').slice(0, 128),
            String(r?.empleadoId || '').slice(0, 64),
            String(r?.supervisor || '').slice(0, 191),
            String(r?.status || '').slice(0, 64),
            JSON.stringify(r),
          ],
        };
      });
    }

    if (shouldSync('fieldCheckins') && Array.isArray(fullDbOffloaded.fieldCheckins)) {
      await replaceCollectionRows(conn, 'field_checkins', 'id', fullDbOffloaded.fieldCheckins as any[], (fc) => {
        const pk = String(fc?.id || '').trim().slice(0, 128);
        return {
          pk,
          cols: ['id', 'employee_id', 'supervisor', 'fecha', 'payload_json'],
          vals: [
            pk,
            String(fc?.employeeId || '').slice(0, 64),
            String(fc?.supervisor || '').slice(0, 191),
            String(fc?.fecha || fc?.date || '').slice(0, 32),
            JSON.stringify(fc),
          ],
        };
      });
    }

    for (const kvKey of PORTAL_KV_KEYS) {
      if (shouldSync(kvKey) && fullDbOffloaded[kvKey] !== undefined) {
        await upsertKv(conn, kvKey, fullDbOffloaded[kvKey]);
      }
    }
  });
}

// ============================================================================
// BIOMETRIC HUB (Relojes ZKTeco + Checadas indexadas)
// ============================================================================

export async function loadBiometricHubFromMysql(pool: SqlPool): Promise<{
  devices: any[];
  punches: any[];
  agentToken: string;
  updatedAt: string;
}> {
  const [devRows] = await pool.query('SELECT payload_json FROM biometric_devices ORDER BY id ASC');
  const [punchRows] = await pool.query(
    'SELECT payload_json FROM biometric_punches ORDER BY punch_date DESC, punch_time DESC LIMIT 50000'
  );
  const [kvRows] = await pool.query(
    `SELECT state_key, value_json FROM app_state_kv WHERE state_key IN ('biometric_agent_token', 'biometric_updated_at')`
  );

  let agentToken = '';
  let updatedAt = new Date().toISOString();
  for (const r of Array.isArray(kvRows) ? kvRows : []) {
    const k = String((r as any).state_key || '');
    if (k === 'biometric_agent_token') agentToken = String(safeParseJson((r as any).value_json, ''));
    if (k === 'biometric_updated_at') updatedAt = String(safeParseJson((r as any).value_json, updatedAt));
  }

  return {
    devices: (Array.isArray(devRows) ? devRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    punches: (Array.isArray(punchRows) ? punchRows : []).map((r: any) => safeParseJson(r.payload_json, null)).filter(Boolean),
    agentToken,
    updatedAt,
  };
}

export async function syncBiometricHubToMysql(
  pool: SqlPool,
  store: { devices: any[]; punches: any[]; agentToken: string; updatedAt: string },
  opts?: { onlyNewPunches?: any[] }
): Promise<void> {
  await withTransaction(pool, async (conn) => {
    await replaceCollectionRows(conn, 'biometric_devices', 'id', store.devices || [], (d) => {
      const pk = String(d?.id || '').trim().slice(0, 128);
      return {
        pk,
        cols: ['id', 'serial_number', 'connection_mode', 'active', 'payload_json'],
        vals: [
          pk,
          String(d?.serialNumber || '').slice(0, 128),
          String(d?.connectionMode || 'adms').slice(0, 32),
          d?.active === false ? 0 : 1,
          JSON.stringify(d),
        ],
      };
    });

    const punchesToUpsert = opts?.onlyNewPunches ?? store.punches ?? [];
    for (let i = 0; i < punchesToUpsert.length; i += 250) {
      const batch = punchesToUpsert.slice(i, i + 250);
      const placeholders: string[] = [];
      const vals: unknown[] = [];
      for (const p of batch) {
        const pk = String(p?.id || '').trim().slice(0, 191);
        if (!pk) continue;
        placeholders.push('(?, ?, ?, ?, ?, ?, ?)');
        vals.push(
          pk,
          String(p?.employeeId || '').slice(0, 64),
          String(p?.date || '').slice(0, 16),
          String(p?.time || '').slice(0, 16),
          String(p?.deviceId || '').slice(0, 128),
          String(p?.source || 'adms').slice(0, 32),
          JSON.stringify(p)
        );
      }
      if (placeholders.length > 0) {
        await conn.execute(
          `INSERT INTO biometric_punches (id, employee_id, punch_date, punch_time, device_id, source, payload_json)
           VALUES ${placeholders.join(', ')}
           ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)`,
          vals
        );
      }
    }

    await upsertKv(conn, 'biometric_agent_token', store.agentToken);
    await upsertKv(conn, 'biometric_updated_at', store.updatedAt);
  });
}

export async function queryBiometricPunchesSql(
  pool: SqlPool,
  filters: { startDate?: string; endDate?: string; employeeId?: string; limit?: number }
): Promise<{ punches: any[]; totalMatched: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.startDate) {
    where.push('punch_date >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    where.push('punch_date <= ?');
    params.push(filters.endDate);
  }
  if (filters.employeeId) {
    where.push('employee_id = ?');
    params.push(filters.employeeId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(5000, Number(filters.limit) || 5000));

  const [countRows] = await pool.execute(`SELECT COUNT(*) AS total FROM biometric_punches ${whereSql}`, params);
  const totalMatched = Number((Array.isArray(countRows) && countRows[0] ? (countRows[0] as any).total : 0)) || 0;

  const [rows] = await pool.execute(
    `SELECT payload_json FROM biometric_punches ${whereSql} ORDER BY punch_date DESC, punch_time DESC LIMIT ${limit}`,
    params
  );
  const punches = (Array.isArray(rows) ? rows : [])
    .map((r: any) => safeParseJson(r.payload_json, null))
    .filter(Boolean);

  return { punches, totalMatched };
}

// ============================================================================
// WHATSAPP BOT CONFIG
// ============================================================================

export async function loadWhatsappConfigFromMysql(pool: SqlPool): Promise<Record<string, any> | null> {
  const [rows] = await pool.execute(
    'SELECT value_json FROM app_state_kv WHERE state_key = ?',
    ['whatsapp_bot_config']
  );
  const first = Array.isArray(rows) ? rows[0] : null;
  if (!first) return null;
  return safeParseJson<Record<string, any> | null>((first as any).value_json, null);
}

export async function syncWhatsappConfigToMysql(pool: SqlPool, cfg: Record<string, any>): Promise<void> {
  await withTransaction(pool, async (conn) => {
    await upsertKv(conn, 'whatsapp_bot_config', cfg);
  });
}

// ============================================================================
// BIOMETRIC VAULT (USERS, CARDS, FINGERS, FACES FOR DEVICE MIGRATION)
// ============================================================================

export async function loadBiometricVaultFromMysql(pool: SqlPool): Promise<Record<string, any> | null> {
  const [rows] = await pool.execute(
    'SELECT value_json FROM app_state_kv WHERE state_key = ?',
    ['biometric_vault']
  );
  const first = Array.isArray(rows) ? rows[0] : null;
  if (!first) return null;
  return safeParseJson<Record<string, any> | null>((first as any).value_json, null);
}

export async function syncBiometricVaultToMysql(pool: SqlPool, vault: Record<string, any>): Promise<void> {
  await withTransaction(pool, async (conn) => {
    await upsertKv(conn, 'biometric_vault', vault);
  });
}

// ============================================================================
// AUDIT LOGS
// ============================================================================

export async function appendAuditToMysql(pool: SqlPool, entry: AuditEvent): Promise<void> {
  await pool.execute(
    `INSERT INTO audit_logs (id, ts, category, action, actor_id, summary, meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE summary = VALUES(summary)`,
    [
      String(entry.id).slice(0, 128),
      String(entry.ts).slice(0, 64),
      String(entry.category).slice(0, 32),
      String(entry.action).slice(0, 96),
      String(entry.actorId || '').slice(0, 128),
      String(entry.summary || '').slice(0, 512),
      JSON.stringify({
        actorName: entry.actorName,
        actorRole: entry.actorRole,
        ip: entry.ip,
        meta: entry.meta,
      }),
    ]
  );
}

export async function queryAuditLogsSql(
  pool: SqlPool,
  opts: { category?: string; search?: string; limit?: number }
): Promise<AuditEvent[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.category && opts.category !== 'all') {
    where.push('category = ?');
    params.push(opts.category);
  }
  if (opts.search && opts.search.trim()) {
    const q = `%${opts.search.trim()}%`;
    where.push('(summary LIKE ? OR action LIKE ? OR actor_id LIKE ? OR meta_json LIKE ?)');
    params.push(q, q, q, q);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(1000, Number(opts.limit) || 200));

  const [rows] = await pool.execute(
    `SELECT id, ts, category, action, actor_id, summary, meta_json FROM audit_logs ${whereSql} ORDER BY ts DESC LIMIT ${limit}`,
    params
  );

  return (Array.isArray(rows) ? rows : []).map((r: any) => {
    const extra = safeParseJson<Record<string, any>>(r.meta_json, {});
    return {
      id: String(r.id),
      ts: String(r.ts),
      category: r.category,
      action: String(r.action),
      ...(r.actor_id ? { actorId: String(r.actor_id) } : {}),
      ...(extra.actorName ? { actorName: String(extra.actorName) } : {}),
      ...(extra.actorRole ? { actorRole: String(extra.actorRole) } : {}),
      ...(extra.ip ? { ip: String(extra.ip) } : {}),
      summary: String(r.summary || ''),
      ...(extra.meta ? { meta: extra.meta } : {}),
    } as AuditEvent;
  });
}
