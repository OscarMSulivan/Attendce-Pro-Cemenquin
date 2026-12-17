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

function buildWorkbookFromMatrix(matrix: unknown[][], sheetName = 'Hoja1'): ParsedExcelWorkbook {
  const getSheetMatrix = (_sheetName?: string, defval: unknown = ''): unknown[][] =>
    matrix.map((row) => row.map((cell) => (cell === '' || cell === null || cell === undefined ? defval : cell)));

  const getSheetObjects = (_sheetName?: string, defval: unknown = ''): Record<string, unknown>[] => {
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
        const v = row[cIdx];
        obj[h] = v !== undefined && v !== '' && v !== null ? v : defval;
      });
      objects.push(obj);
    }
    return objects;
  };

  return {
    sheetNames: [sheetName],
    getSheetMatrix,
    getSheetObjects,
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseHtmlTableToMatrix(html: string): unknown[][] {
  const matrix: unknown[][] = [];
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    cellRegex.lastIndex = 0;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
      const plain = decodeHtmlEntities(cellMatch[1].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      cells.push(plain);
    }
    if (cells.length > 0) matrix.push(cells);
  }
  return matrix;
}

function parseSpreadsheetXmlToMatrix(xml: string): unknown[][] {
  const matrix: unknown[][] = [];
  const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
  const cellRegex = /<Cell\b([^>]*)>([\s\S]*?)<\/Cell>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowXml = rowMatch[1];
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    cellRegex.lastIndex = 0;
    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const attrs = cellMatch[1] || '';
      const idxMatch = attrs.match(/Index="(\d+)"/i);
      if (idxMatch) {
        const targetIdx = Math.max(0, Number(idxMatch[1]) - 1);
        while (cells.length < targetIdx) cells.push('');
      }
      const dataMatch = cellMatch[2].match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
      const val = dataMatch ? decodeHtmlEntities(dataMatch[1]).trim() : '';
      cells.push(val);
    }
    if (cells.length > 0) matrix.push(cells);
  }
  return matrix;
}

function parseDelimitedTextToMatrix(text: string): unknown[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const sample = lines.slice(0, 5).join('\n');
  const tabCount = (sample.match(/\t/g) || []).length;
  const semiCount = (sample.match(/;/g) || []).length;
  const commaCount = (sample.match(/,/g) || []).length;
  const delim = tabCount >= commaCount && tabCount >= semiCount ? '\t' : semiCount > commaCount ? ';' : ',';

  const matrix: unknown[][] = [];
  for (const line of lines) {
    const row: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        row.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    row.push(cur.trim());
    matrix.push(row);
  }
  return matrix;
}

/**
 * Carga un ArrayBuffer/Uint8Array de archivo Excel de forma segura.
 * Soporta .xlsx (OOXML ZIP con ExcelJS), tablas HTML guardadas como .xls,
 * XML Spreadsheet 2003 (.xls) y CSV/TSV con extensión .xls/.csv.
 */
export async function readExcelWorkbook(buffer: ArrayBuffer | Uint8Array): Promise<ParsedExcelWorkbook> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 4) {
    throw new Error('El archivo está vacío o dañado.');
  }

  // 1. Detectar firma OLE2 binaria de Excel 97-2003 (.xls antiguo: D0 CF 11 E0 A1 B1 1A E1)
  const isOle2LegacyXls =
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1;

  if (isOle2LegacyXls) {
    const { parseBiff8XlsBuffer } = await import('./biff8Reader');
    const parsed = parseBiff8XlsBuffer(bytes);
    const defaultSheet = parsed.sheetNames[0] || 'Hoja1';
    const resolveMatrix = (sheetName?: string): unknown[][] =>
      (sheetName && parsed.matrices[sheetName]) || parsed.matrices[defaultSheet] || [];

    return {
      sheetNames: parsed.sheetNames,
      getSheetMatrix: (sheetName?: string, defval: unknown = '') =>
        resolveMatrix(sheetName).map((row) =>
          row.map((cell) => (cell === '' || cell === null || cell === undefined ? defval : cell))
        ),
      getSheetObjects: (sheetName?: string, defval: unknown = '') =>
        buildWorkbookFromMatrix(resolveMatrix(sheetName), sheetName || defaultSheet).getSheetObjects(
          sheetName,
          defval
        ),
    };
  }

  // 2. Si NO empieza con firma ZIP ("PK\x03\x04"), intentar formatos de texto comunes exportados como .xls
  const isZipXlsx = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (!isZipXlsx) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const head = decoded.slice(0, 2000).toLowerCase();
    if (head.includes('<table') || head.includes('<tr') || head.includes('<html')) {
      const matrix = parseHtmlTableToMatrix(decoded);
      if (matrix.length > 0) return buildWorkbookFromMatrix(matrix, 'HTML');
    }
    if (head.includes('<workbook') || head.includes('<row') || head.includes('schemas-microsoft-com:office:spreadsheet')) {
      const matrix = parseSpreadsheetXmlToMatrix(decoded);
      if (matrix.length > 0) return buildWorkbookFromMatrix(matrix, 'XML');
    }
    if (!decoded.includes('\u0000')) {
      const matrix = parseDelimitedTextToMatrix(decoded);
      if (matrix.length > 0) return buildWorkbookFromMatrix(matrix, 'CSV');
    }
    throw new Error(
      'Formato de archivo no reconocido como Excel (.xlsx). Ábrelo en Excel y guárdalo como "Libro de Excel (.xlsx)" o "CSV" para subirlo.'
    );
  }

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
