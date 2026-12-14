/**
 * Script CLI manual e idempotente para migrar los archivos JSON de CemenQtime hacia MySQL.
 *
 * Uso:
 *   npm run migrate:mysql
 *   npm run migrate:mysql -- --from=/ruta/a/tu/carpeta_data
 *   npm run migrate:mysql -- --only=users,employees,departments,schedules,biometric_devices,whatsapp_config
 *   npm run migrate:mysql -- --skip=dispersals,incidents,releases,punches,audit_logs
 *
 * Banderas útiles para un CORTE LIMPIO (conservar catálogos/usuarios y arrancar nómina en cero):
 *   npm run migrate:mysql -- --only=users,employees,departments,schedules,biometric_devices,whatsapp_config,config
 */

import fs from 'node:fs';
import path from 'node:path';
import { closeMysqlPool, initMysqlSchema } from '../server/db/mysqlPool';
import {
  appendAuditToMysql,
  syncBiometricHubToMysql,
  syncPortalPartialToMysql,
  syncWhatsappConfigToMysql,
} from '../server/db/mysqlStore';
import type { AuditEvent } from '../src/services/serverAudit';

const ALL_GROUPS = [
  'users',
  'employees',
  'departments',
  'schedules',
  'config',
  'incidents',
  'dispersals',
  'releases',
  'evaluations',
  'field_checkins',
  'biometric_devices',
  'punches',
  'whatsapp_config',
  'audit_logs',
] as const;

type MigrationGroup = (typeof ALL_GROUPS)[number];

