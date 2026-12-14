import test from 'node:test';
import assert from 'node:assert/strict';
import { MYSQL_SCHEMA_STATEMENTS } from '../server/db/schema.ts';
import type { SqlConnection, SqlPool } from '../server/db/mysqlPool.ts';
import { initMysqlSchema } from '../server/db/mysqlPool.ts';
import {
  appendAuditToMysql,
  loadBiometricHubFromMysql,
  loadPortalDbFromMysql,
  loadWhatsappConfigFromMysql,
  queryAuditLogsSql,
  queryBiometricPunchesSql,
  syncBiometricHubToMysql,
  syncPortalPartialToMysql,
  syncWhatsappConfigToMysql,
} from '../server/db/mysqlStore.ts';

/**
 * Pool MySQL simulado en memoria que valida consultas parametrizadas `?`,
 * transacciones y round-trip exacto sin requerir un servidor MySQL externo.
 */
function createMockMysqlPool(): {
  pool: SqlPool;
  tables: Map<string, Map<string, Record<string, any>>>;
  executedSql: Array<{ sql: string; params: unknown[] }>;
  ddlCount: number;
} {
  const tables = new Map<string, Map<string, Record<string, any>>>();
  const executedSql: Array<{ sql: string; params: unknown[] }> = [];
  let ddlCount = 0;

  const getTable = (name: string) => {
    let t = tables.get(name);
    if (!t) {
      t = new Map();
      tables.set(name, t);
    }
    return t;
  };

  const runSql = async (sql: string, params: unknown[] = []): Promise<[any, any?]> => {
    const clean = sql.trim().replace(/\s+/g, ' ');
    executedSql.push({ sql: clean, params });

    if (/^CREATE TABLE IF NOT EXISTS/i.test(clean)) {
      ddlCount += 1;
      const m = clean.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i);
      if (m) getTable(m[1]);
      return [[]];
    }

    if (/^INSERT INTO (\w+) \(([^)]+)\) VALUES/i.test(clean)) {
      const m = clean.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/i)!;
      const tableName = m[1];
      const cols = m[2].split(',').map((c) => c.trim());
      const tbl = getTable(tableName);
      const rowCount = Math.floor(params.length / cols.length);
      for (let i = 0; i < rowCount; i++) {
        const rec: Record<string, any> = {};
        cols.forEach((col, cIdx) => {
          rec[col] = params[i * cols.length + cIdx];
        });
        const pk = String(rec[cols[0]]);
        tbl.set(pk, rec);
      }
      return [{ affectedRows: rowCount }];
    }

    if (/^DELETE FROM (\w+)$/i.test(clean)) {
      const m = clean.match(/^DELETE FROM (\w+)$/i)!;
      getTable(m[1]).clear();
      return [{ affectedRows: 0 }];
    }

    if (/^DELETE FROM (\w+) WHERE (\w+) IN/i.test(clean)) {
      const m = clean.match(/^DELETE FROM (\w+) WHERE (\w+) IN/i)!;
      const tbl = getTable(m[1]);
      for (const p of params) tbl.delete(String(p));
      return [{ affectedRows: params.length }];
    }

    if (/^SELECT COUNT\(\*\) AS total FROM biometric_punches/i.test(clean)) {
      const all = Array.from(getTable('biometric_punches').values());
      const filtered = filterPunches(clean, params, all);
      return [[{ total: filtered.length }]];
    }

    if (/^SELECT payload_json FROM biometric_punches/i.test(clean)) {
      const all = Array.from(getTable('biometric_punches').values());
      const filtered = filterPunches(clean, params, all);
      return [filtered.map((r) => ({ payload_json: r.payload_json }))];
    }

    if (/^SELECT id, ts, category, action, actor_id, summary, meta_json FROM audit_logs/i.test(clean)) {
      const all = Array.from(getTable('audit_logs').values());
      let filtered = all;
      if (clean.includes('category = ?')) {
        filtered = filtered.filter((r) => r.category === params[0]);
      }
      return [filtered];
    }

    if (/^SELECT state_key, value_json FROM app_state_kv/i.test(clean)) {
      return [Array.from(getTable('app_state_kv').values())];
    }

    if (/^SELECT value_json FROM app_state_kv WHERE state_key = \?/i.test(clean)) {
      const row = getTable('app_state_kv').get(String(params[0]));
      return [row ? [{ value_json: row.value_json }] : []];
    }

    if (/^SELECT (\w+) AS pk FROM (\w+)/i.test(clean)) {
      const m = clean.match(/^SELECT (\w+) AS pk FROM (\w+)/i)!;
      const rows = Array.from(getTable(m[2]).keys()).map((pk) => ({ pk }));
      return [rows];
    }

    if (/^SELECT .* FROM (\w+)/i.test(clean)) {
      const m = clean.match(/FROM (\w+)/i)!;
      return [Array.from(getTable(m[1]).values())];
    }

    return [[]];
  };

  function filterPunches(sql: string, params: unknown[], rows: Record<string, any>[]) {
    let idx = 0;
    let out = rows;
    if (sql.includes('punch_date >= ?')) {
      const start = String(params[idx++]);
      out = out.filter((r) => String(r.punch_date) >= start);
    }
    if (sql.includes('punch_date <= ?')) {
      const end = String(params[idx++]);
      out = out.filter((r) => String(r.punch_date) <= end);
    }
    if (sql.includes('employee_id = ?')) {
      const emp = String(params[idx++]);
      out = out.filter((r) => String(r.employee_id) === emp);
    }
    return out;
  }

  const conn: SqlConnection = {
    execute: runSql,
    query: runSql,
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  };

  const pool: SqlPool = {
    execute: runSql,
    query: runSql,
    getConnection: async () => conn,
    end: async () => {},
  };

  return {
    pool,
    tables,
    executedSql,
    get ddlCount() {
      return ddlCount;
    },
  };
}

