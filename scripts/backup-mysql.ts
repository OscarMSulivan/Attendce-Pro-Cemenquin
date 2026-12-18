import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import mysql from 'mysql2/promise';

const TABLES = [
  'users',
  'employees',
  'incidents',
  'dispersals',
  'releases',
  'evaluation_campaigns',
  'evaluation_records',
  'field_checkins',
  'biometric_devices',
  'biometric_punches',
  'audit_logs',
  'app_state_kv',
] as const;

async function main() {
  const host = process.env.MYSQL_HOST;
  const user = process.env.MYSQL_USER;
  const database = process.env.MYSQL_DATABASE;
  const password = process.env.MYSQL_PASSWORD || '';
  const port = Number(process.env.MYSQL_PORT || 3306);

  if (!host || !user || !database) {
    console.error('✗ Faltan variables de entorno: MYSQL_HOST, MYSQL_USER y MYSQL_DATABASE son obligatorias.');
    process.exit(1);
  }

  const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(process.cwd(), 'backups'));
  const retentionCount = Math.max(1, Number(process.env.BACKUP_RETENTION_COUNT || 14));
  fs.mkdirSync(backupDir, { recursive: true });

  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    connectTimeout: 15000,
  });

  try {
    const snapshot: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      database,
      tables: {} as Record<string, unknown[]>,
    };
    const tablesMap = snapshot.tables as Record<string, unknown[]>;

    for (const table of TABLES) {
      const [rows] = await conn.query(`SELECT * FROM \`${table}\``);
      tablesMap[table] = Array.isArray(rows) ? rows : [];
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `cemenqtime_mysql_${stamp}.json.gz`;
    const outPath = path.join(backupDir, filename);
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf-8'), { level: 9 });
    fs.writeFileSync(outPath, compressed, { mode: 0o600 });

    // Retención automática: conservar solo los últimos N respaldos
    const files = fs
      .readdirSync(backupDir)
      .filter(f => f.startsWith('cemenqtime_mysql_') && f.endsWith('.json.gz'))
      .sort()
      .reverse();
    for (const oldFile of files.slice(retentionCount)) {
      try {
        fs.unlinkSync(path.join(backupDir, oldFile));
      } catch {
        // ignorar errores al limpiar respaldos antiguos
      }
    }

    const totalRows = Object.values(tablesMap).reduce((acc, list) => acc + list.length, 0);
    console.log(
      `✓ Respaldo MySQL generado: ${outPath} (${(compressed.length / 1024).toFixed(1)} KB, ${totalRows} registros en ${TABLES.length} tablas)`
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('✗ Error al generar respaldo MySQL:', err?.message || err);
  process.exit(1);
});
