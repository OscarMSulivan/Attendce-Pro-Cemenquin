/**
 * Lector puro en TypeScript (cero dependencias externas) para archivos Excel 97-2003 (.xls / OLE2 CFBF + BIFF8).
 * Permite leer reportes exportados por TEMPOCONTROL® / Crystal Reports / CONTPAQi directamente en el navegador
 * sin depender del paquete vulnerable `xlsx@0.18.5`.
 */

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readU16(buf: Uint8Array, off: number): number {
  return buf[off] | (buf[off + 1] << 8);
}

function readU32(buf: Uint8Array, off: number): number {
  return (
    (buf[off] |
      (buf[off + 1] << 8) |
      (buf[off + 2] << 16) |
      (buf[off + 3] << 24)) >>>
    0
  );
}

function readF64(buf: Uint8Array, off: number): number {
  const view = new DataView(buf.buffer, buf.byteOffset + off, 8);
  return view.getFloat64(0, true);
}

function decodeRkNumber(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2; // signed 30-bit integer
  } else {
    const tmp = new ArrayBuffer(8);
    const dv = new DataView(tmp);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    val = dv.getFloat64(0, true);
  }
  return isDiv100 ? val / 100 : val;
}

/**
 * Extrae el stream binario `Workbook` (o `Book`) desde un contenedor OLE2 CFBF (.xls).
 */
function extractOle2WorkbookStream(fileBytes: Uint8Array): Uint8Array {
  if (fileBytes.length < 512) {
    throw new Error('Archivo .xls incompleto (menos de 512 bytes).');
  }
  const sectorShift = readU16(fileBytes, 30);
  const sectorSize = 1 << (sectorShift || 9); // típicamente 512
  const miniSectorShift = readU16(fileBytes, 32);
  const miniSectorSize = 1 << (miniSectorShift || 6); // típicamente 64
  const dirFirstSector = readU32(fileBytes, 48);
  const miniCutoff = readU32(fileBytes, 56) || 4096;
  const miniFatFirstSector = readU32(fileBytes, 60);
  const difatFirstSector = readU32(fileBytes, 68);
  const difatCount = readU32(fileBytes, 72);

  const sectorOffset = (secId: number) => (secId + 1) * sectorSize;

  // 1. Recolectar sectores FAT desde la cabecera DIFAT (109 entradas) + cadena DIFAT adicional
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109; i++) {
    const sid = readU32(fileBytes, 76 + i * 4);
    if (sid !== FREESECT && sid !== ENDOFCHAIN) fatSectorIds.push(sid);
  }
  let difatSec = difatFirstSector;
  let difatGuard = 0;
  while (
    difatSec !== ENDOFCHAIN &&
    difatSec !== FREESECT &&
    difatGuard < difatCount + 64
  ) {
    difatGuard++;
    const off = sectorOffset(difatSec);
    if (off + sectorSize > fileBytes.length) break;
    const entriesPerSec = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSec; i++) {
      const sid = readU32(fileBytes, off + i * 4);
      if (sid !== FREESECT && sid !== ENDOFCHAIN) fatSectorIds.push(sid);
    }
    difatSec = readU32(fileBytes, off + entriesPerSec * 4);
  }

  // 2. Construir tabla FAT completa
  const fatEntriesPerSec = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * fatEntriesPerSec);
  for (let i = 0; i < fatSectorIds.length; i++) {
    const off = sectorOffset(fatSectorIds[i]);
    if (off + sectorSize > fileBytes.length) continue;
    for (let j = 0; j < fatEntriesPerSec; j++) {
      fat[i * fatEntriesPerSec + j] = readU32(fileBytes, off + j * 4);
    }
  }

  const readChain = (startSec: number, expectedLen?: number): Uint8Array => {
    const chunks: Uint8Array[] = [];
    let cur = startSec;
    let guard = 0;
    const maxSectors = Math.ceil(fileBytes.length / sectorSize) + 16;
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && guard < maxSectors) {
      guard++;
      const off = sectorOffset(cur);
      if (off + sectorSize > fileBytes.length) break;
      chunks.push(fileBytes.subarray(off, off + sectorSize));
      cur = fat[cur];
    }
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(expectedLen !== undefined ? Math.min(total, expectedLen) : total);
    let pos = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, out.length - pos);
      if (take <= 0) break;
      out.set(c.subarray(0, take), pos);
      pos += take;
    }
    return out;
  };

  // 3. Leer el directorio y localizar el stream "Workbook" o "Book"
  const dirBytes = readChain(dirFirstSector);
  let rootMiniStreamStart = ENDOFCHAIN;
  let rootMiniStreamSize = 0;
  let wbStart = ENDOFCHAIN;
  let wbSize = 0;

  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const nameLen = readU16(dirBytes, off + 64);
    const entryType = dirBytes[off + 66]; // 5=Root, 2=Stream
    if (nameLen < 2 || nameLen > 64) continue;
    let name = '';
    for (let k = 0; k < nameLen - 2; k += 2) {
      name += String.fromCharCode(readU16(dirBytes, off + k));
    }
    const startSec = readU32(dirBytes, off + 116);
    const streamSize = readU32(dirBytes, off + 120);
    if (entryType === 5) {
      rootMiniStreamStart = startSec;
      rootMiniStreamSize = streamSize;
    } else if (entryType === 2) {
      const lower = name.toLowerCase();
      if (lower === 'workbook' || lower === 'book') {
        wbStart = startSec;
        wbSize = streamSize;
      }
    }
  }

  if (wbStart === ENDOFCHAIN || wbSize === 0) {
    throw new Error('No se encontró el libro de trabajo (Workbook) dentro del archivo .xls.');
  }

  // Si el stream es >= miniCutoff, vive en la FAT normal
  if (wbSize >= miniCutoff) {
    return readChain(wbStart, wbSize);
  }

  // Si es más pequeño que miniCutoff (4096B), vive en el MiniStream
  const miniStream = readChain(rootMiniStreamStart, rootMiniStreamSize);
  const miniFatBytes = readChain(miniFatFirstSector);
  const miniFat = new Uint32Array(Math.floor(miniFatBytes.length / 4));
  for (let i = 0; i < miniFat.length; i++) {
    miniFat[i] = readU32(miniFatBytes, i * 4);
  }
  const out = new Uint8Array(wbSize);
  let pos = 0;
  let cur = wbStart;
  let guard = 0;
  while (cur !== ENDOFCHAIN && cur !== FREESECT && pos < wbSize && guard < 4096) {
    guard++;
    const off = cur * miniSectorSize;
    if (off + miniSectorSize > miniStream.length) break;
    const take = Math.min(miniSectorSize, wbSize - pos);
    out.set(miniStream.subarray(off, off + take), pos);
    pos += take;
    cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
  }
  return out;
}

