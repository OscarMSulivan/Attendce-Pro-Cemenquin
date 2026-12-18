import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  calcularMetricasDia,
  generarReporteAsistencia,
} from '../src/core/attendanceEngine';
import {
  buildContpaqiPayrollData,
  DEFAULT_CONTPAQI_CONFIG,
} from '../src/services/contpaqiExportService';
import {
  createRateLimiter,
  getClientIp,
  hashPassword,
  isPasswordHashed,
  sanitizePortalStateForUser,
  signSessionToken,
  verifyMetaWebhookSignature,
  verifyPassword,
  verifySessionToken,
} from '../src/services/serverSecurity';
import {
  buildZkUdpPacket,
  computeZkChecksum,
  decodeZkTime,
  getClockPartsForUtcOffset,
} from '../src/services/zkProtocol';
import {
  buildOtpAuthUri,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from '../src/services/totpService';
import {
  appendAuditEvent,
  detectPortalSyncAuditEvents,
  readAuditEvents,
} from '../src/services/serverAudit';
import { parseCsvTextWithHeaders } from '../src/utils/csvParser';
import { calculateDistanceMeters } from '../src/utils/geofence';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Employee, EventsDB, ScheduleConfig } from '../src/types/attendance';

const SHIFT_8_17 = { entrada: '08:00', salida: '17:00', comida: 60 };

test('calcularMetricasDia: asistencia puntual, retardo, descanso, vacaciones y checada huérfana', () => {
  const puntual = calcularMetricasDia('08:00', '17:00', SHIFT_8_17, 8, false, undefined, '2026-10-12', true);
  assert.equal(puntual.incidencia, 'Asistencia');
  assert.ok(puntual.hNormal >= 8, `Esperaba >= 8 hrs normales, obtuve ${puntual.hNormal}`);
  assert.equal(puntual.huerfana, false);

  const retardo = calcularMetricasDia('08:25', '17:00', SHIFT_8_17, 8, false, undefined, '2026-10-12', true);
  assert.match(retardo.incidencia, /Retardo/i);

  const sinChecada = calcularMetricasDia('--:--', '--:--', SHIFT_8_17, 8, false, undefined, '2026-10-12', true);
  assert.equal(sinChecada.hNormal, 0);

  const descanso = calcularMetricasDia('--:--', '--:--', null, 8, false, undefined, '2026-10-18', true);
  assert.match(descanso.incidencia, /Descanso/i);
  assert.equal(descanso.hNormal, 0);

  const vac = calcularMetricasDia('--:--', '--:--', SHIFT_8_17, 8, false, 'VAC', '2026-10-12', true);
  assert.match(vac.incidencia, /Vacaciones/i);

  const huerfana = calcularMetricasDia('08:02', '--:--', SHIFT_8_17, 8, false, undefined, '2026-10-12', true);
  assert.equal(huerfana.huerfana, true);
});

test('generarReporteAsistencia + buildContpaqiPayrollData: semana completa y exportación CONTPAQi', () => {
  const horariosDB: Record<string, ScheduleConfig> = {
    MAT: {
      nombre: 'Matutino L-V',
      dias: {
        0: null,
        1: SHIFT_8_17,
        2: SHIFT_8_17,
        3: SHIFT_8_17,
        4: SHIFT_8_17,
        5: SHIFT_8_17,
        6: null,
      },
    },
  };

  const empleados: Employee[] = [
    {
      id: '00615',
      nombre: 'OSCAR VALENZUELA',
      jefe: 'OSCAR VALENZUELA',
      horario: 'MAT',
      sueldoDiario: 850,
    },
  ];

  const makeDay = (ent: string, sal: string, ret = false) => ({
    entradas: { '0': [ent] },
    salidas: { '1': [sal] },
    todas: [ent, sal],
    rstHoras: [],
    registrosCrudos: [],
    isRST: false,
    ret,
  });

  const eventosDB: EventsDB = {
    '00615': {
      '2026-10-12': makeDay('08:00', '17:00'),
      '2026-10-13': makeDay('08:20', '17:00', true),
      // 2026-10-14 sin checadas -> Falta
      '2026-10-15': makeDay('08:00', '17:00'),
      '2026-10-16': makeDay('08:00', '17:00'),
    },
  };

  const { reportes, resumen } = generarReporteAsistencia(
    empleados,
    eventosDB,
    {},
    horariosDB,
    '2026-10-12',
    '2026-10-18'
  );

  assert.equal(reportes.length, 1);
  assert.equal(reportes[0].dias.length, 7);
  assert.equal(reportes[0].asistencias, 3);
  assert.equal(reportes[0].retardos, 1);
  assert.ok(reportes[0].totalNormal >= 30, `Esperaba >= 30 hrs normales, obtuve ${reportes[0].totalNormal}`);
  assert.equal(resumen.totalRetardos, 1);

  const contpaqi = buildContpaqiPayrollData(reportes, 42, {}, DEFAULT_CONTPAQI_CONFIG);
  assert.equal(contpaqi.datesInPeriod.length, 7);
  assert.ok(contpaqi.formatRows.length >= 1, 'Debe generar filas de incidencias para CONTPAQi');
  assert.ok(contpaqi.movements.some(m => m.codigoEmpleado === '00615'));
});

