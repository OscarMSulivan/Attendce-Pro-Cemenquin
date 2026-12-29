import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  createRateLimiter,
  escapeHtml,
  getClientIp,
  getStateCacheTier,
  isAdminAccount,
  safeEqualStrings,
  sanitizePortalStateForUser,
  sanitizeUsersForActorRole,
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
  validateFieldCheckinEvidence,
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

  // Binario OLE2/BIFF8 (.xls de TEMPOCONTROL® / Crystal Reports) -> parseado nativamente sin xlsx
  const makeRec = (op: number, payload: number[]) => [
    op & 0xff,
    (op >> 8) & 0xff,
    payload.length & 0xff,
    (payload.length >> 8) & 0xff,
    ...payload,
  ];
  const makeLabelRec = (r: number, c: number, text: string) => {
    const bytes = Array.from(text).map((ch) => ch.charCodeAt(0));
    return makeRec(0x0204, [
      r & 0xff,
      (r >> 8) & 0xff,
      c & 0xff,
      (c >> 8) & 0xff,
      0,
      0,
      bytes.length & 0xff,
      (bytes.length >> 8) & 0xff,
      0, // compressed 8-bit
      ...bytes,
    ]);
  };
  const globalBof = makeRec(0x0809, [0, 6, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const sheetNameBytes = Array.from('Eventos').map((ch) => ch.charCodeAt(0));
  const globalEof = makeRec(0x000a, []);
  const bofOffset = globalBof.length + (4 + 8 + sheetNameBytes.length) + globalEof.length;
  const boundsheet = makeRec(0x0085, [
    bofOffset & 0xff,
    (bofOffset >> 8) & 0xff,
    (bofOffset >> 16) & 0xff,
    (bofOffset >> 24) & 0xff,
    0,
    0,
    sheetNameBytes.length,
    0,
    ...sheetNameBytes,
  ]);
  const sheetStream = [
    ...globalBof,
    ...boundsheet,
    ...globalEof,
    ...makeRec(0x0809, [0, 6, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...makeLabelRec(0, 0, 'CodigoEmpleado'),
    ...makeLabelRec(0, 1, 'FechaHoraRegistrada'),
    ...makeLabelRec(0, 2, 'CodigoEvento'),
    ...makeLabelRec(1, 0, '00016'),
    ...makeLabelRec(1, 1, '11/12/2026 09:09:01 a. m.'),
    ...makeLabelRec(1, 2, 'ENT'),
    ...makeRec(0x000a, []),
  ];
  // Empaquetar en contenedor OLE2 CFBF mínimo (4096 bytes para el Workbook -> FAT normal)
  const wbPadded = new Uint8Array(4096);
  wbPadded.set(sheetStream, 0);
  // Layout: Header (512) | Sec 0: FAT | Sec 1: Dir | Sec 2..9: Workbook (8 sectores = 4096B)
  const ole2File = new Uint8Array(512 + 10 * 512);
  const dv = new DataView(ole2File.buffer);
  ole2File.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  dv.setUint16(24, 0x003e, true);
  dv.setUint16(26, 0x0003, true);
  dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, 9, true); // sectorSize = 512
  dv.setUint16(32, 6, true);
  dv.setUint32(44, 1, true); // 1 FAT sector
  dv.setUint32(48, 1, true); // dirFirstSector = 1
  dv.setUint32(56, 4096, true); // miniCutoff
  dv.setUint32(60, 0xfffffffe, true);
  dv.setUint32(68, 0xfffffffe, true);
  dv.setUint32(76, 0, true); // DIFAT[0] = sector 0
  for (let i = 1; i < 109; i++) dv.setUint32(76 + i * 4, 0xffffffff, true);
  // Sector 0: FAT
  const fatOff = 512;
  for (let i = 0; i < 128; i++) dv.setUint32(fatOff + i * 4, 0xffffffff, true);
  dv.setUint32(fatOff + 0 * 4, 0xfffffffd, true); // FATSECT
  dv.setUint32(fatOff + 1 * 4, 0xfffffffe, true); // Dir ENDOFCHAIN
  for (let s = 2; s <= 8; s++) dv.setUint32(fatOff + s * 4, s + 1, true);
  dv.setUint32(fatOff + 9 * 4, 0xfffffffe, true); // Workbook ENDOFCHAIN
  // Sector 1: Directory (Entry 0 = Root Entry, Entry 1 = Workbook)
  const dirOff = 512 + 512;
  const writeDirName = (entryOff: number, name: string, type: number, startSec: number, size: number) => {
    for (let i = 0; i < name.length; i++) dv.setUint16(entryOff + i * 2, name.charCodeAt(i), true);
    dv.setUint16(entryOff + 64, (name.length + 1) * 2, true);
    ole2File[entryOff + 66] = type;
    dv.setUint32(entryOff + 116, startSec, true);
    dv.setUint32(entryOff + 120, size, true);
  };
  writeDirName(dirOff, 'Root Entry', 5, 0xfffffffe, 0);
  writeDirName(dirOff + 128, 'Workbook', 2, 2, 4096);
  // Sectores 2..9: Workbook
  ole2File.set(wbPadded, 512 + 2 * 512);

  const parsedBiff8 = await readExcelWorkbook(ole2File);
  assert.deepEqual(parsedBiff8.sheetNames, ['Eventos']);
  const biffRows = parsedBiff8.getSheetObjects('Eventos');
  assert.equal(biffRows.length, 1);
  assert.equal(biffRows[0]['CodigoEmpleado'], '00016');
  assert.equal(biffRows[0]['FechaHoraRegistrada'], '11/12/2026 09:09:01 a. m.');
  assert.equal(biffRows[0]['CodigoEvento'], 'ENT');
});

test('Paquete 1 (#11): escapeHtml neutraliza inyección HTML/XSS en plantillas de correo', () => {
  const payload = `<img src=x onerror="alert('xss')"> & "test"`;
  const escaped = escapeHtml(payload);
  assert.equal(escaped.includes('<img'), false);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt; &amp; &quot;test&quot;');
});

test('Paquete 1 (#6): getClientIp ignora X-Forwarded-For falsificado y usa req.ip de Express', () => {
  const ip = getClientIp({
    ip: '187.210.10.5',
    headers: { 'x-forwarded-for': '1.2.3.4, 187.210.10.5' },
    socket: { remoteAddress: '127.0.0.1' },
  });
  assert.equal(ip, '187.210.10.5');

  const fallback = getClientIp({
    headers: { 'x-forwarded-for': '9.9.9.9' },
    socket: { remoteAddress: '10.0.0.2' },
  });
  assert.equal(fallback, '10.0.0.2');
});

test('Paquete 1 (#5): RH no puede editar, borrar ni promover cuentas admin (role ni roles[])', () => {
  const existingUsers = [
    { id: 'user_admin', name: 'Admin Real', role: 'admin', email: 'admin@cemenquin.com', password: 'scrypt$original' },
    { id: 'user_multi', name: 'Dual Admin', role: 'supervisor', roles: ['supervisor', 'admin'], email: 'dual@cemenquin.com' },
    { id: 'user_sup', name: 'Supervisor 1', role: 'supervisor', roles: ['supervisor'], email: 'sup@cemenquin.com' },
  ];

  assert.equal(isAdminAccount(existingUsers[0]), true);
  assert.equal(isAdminAccount(existingUsers[1]), true);
  assert.equal(isAdminAccount(existingUsers[2]), false);

  // RH intenta: 1) cambiar correo/password de user_admin, 2) borrar user_multi omitiéndolo, 3) promover user_sup a admin en role y roles[]
  const maliciousPayload = [
    { id: 'user_admin', name: 'Hacked', role: 'admin', email: 'atacante@evil.com', password: 'hacked' },
    { id: 'user_sup', name: 'Supervisor 1', role: 'admin', roles: ['supervisor', 'admin'], email: 'sup@cemenquin.com' },
    { id: 'user_new', name: 'Nuevo', role: 'admin', roles: ['admin'], email: 'nuevo@cemenquin.com' },
  ];

  const sanitized = sanitizeUsersForActorRole(maliciousPayload, existingUsers, false);
  const adminAfter = sanitized.find(u => u.id === 'user_admin');
  const dualAfter = sanitized.find(u => u.id === 'user_multi');
  const supAfter = sanitized.find(u => u.id === 'user_sup');
  const newAfter = sanitized.find(u => u.id === 'user_new');

  // Cuentas admin existentes preservadas intactas (no editadas ni eliminadas)
  assert.equal(adminAfter?.email, 'admin@cemenquin.com');
  assert.equal(adminAfter?.password, 'scrypt$original');
  assert.ok(dualAfter, 'RH no puede eliminar cuentas con rol admin');
  // Ninguna cuenta no-admin recibió role='admin' ni 'admin' en roles[]
  assert.equal(supAfter?.role, 'rh');
  assert.deepEqual(supAfter?.roles, ['supervisor']);
  assert.equal(newAfter?.role, 'rh');
  assert.deepEqual(newAfter?.roles, ['rh']);
});

test('Paquete 3 (#10 LFPDPPP): supervisor solo recibe datos de sus empleados/listas y tiene llave de caché propia', () => {
  const supA = { id: 'user_sup_a', name: 'Carlos', role: 'supervisor', supervisorName: 'PRODUCCION', assignedLists: ['PRODUCCION'] };
  const supB = { id: 'user_sup_b', name: 'Laura', role: 'supervisor', supervisorName: 'ALMACEN', assignedLists: ['ALMACEN'] };

  // Llave de caché separada por usuario para que Supervisor A nunca reciba estado de Supervisor B
  assert.notEqual(getStateCacheTier(supA), getStateCacheTier(supB));
  assert.equal(getStateCacheTier({ id: 'u1', role: 'admin' }), 'admin_rh');

  const db = {
    users: [
      { id: 'user_sup_a', name: 'Carlos', role: 'supervisor', email: 'carlos@cemenquin.com', password: 'hash' },
      { id: 'user_sup_b', name: 'Laura', role: 'supervisor', email: 'laura@cemenquin.com', password: 'hash', notes: 'confidencial' },
    ],
    empleadosDB: {
      '00001': { id: '00001', nombre: 'EMP PROD', jefe: 'PRODUCCION', sueldoDiario: 500 },
      '00002': { id: '00002', nombre: 'EMP ALM', jefe: 'ALMACEN', sueldoDiario: 600 },
    },
    eventosDB: {
      '00001': { '2026-12-10': { todas: ['08:00', '17:00'] } },
      '00002': { '2026-12-10': { todas: ['09:00', '18:00'] } },
    },
    incidents: [
      { id: 'i1', empleadoId: '00001', supervisor: 'PRODUCCION' },
      { id: 'i2', empleadoId: '00002', supervisor: 'ALMACEN' },
    ],
    releases: {
      '50_PRODUCCION': { status: 'pendiente' },
      '50_ALMACEN': { status: 'liberado' },
    },
    evaluationRecords: [
      { id: 'e1', empleadoId: '00001', supervisorNombre: 'PRODUCCION', sueldoActual: 15000 },
      { id: 'e2', empleadoId: '00002', supervisorNombre: 'ALMACEN', sueldoActual: 18000 },
    ],
    emailLogs: [{ id: 'log1', subject: 'secreto' }],
  };

  const stateA = sanitizePortalStateForUser(db, supA);
  assert.deepEqual(Object.keys(stateA.empleadosDB), ['00001']);
  assert.equal(stateA.empleadosDB['00001'].sueldoDiario, undefined);
  assert.deepEqual(Object.keys(stateA.eventosDB), ['00001']);
  assert.equal(stateA.incidents.length, 1);
  assert.equal(stateA.incidents[0].id, 'i1');
  assert.deepEqual(Object.keys(stateA.releases), ['50_PRODUCCION']);
  assert.equal(stateA.evaluationRecords.length, 1);
  assert.equal(stateA.evaluationRecords[0].sueldoActual, undefined);
  assert.deepEqual(stateA.emailLogs, []);
  // De otros usuarios no expone email ni notes
  const otherUser = stateA.users.find((u: any) => u.id === 'user_sup_b');
  assert.equal(otherUser?.email, undefined);
  assert.equal(otherUser?.notes, undefined);
});

test('Paquete 3 (C4): validateFieldCheckinEvidence rechaza GPS falso (0,0), baja precisión y fotos con cabecera inválida', () => {
  // Rechaza (0,0) Null Island
  assert.equal(
    validateFieldCheckinEvidence({ latitude: 0, longitude: 0, accuracyMeters: 15, requireLocation: true }).ok,
    false
  );
  // Rechaza precisión demasiado baja (> 3000m) y acepta A-GPS en interiores (<= 3000m)
  assert.equal(
    validateFieldCheckinEvidence({ latitude: 20.67, longitude: -103.35, accuracyMeters: 5000, requireLocation: true }).ok,
    false
  );
  assert.equal(
    validateFieldCheckinEvidence({ latitude: 20.67, longitude: -103.35, accuracyMeters: 2000, requireLocation: true }).ok,
    true
  );
  // Rechaza texto renombrado como JPEG (magic bytes inválidos)
  const fakeJpg = `data:image/jpeg;base64,${Buffer.from('NO_SOY_UN_JPEG'.repeat(400)).toString('base64')}`;
  assert.equal(
    validateFieldCheckinEvidence({ latitude: 20.67, longitude: -103.35, accuracyMeters: 20, photoBase64: fakeJpg, requirePhoto: true }).ok,
    false
  );
  // Rechaza foto vacía / 1 pixel (< 4KB)
  const tinyJpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')}`;
  assert.equal(
    validateFieldCheckinEvidence({ latitude: 20.67, longitude: -103.35, accuracyMeters: 20, photoBase64: tinyJpg, requirePhoto: true }).ok,
    false
  );
  // Acepta JPEG válido >= 4KB con GPS preciso
  const validBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 0x42)]);
  const validJpg = `data:image/jpeg;base64,${validBuf.toString('base64')}`;
  assert.equal(
    validateFieldCheckinEvidence({
      latitude: 20.6736,
      longitude: -103.344,
      accuracyMeters: 18,
      photoBase64: validJpg,
      requireLocation: true,
      requirePhoto: true,
    }).ok,
    true
  );
});