/**
 * Decodifica una cadena BIFF8 (con soporte de bloques CONTINUE para SST grandes).
 */
function parseSstBlock(chunks: Uint8Array[]): string[] {
  if (chunks.length === 0 || chunks[0].length < 8) return [];
  const totalUnique = readU32(chunks[0], 4);
  const strings: string[] = [];

  let chunkIdx = 0;
  let offset = 8;

  const ensureAvailable = (need: number): boolean => {
    while (chunkIdx < chunks.length && offset >= chunks[chunkIdx].length) {
      chunkIdx++;
      offset = 0;
    }
    return chunkIdx < chunks.length && offset + need <= chunks[chunkIdx].length;
  };

  const readByte = (): number => {
    while (chunkIdx < chunks.length && offset >= chunks[chunkIdx].length) {
      chunkIdx++;
      offset = 0;
    }
    if (chunkIdx >= chunks.length) return 0;
    return chunks[chunkIdx][offset++];
  };

  const readShort = (): number => {
    const lo = readByte();
    const hi = readByte();
    return lo | (hi << 8);
  };

  const readInt = (): number => {
    const b0 = readByte();
    const b1 = readByte();
    const b2 = readByte();
    const b3 = readByte();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  };

  const skipBytes = (n: number) => {
    let rem = n;
    while (rem > 0 && chunkIdx < chunks.length) {
      const avail = chunks[chunkIdx].length - offset;
      if (avail <= 0) {
        chunkIdx++;
        offset = 0;
        continue;
      }
      const take = Math.min(avail, rem);
      offset += take;
      rem -= take;
    }
  };

  for (let s = 0; s < totalUnique && strings.length < 500_000; s++) {
    if (!ensureAvailable(3)) break;
    const charCount = readShort();
    let flags = readByte();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasRichText = (flags & 0x08) !== 0;
    const hasExt = (flags & 0x04) !== 0;

    const richRuns = hasRichText ? readShort() : 0;
    const extLen = hasExt ? readInt() : 0;

    let str = '';
    let charsRemaining = charCount;
    while (charsRemaining > 0 && chunkIdx < chunks.length) {
      if (offset >= chunks[chunkIdx].length) {
        chunkIdx++;
        offset = 0;
        if (chunkIdx >= chunks.length) break;
        // Al cruzar a un bloque CONTINUE en medio de una cadena, el primer byte indica el nuevo encoding
        flags = chunks[chunkIdx][offset++];
        isUtf16 = (flags & 0x01) !== 0;
      }
      const availBytes = chunks[chunkIdx].length - offset;
      const bytesPerChar = isUtf16 ? 2 : 1;
      const charsHere = Math.min(charsRemaining, Math.floor(availBytes / bytesPerChar));
      if (charsHere <= 0) {
        chunkIdx++;
        offset = 0;
        continue;
      }
      const chunk = chunks[chunkIdx];
      for (let c = 0; c < charsHere; c++) {
        if (isUtf16) {
          str += String.fromCharCode(chunk[offset] | (chunk[offset + 1] << 8));
          offset += 2;
        } else {
          str += String.fromCharCode(chunk[offset++]);
        }
      }
      charsRemaining -= charsHere;
    }

    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extLen > 0) skipBytes(extLen);
    strings.push(str);
  }

  return strings;
}

