/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import ExcelJS from 'exceljs';
import type { EmployeeReport } from '../types/attendance';
import type { IncidentRequest } from '../types/portal';

export interface IncidenceCodeDef {
  code: string;
  label: string;
  description: string;
}

export const INCIDENCE_EXCEL_CODES: IncidenceCodeDef[] = [
  { code: 'VAC', label: 'Vacaciones', description: 'Día de vacaciones autorizado' },
  { code: 'INC', label: 'Incapacidad', description: 'Incapacidad médica IMSS' },
  { code: 'PSG', label: 'Permiso sin goce', description: 'Permiso sin goce de sueldo' },
  { code: 'PCG', label: 'Permiso con goce', description: 'Permiso con goce de sueldo' },
  { code: 'FAL', label: 'Falta', description: 'Falta injustificada confirmada' },
  { code: 'CSG', label: 'Checado sin Gafete', description: 'Asistencia laborada con olvido de checada' },
  { code: 'PM', label: 'Pase Médico', description: 'Consulta o pase médico autorizado' },
  { code: 'DES', label: 'Descanso', description: 'Día de descanso semanal' },
];

const CODE_TO_LABEL = new Map<string, string>(
  INCIDENCE_EXCEL_CODES.map(item => [item.code.toUpperCase(), item.label])
);

const ALIAS_TO_LABEL = new Map<string, string>([
  ['VACACIONES', 'Vacaciones'],
  ['INCAPACIDAD', 'Incapacidad'],
  ['PERMISO SIN GOCE', 'Permiso sin goce'],
  ['PERMISO SIN GOCE DE SUELDO', 'Permiso sin goce'],
  ['PERMISO CON GOCE', 'Permiso con goce'],
  ['PERMISO CON GOCE DE SUELDO', 'Permiso con goce'],
  ['FALTA', 'Falta'],
  ['FALTA INJUSTIFICADA', 'Falta'],
  ['CHECADO SIN GAFETE', 'Checado sin Gafete'],
  ['PASE MEDICO', 'Pase Médico'],
  ['DESCANSO', 'Descanso'],
]);