test('serverSecurity: scrypt password hashing, legacy fallback y timing-safe verification', () => {
  const hashed = hashPassword('S3cur3!Pass');
  assert.ok(isPasswordHashed(hashed));
  assert.notEqual(hashed, 'S3cur3!Pass');
  assert.equal(verifyPassword('S3cur3!Pass', hashed), true);
  assert.equal(verifyPassword('wrongpass', hashed), false);

  // Compatibilidad con ID numérico 5 dígitos
  const numHash = hashPassword('00615');
  assert.equal(verifyPassword('615', numHash), true);
  assert.equal(verifyPassword('00615', numHash), true);
  assert.equal(verifyPassword('00616', numHash), false);

  // Contraseña legada en texto plano
  assert.equal(verifyPassword('legacy123', 'legacy123'), true);
  assert.equal(verifyPassword('wrong', 'legacy123'), false);
});

test('serverSecurity: HMAC session tokens (válido, manipulado y expirado)', () => {
  const secret = 'test_secret_key_32_bytes_minimum_value';
  const validToken = signSessionToken({ uid: 'user_admin', role: 'admin', exp: Date.now() + 60_000 }, secret);
  const verified = verifySessionToken(validToken, secret);
  assert.equal(verified?.uid, 'user_admin');
  assert.equal(verified?.role, 'admin');

  // Token manipulado
  const tampered = validToken.slice(0, -2) + 'xx';
  assert.equal(verifySessionToken(tampered, secret), null);

  // Token expirado
  const expired = signSessionToken({ uid: 'user_admin', role: 'admin', exp: Date.now() - 1000 }, secret);
  assert.equal(verifySessionToken(expired, secret), null);
});

test('serverSecurity: Meta WhatsApp X-Hub-Signature-256 verification', () => {
  const secret = 'meta_app_secret_123';
  const body = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }), 'utf-8');
  const validSig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

  assert.equal(verifyMetaWebhookSignature(body, validSig, secret), true);
  assert.equal(verifyMetaWebhookSignature(body, 'sha256=deadbeef', secret), false);
  assert.equal(verifyMetaWebhookSignature(body, undefined, secret), false);
});

