import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { buildPayrollExcelFile } from '../src/services/excelExportService';
import {
  CODES_SHEET_NAME,
  META_SHEET_NAME,
  parseReturnedPayrollExcel,
  resolveIncidenceCode,
} from '../src/services/payrollEmailWorkbook';
import { inferImapServer } from '../server/routes/imapInboundRoutes';
import type { EmployeeReport } from '../src/types/attendance';

test('payrollEmailWorkbook: resuelve los 8 códigos oficiales de incidencia (VAC, INC, PSG, PCG, FAL, CSG, PM, DES)', () => {
  assert.equal(resolveIncidenceCode('VAC'), 'Vacaciones');
  assert.equal(resolveIncidenceCode('inc'), 'Incapacidad');
  assert.equal(resolveIncidenceCode('PSG'), 'Permiso sin goce');
  assert.equal(resolveIncidenceCode('PCG'), 'Permiso con goce');
  assert.equal(resolveIncidenceCode('FAL'), 'Falta');
  assert.equal(resolveIncidenceCode('CSG'), 'Checado sin Gafete');
  assert.equal(resolveIncidenceCode('PM'), 'Pase Médico');
  assert.equal(resolveIncidenceCode('DES'), 'Descanso');
  assert.equal(resolveIncidenceCode('CODIGO_INEXISTENTE'), null);
});