function parseCliArgs(argv: string[]): {
  fromDir: string;
  selectedGroups: Set<MigrationGroup>;
} {
  let fromDir = process.env.CEMENQTIME_DATA_DIR
    ? path.resolve(process.env.CEMENQTIME_DATA_DIR)
    : path.resolve(process.cwd(), 'data');
  let onlyList: string[] | null = null;
  let skipList: string[] = [];

  for (const arg of argv) {
    if (arg.startsWith('--from=')) {
      fromDir = path.resolve(arg.slice('--from='.length));
    } else if (arg.startsWith('--only=')) {
      onlyList = arg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    } else if (arg.startsWith('--skip=')) {
      skipList = arg
        .slice('--skip='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    }
  }

  const base = new Set<MigrationGroup>(
    onlyList
      ? (onlyList.filter((g) => (ALL_GROUPS as readonly string[]).includes(g)) as MigrationGroup[])
      : [...ALL_GROUPS]
  );
  for (const sk of skipList) {
    base.delete(sk as MigrationGroup);
  }
  return { fromDir, selectedGroups: base };
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch (err) {
    console.warn(`⚠ No se pudo leer ${filePath}:`, err);
    return null;
  }
}

async function main(): Promise<void> {
  const { fromDir, selectedGroups } = parseCliArgs(process.argv.slice(2));
  console.log('==================================================================');
  console.log(' CemenQtime — Migrador Manual JSON -> MySQL (Idempotente)');
  console.log(` Origen JSON : ${fromDir}`);
  console.log(` Colecciones : ${Array.from(selectedGroups).join(', ')}`);
  console.log('==================================================================');

  const pool = await initMysqlSchema();
  const report: Array<{ collection: string; jsonCount: number; mysqlCount: number; status: string }> = [];

  // 1. portal_db.json
  const portalDb = readJsonIfExists<Record<string, any>>(path.join(fromDir, 'portal_db.json')) || {};
  const portalKeysToSync = new Set<string>();
  if (selectedGroups.has('users') && Array.isArray(portalDb.users)) {
    portalKeysToSync.add('users');
    if (Array.isArray(portalDb.deletedUserIds)) portalKeysToSync.add('deletedUserIds');
  }
  if (selectedGroups.has('employees') && portalDb.empleadosDB) {
    portalKeysToSync.add('empleadosDB');
    if (Array.isArray(portalDb.deletedEmployeeIds)) portalKeysToSync.add('deletedEmployeeIds');
  }
  if (selectedGroups.has('departments') && Array.isArray(portalDb.departmentsCatalog)) {
    portalKeysToSync.add('departmentsCatalog');
  }
  if (selectedGroups.has('schedules')) {
    if (portalDb.horarios) portalKeysToSync.add('horarios');
    if (portalDb.asignaciones) portalKeysToSync.add('asignaciones');
    if (Array.isArray(portalDb.deletedHorarioCodes)) portalKeysToSync.add('deletedHorarioCodes');
  }
  if (selectedGroups.has('config')) {
    if (portalDb.config) portalKeysToSync.add('config');
    if (portalDb.emailConfig) portalKeysToSync.add('emailConfig');
  }
  if (selectedGroups.has('incidents') && Array.isArray(portalDb.incidents)) {
    portalKeysToSync.add('incidents');
  }
  if (selectedGroups.has('dispersals') && Array.isArray(portalDb.dispersals)) {
    portalKeysToSync.add('dispersals');
  }
  if (selectedGroups.has('releases') && portalDb.releases) {
    portalKeysToSync.add('releases');
  }
  if (selectedGroups.has('evaluations')) {
    if (Array.isArray(portalDb.evaluationCampaigns)) portalKeysToSync.add('evaluationCampaigns');
    if (Array.isArray(portalDb.evaluationRecords)) portalKeysToSync.add('evaluationRecords');
  }
  if (selectedGroups.has('field_checkins') && Array.isArray(portalDb.fieldCheckins)) {
    portalKeysToSync.add('fieldCheckins');
  }

  if (portalKeysToSync.size > 0) {
    portalKeysToSync.add('updatedAt');
    await syncPortalPartialToMysql(pool, portalDb, portalKeysToSync);
  }

  // 2. biometric_hub.json
  const bioHub = readJsonIfExists<Record<string, any>>(path.join(fromDir, 'biometric_hub.json'));
  if (bioHub && (selectedGroups.has('biometric_devices') || selectedGroups.has('punches'))) {
    await syncBiometricHubToMysql(pool, {
      devices: selectedGroups.has('biometric_devices') && Array.isArray(bioHub.devices) ? bioHub.devices : [],
      punches: selectedGroups.has('punches') && Array.isArray(bioHub.punches) ? bioHub.punches : [],
      agentToken: String(bioHub.agentToken || ''),
      updatedAt: String(bioHub.updatedAt || new Date().toISOString()),
    });
  }

  // 3. whatsapp_bot_config.json
  const waCfg = readJsonIfExists<Record<string, any>>(path.join(fromDir, 'whatsapp_bot_config.json'));
  if (waCfg && selectedGroups.has('whatsapp_config')) {
    await syncWhatsappConfigToMysql(pool, waCfg);
  }

  // 4. audit_log.jsonl
  let auditJsonCount = 0;
  const auditPath = path.join(fromDir, 'audit_log.jsonl');
  if (selectedGroups.has('audit_logs') && fs.existsSync(auditPath)) {
    const lines = fs.readFileSync(auditPath, 'utf-8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as AuditEvent;
        if (parsed?.id) {
          await appendAuditToMysql(pool, parsed);
          auditJsonCount += 1;
        }
      } catch {
        // ignore malformed line
      }
    }
  }

  // Verificación de paridad (conteo JSON vs COUNT(*) en MySQL)
  const checks: Array<{ name: string; table: string; expected: number; enabled: boolean }> = [
    { name: 'users', table: 'users', expected: Array.isArray(portalDb.users) ? portalDb.users.length : 0, enabled: selectedGroups.has('users') },
    { name: 'employees', table: 'employees', expected: portalDb.empleadosDB ? Object.keys(portalDb.empleadosDB).length : 0, enabled: selectedGroups.has('employees') },
    { name: 'incidents', table: 'incidents', expected: Array.isArray(portalDb.incidents) ? portalDb.incidents.length : 0, enabled: selectedGroups.has('incidents') },
    { name: 'dispersals', table: 'dispersals', expected: Array.isArray(portalDb.dispersals) ? portalDb.dispersals.length : 0, enabled: selectedGroups.has('dispersals') },
    { name: 'releases', table: 'releases', expected: portalDb.releases ? Object.keys(portalDb.releases).length : 0, enabled: selectedGroups.has('releases') },
    { name: 'evaluation_campaigns', table: 'evaluation_campaigns', expected: Array.isArray(portalDb.evaluationCampaigns) ? portalDb.evaluationCampaigns.length : 0, enabled: selectedGroups.has('evaluations') },
    { name: 'evaluation_records', table: 'evaluation_records', expected: Array.isArray(portalDb.evaluationRecords) ? portalDb.evaluationRecords.length : 0, enabled: selectedGroups.has('evaluations') },
    { name: 'field_checkins', table: 'field_checkins', expected: Array.isArray(portalDb.fieldCheckins) ? portalDb.fieldCheckins.length : 0, enabled: selectedGroups.has('field_checkins') },
    { name: 'biometric_devices', table: 'biometric_devices', expected: Array.isArray(bioHub?.devices) ? bioHub.devices.length : 0, enabled: selectedGroups.has('biometric_devices') },
    { name: 'biometric_punches', table: 'biometric_punches', expected: Array.isArray(bioHub?.punches) ? bioHub.punches.length : 0, enabled: selectedGroups.has('punches') },
    { name: 'audit_logs', table: 'audit_logs', expected: auditJsonCount, enabled: selectedGroups.has('audit_logs') },
  ];

  for (const chk of checks) {
    if (!chk.enabled) continue;
    const [rows] = await pool.query(`SELECT COUNT(*) AS c FROM ${chk.table}`);
    const actual = Number(Array.isArray(rows) && rows[0] ? (rows[0] as any).c : 0);
    report.push({
      collection: chk.name,
      jsonCount: chk.expected,
      mysqlCount: actual,
      status: actual >= chk.expected ? 'OK' : 'MISMATCH',
    });
  }

  console.table(report);
  await closeMysqlPool();
  console.log('✓ Migración manual completada.');
}

main().catch(async (err) => {
  console.error('✗ Error en migración JSON -> MySQL:', err);
  await closeMysqlPool().catch(() => {});
  process.exit(1);
});