test('serverSecurity: sanitizePortalStateForUser oculta passwords, SMTP y salarios según rol', () => {
  const rawDb = {
    users: [{ id: 'u1', username: 'admin', password: 'scrypt$salt$hash', role: 'admin' }],
    emailConfig: { smtpHost: 'smtp.host.com', smtpPass: 'supersecret' },
    config: { emailServer: { smtpHost: 'smtp.host.com', smtpPass: 'supersecret' } },
    empleadosDB: { '00615': { id: '00615', nombre: 'OSCAR', jefe: 'SUP_A', sueldoDiario: 950 } },
    evaluationRecords: [{ id: 'e1', employeeId: '00615', supervisorNombre: 'SUP_A', sueldoActual: 28500, incrementoPesos: 1500 }],
  };

  // Supervisor: no ve passwords, ni smtpPass, ni salarios (de su propio equipo)
  const supState = sanitizePortalStateForUser(rawDb, { id: 'u2', role: 'supervisor', supervisorName: 'SUP_A' });
  assert.equal(supState.users[0].password, undefined);
  assert.equal(supState.emailConfig.smtpPass, undefined);
  assert.equal(supState.config.emailServer.smtpPass, undefined);
  assert.equal(supState.empleadosDB['00615'].sueldoDiario, undefined);
  assert.equal(supState.evaluationRecords[0].sueldoActual, undefined);

  // Gerente: ve salarios para calibración de su alcance, pero no passwords ni smtpPass
  const gerState = sanitizePortalStateForUser(rawDb, { id: 'u3', role: 'supervisor', isGerente: true, supervisorName: 'SUP_A' });
  assert.equal(gerState.users[0].password, undefined);
  assert.equal(gerState.emailConfig.smtpPass, undefined);
  assert.equal(gerState.empleadosDB['00615'].sueldoDiario, 950);
  assert.equal(gerState.evaluationRecords[0].sueldoActual, 28500);

  // Admin: no recibe hashes de password y smtpPass viene enmascarado
  const adminState = sanitizePortalStateForUser(rawDb, { id: 'u1', role: 'admin' });
  assert.equal(adminState.users[0].password, undefined);
  assert.equal(adminState.emailConfig.smtpPass, '••••••••');
  assert.equal(adminState.empleadosDB['00615'].sueldoDiario, 950);
});

test('zkProtocol: buildZkUdpPacket construye cabecera de 8 bytes con checksum válido', () => {
  const pkt = buildZkUdpPacket(1000, 0x1234, 0x0001);
  assert.equal(pkt.length, 8);
  assert.equal(pkt.readUInt16LE(0), 1000);
  assert.equal(pkt.readUInt16LE(4), 0x1234);
  assert.equal(pkt.readUInt16LE(6), 0x0001);
  assert.equal(pkt.readUInt16LE(2), computeZkChecksum(pkt));
});

