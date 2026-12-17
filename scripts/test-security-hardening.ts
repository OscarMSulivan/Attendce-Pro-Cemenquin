import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  createRateLimiter,
  safeEqualStrings,
  verifyMetaWebhookSignature,
  verifyPassword,
} from '../src/services/serverSecurity.ts';
import {
  buildSecurityHeaders,
  safeErrorMessage,
  scopeSyncForNonAdmin,
  validateBase64Attachment,
  validateDevicePayload,
  validateEmailSendPayload,
  validatePasswordStrength,
} from '../src/services/serverValidation.ts';
import { excelSerialToDateParts, readExcelWorkbook } from '../src/utils/excelReader.ts';

test('Punto 1 y 5: fortaleza de contraseña >= 8 chars, comparación timing-safe y sin fallback vacío', () => {
  assert.equal(validatePasswordStrength('1234').ok, false);
  assert.equal(validatePasswordStrength('1234567').ok, false);
  assert.equal(validatePasswordStrength('Segura2026!').ok, true);
  assert.equal(validatePasswordStrength('x'.repeat(129)).ok, false);

  assert.equal(safeEqualStrings('123456', '123456'), true);
  assert.equal(safeEqualStrings('123456', '123457'), false);
  assert.equal(safeEqualStrings('123456', '12345'), false);

  assert.equal(verifyPassword('12345', ''), false);
});