function decodeInlineBiffString(data: Uint8Array, startOff: number): string {
  if (startOff + 3 > data.length) return '';
  const charCount = readU16(data, startOff);
  const flags = data[startOff + 2];
  const isUtf16 = (flags & 0x01) !== 0;
  let pos = startOff + 3;
  if ((flags & 0x08) !== 0) pos += 2; // richText count
  if ((flags & 0x04) !== 0) pos += 4; // ext len
  let str = '';
  for (let i = 0; i < charCount; i++) {
    if (isUtf16) {
      if (pos + 2 > data.length) break;
      str += String.fromCharCode(readU16(data, pos));
      pos += 2;
    } else {
      if (pos + 1 > data.length) break;
      str += String.fromCharCode(data[pos++]);
    }
  }
  return str;
}

/**
 * Parsea un archivo binario Excel 97-2003 (.xls OLE2/BIFF8) y devuelve sus hojas como matrices 2D.
 */
export function parseBiff8XlsBuffer(
  fileBytes: Uint8Array
): { sheetNames: string[]; matrices: Record<string, unknown[][]> } {
  const wb = extractOle2WorkbookStream(fileBytes);

  // Recorrer registros BIFF8
  const sheetNames: string[] = [];
  const sheetOffsets: number[] = [];
  let sst: string[] = [];

  let pos = 0;
  while (pos + 4 <= wb.length) {
    const opcode = readU16(wb, pos);
    const len = readU16(wb, pos + 2);
    const dataStart = pos + 4;
    if (dataStart + len > wb.length) break;

    if (opcode === 0x0085 && len >= 8) {
      // BOUNDSHEET
      const bofOff = readU32(wb, dataStart);
      const nameLen = wb[dataStart + 6];
      const nameFlags = wb[dataStart + 7];
      const isUtf16 = (nameFlags & 0x01) !== 0;
      let sName = '';
      let p = dataStart + 8;
      for (let i = 0; i < nameLen; i++) {
        if (isUtf16) {
          if (p + 2 > dataStart + len) break;
          sName += String.fromCharCode(readU16(wb, p));
          p += 2;
        } else {
          if (p + 1 > dataStart + len) break;
          sName += String.fromCharCode(wb[p++]);
        }
      }
      sheetNames.push(sName || `Hoja${sheetNames.length + 1}`);
      sheetOffsets.push(bofOff);
    } else if (opcode === 0x00fc) {
      // SST + posibles registros CONTINUE (0x003C) inmediatos
      const chunks: Uint8Array[] = [wb.subarray(dataStart, dataStart + len)];
      let nextPos = dataStart + len;
      while (nextPos + 4 <= wb.length && readU16(wb, nextPos) === 0x003c) {
        const cLen = readU16(wb, nextPos + 2);
        const cStart = nextPos + 4;
        if (cStart + cLen > wb.length) break;
        chunks.push(wb.subarray(cStart, cStart + cLen));
        nextPos = cStart + cLen;
      }
      sst = parseSstBlock(chunks);
      pos = nextPos;
      continue;
    }

    pos = dataStart + len;
  }

  if (sheetOffsets.length === 0) {
    sheetNames.push('Hoja1');
    sheetOffsets.push(0);
  }

  const matrices: Record<string, unknown[][]> = {};

  for (let sIdx = 0; sIdx < sheetOffsets.length; sIdx++) {
    const sName = sheetNames[sIdx];
    const startOff = sheetOffsets[sIdx];
    const cellsByRow = new Map<number, Map<number, unknown>>();
    let maxRow = -1;
    let maxCol = -1;

    const setCell = (r: number, c: number, val: unknown) => {
      if (r < 0 || c < 0 || r > 200_000 || c > 2000) return;
      let rowMap = cellsByRow.get(r);
      if (!rowMap) {
        rowMap = new Map();
        cellsByRow.set(r, rowMap);
      }
      rowMap.set(c, val);
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
    };

    let p = startOff;
    let inSheet = false;
    let pendingFormulaCell: { r: number; c: number } | null = null;

    while (p + 4 <= wb.length) {
      const op = readU16(wb, p);
      const len = readU16(wb, p + 2);
      const d = p + 4;
      if (d + len > wb.length) break;

      if (op === 0x0809) {
        // BOF
        if (inSheet) break;
        inSheet = true;
      } else if (op === 0x000a) {
        // EOF
        if (inSheet) break;
      } else if (op === 0x00fd && len >= 10) {
        // LABELSST
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        const sstIdx = readU32(wb, d + 6);
        setCell(r, c, sst[sstIdx] ?? '');
        pendingFormulaCell = null;
      } else if ((op === 0x0204 || op === 0x00d6) && len >= 9) {
        // LABEL / RSTRING
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        setCell(r, c, decodeInlineBiffString(wb.subarray(d, d + len), 6));
        pendingFormulaCell = null;
      } else if (op === 0x0203 && len >= 14) {
        // NUMBER
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        setCell(r, c, readF64(wb, d + 6));
        pendingFormulaCell = null;
      } else if (op === 0x027e && len >= 10) {
        // RK
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        setCell(r, c, decodeRkNumber(readU32(wb, d + 6)));
        pendingFormulaCell = null;
      } else if (op === 0x00bd && len >= 10) {
        // MULRK
        const r = readU16(wb, d);
        const colFirst = readU16(wb, d + 2);
        const count = Math.floor((len - 6) / 6);
        for (let k = 0; k < count; k++) {
          const rkVal = readU32(wb, d + 4 + k * 6 + 2);
          setCell(r, colFirst + k, decodeRkNumber(rkVal));
        }
        pendingFormulaCell = null;
      } else if (op === 0x0205 && len >= 8) {
        // BOOLERR
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        const isErr = wb[d + 7] !== 0;
        if (!isErr) setCell(r, c, wb[d + 6] !== 0);
        pendingFormulaCell = null;
      } else if (op === 0x0006 && len >= 14) {
        // FORMULA (valor en caché)
        const r = readU16(wb, d);
        const c = readU16(wb, d + 2);
        const b6 = wb[d + 12];
        const b7 = wb[d + 13];
        if (b6 === 0xff && b7 === 0xff) {
          const kind = wb[d + 6];
          if (kind === 0) {
            pendingFormulaCell = { r, c }; // El siguiente registro STRING (0x0207) trae el texto
          } else if (kind === 1) {
            setCell(r, c, wb[d + 8] !== 0);
            pendingFormulaCell = null;
          } else {
            pendingFormulaCell = null;
          }
        } else {
          setCell(r, c, readF64(wb, d + 6));
          pendingFormulaCell = null;
        }
      } else if (op === 0x0207 && pendingFormulaCell && len >= 3) {
        // STRING resultado de FORMULA
        setCell(
          pendingFormulaCell.r,
          pendingFormulaCell.c,
          decodeInlineBiffString(wb.subarray(d, d + len), 0)
        );
        pendingFormulaCell = null;
      }

      p = d + len;
    }

    const matrix: unknown[][] = [];
    for (let r = 0; r <= maxRow; r++) {
      const rowMap = cellsByRow.get(r);
      const outRow: unknown[] = new Array(maxCol + 1).fill('');
      if (rowMap) {
        for (const [c, val] of rowMap.entries()) {
          outRow[c] = val;
        }
      }
      matrix.push(outRow);
    }
    matrices[sName] = matrix;
  }

  return { sheetNames, matrices };
}
