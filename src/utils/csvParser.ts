/**
 * Parser CSV RFC-4180 ligero sin dependencias externas (reemplaza papaparse).
 * Soporta comillas dobles, comas internas, saltos de línea CRLF/LF y codificación ISO-8859-1 / UTF-8.
 */

export function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some(cell => cell.trim() !== '')) rows.push(row);
  return rows;
}

export function parseCsvTextWithHeaders(text: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const matrix = parseCsvMatrix(text);
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map(h => h.trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = cells[c] ?? '';
    }
    rows.push(obj);
  }
  return { headers, rows };
}

export async function parseCsvFileWithHeaders(
  file: File,
  encoding = 'ISO-8859-1'
): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
  const buffer = await file.arrayBuffer();
  const decoder = new TextDecoder(encoding);
  return parseCsvTextWithHeaders(decoder.decode(buffer));
}