test('serverSecurity: createRateLimiter bloquea fuerza bruta, respeta reset y ventana de tiempo', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxAttempts: 3 });
  const t0 = 1_000_000;

  assert.equal(limiter.check('1.2.3.4', t0).allowed, true);
  limiter.recordFailure('1.2.3.4', t0);
  limiter.recordFailure('1.2.3.4', t0 + 1000);
  assert.equal(limiter.check('1.2.3.4', t0 + 2000).allowed, true);
  limiter.recordFailure('1.2.3.4', t0 + 3000);

  const blocked = limiter.check('1.2.3.4', t0 + 4000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 55);

  // Después de vencer la ventana vuelve a permitir
  assert.equal(limiter.check('1.2.3.4', t0 + 61_000).allowed, true);

  // Reset libera de inmediato
  limiter.consume('5.6.7.8', t0);
  limiter.consume('5.6.7.8', t0);
  limiter.consume('5.6.7.8', t0);
  assert.equal(limiter.consume('5.6.7.8', t0).allowed, false);
  limiter.reset('5.6.7.8');
  assert.equal(limiter.consume('5.6.7.8', t0).allowed, true);

  assert.equal(getClientIp({ ip: '203.0.113.5', headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.5' } }), '203.0.113.5');
});

test('serverAudit: detecta cambios de sueldo/incidencias/nómina y persiste JSONL filtrable', () => {
  const beforeDb = {
    users: [{ id: 'u1', name: 'Admin', role: 'admin', active: true }],
    empleadosDB: { '00615': { id: '00615', nombre: 'OSCAR', sueldoDiario: 800 } },
    incidents: [{ id: 'inc1', tipo: 'Vacaciones', empleadoId: '00615', empleadoNombre: 'OSCAR', status: 'pendiente' }],
    releases: {},
  };
  const body = {
    empleadosDB: { '00615': { id: '00615', nombre: 'OSCAR', sueldoDiario: 920 } },
    incidents: [{ id: 'inc1', tipo: 'Vacaciones', empleadoId: '00615', empleadoNombre: 'OSCAR', status: 'aprobada' }],
    releases: { '42_OSCAR': { supervisorNombre: 'OSCAR', semanaNumero: 42, status: 'liberada' } },
  };
  const detected = detectPortalSyncAuditEvents(beforeDb, body, { id: 'u1', name: 'Admin', role: 'admin' }, '127.0.0.1');
  assert.equal(detected.length, 3);
  assert.ok(detected.some(e => e.category === 'salaries' && e.summary.includes('800 → $920')));
  assert.ok(detected.some(e => e.category === 'incidents' && e.action === 'incident_aprobada'));
  assert.ok(detected.some(e => e.category === 'payroll' && e.action === 'payroll_released'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cemenq-audit-'));
  const auditFile = path.join(tmpDir, 'audit_log.jsonl');
  try {
    for (const ev of detected) appendAuditEvent(auditFile, null, ev);
    const all = readAuditEvents(auditFile);
    assert.equal(all.length, 3);
    assert.equal(all[0].category, 'payroll'); // más reciente primero
    const onlySalaries = readAuditEvents(auditFile, { category: 'salaries', search: '920' });
    assert.equal(onlySalaries.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('csvParser: parseCsvTextWithHeaders soporta comillas, comas internas, CRLF y filas vacías', () => {
  const csv = '\uFEFFCodigo,Nombre,Supervisor\r\n00615,"VALENZUELA, OSCAR","OSCAR ""JEFE"""\r\n\r\n00053,SILVA JOSE,EUDIS\n';
  const { headers, rows } = parseCsvTextWithHeaders(csv);
  assert.deepEqual(headers, ['Codigo', 'Nombre', 'Supervisor']);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Codigo, '00615');
  assert.equal(rows[0].Nombre, 'VALENZUELA, OSCAR');
  assert.equal(rows[0].Supervisor, 'OSCAR "JEFE"');
  assert.equal(rows[1].Codigo, '00053');
});

test('geofence: calculateDistanceMeters calcula 0m mismo punto, dentro y fuera de radio', () => {
  // Mismo punto (Planta Cemenquin ref)
  assert.equal(calculateDistanceMeters(25.6866, -100.3161, 25.6866, -100.3161), 0);

  // ~55m hacia el norte (dentro de geocerca de 150m)
  const near = calculateDistanceMeters(25.6866, -100.3161, 25.6871, -100.3161);
  assert.ok(near > 45 && near < 65, `Se esperaba ~55m, obtuvo ${near}m`);

  // ~1.1km hacia el norte (fuera de geocerca de 150m)
  const far = calculateDistanceMeters(25.6866, -100.3161, 25.6966, -100.3161);
  assert.ok(far > 1000 && far < 1200, `Se esperaba ~1112m, obtuvo ${far}m`);
});

test('totpService: genera secreto Base32, URI otpauth:// y valida códigos RFC 6238 con ventana ±30s', () => {
  const secret = generateTotpSecret();
  assert.ok(/^[A-Z2-7]{32}$/.test(secret), `Secreto Base32 inválido: ${secret}`);

  const uri = buildOtpAuthUri({ secret, accountName: 'oscar@cemenquin.com', issuer: 'CemenQtime' });
  assert.ok(uri.startsWith('otpauth://totp/CemenQtime%3Aoscar%40cemenquin.com?'));
  assert.ok(uri.includes(`secret=${secret}`));

  const now = 1_765_000_000_000;
  const codeNow = generateTotpCode(secret, now);
  assert.equal(codeNow.length, 6);
  assert.equal(verifyTotpCode(secret, codeNow, now), true);
  assert.equal(verifyTotpCode(secret, codeNow, now + 29_000), true);
  assert.equal(verifyTotpCode(secret, '000000', now + 300_000), false);
});

test('zkProtocol: getClockPartsForUtcOffset codifica y decodifica exactamente la hora de UTC-6', () => {
  // 2026-12-09 20:30:15 UTC -> en UTC-6 debe ser 2026-12-09 14:30:15
  const fixedUtc = Date.UTC(2026, 11, 9, 20, 30, 15);
  const parts = getClockPartsForUtcOffset(-6, fixedUtc);
  assert.equal(parts.timestamp, '2026-12-09 14:30:15');
  const decoded = decodeZkTime(parts.zkEncoded);
  assert.equal(decoded?.timestamp, '2026-12-09 14:30:15');
});