test('Punto 3: scopeSyncForNonAdmin impide que Supervisor A altere incidencias, liberaciones o evaluaciones de Supervisor B', () => {
  const beforeDb = {
    incidents: [
      { id: 'inc-a', supervisorName: 'SUPERVISOR A', tipo: 'Retardo' },
      { id: 'inc-b', supervisorName: 'SUPERVISOR B', tipo: 'Falta' },
    ],
    releases: {
      '49__SUPERVISOR A': { supervisorName: 'SUPERVISOR A', status: 'pendiente' },
      '49__SUPERVISOR B': { supervisorName: 'SUPERVISOR B', status: 'liberada' },
    },
    evaluationRecords: [
      { id: 'ev-a', supervisor: 'SUPERVISOR A', calificacionFinal: 80 },
      { id: 'ev-b', supervisor: 'SUPERVISOR B', calificacionFinal: 95 },
    ],
  };

  const supervisorA = {
    id: 'user_sup_a',
    role: 'supervisor',
    name: 'Supervisor A',
    supervisorName: 'SUPERVISOR A',
    assignedLists: ['SUPERVISOR A'],
  };

  // Supervisor A intenta borrar/alterar datos de Supervisor B y actualizar los suyos
  const maliciousBody = {
    incidents: [
      { id: 'inc-a', supervisorName: 'SUPERVISOR A', tipo: 'Justificado' },
      { id: 'inc-b', supervisorName: 'SUPERVISOR B', tipo: 'BORRADO_POR_A' },
    ],
    releases: {
      '49__SUPERVISOR A': { supervisorName: 'SUPERVISOR A', status: 'liberada' },
      '49__SUPERVISOR B': { supervisorName: 'SUPERVISOR B', status: 'cancelada' },
    },
    evaluationRecords: [
      { id: 'ev-a', supervisor: 'SUPERVISOR A', calificacionFinal: 90 },
      { id: 'ev-b', supervisor: 'SUPERVISOR B', calificacionFinal: 10 },
    ],
  };

  const scoped = scopeSyncForNonAdmin(beforeDb, maliciousBody, supervisorA);

  // Datos de Supervisor B deben permanecer intactos
  const incB = scoped.incidents?.find((i) => i.id === 'inc-b');
  assert.equal(incB?.tipo, 'Falta');
  const incA = scoped.incidents?.find((i) => i.id === 'inc-a');
  assert.equal(incA?.tipo, 'Justificado');

  assert.equal(scoped.releases?.['49__SUPERVISOR B']?.status, 'liberada');
  assert.equal(scoped.releases?.['49__SUPERVISOR A']?.status, 'liberada');

  const evB = scoped.evaluationRecords?.find((e) => e.id === 'ev-b');
  assert.equal(evB?.calificacionFinal, 95);
  const evA = scoped.evaluationRecords?.find((e) => e.id === 'ev-a');
  assert.equal(evA?.calificacionFinal, 90);

  // Regresión real: formato español `supervisorNombre` + clave con un solo guion bajo y acentos
  const supProd = {
    id: 'user_prod',
    role: 'supervisor',
    name: 'Carlos Producción',
    assignedLists: ['PRODUCCION'],
  };
  const realReleaseScoped = scopeSyncForNonAdmin(
    { releases: {}, incidents: [] },
    {
      releases: {
        '50_PRODUCCIÓN': {
          id: '50_PRODUCCIÓN',
          supervisorNombre: 'PRODUCCIÓN',
          status: 'liberado',
          liberadoPor: 'Carlos Producción',
        },
        '50_ALMACEN': {
          id: '50_ALMACEN',
          supervisorNombre: 'ALMACEN',
          status: 'liberado',
        },
      },
      incidents: [
        { id: 'inc-prod', supervisorNombre: 'PRODUCCIÓN', tipo: 'Permiso' },
        { id: 'inc-alm', supervisorNombre: 'ALMACEN', tipo: 'Permiso' },
      ],
    },
    supProd
  );
  assert.equal(realReleaseScoped.releases?.['50_PRODUCCIÓN']?.status, 'liberado');
  assert.equal(realReleaseScoped.releases?.['50_ALMACEN'], undefined);
  assert.equal(realReleaseScoped.incidents?.some((i) => i.id === 'inc-prod'), true);
  assert.equal(realReleaseScoped.incidents?.some((i) => i.id === 'inc-alm'), false);

  // Regresión: autorizaciones de tiempo extra y permisos de supervisor en reportes y dispersals abiertas
  const beforeReports = [
    {
      empleado: { id: '00101', nombre: 'Juan', jefe: 'PRODUCCIÓN' },
      totalNormal: 48,
      totalExtra: 4,
      dias: [{ isoDate: '2026-12-14', horasExtrasAutorizadas: undefined, incidencia: '' }],
    },
    {
      empleado: { id: '00202', nombre: 'Pedro', jefe: 'ALMACEN' },
      totalNormal: 48,
      totalExtra: 2,
      dias: [{ isoDate: '2026-12-14', horasExtrasAutorizadas: undefined, incidencia: '' }],
    },
  ];
  const editedReports = [
    {
      empleado: { id: '00101', nombre: 'Juan', jefe: 'PRODUCCIÓN' },
      totalNormal: 48,
      totalExtra: 0,
      dias: [{ isoDate: '2026-12-14', horasExtrasAutorizadas: false, incidencia: 'Permiso con Goce' }],
    },
    {
      empleado: { id: '00202', nombre: 'Pedro', jefe: 'ALMACEN' },
      totalNormal: 0,
      totalExtra: 0,
      dias: [{ isoDate: '2026-12-14', horasExtrasAutorizadas: false, incidencia: 'HACK' }],
    },
  ];
  const repScoped = scopeSyncForNonAdmin(
    {
      reportes: beforeReports,
      dispersals: [
        { id: 'disp_50', semanaNumero: 50, cerrada: false, cancelada: false, reportesSnapshot: beforeReports },
      ],
    },
    {
      reportes: editedReports,
      dispersals: [
        { id: 'disp_50', semanaNumero: 50, cerrada: false, cancelada: false, reportesSnapshot: editedReports },
      ],
    },
    supProd
  );
  // Cambios de su propio colaborador (PRODUCCIÓN) SÍ se guardan
  assert.equal(repScoped.reportes?.[0]?.dias?.[0]?.horasExtrasAutorizadas, false);
  assert.equal(repScoped.reportes?.[0]?.dias?.[0]?.incidencia, 'Permiso con Goce');
  assert.equal(repScoped.dispersals?.[0]?.reportesSnapshot?.[0]?.dias?.[0]?.horasExtrasAutorizadas, false);
  // Colaborador de otro supervisor (ALMACEN) permanece INTACTO
  assert.equal(repScoped.reportes?.[1]?.dias?.[0]?.incidencia, '');
  assert.equal(repScoped.dispersals?.[0]?.reportesSnapshot?.[1]?.dias?.[0]?.incidencia, '');
});