function normalizeTextKey(val: unknown): string {
  return String(val ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

export function resolveIncidenceCode(raw: unknown): string | null {
  const key = normalizeTextKey(raw);
  if (!key) return null;
  if (CODE_TO_LABEL.has(key)) return CODE_TO_LABEL.get(key)!;
  if (ALIAS_TO_LABEL.has(key)) return ALIAS_TO_LABEL.get(key)!;
  return null;
}

export function normalizeExcelTimeCell(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Fracción de día de Excel (0..1) o serial con fracción
    const frac = val % 1;
    const totalMin = Math.round(frac * 24 * 60) % (24 * 60);
    const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
    const mm = String(totalMin % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const hh = String(val.getUTCHours()).padStart(2, '0');
    const mm = String(val.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  const str = String(val).trim();
  if (!str || str === '--:--' || str === '-' || str === 'N/A') return '';
  const m = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(am|pm|a\.?\s*m\.?|p\.?\s*m\.?))?$/i);
  if (!m) return '';
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ampm = (m[3] || '').toLowerCase().replace(/[\s.]/g, '');
  if (ampm === 'pm' && hh < 12) hh += 12;
  if (ampm === 'am' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeEmpId(raw: unknown): string {
  const s = String(raw ?? '').trim().replace(/^#/, '');
  if (!s) return '';
  return /^\d+$/.test(s) ? String(parseInt(s, 10)).padStart(5, '0') : s.toUpperCase();
}

export function parseOvertimeApprovalCell(val: unknown): boolean | null {
  const key = normalizeTextKey(val);
  if (!key) return null;
  if (key === 'SI' || key === 'YES' || key === 'TRUE' || key === '1' || key === 'AUTORIZADO' || key === 'AUTORIZAR') {
    return true;
  }
  if (key === 'NO' || key === 'FALSE' || key === '0' || key === 'RECHAZADO' || key === 'NO AUTORIZADO') {
    return false;
  }
  return null;
}

export interface EmbeddedPayrollMeta {
  version: 1;
  semanaNumero: number;
  supervisorName: string;
  generatedAt: string;
  baseline: Record<
    string,
    {
      empId: string;
      nombre: string;
      isoDate: string;
      entrada: string;
      salida: string;
      incidencia: string;
      hExtra?: number;
      horasExtrasAutorizadas?: boolean;
    }
  >;
}

export const META_SHEET_NAME = '__CEMENQ_META__';
export const CODES_SHEET_NAME = 'Códigos e Instrucciones';

/**
 * Adjunta al libro Excel de nómina:
 * 1) Hoja visible "Códigos e Instrucciones" con los códigos oficiales y la regla de 1 vs 2 checadas faltantes.
 * 2) Hoja oculta "__CEMENQ_META__" con el estado original para detectar automáticamente qué agregó/cambió el supervisor al responder el correo.
 */
export function attachMetadataAndCodesToWorkbook(
  workbook: ExcelJS.Workbook,
  reportes: EmployeeReport[],
  numeroSemana: number | string,
  supervisorName: string
): void {
  // 1. Hoja visible de Códigos e Instrucciones
  const codesSheet = workbook.addWorksheet(CODES_SHEET_NAME);
  codesSheet.columns = [
    { width: 14 },
    { width: 26 },
    { width: 58 },
  ];

  const titleRow = codesSheet.addRow(['CÓDIGOS DE INCIDENCIA E INSTRUCCIONES — CEMENQTIME']);
  codesSheet.mergeCells('A1:C1');
  titleRow.height = 28;
  titleRow.getCell(1).font = { name: 'Calibri', bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const introRow = codesSheet.addRow([
    'Puedes responder este correo adjuntando este archivo Excel modificado para liberar tu lista automáticamente en CemenQtime.',
  ]);
  codesSheet.mergeCells('A2:C2');
  introRow.height = 24;
  introRow.getCell(1).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E3A8A' } };
  introRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
  introRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };

  const ruleRow = codesSheet.addRow([
    '⚠️ REGLA DE CHECADAS FALTANTES: Si agregas 1 checada faltante (solo entrada o solo salida en formato HH:MM), el sistema creará y aprobará automáticamente el "Checado sin Gafete". Si a un día le faltan AMBAS checadas (entrada y salida) y las agregas aquí, tu lista SÍ se liberará al enviar el correo, pero deberás subir el formato firmado a RH en el sistema.',
  ]);
  codesSheet.mergeCells('A3:C3');
  ruleRow.height = 42;
  ruleRow.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF92400E' } };
  ruleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ruleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };

  const teRuleRow = codesSheet.addRow([
    '⏱️ TIEMPO EXTRA (COLUMNA J — "Autorizar TE"): Selecciona "SI" en el menú desplegable para autorizar el tiempo extra de ese día (se sumará directo a nómina y CONTPAQi®), o "NO" para rechazarlo. Si se deja en blanco, no se autoriza.',
  ]);
  codesSheet.mergeCells('A4:C4');
  teRuleRow.height = 32;
  teRuleRow.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF065F46' } };
  teRuleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  teRuleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };

  codesSheet.addRow([]);

  const hdr = codesSheet.addRow(['CÓDIGO', 'INCIDENCIA EN SISTEMA', 'USO EN COLUMNA "INCIDENCIA" (COLUMNA K)']);
  hdr.height = 22;
  for (let c = 1; c <= 3; c++) {
    const cell = hdr.getCell(c);
    cell.font = { name: 'Calibri', bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : 'left' };
  }

  INCIDENCE_EXCEL_CODES.forEach((item, idx) => {
    const r = codesSheet.addRow([item.code, item.label, item.description]);
    r.height = 20;
    const bg = idx % 2 === 0 ? 'FFFFFFFF' : 'FFF8FAFC';
    for (let c = 1; c <= 3; c++) {
      const cell = r.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.font = {
        name: 'Calibri',
        bold: c <= 2,
        size: 10,
        color: { argb: c === 1 ? 'FF1E3A8A' : 'FF0F172A' },
      };
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : 'left' };
    }
  });

  // 2. Hoja muy oculta con estado original (para diff exacto al recibir respuesta por correo)
  const baseline: EmbeddedPayrollMeta['baseline'] = {};
  for (const emp of reportes) {
    const empId = normalizeEmpId(emp.empleado?.id);
    if (!empId) continue;
    for (const d of emp.dias || []) {
      if (!d?.isoDate) continue;
      baseline[`${empId}|${d.isoDate}`] = {
        empId,
        nombre: emp.empleado.nombre || '',
        isoDate: d.isoDate,
        entrada: normalizeExcelTimeCell(d.entrada),
        salida: normalizeExcelTimeCell(d.salida),
        incidencia: String(d.incidencia || '').trim(),
        hExtra: Number(d.hExtra || 0),
        horasExtrasAutorizadas: d.horasExtrasAutorizadas,
      };
    }
  }

  const meta: EmbeddedPayrollMeta = {
    version: 1,
    semanaNumero: Number(numeroSemana) || 0,
    supervisorName: String(supervisorName || 'GENERAL').trim().toUpperCase(),
    generatedAt: new Date().toISOString(),
    baseline,
  };

  const metaSheet = workbook.addWorksheet(META_SHEET_NAME, { state: 'veryHidden' });
  const serialized = JSON.stringify(meta);
  // Dividir en bloques de 25,000 caracteres para respetar el límite de 32,767 chars por celda de Excel
  const CHUNK = 25000;
  for (let i = 0; i < serialized.length; i += CHUNK) {
    metaSheet.addRow([serialized.slice(i, i + CHUNK)]);
  }
}

export interface ReturnedPayrollDayUpdate {
  empId: string;
  nombre: string;
  isoDate: string;
  newEntrada?: string;
  newSalida?: string;
  newIncidence?: string;
  newNote?: string;
  overtimeApproved?: boolean;
  addedPunchesCount: 0 | 1 | 2;
  missingBothOriginally: boolean;
}

export interface ParsedReturnedPayrollExcel {
  semanaNumero: number;
  supervisorName: string;
  dayUpdates: ReturnedPayrollDayUpdate[];
  autoIncidents: IncidentRequest[];
  totalEmployeesInSheet: number;
  pendingFormatCount: number;
  autoApprovedCsgCount: number;
  overtimeApprovedCount: number;
  overtimeRejectedCount: number;
}

/**
 * Lee un archivo Excel devuelto por un supervisor (por correo o carga), lo compara contra
 * la hoja oculta __CEMENQ_META__, aplica códigos de incidencia (VAC, INC, PSG, PCG, FAL, CSG, PM, DES),
 * autoriza/rechaza Tiempo Extra (SI/NO en columna Autorizar TE) y genera automáticamente
 * las incidencias de "Checado sin Gafete" para las checadas agregadas.
 */
export async function parseReturnedPayrollExcel(
  buffer: Buffer | ArrayBuffer | Uint8Array,
  senderEmail?: string
): Promise<ParsedReturnedPayrollExcel | null> {
  const workbook = new ExcelJS.Workbook();
  const nodeBuf = Buffer.isBuffer(buffer)
    ? buffer
    : buffer instanceof Uint8Array
    ? Buffer.from(buffer)
    : Buffer.from(new Uint8Array(buffer));
  await workbook.xlsx.load(nodeBuf as any);

  const metaSheet = workbook.getWorksheet(META_SHEET_NAME);
  if (!metaSheet) {
    return null; // No es un Excel generado por CemenQtime
  }

  let rawJson = '';
  metaSheet.eachRow(row => {
    const val = row.getCell(1).value;
    if (typeof val === 'string') rawJson += val;
  });

  let meta: EmbeddedPayrollMeta;
  try {
    meta = JSON.parse(rawJson) as EmbeddedPayrollMeta;
  } catch {
    return null;
  }

  if (!meta || !meta.semanaNumero || !meta.baseline) {
    return null;
  }

  const mainSheet = workbook.worksheets.find(
    ws => ws.name !== META_SHEET_NAME && ws.name !== CODES_SHEET_NAME
  );
  if (!mainSheet) return null;

  // Detectar columnas dinámicamente desde la fila 2 (compatible con formato nuevo 13 cols y legado 12 cols)
  let colTe: number | null = null;
  let colInc = 10;
  let colComment = 12;
  const headerRow = mainSheet.getRow(2);
  headerRow.eachCell((cell, colNumber) => {
    const lbl = normalizeTextKey(cell.value);
    if (lbl === 'AUTORIZAR TE' || lbl === 'AUTORIZAR TIEMPO EXTRA') colTe = colNumber;
    else if (lbl === 'INCIDENCIA') colInc = colNumber;
    else if (lbl === 'COMENTARIOS') colComment = colNumber;
  });

  const dayUpdates: ReturnedPayrollDayUpdate[] = [];
  const autoIncidents: IncidentRequest[] = [];
  const seenEmpIds = new Set<string>();
  let pendingFormatCount = 0;
  let autoApprovedCsgCount = 0;
  let overtimeApprovedCount = 0;
  let overtimeRejectedCount = 0;
  const nowIso = new Date().toISOString();

  mainSheet.eachRow(row => {
    const rawId = row.getCell(1).value;
    const rawDate = row.getCell(4).value;
    if (rawId === null || rawId === undefined || rawDate === null || rawDate === undefined) return;

    const empId = normalizeEmpId(rawId);
    const dateStr =
      rawDate instanceof Date && !Number.isNaN(rawDate.getTime())
        ? rawDate.toISOString().slice(0, 10)
        : String(rawDate).trim();

    if (!empId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    seenEmpIds.add(empId);

    const key = `${empId}|${dateStr}`;
    const orig = meta.baseline[key];
    if (!orig) return;

    const cellEnt = normalizeExcelTimeCell(row.getCell(6).value);
    const cellSal = normalizeExcelTimeCell(row.getCell(7).value);
    const cellTeDecision = colTe ? parseOvertimeApprovalCell(row.getCell(colTe).value) : null;
    const cellIncRaw = String(row.getCell(colInc).value ?? '').trim();
    const cellComment = String(row.getCell(colComment).value ?? '').trim();

    const origHasEnt = Boolean(orig.entrada);
    const origHasSal = Boolean(orig.salida);
    const addedEnt = !origHasEnt && Boolean(cellEnt);
    const addedSal = !origHasSal && Boolean(cellSal);
    const changedEnt = Boolean(cellEnt) && cellEnt !== orig.entrada;
    const changedSal = Boolean(cellSal) && cellSal !== orig.salida;

    const addedPunchesCount = ((addedEnt ? 1 : 0) + (addedSal ? 1 : 0)) as 0 | 1 | 2;
    const missingBothOriginally = !origHasEnt && !origHasSal;

    const resolvedInc = resolveIncidenceCode(cellIncRaw);
    const incidenceChanged =
      Boolean(resolvedInc) &&
      normalizeTextKey(resolvedInc) !== normalizeTextKey(orig.incidencia);

    const overtimeChanged =
      cellTeDecision !== null && cellTeDecision !== orig.horasExtrasAutorizadas;

    if (overtimeChanged) {
      if (cellTeDecision === true) overtimeApprovedCount++;
      else overtimeRejectedCount++;
    }

    if (changedEnt || changedSal || incidenceChanged || overtimeChanged || cellComment) {
      dayUpdates.push({
        empId,
        nombre: orig.nombre,
        isoDate: dateStr,
        ...(changedEnt ? { newEntrada: cellEnt } : {}),
        ...(changedSal ? { newSalida: cellSal } : {}),
        ...(incidenceChanged && resolvedInc ? { newIncidence: resolvedInc } : {}),
        ...(overtimeChanged && cellTeDecision !== null ? { overtimeApproved: cellTeDecision } : {}),
        ...(cellComment ? { newNote: cellComment } : {}),
        addedPunchesCount,
        missingBothOriginally,
      });
    }

    // Si el supervisor agregó al menos 1 checada donde faltaba (o escribió código CSG), crear Checado sin Gafete
    if (addedPunchesCount > 0) {
      const autoApproved = !missingBothOriginally; // 1 faltante = aprobada automático; 2 faltantes = pendiente de formato en RH
      if (autoApproved) autoApprovedCsgCount++;
      else pendingFormatCount++;

      autoIncidents.push({
        id: `inc_mail_csg_${meta.semanaNumero}_${empId}_${dateStr}`,
        solicitanteId: 'email_inbound',
        solicitanteNombre: senderEmail ? `${meta.supervisorName} (${senderEmail})` : meta.supervisorName,
        solicitanteRol: 'supervisor',
        esParaMi: false,
        empleadoId: empId,
        empleadoNombre: orig.nombre || `Colaborador #${empId}`,
        supervisorNombre: meta.supervisorName,
        tipo: 'Checado sin Gafete',
        fechaInicio: dateStr,
        fechaFin: dateStr,
        entradaPropuesta: cellEnt || orig.entrada || undefined,
        salidaPropuesta: cellSal || orig.salida || undefined,
        motivo: autoApproved
          ? `Checado sin gafete generado automáticamente desde Excel recibido por correo (faltaba 1 checada · auto-aprobada).${cellComment ? ` Nota: ${cellComment}` : ''}`
          : `Checado sin gafete generado desde Excel recibido por correo (faltaban ambas checadas: requiere subir formato firmado a RH en el sistema).${cellComment ? ` Nota: ${cellComment}` : ''}`,
        status: autoApproved ? 'aprobada' : 'pendiente',
        autoAprobadaPorSupervisor: autoApproved,
        fechaCreacion: nowIso,
        ...(autoApproved
          ? {
              revisadoPor: `Auto-aprobado por Correo (${meta.supervisorName})`,
              fechaRevision: nowIso,
              notasResolucion: 'Faltaba únicamente 1 checada; validado automáticamente al recibir Excel de nómina.',
            }
          : {}),
      });
    }
  });

  return {
    semanaNumero: meta.semanaNumero,
    supervisorName: meta.supervisorName,
    dayUpdates,
    autoIncidents,
    totalEmployeesInSheet: seenEmpIds.size,
    pendingFormatCount,
    autoApprovedCsgCount,
    overtimeApprovedCount,
    overtimeRejectedCount,
  };
}
