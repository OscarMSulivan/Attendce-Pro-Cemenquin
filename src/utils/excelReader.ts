/**
 * Lector seguro de archivos Excel (.xlsx) basado en ExcelJS.
 * Reemplaza a `xlsx@0.18.5` (vulnerable a Prototype Pollution y ReDoS sin parche en npm).
 */

import ExcelJS from 'exceljs';

export interface ExcelDateParts {
  y: number;
  m: number;
  d: number;
  H: number;
  M: number;
  S: number;
}

/**
 * Convierte un número serial de fecha de Excel (sistema 1900) a sus componentes calendario/hora.
 * Compatible con el bug histórico de Excel de 1900 (serial >= 60).
 */
export function excelSerialToDateParts(serial: number): ExcelDateParts | null {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const wholeDays = Math.floor(serial);
  const fractionalDay = serial - wholeDays;
  const adjustedDays = wholeDays >= 60 ? wholeDays - 1 : wholeDays;
  const utcMs = Date.UTC(1899, 11, 31) + adjustedDays * 86_400_000;
  const date = new Date(utcMs);
  if (Number.isNaN(date.getTime())) return null;

  const totalSeconds = Math.round(fractionalDay * 86_400);
  const H = Math.floor(totalSeconds / 3600) % 24;
  const M = Math.floor((totalSeconds % 3600) / 60);
  const S = totalSeconds % 60;

  return {
    y: date.getUTCFullYear(),
    m: date.getUTCMonth() + 1,
    d: date.getUTCDate(),
    H,
    M,
    S,
  };
}

/**
 * Extrae el valor primitivo o Date de una celda de ExcelJS (soporta fórmulas, richText e hipervínculos).
 */
export function unwrapExcelCellValue(val: unknown): unknown {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val;
  if (typeof val !== 'object') return val;

  const obj = val as Record<string, unknown>;
  if ('result' in obj && obj.result !== undefined) {
    return unwrapExcelCellValue(obj.result);
  }
  if (Array.isArray(obj.richText)) {
    return obj.richText
      .map((part: any) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  if (typeof obj.text === 'string') {
    return obj.text;
  }
  if (typeof obj.hyperlink === 'string') {
    return obj.hyperlink;
  }
  return String(val);
}

export interface ParsedExcelWorkbook {
  sheetNames: string[];
  getSheetMatrix: (sheetName?: string, defval?: unknown) => unknown[][];
  getSheetObjects: (sheetName?: string, defval?: unknown) => Record<string, unknown>[];
}

function worksheetToMatrix(sheet: ExcelJS.Worksheet, defval: unknown = ''): unknown[][] {
  const matrix: unknown[][] = [];
  const rowCount = sheet.rowCount || 0;
  const colCount = sheet.columnCount || 0;

  for (let r = 1; r <= rowCount; r++) {
    const row = sheet.getRow(r);
    const outRow: unknown[] = [];
    let hasValue = false;
    const maxCol = Math.max(colCount, row.cellCount || 0);
    for (let c = 1; c <= maxCol; c++) {
      const cell = row.getCell(c);
      const raw = cell?.value;
      if (raw === null || raw === undefined) {
        outRow.push(defval);
      } else {
        const unwrapped = unwrapExcelCellValue(raw);
        if (unwrapped !== '' && unwrapped !== null && unwrapped !== undefined) {
          hasValue = true;
        }
        outRow.push(unwrapped === '' ? defval : unwrapped);
      }
    }
    if (hasValue || matrix.length > 0) {
      matrix.push(outRow);
    }
  }

  // Recortar filas completamente vacías al final
  while (
    matrix.length > 0 &&
    matrix[matrix.length - 1].every((v) => v === '' || v === null || v === undefined)
  ) {
    matrix.pop();
  }

  return matrix;
}

/**
 * Carga un ArrayBuffer/Uint8Array de archivo .xlsx con ExcelJS de forma segura.
 */
export async function readExcelWorkbook(buffer: ArrayBuffer | Uint8Array): Promise<ParsedExcelWorkbook> {
  const wb = new ExcelJS.Workbook();
  const data = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  await wb.xlsx.load(data as ArrayBuffer);

  const sheetNames = wb.worksheets.map((ws) => ws.name);

  const resolveSheet = (sheetName?: string): ExcelJS.Worksheet | undefined => {
    if (sheetName) {
      const found = wb.getWorksheet(sheetName);
      if (found) return found;
    }
    return wb.worksheets[0];
  };

  const getSheetMatrix = (sheetName?: string, defval: unknown = ''): unknown[][] => {
    const ws = resolveSheet(sheetName);
    if (!ws) return [];
    return worksheetToMatrix(ws, defval);
  };

  const getSheetObjects = (sheetName?: string, defval: unknown = ''): Record<string, unknown>[] => {
    const matrix = getSheetMatrix(sheetName, defval);
    if (matrix.length < 2) return [];
    const rawHeaders = matrix[0];
    const headers: string[] = [];
    const seen = new Map<string, number>();

    rawHeaders.forEach((cell, idx) => {
      const base = String(cell ?? '').trim() || `__EMPTY_${idx}`;
      const count = seen.get(base) || 0;
      seen.set(base, count + 1);
      headers.push(count === 0 ? base : `${base}_${count}`);
    });

    const objects: Record<string, unknown>[] = [];
    for (let r = 1; r < matrix.length; r++) {
      const row = matrix[r];
      const obj: Record<string, unknown> = {};
      headers.forEach((h, cIdx) => {
        obj[h] = row[cIdx] !== undefined ? row[cIdx] : defval;
      });
      objects.push(obj);
    }
    return objects;
  };

  return {
    sheetNames,
    getSheetMatrix,
    getSheetObjects,
  };
}

/**
 * Exporta una o más hojas de objetos planos a un archivo .xlsx descargable usando ExcelJS.
 */
export async function exportSheetsToExcel(
  sheets: Array<{ name: string; rows: Record<string, unknown>[] }>,
  filename: string
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const safeName = sheet.name.slice(0, 31) || 'Hoja1';
    const ws = wb.addWorksheet(safeName);
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    if (rows.length > 0) {
      const headers = Object.keys(rows[0]);
      ws.addRow(headers);
      ws.getRow(1).font = { bold: true };
      for (const r of rows) {
        ws.addRow(headers.map((h) => r[h] ?? ''));
      }
    }
  }
  const raw = await wb.xlsx.writeBuffer();
  const blob = new Blob([raw], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const { default: saveAs } = await import('file-saver');
  saveAs(blob, filename);
}