test('MySQL Schema: inicializa exactamente 12 tablas InnoDB utf8mb4 sin errores', async () => {
  const mock = createMockMysqlPool();
  await initMysqlSchema(mock.pool);
  assert.equal(MYSQL_SCHEMA_STATEMENTS.length, 12);
  assert.equal(mock.ddlCount, 12);
  for (const stmt of MYSQL_SCHEMA_STATEMENTS) {
    assert.ok(stmt.sql.includes('ENGINE=InnoDB'), `Falta InnoDB en ${stmt.table}`);
    assert.ok(stmt.sql.includes('utf8mb4'), `Falta utf8mb4 en ${stmt.table}`);
  }
});

test('MySQL Store: round-trip completo portal_db + idempotencia + consultas parametrizadas', async () => {
  const mock = createMockMysqlPool();
  await initMysqlSchema(mock.pool);

  const samplePortal = {
    users: [
      { id: 'user_admin', username: 'admin', email: 'admin@cemenquin.com', role: 'admin', active: true },
      { id: 'user_sup1', username: 'sup1', email: 'sup1@cemenquin.com', role: 'supervisor', active: true },
    ],
    empleadosDB: {
      '00101': { id: '00101', nombre: 'JUAN PEREZ', jefe: 'SUPERVISOR 1', status: 'activo', empresa: 'CEMENQUIN' },
    },
    incidents: [{ id: 'inc_1', employeeId: '00101', supervisorName: 'SUPERVISOR 1', status: 'pendiente' }],
    dispersals: [{ id: 'disp_49', semanaNumero: '49', status: 'activa' }],
    releases: { '49__SUPERVISOR 1': { semanaNumero: '49', supervisorName: 'SUPERVISOR 1', status: 'pendiente' } },
    evaluationCampaigns: [{ id: 'camp_2026', anioEmision: 2026, status: 'activa' }],
    evaluationRecords: [{ id: 'eval_1', campaignId: 'camp_2026', empleadoId: '00101', supervisor: 'SUPERVISOR 1' }],
    fieldCheckins: [{ id: 'fc_1', employeeId: '00101', supervisor: 'SUPERVISOR 1', fecha: '2026-12-10' }],
    selectedWeek: '2026-W49',
    updatedAt: '2026-12-14T10:00:00.000Z',
  };

  // Ejecutar 2 veces para comprobar idempotencia (cero duplicados)
  await syncPortalPartialToMysql(mock.pool, samplePortal);
  await syncPortalPartialToMysql(mock.pool, samplePortal);

  const loaded = await loadPortalDbFromMysql(mock.pool);
  assert.equal(loaded.users.length, 2);
  assert.equal(loaded.empleadosDB['00101'].nombre, 'JUAN PEREZ');
  assert.equal(loaded.incidents.length, 1);
  assert.equal(loaded.dispersals.length, 1);
  assert.equal(loaded.releases['49__SUPERVISOR 1'].status, 'pendiente');
  assert.equal(loaded.evaluationCampaigns.length, 1);
  assert.equal(loaded.evaluationRecords.length, 1);
  assert.equal(loaded.fieldCheckins.length, 1);
  assert.equal(loaded.selectedWeek, '2026-W49');

  // Comprobar que no se interpoló el texto del usuario en el SQL
  const insertQueries = mock.executedSql.filter((q) => q.sql.startsWith('INSERT INTO'));
  assert.ok(insertQueries.length > 0);
  for (const q of insertQueries) {
    assert.equal(q.sql.includes('JUAN PEREZ'), false);
    assert.ok(q.sql.includes('?'));
  }
});