test('sanitizePortalStateForUser: incluye colaboradores por assignedLists (acentos/puntuación/orden) y delegatedSupervisor sin fugar otros', () => {
  const db = {
    users: [
      { id: 'u_sup', name: 'Carlos', role: 'supervisor', assignedLists: ['Jose Silva'] },
      { id: 'u_del', name: 'Suplente', role: 'supervisor', delegatedSupervisor: 'Jose Silva' },
    ],
    empleadosDB: {
      '00101': { id: '00101', nombre: 'Colab Acento', jefe: 'JOSÉ SILVA', status: 'activo' },
      '00102': { id: '00102', nombre: 'Colab Invertido', jefe: 'SILVA, JOSE.', status: 'activo' },
      '00103': { id: '00103', nombre: 'Colab Campo Sup', supervisor: 'Jose  Silva', status: 'activo' },
      '00201': { id: '00201', nombre: 'Colab Otro', jefe: 'PEDRO LOPEZ', status: 'activo' },
    },
    reportes: [],
    dispersals: [],
    incidents: [],
    releases: {},
    evaluationRecords: [],
    notifications: [],
    fieldCheckins: [],
  };

  const stateByList = sanitizePortalStateForUser(db, db.users[0]);
  assert.deepEqual(Object.keys(stateByList.empleadosDB).sort(), ['00101', '00102', '00103']);

  const stateByDelegated = sanitizePortalStateForUser(db, db.users[1]);
  assert.deepEqual(Object.keys(stateByDelegated.empleadosDB).sort(), ['00101', '00102', '00103']);
});