test('payrollEmailWorkbook: round-trip completo de Excel devuelto (1 checada faltante auto-aprobada, 2 faltantes pendiente formato RH, código VAC)', async () => {
  const sampleReports: EmployeeReport[] = [
    {
      empleado: {
        id: '00615',
        nombre: 'OSCAR VALENZUELA',
        jefe: 'EUDIS ZENON',
        horario: 'ADMO',
        status: 'activo',
      },
      dias: [
        {
          isoDate: '2026-12-24',
          dayName: 'Jueves',
          dayOfWeek: 4,
          entrada: '08:00',
          salida: '--:--', // Solo falta 1 checada
          hNormal: 0,
          hExtra: 0,
          incidencia: 'Falta Salida',
          advertencia: 'Falta Salida',
          huerfana: true,
          rowClass: 'row-default',
          horarioProgramado: null,
          registrosCrudosDia: [],
        },
        {
          isoDate: '2026-12-25',
          dayName: 'Viernes',
          dayOfWeek: 5,
          entrada: '--:--', // Faltan ambas checadas
          salida: '--:--',
          hNormal: 0,
          hExtra: 0,
          incidencia: 'Falta',
          advertencia: '',
          huerfana: false,
          rowClass: 'row-default',
          horarioProgramado: null,
          registrosCrudosDia: [],
        },
        {
          isoDate: '2026-12-26',
          dayName: 'Sábado',
          dayOfWeek: 6,
          entrada: '--:--',
          salida: '--:--',
          hNormal: 0,
          hExtra: 0,
          incidencia: 'Falta',
          advertencia: '',
          huerfana: false,
          rowClass: 'row-default',
          horarioProgramado: null,
          registrosCrudosDia: [],
        },
        {
          isoDate: '2026-12-27',
          dayName: 'Domingo',
          dayOfWeek: 0,
          entrada: '08:00',
          salida: '19:30',
          hNormal: 8,
          hExtra: 2.5,
          incidencia: 'Asistencia',
          advertencia: '⏰ TIEMPO EXTRA (+2.50 HRS)',
          huerfana: false,
          rowClass: 'row-default',
          horarioProgramado: null,
          registrosCrudosDia: [],
        },
        {
          isoDate: '2026-12-28',
          dayName: 'Lunes',
          dayOfWeek: 1,
          entrada: '08:00',
          salida: '18:30',
          hNormal: 8,
          hExtra: 1.5,
          incidencia: 'Asistencia',
          advertencia: '⏰ TIEMPO EXTRA (+1.50 HRS)',
          huerfana: false,
          rowClass: 'row-default',
          horarioProgramado: null,
          registrosCrudosDia: [],
        },
      ],
      totalNormal: 16,
      totalExtra: 0,
      asistencias: 2,
      faltas: 2,
      retardos: 0,
      asistenciaPerfecta: false,
    },
  ];

  // 1. Generar el Excel oficial (incluye hoja de códigos + hoja oculta __CEMENQ_META__)
  const built = await buildPayrollExcelFile(sampleReports, 52, 'EUDIS ZENON');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(built.buffer as any);

  assert.ok(wb.getWorksheet(CODES_SHEET_NAME), 'Debe incluir hoja visible Códigos e Instrucciones');
  const metaSheet = wb.getWorksheet(META_SHEET_NAME);
  assert.ok(metaSheet, 'Debe incluir hoja oculta __CEMENQ_META__');
  assert.equal(metaSheet?.state, 'veryHidden');

  // 2. Simular que el supervisor edita el Excel y lo regresa por correo
  const mainSheet = wb.worksheets[0];
  assert.equal(mainSheet.getRow(2).getCell(10).value, 'Autorizar TE');
  assert.equal(mainSheet.getRow(2).getCell(11).value, 'Incidencia');

  mainSheet.eachRow(row => {
    const fecha = String(row.getCell(4).value || '').trim();
    if (fecha === '2026-12-24') {
      // Agrega solo la salida faltante -> 1 checada faltante -> CSG auto-aprobado
      row.getCell(7).value = '17:00';
    } else if (fecha === '2026-12-25') {
      // Agrega entrada y salida donde faltaban ambas -> CSG pendiente de formato en RH
      row.getCell(6).value = '08:05';
      row.getCell(7).value = '17:05';
    } else if (fecha === '2026-12-26') {
      // Captura código VAC en Incidencia (Columna K = 11)
      row.getCell(11).value = 'VAC';
    } else if (fecha === '2026-12-27') {
      // Autoriza Tiempo Extra en Columna J (10)
      row.getCell(10).value = 'SI';
    } else if (fecha === '2026-12-28') {
      // Rechaza Tiempo Extra en Columna J (10)
      row.getCell(10).value = 'NO';
    }
  });

  const returnedBuf = await wb.xlsx.writeBuffer();
  const parsed = await parseReturnedPayrollExcel(returnedBuf as ArrayBuffer, 'eudis@cemenquin.com');

  assert.ok(parsed, 'Debe parsear correctamente el Excel devuelto');
  assert.equal(parsed!.semanaNumero, 52);
  assert.equal(parsed!.supervisorName, 'EUDIS ZENON');
  assert.equal(parsed!.dayUpdates.length, 5);
  assert.equal(parsed!.autoIncidents.length, 2);
  assert.equal(parsed!.autoApprovedCsgCount, 1);
  assert.equal(parsed!.pendingFormatCount, 1);
  assert.equal(parsed!.overtimeApprovedCount, 1);
  assert.equal(parsed!.overtimeRejectedCount, 1);

  const csgOneMissing = parsed!.autoIncidents.find(i => i.fechaInicio === '2026-12-24');
  assert.equal(csgOneMissing?.tipo, 'Checado sin Gafete');
  assert.equal(csgOneMissing?.status, 'aprobada');
  assert.equal(csgOneMissing?.autoAprobadaPorSupervisor, true);

  const csgTwoMissing = parsed!.autoIncidents.find(i => i.fechaInicio === '2026-12-25');
  assert.equal(csgTwoMissing?.tipo, 'Checado sin Gafete');
  assert.equal(csgTwoMissing?.status, 'pendiente');
  assert.equal(csgTwoMissing?.autoAprobadaPorSupervisor, false);
  assert.ok(csgTwoMissing?.motivo.includes('formato firmado'));

  const vacDay = parsed!.dayUpdates.find(u => u.isoDate === '2026-12-26');
  assert.equal(vacDay?.newIncidence, 'Vacaciones');

  const teApprovedDay = parsed!.dayUpdates.find(u => u.isoDate === '2026-12-27');
  assert.equal(teApprovedDay?.overtimeApproved, true);

  const teRejectedDay = parsed!.dayUpdates.find(u => u.isoDate === '2026-12-28');
  assert.equal(teRejectedDay?.overtimeApproved, false);
});

test('inferImapServer: infiere automáticamente el servidor IMAP desde la configuración SMTP existente', () => {
  assert.deepEqual(inferImapServer('smtp.gmail.com', 'rh@gmail.com'), { host: 'imap.gmail.com', port: 993 });
  assert.deepEqual(inferImapServer('smtp.hostinger.com', 'rh@cemenquin.tech'), { host: 'imap.hostinger.com', port: 993 });
  assert.deepEqual(inferImapServer('smtp.office365.com', 'rh@cemenquin.com'), { host: 'outlook.office365.com', port: 993 });
});