test('Punto 4 y 7: buildSecurityHeaders emite HSTS en HTTPS y CSP estricta sin unsafe-eval', () => {
  const httpsHeaders = buildSecurityHeaders({ isHttps: true });
  assert.equal(httpsHeaders['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains');
  assert.ok(httpsHeaders['Content-Security-Policy'].includes("default-src 'self'"));
  assert.ok(httpsHeaders['Content-Security-Policy'].includes("object-src 'none'"));
  assert.equal(httpsHeaders['Content-Security-Policy'].includes('unsafe-eval'), false);
  assert.equal(httpsHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(httpsHeaders['X-Frame-Options'], 'SAMEORIGIN');

  const httpHeaders = buildSecurityHeaders({ isHttps: false });
  assert.equal(httpHeaders['Strict-Transport-Security'], undefined);
});

test('Punto 6: validación estricta de adjuntos base64, dispositivos biométricos y envío de correos', () => {
  // Bloquear SVG/HTML/JS/PHP maliciosos
  assert.equal(validateBase64Attachment('data:image/svg+xml;base64,PHN2Zz4=').ok, false);
  assert.equal(validateBase64Attachment('data:text/html;base64,PHNjcmlwdD4=').ok, false);
  assert.equal(validateBase64Attachment('data:application/x-httpd-php;base64,PD9waHA=').ok, false);
  // Permitir PDF e imagen PNG válidos
  assert.equal(validateBase64Attachment('data:application/pdf;base64,JVBERi0xLjQ=').ok, true);
  assert.equal(validateBase64Attachment('data:image/png;base64,iVBORw0KGgo=').ok, true);
  // Rechazar adjunto sobredimensionado
  assert.equal(validateBase64Attachment('data:image/png;base64,' + 'A'.repeat(100), 50).ok, false);

  // Dispositivo biométrico
  assert.equal(validateDevicePayload({ name: 'Reloj Planta', port: 4370, pollDelaySec: 300 }).ok, true);
  assert.equal(validateDevicePayload({ name: '', port: 4370 }).ok, false);
  assert.equal(validateDevicePayload({ name: 'Reloj', port: 99999 }).ok, false);
  assert.equal(validateDevicePayload({ name: 'Reloj', pollDelaySec: 5 }).ok, false);
  assert.equal(validateDevicePayload({ name: 'Reloj', ip: '192.168.1.1; rm -rf /' }).ok, false);

  // Envío de correos
  assert.equal(validateEmailSendPayload({ dispatches: [] }).ok, false);
  assert.equal(validateEmailSendPayload({ dispatches: [{ email: 'no-es-correo' }] }).ok, false);
  assert.equal(validateEmailSendPayload({ dispatches: [{ email: 'sup@cemenquin.com' }] }).ok, true);
});

test('Punto 10: rate limiter bloquea exceso de peticiones devolviendo retryAfterSec > 0', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxAttempts: 3 });
  assert.equal(limiter.consume('ip:1').allowed, true);
  assert.equal(limiter.consume('ip:1').allowed, true);
  assert.equal(limiter.consume('ip:1').allowed, true);
  const blocked = limiter.consume('ip:1');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
});

test('Punto 12 (webhook Meta): requireSecret rechaza webhooks sin firma cuando appSecret está vacío', () => {
  assert.equal(verifyMetaWebhookSignature(Buffer.from('{}'), '', '', { requireSecret: true }), false);
  assert.equal(verifyMetaWebhookSignature(Buffer.from('{}'), 'sha256=invalida', 'mi_secreto', { requireSecret: true }), false);
});

test('Punto 13: safeErrorMessage oculta rutas internas y detalles en producción', () => {
  const internalErr = new Error('ENOENT: no such file /var/www/Attendce-Pro-Cemenquin/data/portal_db.json');
  const prodMsg = safeErrorMessage(internalErr, 'Error interno del servidor.', true);
  assert.equal(prodMsg, 'Error interno del servidor.');
  assert.equal(prodMsg.includes('/var/www'), false);

  const devMsg = safeErrorMessage(internalErr, 'Error interno del servidor.', false);
  assert.equal(devMsg, internalErr.message);
});

test('Punto 14: excelReader con ExcelJS reemplaza a xlsx y decodifica fechas seriales y hojas .xlsx', async () => {
  const parts = excelSerialToDateParts(44927); // 2023-01-01
  assert.deepEqual({ y: parts?.y, m: parts?.m, d: parts?.d }, { y: 2023, m: 1, d: 1 });

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Nomina');
  ws.addRow(['No_Emp', 'Nombre']);
  ws.addRow(['00123', 'Ana Prueba']);
  const raw = await wb.xlsx.writeBuffer();
  const buf = new Uint8Array(raw as ArrayBufferLike).slice().buffer;

  const parsed = await readExcelWorkbook(buf);
  assert.deepEqual(parsed.sheetNames, ['Nomina']);
  const objs = parsed.getSheetObjects('Nomina');
  assert.equal(objs.length, 1);
  assert.equal(objs[0]['No_Emp'], '00123');
  assert.equal(objs[0]['Nombre'], 'Ana Prueba');

  // Tabla HTML guardada como .xls (exportación típica de sistemas biométricos/CONTPAQi)
  const htmlXls = new TextEncoder().encode(
    '<html><body><table><tr><th>ID</th><th>Fecha</th></tr><tr><td>00747</td><td>2026-12-01 08:00</td></tr></table></body></html>'
  );
  const parsedHtml = await readExcelWorkbook(htmlXls);
  assert.equal(parsedHtml.getSheetObjects()[0]['ID'], '00747');

  // CSV/TSV guardado con extensión .xls
  const tsvXls = new TextEncoder().encode('ID\tFecha\n00907\t2026-12-01 08:05\n');
  const parsedTsv = await readExcelWorkbook(tsvXls);
  assert.equal(parsedTsv.getSheetObjects()[0]['ID'], '00907');

  // Binario OLE2 Excel 97-2003 (.xls antiguo) -> error claro en español (sin error críptico de JSZip)
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  await assert.rejects(
    () => readExcelWorkbook(ole2),
    /Guardar como.*xlsx/i
  );
});