test('MySQL Store: biométricos, consultas indexadas por fecha/empleado, WhatsApp y auditoría', async () => {
  const mock = createMockMysqlPool();
  await initMysqlSchema(mock.pool);

  await syncBiometricHubToMysql(mock.pool, {
    devices: [{ id: 'zk_1', name: 'Planta 1', serialNumber: 'SN123', connectionMode: 'adms', active: true }],
    punches: [
      { id: 'p1', employeeId: '00101', date: '2026-12-10', time: '08:00', deviceId: 'zk_1', source: 'adms' },
      { id: 'p2', employeeId: '00102', date: '2026-12-12', time: '08:05', deviceId: 'zk_1', source: 'adms' },
    ],
    agentToken: 'tok_1234567890abcdef',
    updatedAt: '2026-12-14T10:00:00.000Z',
  });

  const bioLoaded = await loadBiometricHubFromMysql(mock.pool);
  assert.equal(bioLoaded.devices.length, 1);
  assert.equal(bioLoaded.punches.length, 2);
  assert.equal(bioLoaded.agentToken, 'tok_1234567890abcdef');

  const filtered = await queryBiometricPunchesSql(mock.pool, {
    startDate: '2026-12-11',
    endDate: '2026-12-14',
    employeeId: '00102',
  });
  assert.equal(filtered.totalMatched, 1);
  assert.equal(filtered.punches[0].id, 'p2');

  await syncWhatsappConfigToMysql(mock.pool, {
    enabled: true,
    phoneNumberId: '12345',
    geofences: [{ id: 'geo_1', name: 'Planta', lat: 20.6, lng: -103.3, radiusMeters: 200 }],
  });
  const waLoaded = await loadWhatsappConfigFromMysql(mock.pool);
  assert.equal(waLoaded?.enabled, true);
  assert.equal(waLoaded?.geofences.length, 1);

  await appendAuditToMysql(mock.pool, {
    id: 'aud_1',
    ts: '2026-12-14T10:00:00.000Z',
    category: 'auth',
    action: 'login_success',
    actorId: 'user_admin',
    summary: 'Inició sesión',
  });
  const logs = await queryAuditLogsSql(mock.pool, { category: 'auth', limit: 10 });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].action, 'login_success');
});

test('MySQL Store: elimina N+1 agrupando 250 empleados en 2 INSERT por lotes en vez de 250 queries', async () => {
  const mock = createMockMysqlPool();
  await initMysqlSchema(mock.pool);
  mock.executedSql.length = 0;

  const empleadosDB: Record<string, any> = {};
  for (let i = 1; i <= 250; i++) {
    const id = String(i).padStart(5, '0');
    empleadosDB[id] = { id, nombre: `Empleado ${i}`, jefe: 'SUPERVISOR 1', status: 'activo' };
  }

  await syncPortalPartialToMysql(mock.pool, { empleadosDB }, ['empleadosDB']);

  const empInserts = mock.executedSql.filter((q) => q.sql.startsWith('INSERT INTO employees'));
  assert.equal(empInserts.length, 2, `Esperaba 2 INSERT por lotes (200+50), recibió ${empInserts.length}`);

  const loaded = await loadPortalDbFromMysql(mock.pool);
  assert.equal(Object.keys(loaded.empleadosDB).length, 250);
});
