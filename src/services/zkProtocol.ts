/**
 * Motor de protocolo ZKTeco (ADMS / ICLOCK HTTP + TCP binario puerto 4370)
 * sin dependencias externas. Compatible con K40, MB360ID, UA860 y derivados.
 */

import net from 'node:net';
import dgram from 'node:dgram';
import type { BiometricConnectionMode, BiometricPunchRecord } from '../types/biometric';
import type { EventsDB, RawPunchItem } from '../types/attendance';

// Comandos estándar del protocolo ZKTeco
const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_AUTH = 1102;
const CMD_ATTLOG_RRQ = 13;
const CMD_PREPARE_DATA = 1500;
const CMD_DATA = 1501;
const CMD_FREE_DATA = 1502;
const CMD_ACK_OK = 2000;
const CMD_ACK_UNAUTH = 2005;
const CMD_GET_TIME = 201;
const CMD_SET_TIME = 202;

const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);

export function normalizeBiometricEmpId(raw: string | number | undefined | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    return s.padStart(5, '0');
  }
  return s.toUpperCase();
}

export function makeBiometricPunchId(employeeId: string, date: string, time: string): string {
  return `${employeeId}|${date}|${time}`;
}

/**
 * Calcula checksum RFC-1071 de 16 bits usado en paquetes ZKTeco.
 */
export function computeZkChecksum(buf: Buffer): number {
  let chksum = 0;
  let i = 0;
  const len = buf.length;
  while (i + 1 < len) {
    if (i !== 2) {
      chksum += buf.readUInt16LE(i);
    }
    i += 2;
  }
  if (len % 2 === 1) {
    chksum += buf[len - 1];
  }
  while (chksum > 0xffff) {
    chksum = (chksum & 0xffff) + (chksum >> 16);
  }
  return ~chksum & 0xffff;
}

/**
 * Construye un paquete UDP ZKTeco (8 bytes header ZK + payload, sin cabecera TCP).
 */
export function buildZkUdpPacket(
  command: number,
  sessionId: number,
  replyId: number,
  data: Buffer = Buffer.alloc(0)
): Buffer {
  const zkPayload = Buffer.alloc(8 + data.length);
  zkPayload.writeUInt16LE(command, 0);
  zkPayload.writeUInt16LE(0, 2); // checksum placeholder
  zkPayload.writeUInt16LE(sessionId & 0xffff, 4);
  zkPayload.writeUInt16LE(replyId & 0xffff, 6);
  if (data.length > 0) {
    data.copy(zkPayload, 8);
  }
  const checksum = computeZkChecksum(zkPayload);
  zkPayload.writeUInt16LE(checksum, 2);
  return zkPayload;
}

/**
 * Construye un paquete TCP ZKTeco completo (8 bytes header TCP + 8 bytes header ZK + payload).
 */
export function buildZkTcpPacket(
  command: number,
  sessionId: number,
  replyId: number,
  data: Buffer = Buffer.alloc(0)
): Buffer {
  const zkPayload = buildZkUdpPacket(command, sessionId, replyId, data);
  const tcpHeader = Buffer.alloc(8);
  TCP_MAGIC.copy(tcpHeader, 0);
  tcpHeader.writeUInt32LE(zkPayload.length, 4);

  return Buffer.concat([tcpHeader, zkPayload]);
}

/**
 * Genera el payload de 4 bytes para autenticación CommKey (CMD_AUTH) de ZKTeco.
 */
export function makeZkCommKey(key: number, sessionId: number, ticks = 50): Buffer {
  let k = 0;
  for (let i = 0; i < 32; i++) {
    if (key & (1 << i)) {
      k = ((k << 1) | 1) >>> 0;
    } else {
      k = (k << 1) >>> 0;
    }
  }
  k = (k + sessionId) >>> 0;
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(k, 0);
  buf[0] ^= 0x5a; // 'Z'
  buf[1] ^= 0x4b; // 'K'
  buf[2] ^= 0x53; // 'S'
  buf[3] ^= 0x4f; // 'O'

  const h0 = buf.readUInt16LE(0);
  const h1 = buf.readUInt16LE(2);
  buf.writeUInt16LE(h1, 0);
  buf.writeUInt16LE(h0, 2);

  const B = ticks & 0xff;
  buf[0] ^= B;
  buf[1] ^= B;
  buf[2] = B;
  buf[3] ^= B;
  return buf;
}

/**
 * Decodifica el entero de 32 bits comprimido de fecha/hora de ZKTeco.
 */
export function decodeZkTime(t: number): { date: string; time: string; timestamp: string } | null {
  if (!Number.isFinite(t) || t <= 0) return null;
  let v = t >>> 0;
  const second = v % 60;
  v = Math.floor(v / 60);
  const minute = v % 60;
  v = Math.floor(v / 60);
  const hour = v % 24;
  v = Math.floor(v / 24);
  const day = (v % 31) + 1;
  v = Math.floor(v / 31);
  const month = (v % 12) + 1;
  v = Math.floor(v / 12);
  const year = v + 2000;

  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const time = `${pad(hour)}:${pad(minute)}`;
  const timestamp = `${date} ${time}:${pad(second)}`;
  return { date, time, timestamp };
}

/**
 * Codifica componentes de fecha/hora local (YYYY, M 1-12, D 1-31, h, m, s) al entero de 32 bits de ZKTeco.
 */
export function encodeZkTimeParts(parts: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}): number {
  const y = Math.max(2000, Math.min(2099, parts.year)) - 2000;
  return (
    ((((y * 12 + (parts.month - 1)) * 31 + (parts.day - 1)) * 24 + parts.hour) * 60 +
      parts.minute) *
      60 +
    parts.second
  ) >>> 0;
}

/**
 * Calcula fecha y hora exacta para un desplazamiento UTC en horas (ej. -6 para México Centro)
 * sin depender de la zona horaria del sistema operativo del servidor.
 */
export function getClockPartsForUtcOffset(offsetHours: number, nowMs = Date.now()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  timestamp: string;
  zkEncoded: number;
} {
  const safeOffset = Number.isFinite(offsetHours) ? offsetHours : -6;
  const shifted = new Date(nowMs + safeOffset * 3600 * 1000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const pad = (n: number) => String(n).padStart(2, '0');
  const timestamp = `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
  const zkEncoded = encodeZkTimeParts({ year, month, day, hour, minute, second });
  return { year, month, day, hour, minute, second, timestamp, zkEncoded };
}

/**
 * Codifica fecha/hora en el formato comprimido de 32 bits de ZKTeco (útil para pruebas).
 */
export function encodeZkTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
): number {
  return (
    ((((year - 2000) * 12 + (month - 1)) * 31 + (day - 1)) * 24 + hour) * 3600 +
    minute * 60 +
    second
  ) >>> 0;
}

/**
 * Decodifica el buffer binario de registros de asistencia descargado vía CMD_ATTLOG_RRQ.
 * Soporta registros estándar de 40 bytes (K40, MB360ID, UA860) y registros compactos de 16/8 bytes.
 */
export function parseZkAttendanceBuffer(
  rawBuffer: Buffer,
  meta: {
    deviceId?: string;
    deviceName?: string;
    deviceSn?: string;
    source: BiometricConnectionMode;
  }
): BiometricPunchRecord[] {
  if (!rawBuffer || rawBuffer.length < 12) return [];

  // Los primeros 4 bytes del bloque de datos contienen el tamaño total declarado
  const data = rawBuffer.subarray(4);
  const results: BiometricPunchRecord[] = [];
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();

  // Formato estándar 40 bytes (K40, MB360ID, UA860, SpeedFace, iClock)
  if (data.length >= 40 && data.length % 40 === 0) {
    for (let offset = 0; offset + 40 <= data.length; offset += 40) {
      const uid = data.readUInt16LE(offset);
      const userIdRaw = data
        .subarray(offset + 2, offset + 26)
        .toString('ascii')
        .replace(/\0.*$/g, '')
        .trim();
      const verifyMode = String(data[offset + 26] ?? 1);
      const encodedTime = data.readUInt32LE(offset + 27);
      const punchState = String(data[offset + 31] ?? 0);

      const empId = normalizeBiometricEmpId(userIdRaw || String(uid));
      const dt = decodeZkTime(encodedTime);
      if (!empId || !dt) continue;

      const id = makeBiometricPunchId(empId, dt.date, dt.time);
      if (seen.has(id)) continue;
      seen.add(id);

      results.push({
        id,
        employeeId: empId,
        date: dt.date,
        time: dt.time,
        timestamp: dt.timestamp,
        punchState,
        verifyMode,
        deviceId: meta.deviceId,
        deviceName: meta.deviceName,
        deviceSn: meta.deviceSn,
        source: meta.source,
        receivedAt: nowIso,
      });
    }
    return results;
  }

  // Fallback formato compacto 16 bytes o 8 bytes
  const recordSize = data.length % 16 === 0 ? 16 : data.length % 8 === 0 ? 8 : 0;
  if (recordSize > 0) {
    for (let offset = 0; offset + recordSize <= data.length; offset += recordSize) {
      const uid = data.readUInt16LE(offset);
      const encodedTime =
        recordSize === 16 ? data.readUInt32LE(offset + 8) : data.readUInt32LE(offset + 4);
      const empId = normalizeBiometricEmpId(String(uid));
      const dt = decodeZkTime(encodedTime);
      if (!empId || !dt) continue;

      const id = makeBiometricPunchId(empId, dt.date, dt.time);
      if (seen.has(id)) continue;
      seen.add(id);

      results.push({
        id,
        employeeId: empId,
        date: dt.date,
        time: dt.time,
        timestamp: dt.timestamp,
        punchState: '0',
        deviceId: meta.deviceId,
        deviceName: meta.deviceName,
        deviceSn: meta.deviceSn,
        source: meta.source,
        receivedAt: nowIso,
      });
    }
  }

  return results;
}

/**
 * Parsea el cuerpo de texto tabulado que envían los relojes ZKTeco ADMS en:
 * POST /iclock/cdata?SN=XXX&table=ATTLOG
 * Formato por línea: PIN\tYYYY-MM-DD HH:MM:SS\tStatus\tVerify\tWorkCode\tReserved1\tReserved2
 */
export function parseAdmsAttlogBody(
  bodyText: string,
  meta: {
    deviceSn?: string;
    deviceId?: string;
    deviceName?: string;
  }
): BiometricPunchRecord[] {
  if (!bodyText || typeof bodyText !== 'string') return [];

  const lines = bodyText.split(/\r?\n/);
  const results: BiometricPunchRecord[] = [];
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('OPLOG') || line.startsWith('USER')) continue;

    // Separar por tabulador o múltiples espacios
    const parts = line.includes('\t') ? line.split('\t') : line.split(/\s+/);
    if (parts.length < 2) continue;

    const empId = normalizeBiometricEmpId(parts[0]);
    if (!empId) continue;

    // Detectar fecha y hora (puede venir junto "2026-12-01 08:05:12" o en 2 tokens)
    let datePart = '';
    let timePart = '';
    let secPart = '00';
    let nextIdx = 2;

    const combinedMatch = parts[1].match(
      /^(\d{4}-\d{2}-\d{2})[\sT](\d{2}):(\d{2})(?::(\d{2}))?/
    );
    if (combinedMatch) {
      datePart = combinedMatch[1];
      timePart = `${combinedMatch[2]}:${combinedMatch[3]}`;
      secPart = combinedMatch[4] || '00';
      nextIdx = 2;
    } else if (
      parts.length >= 3 &&
      /^\d{4}-\d{2}-\d{2}$/.test(parts[1]) &&
      /^\d{2}:\d{2}/.test(parts[2])
    ) {
      datePart = parts[1];
      const tm = parts[2].match(/^(\d{2}):(\d{2})(?::(\d{2}))?/);
      if (tm) {
        timePart = `${tm[1]}:${tm[2]}`;
        secPart = tm[3] || '00';
      }
      nextIdx = 3;
    }

    if (!datePart || !timePart) continue;

    const punchState = (parts[nextIdx] ?? '0').trim() || '0';
    const verifyMode = (parts[nextIdx + 1] ?? '').trim() || undefined;
    const id = makeBiometricPunchId(empId, datePart, timePart);
    if (seen.has(id)) continue;
    seen.add(id);

    results.push({
      id,
      employeeId: empId,
      date: datePart,
      time: timePart,
      timestamp: `${datePart} ${timePart}:${secPart}`,
      punchState,
      verifyMode,
      deviceSn: meta.deviceSn,
      deviceId: meta.deviceId,
      deviceName: meta.deviceName,
      source: 'adms',
      receivedAt: nowIso,
    });
  }

  return results;
}

/**
 * Parsea archivos descargados por USB de relojes ZKTeco (`*_attlog.dat`).
 * Formato tabulado típico de 6 columnas (con espacios iniciales en el ID):
 * `      747\t2026-12-01 00:00:04\t16\t0\t1\t0`
 * Col 0: ID empleado | Col 1: Fecha Hora | Col 2: # Máquina | Col 3: Estado (0=Ent, 1=Sal) | Col 4: Verificación | Col 5: WorkCode
 */
export function parseUsbAttlogDat(
  bodyText: string,
  meta: {
    deviceSn?: string;
    deviceId?: string;
    deviceName?: string;
    fileName?: string;
  } = {}
): BiometricPunchRecord[] {
  if (!bodyText || typeof bodyText !== 'string') return [];

  const lines = bodyText.split(/\r?\n/);
  const results: BiometricPunchRecord[] = [];
  const seen = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('OPLOG') || line.startsWith('USER')) continue;

    const parts = line.includes('\t') ? line.split('\t') : line.split(/\s+/);
    if (parts.length < 2) continue;

    const empId = normalizeBiometricEmpId(parts[0]);
    if (!empId) continue;

    let datePart = '';
    let timePart = '';
    let secPart = '00';
    let nextIdx = 2;

    const combinedMatch = parts[1].match(
      /^(\d{4}-\d{2}-\d{2})[\sT](\d{2}):(\d{2})(?::(\d{2}))?/
    );
    if (combinedMatch) {
      datePart = combinedMatch[1];
      timePart = `${combinedMatch[2]}:${combinedMatch[3]}`;
      secPart = combinedMatch[4] || '00';
      nextIdx = 2;
    } else if (
      parts.length >= 3 &&
      /^\d{4}-\d{2}-\d{2}$/.test(parts[1]) &&
      /^\d{2}:\d{2}/.test(parts[2])
    ) {
      datePart = parts[1];
      const tm = parts[2].match(/^(\d{2}):(\d{2})(?::(\d{2}))?/);
      if (tm) {
        timePart = `${tm[1]}:${tm[2]}`;
        secPart = tm[3] || '00';
      }
      nextIdx = 3;
    }

    if (!datePart || !timePart) continue;

    // En *_attlog.dat de USB, si hay >= 4 columnas tras fecha/hora: [machineId, punchState, verifyMode, workCode]
    const remaining = parts.length - nextIdx;
    const machineId = remaining >= 3 ? (parts[nextIdx] || '').trim() : '';
    const punchState =
      remaining >= 3
        ? (parts[nextIdx + 1] ?? '0').trim() || '0'
        : (parts[nextIdx] ?? '0').trim() || '0';
    const verifyMode =
      remaining >= 3
        ? (parts[nextIdx + 2] ?? '').trim() || undefined
        : (parts[nextIdx + 1] ?? '').trim() || undefined;

    const id = makeBiometricPunchId(empId, datePart, timePart);
    if (seen.has(id)) continue;
    seen.add(id);

    results.push({
      id,
      employeeId: empId,
      date: datePart,
      time: timePart,
      timestamp: `${datePart} ${timePart}:${secPart}`,
      punchState,
      verifyMode,
      deviceSn: meta.deviceSn,
      deviceId: meta.deviceId,
      deviceName:
        meta.deviceName ||
        (machineId ? `USB Checador #${machineId}` : meta.fileName || 'USB _attlog.dat'),
      source: 'local_agent',
      receivedAt: nowIso,
    });
  }

  return results;
}

/**
 * Convierte registros biométricos almacenados al formato `EventsDB` (`DayEventStore`)
 * que consume el motor de asistencia y nómina de CemenQtime.
 */
export function convertBiometricPunchesToEventsDB(
  punches: BiometricPunchRecord[],
  options?: { startDate?: string; endDate?: string }
): { eventsDB: EventsDB; matchedCount: number; employeesCount: number } {
  const eventsDB: EventsDB = {};
  let matchedCount = 0;

  const startDate = options?.startDate?.trim() || '';
  const endDate = options?.endDate?.trim() || '';

  for (const p of punches) {
    if (!p.employeeId || !p.date || !p.time) continue;
    if (startDate && p.date < startDate) continue;
    if (endDate && p.date > endDate) continue;

    if (!eventsDB[p.employeeId]) {
      eventsDB[p.employeeId] = {};
    }
    if (!eventsDB[p.employeeId][p.date]) {
      eventsDB[p.employeeId][p.date] = {
        entradas: {},
        salidas: {},
        rstHoras: [],
        registrosCrudos: [],
        isRST: false,
        ret: false,
        todas: [],
      };
    }

    const dayStore = eventsDB[p.employeeId][p.date];
    // Evitar duplicado exacto en el mismo minuto
    if (dayStore.registrosCrudos.some(item => item.hora === p.time)) continue;

    const isExit = p.punchState === '1' || p.punchState === '5';
    const codigo = isExit ? 'SNT' : 'ENT';
    const isManual = p.source === 'manual';
    const item: RawPunchItem = {
      hora: p.time,
      codigo,
      descripcion: isManual
        ? `Checada Manual · ${p.addedBy || 'RH'}${p.manualReason ? ` (${p.manualReason})` : ''}`
        : p.deviceName
          ? `ZKTeco · ${p.deviceName}`
          : 'ZKTeco Directo',
    };

    dayStore.registrosCrudos.push(item);
    if (isExit) {
      dayStore.salidas[codigo] = [...(dayStore.salidas[codigo] || []), p.time];
    } else {
      dayStore.entradas[codigo] = [...(dayStore.entradas[codigo] || []), p.time];
    }
    dayStore.todas.push(p.time);
    matchedCount += 1;
  }

  // Ordenar checadas cronológicamente por día
  Object.values(eventsDB).forEach(byDate => {
    Object.values(byDate).forEach(dayStore => {
      dayStore.registrosCrudos.sort((a, b) => a.hora.localeCompare(b.hora));
      dayStore.todas = Array.from(new Set(dayStore.todas)).sort((a, b) => a.localeCompare(b));
    });
  });

  return {
    eventsDB,
    matchedCount,
    employeesCount: Object.keys(eventsDB).length,
  };
}

// ============================================================================
// Cliente TCP ZKTeco (puerto 4370) para descarga directa por IP pública / LAN
// ============================================================================

interface ZkParsedReply {
  command: number;
  checksum: number;
  sessionId: number;
  replyId: number;
  payload: Buffer;
}

class ZkTcpSession {
  private socket: net.Socket;
  private rxBuffer: Buffer = Buffer.alloc(0);
  private sessionId = 0;
  private replyId = 0xffff;
  private timeoutMs: number;
  private waiters: Array<(pkt: ZkParsedReply) => void> = [];
  private rejecters: Array<(err: Error) => void> = [];

  constructor(private host: string, private port: number, timeoutMs = 10000) {
    this.timeoutMs = timeoutMs;
    this.socket = new net.Socket();
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.socket.destroy();
        reject(new Error(`Tiempo de espera agotado conectando a ${this.host}:${this.port}`));
      }, this.timeoutMs);

      this.socket.once('error', err => {
        clearTimeout(timer);
        reject(new Error(`Error de red hacia ${this.host}:${this.port} — ${err.message}`));
      });

      this.socket.connect(this.port, this.host, () => {
        clearTimeout(timer);
        this.socket.on('data', chunk => this.onData(chunk));
        this.socket.on('error', err => this.failAll(err));
        this.socket.on('close', () => this.failAll(new Error('Conexión cerrada por el checador')));
        resolve();
      });
    });
  }

  private failAll(err: Error) {
    while (this.rejecters.length > 0) {
      const rej = this.rejecters.shift();
      this.waiters.shift();
      rej?.(err);
    }
  }

  private onData(chunk: Buffer) {
    this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
    while (this.rxBuffer.length >= 16) {
      // Buscar cabecera TCP 50 50 82 7d
      const magicIdx = this.rxBuffer.indexOf(TCP_MAGIC);
      if (magicIdx === -1) {
        this.rxBuffer = Buffer.alloc(0);
        return;
      }
      if (magicIdx > 0) {
        this.rxBuffer = this.rxBuffer.subarray(magicIdx);
      }
      if (this.rxBuffer.length < 8) return;

      const zkLen = this.rxBuffer.readUInt32LE(4);
      if (this.rxBuffer.length < 8 + zkLen) return;

      const zkBuf = this.rxBuffer.subarray(8, 8 + zkLen);
      this.rxBuffer = this.rxBuffer.subarray(8 + zkLen);

      if (zkBuf.length >= 8) {
        const parsed: ZkParsedReply = {
          command: zkBuf.readUInt16LE(0),
          checksum: zkBuf.readUInt16LE(2),
          sessionId: zkBuf.readUInt16LE(4),
          replyId: zkBuf.readUInt16LE(6),
          payload: zkBuf.subarray(8),
        };
        const waiter = this.waiters.shift();
        this.rejecters.shift();
        waiter?.(parsed);
      }
    }
  }

  private nextPacket(): Promise<ZkParsedReply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(wrappedResolve);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
          this.rejecters.splice(idx, 1);
        }
        reject(new Error(`Sin respuesta del checador ${this.host}:${this.port} (${this.timeoutMs}ms)`));
      }, this.timeoutMs);

      const wrappedResolve = (pkt: ZkParsedReply) => {
        clearTimeout(timer);
        resolve(pkt);
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      this.waiters.push(wrappedResolve);
      this.rejecters.push(wrappedReject);
    });
  }

  async sendCommand(command: number, data: Buffer = Buffer.alloc(0)): Promise<ZkParsedReply> {
    this.replyId = (this.replyId + 1) & 0xffff;
    const pkt = buildZkTcpPacket(command, this.sessionId, this.replyId, data);
    const replyPromise = this.nextPacket();
    this.socket.write(pkt);
    const reply = await replyPromise;
    if (command === CMD_CONNECT) {
      this.sessionId = reply.sessionId;
    }
    return reply;
  }

  async receiveChunkedData(expectedTotalBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let collected = 0;
    while (collected < expectedTotalBytes) {
      const pkt = await this.nextPacket();
      if (pkt.command === CMD_DATA) {
        chunks.push(pkt.payload);
        collected += pkt.payload.length;
      } else if (pkt.command === CMD_ACK_OK) {
        break;
      } else {
        break;
      }
    }
    return Buffer.concat(chunks);
  }

  close() {
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

interface ZkSessionTransport {
  readonly transport: 'TCP' | 'UDP';
  connect(): Promise<void>;
  sendCommand(command: number, data?: Buffer): Promise<ZkParsedReply>;
  receiveChunkedData(expectedTotalBytes: number): Promise<Buffer>;
  close(): void;
}

class ZkUdpSession implements ZkSessionTransport {
  readonly transport = 'UDP' as const;
  private socket: dgram.Socket;
  private sessionId = 0;
  private replyId = 0xffff;
  private waiters: Array<(pkt: ZkParsedReply) => void> = [];
  private rejecters: Array<(err: Error) => void> = [];
  private closed = false;

  constructor(private host: string, private port = 4370, private timeoutMs = 8000) {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg) => {
      if (msg.length < 8) return;
      const parsed: ZkParsedReply = {
        command: msg.readUInt16LE(0),
        checksum: msg.readUInt16LE(2),
        sessionId: msg.readUInt16LE(4),
        replyId: msg.readUInt16LE(6),
        payload: msg.subarray(8),
      };
      const waiter = this.waiters.shift();
      this.rejecters.shift();
      waiter?.(parsed);
    });
    this.socket.on('error', (err) => this.rejectAll(err));
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.bind(0, () => {
        this.socket.off('error', reject);
        resolve();
      });
    });
  }

  private rejectAll(err: Error) {
    while (this.rejecters.length > 0) {
      const rej = this.rejecters.shift();
      this.waiters.shift();
      rej?.(err);
    }
  }

  private nextPacket(): Promise<ZkParsedReply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(wrappedResolve);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
          this.rejecters.splice(idx, 1);
        }
        reject(new Error(`Sin respuesta UDP del checador ${this.host}:${this.port} (${this.timeoutMs}ms)`));
      }, this.timeoutMs);

      const wrappedResolve = (pkt: ZkParsedReply) => {
        clearTimeout(timer);
        resolve(pkt);
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
      this.waiters.push(wrappedResolve);
      this.rejecters.push(wrappedReject);
    });
  }

  async sendCommand(command: number, data: Buffer = Buffer.alloc(0)): Promise<ZkParsedReply> {
    this.replyId = (this.replyId + 1) & 0xffff;
    const pkt = buildZkUdpPacket(command, this.sessionId, this.replyId, data);
    const replyPromise = this.nextPacket();
    this.socket.send(pkt, this.port, this.host, (err) => {
      if (err) this.rejectAll(err);
    });
    const reply = await replyPromise;
    if (command === CMD_CONNECT) {
      this.sessionId = reply.sessionId;
    }
    return reply;
  }

  async receiveChunkedData(expectedTotalBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let collected = 0;
    while (collected < expectedTotalBytes) {
      const pkt = await this.nextPacket();
      if (pkt.command === CMD_DATA) {
        chunks.push(pkt.payload);
        collected += pkt.payload.length;
      } else {
        break;
      }
    }
    return Buffer.concat(chunks);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

async function withZkSession<T>(
  params: { ip: string; port?: number; commKey?: number; timeoutMs?: number },
  fn: (session: ZkSessionTransport) => Promise<T>
): Promise<{ result: T; transport: 'TCP' | 'UDP' }> {
  const port = params.port || 4370;
  const timeoutMs = params.timeoutMs || 8000;
  const runOnce = async (session: ZkSessionTransport): Promise<T> => {
    try {
      await session.connect();
      const conn = await session.sendCommand(CMD_CONNECT);
      if (conn.command === CMD_ACK_UNAUTH) {
        const authPayload = makeZkCommKey(params.commKey || 0, conn.sessionId);
        const authRes = await session.sendCommand(CMD_AUTH, authPayload);
        if (authRes.command !== CMD_ACK_OK) {
          throw new Error('AUTH_REJECTED: Clave de comunicación (CommKey) inválida en el checador.');
        }
      } else if (conn.command !== CMD_ACK_OK) {
        throw new Error(`Respuesta inesperada del checador (código ${conn.command}).`);
      }
      const out = await fn(session);
      await session.sendCommand(CMD_EXIT).catch(() => {});
      return out;
    } finally {
      session.close();
    }
  };

  try {
    const tcpSession = Object.assign(new ZkTcpSession(params.ip, port, timeoutMs), {
      transport: 'TCP' as const,
    });
    const result = await runOnce(tcpSession);
    return { result, transport: 'TCP' };
  } catch (tcpErr) {
    // Si el CommKey fue rechazado, no reintentar por UDP porque el reloj sí respondió
    if (tcpErr instanceof Error && tcpErr.message.startsWith('AUTH_REJECTED:')) {
      throw new Error(tcpErr.message.replace('AUTH_REJECTED: ', ''));
    }
    // Fallback automático a UDP 4370 (necesario en firmwares ZKTeco K40 antiguos)
    try {
      const udpSession = new ZkUdpSession(params.ip, port, Math.min(timeoutMs, 6000));
      const result = await runOnce(udpSession);
      return { result, transport: 'UDP' };
    } catch {
      throw tcpErr;
    }
  }
}

export async function testZKTecoTcpConnection(params: {
  ip: string;
  port?: number;
  commKey?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const started = Date.now();
  const port = params.port || 4370;
  try {
    const { transport } = await withZkSession(params, async () => true);
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: `Conexión ${transport} exitosa con ${params.ip}:${port} (${Date.now() - started} ms).`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: err instanceof Error ? err.message : 'No se pudo conectar al checador.',
    };
  }
}

export async function fetchZKTecoAttendanceLogs(params: {
  ip: string;
  port?: number;
  commKey?: number;
  timeoutMs?: number;
  deviceId?: string;
  deviceName?: string;
  deviceSn?: string;
  source?: BiometricConnectionMode;
}): Promise<BiometricPunchRecord[]> {
  const { result: rawData } = await withZkSession(
    { ...params, timeoutMs: params.timeoutMs || 12000 },
    async (session) => {
      await session.sendCommand(CMD_DISABLEDEVICE).catch(() => {});

      let raw: Buffer = Buffer.alloc(0);
      const attRes = await session.sendCommand(CMD_ATTLOG_RRQ);

      if (attRes.command === CMD_DATA) {
        raw = attRes.payload;
      } else if (attRes.command === CMD_PREPARE_DATA && attRes.payload.length >= 4) {
        const expectedBytes = attRes.payload.readUInt32LE(0);
        raw = await session.receiveChunkedData(expectedBytes);
        await session.sendCommand(CMD_FREE_DATA).catch(() => {});
      }

      await session.sendCommand(CMD_ENABLEDEVICE).catch(() => {});
      return raw;
    }
  );

  return parseZkAttendanceBuffer(rawData, {
    deviceId: params.deviceId,
    deviceName: params.deviceName,
    deviceSn: params.deviceSn,
    source: params.source || 'tcp_direct',
  });
}

export async function getZKTecoDeviceTime(params: {
  ip: string;
  port?: number;
  commKey?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; deviceTime?: string; message: string }> {
  try {
    const { result } = await withZkSession(
      { ...params, timeoutMs: params.timeoutMs || 8000 },
      async (session) => {
        const res = await session.sendCommand(CMD_GET_TIME);
        if (res.command !== CMD_ACK_OK || res.payload.length < 4) {
          throw new Error(`El checador no devolvió una hora válida (código ${res.command}).`);
        }
        const raw = res.payload.readUInt32LE(0);
        const decoded = decodeZkTime(raw);
        if (!decoded) {
          throw new Error('No se pudo decodificar la hora devuelta por el reloj.');
        }
        return decoded.timestamp;
      }
    );
    return { ok: true, deviceTime: result, message: `Hora del reloj: ${result}` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Error consultando la hora del checador.',
    };
  }
}

export async function setZKTecoDeviceTime(params: {
  ip: string;
  port?: number;
  commKey?: number;
  timeoutMs?: number;
  timezoneOffset: number;
}): Promise<{ ok: boolean; deviceTime?: string; message: string }> {
  try {
    const target = getClockPartsForUtcOffset(params.timezoneOffset);
    const payload = Buffer.alloc(4);
    payload.writeUInt32LE(target.zkEncoded, 0);
    await withZkSession(
      { ...params, timeoutMs: params.timeoutMs || 8000 },
      async (session) => {
        const res = await session.sendCommand(CMD_SET_TIME, payload);
        if (res.command !== CMD_ACK_OK) {
          throw new Error(`El reloj rechazó el cambio de hora (código ${res.command}).`);
        }
      }
    );
    return {
      ok: true,
      deviceTime: target.timestamp,
      message: `Hora sincronizada a ${target.timestamp} (UTC${params.timezoneOffset >= 0 ? `+${params.timezoneOffset}` : params.timezoneOffset}).`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Error sincronizando la hora del checador.',
    };
  }
}

/**
 * Genera el script independiente `cemenqtime-zk-agent.mjs` listo para ejecutarse en cualquier PC
 * de la red local (Windows/Linux) con Node.js 18+ y cero dependencias externas.
 */
export function generateLocalSyncAgentScript(config: {
  serverUrl: string;
  agentToken: string;
  devices: Array<{ id: string; name: string; ip: string; port: number; commKey: number }>;
  intervalMinutes?: number;
  runOnce?: boolean;
}): string {
  const cleanUrl = config.serverUrl.replace(/\/+$/, '');
  const intervalMin = config.intervalMinutes || 10;
  const runOnceDefault = Boolean(config.runOnce);
  const fallbackDevicesJson = JSON.stringify(config.devices, null, 2);

  return `#!/usr/bin/env node
/**
 * CemenQtime Sync Agent v2 — Puente multi-reloj para ZKTeco en red local (K40 / MB360ID / UA860)
 * - Consulta automáticamente en CemenQtime TODOS los relojes "Agente Red Local" activos.
 * - Soporta modo ejecución única (0 tráfico en segundo plano): node cemenqtime-zk-agent.mjs --once
 * Requisitos: Node.js 18+ (sin instalar paquetes externos).
 * Uso: ${runOnceDefault ? 'node cemenqtime-zk-agent-once.mjs (ejecución única)' : 'node cemenqtime-zk-agent.mjs (o agrega --once para una sola ejecución)'}
 */

import net from 'node:net';
import dgram from 'node:dgram';

const SERVER_URL = ${JSON.stringify(cleanUrl)};
const AGENT_TOKEN = ${JSON.stringify(config.agentToken)};
const INTERVAL_MINUTES = ${intervalMin};
const RUN_ONCE = ${runOnceDefault ? 'true' : 'false'} || process.argv.includes('--once') || process.argv.includes('-1');
const FALLBACK_DEVICES = ${fallbackDevicesJson};

const CMD_CONNECT = 1000;
const CMD_EXIT = 1001;
const CMD_ENABLEDEVICE = 1002;
const CMD_DISABLEDEVICE = 1003;
const CMD_AUTH = 1102;
const CMD_ATTLOG_RRQ = 13;
const CMD_PREPARE_DATA = 1500;
const CMD_DATA = 1501;
const CMD_FREE_DATA = 1502;
const CMD_ACK_OK = 2000;
const CMD_ACK_UNAUTH = 2005;
const TCP_MAGIC = Buffer.from([0x50, 0x50, 0x82, 0x7d]);

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function computeChecksum(buf) {
  let c = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    if (i !== 2) c += buf.readUInt16LE(i);
  }
  if (buf.length % 2 === 1) c += buf[buf.length - 1];
  while (c > 0xffff) c = (c & 0xffff) + (c >> 16);
  return ~c & 0xffff;
}

function buildUdpPacket(cmd, sessionId, replyId, data = Buffer.alloc(0)) {
  const zk = Buffer.alloc(8 + data.length);
  zk.writeUInt16LE(cmd, 0);
  zk.writeUInt16LE(0, 2);
  zk.writeUInt16LE(sessionId & 0xffff, 4);
  zk.writeUInt16LE(replyId & 0xffff, 6);
  if (data.length) data.copy(zk, 8);
  zk.writeUInt16LE(computeChecksum(zk), 2);
  return zk;
}

function buildPacket(cmd, sessionId, replyId, data = Buffer.alloc(0)) {
  const zk = buildUdpPacket(cmd, sessionId, replyId, data);
  const hdr = Buffer.alloc(8);
  TCP_MAGIC.copy(hdr, 0);
  hdr.writeUInt32LE(zk.length, 4);
  return Buffer.concat([hdr, zk]);
}

function makeCommKey(key, sessionId, ticks = 50) {
  let k = 0;
  for (let i = 0; i < 32; i++) k = key & (1 << i) ? ((k << 1) | 1) >>> 0 : (k << 1) >>> 0;
  k = (k + sessionId) >>> 0;
  const b = Buffer.alloc(4);
  b.writeUInt32LE(k, 0);
  b[0] ^= 0x5a; b[1] ^= 0x4b; b[2] ^= 0x53; b[3] ^= 0x4f;
  const h0 = b.readUInt16LE(0), h1 = b.readUInt16LE(2);
  b.writeUInt16LE(h1, 0); b.writeUInt16LE(h0, 2);
  const B = ticks & 0xff;
  b[0] ^= B; b[1] ^= B; b[2] = B; b[3] ^= B;
  return b;
}

function decodeZkTime(t) {
  let v = t >>> 0;
  const sec = v % 60; v = Math.floor(v / 60);
  const min = v % 60; v = Math.floor(v / 60);
  const hr = v % 24; v = Math.floor(v / 24);
  const day = (v % 31) + 1; v = Math.floor(v / 31);
  const mon = (v % 12) + 1; v = Math.floor(v / 12);
  const yr = v + 2000;
  if (yr < 2000 || yr > 2099) return null;
  const p = n => String(n).padStart(2, '0');
  return { date: \`\${yr}-\${p(mon)}-\${p(day)}\`, time: \`\${p(hr)}:\${p(min)}\`, timestamp: \`\${yr}-\${p(mon)}-\${p(day)} \${p(hr)}:\${p(min)}:\${p(sec)}\` };
}

function parseRawPunches(raw) {
  const data = raw.length >= 4 ? raw.subarray(4) : Buffer.alloc(0);
  const punches = [];
  if (data.length >= 40 && data.length % 40 === 0) {
    for (let o = 0; o + 40 <= data.length; o += 40) {
      const uid = data.readUInt16LE(o);
      const pin = data.subarray(o + 2, o + 26).toString('ascii').replace(/\\0.*$/g, '').trim() || String(uid);
      const empId = /^\\d+$/.test(pin) ? pin.padStart(5, '0') : pin.toUpperCase();
      const dt = decodeZkTime(data.readUInt32LE(o + 27));
      if (!dt) continue;
      punches.push({
        employeeId: empId,
        date: dt.date,
        time: dt.time,
        timestamp: dt.timestamp,
        punchState: String(data[o + 31] ?? 0),
        verifyMode: String(data[o + 26] ?? 1),
      });
    }
  }
  return punches;
}

function readLogsTcp(dev) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let rx = Buffer.alloc(0);
    let sessionId = 0;
    let replyId = 0xffff;
    let settled = false;
    const waiters = [];

    const finishError = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      while (waiters.length > 0) waiters.shift()?.rej(err);
      try { socket.destroy(); } catch {}
      reject(err);
    };

    const finishOk = punches => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve(punches);
    };

    const timer = setTimeout(() => {
      finishError(new Error('Tiempo agotado TCP (12s) conectando a ' + dev.ip + ':' + (dev.port || 4370)));
    }, 12000);

    const nextPkt = () => new Promise((res, rej) => {
      if (settled) return rej(new Error('Socket cerrado'));
      waiters.push({ res, rej });
    });

    const sendCmd = async (cmd, data = Buffer.alloc(0)) => {
      replyId = (replyId + 1) & 0xffff;
      const p = nextPkt();
      socket.write(buildPacket(cmd, sessionId, replyId, data));
      const r = await p;
      if (cmd === CMD_CONNECT) sessionId = r.sessionId;
      return r;
    };

    socket.on('data', chunk => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 16) {
        const idx = rx.indexOf(TCP_MAGIC);
        if (idx === -1) { rx = Buffer.alloc(0); return; }
        if (idx > 0) rx = rx.subarray(idx);
        const len = rx.readUInt32LE(4);
        if (rx.length < 8 + len) return;
        const zk = rx.subarray(8, 8 + len);
        rx = rx.subarray(8 + len);
        waiters.shift()?.res({ command: zk.readUInt16LE(0), sessionId: zk.readUInt16LE(4), payload: zk.subarray(8) });
      }
    });

    socket.on('error', err => finishError(new Error('Error TCP hacia ' + dev.ip + ': ' + err.message)));
    socket.on('close', () => {
      if (!settled) finishError(new Error('El reloj ' + dev.ip + ' cerró la conexión TCP inesperadamente'));
    });

    socket.connect(dev.port || 4370, dev.ip, async () => {
      try {
        const conn = await sendCmd(CMD_CONNECT);
        if (conn.command === CMD_ACK_UNAUTH) {
          const auth = await sendCmd(CMD_AUTH, makeCommKey(dev.commKey || 0, conn.sessionId));
          if (auth.command !== CMD_ACK_OK) throw new Error('AUTH_REJECTED: CommKey inválida');
        }
        await sendCmd(CMD_DISABLEDEVICE).catch(() => {});
        const att = await sendCmd(CMD_ATTLOG_RRQ);
        let raw = Buffer.alloc(0);
        if (att.command === CMD_DATA) raw = att.payload;
        else if (att.command === CMD_PREPARE_DATA && att.payload.length >= 4) {
          const total = att.payload.readUInt32LE(0);
          const chunks = [];
          let got = 0;
          while (got < total) {
            const p = await nextPkt();
            if (p.command !== CMD_DATA) break;
            chunks.push(p.payload);
            got += p.payload.length;
          }
          raw = Buffer.concat(chunks);
          await sendCmd(CMD_FREE_DATA).catch(() => {});
        }
        await sendCmd(CMD_ENABLEDEVICE).catch(() => {});
        await sendCmd(CMD_EXIT).catch(() => {});
        finishOk(parseRawPunches(raw));
      } catch (err) {
        finishError(err);
      }
    });
  });
}

function readLogsUdp(dev) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const port = dev.port || 4370;
    let sessionId = 0;
    let replyId = 0xffff;
    let settled = false;
    const waiters = [];

    const finishError = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      while (waiters.length > 0) waiters.shift()?.rej(err);
      try { socket.close(); } catch {}
      reject(err);
    };

    const finishOk = punches => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(punches);
    };

    const timer = setTimeout(() => {
      finishError(new Error('Tiempo agotado UDP (8s) conectando a ' + dev.ip + ':' + port));
    }, 8000);

    const nextPkt = () => new Promise((res, rej) => {
      if (settled) return rej(new Error('Socket UDP cerrado'));
      waiters.push({ res, rej });
    });

    const sendCmd = async (cmd, data = Buffer.alloc(0)) => {
      replyId = (replyId + 1) & 0xffff;
      const p = nextPkt();
      const pkt = buildUdpPacket(cmd, sessionId, replyId, data);
      socket.send(pkt, port, dev.ip, err => { if (err) finishError(err); });
      const r = await p;
      if (cmd === CMD_CONNECT) sessionId = r.sessionId;
      return r;
    };

    socket.on('message', msg => {
      if (msg.length < 8) return;
      waiters.shift()?.res({ command: msg.readUInt16LE(0), sessionId: msg.readUInt16LE(4), payload: msg.subarray(8) });
    });
    socket.on('error', err => finishError(new Error('Error UDP hacia ' + dev.ip + ': ' + err.message)));

    socket.bind(0, async () => {
      try {
        const conn = await sendCmd(CMD_CONNECT);
        if (conn.command === CMD_ACK_UNAUTH) {
          const auth = await sendCmd(CMD_AUTH, makeCommKey(dev.commKey || 0, conn.sessionId));
          if (auth.command !== CMD_ACK_OK) throw new Error('CommKey inválida');
        }
        await sendCmd(CMD_DISABLEDEVICE).catch(() => {});
        const att = await sendCmd(CMD_ATTLOG_RRQ);
        let raw = Buffer.alloc(0);
        if (att.command === CMD_DATA) raw = att.payload;
        else if (att.command === CMD_PREPARE_DATA && att.payload.length >= 4) {
          const total = att.payload.readUInt32LE(0);
          const chunks = [];
          let got = 0;
          while (got < total) {
            const p = await nextPkt();
            if (p.command !== CMD_DATA) break;
            chunks.push(p.payload);
            got += p.payload.length;
          }
          raw = Buffer.concat(chunks);
          await sendCmd(CMD_FREE_DATA).catch(() => {});
        }
        await sendCmd(CMD_ENABLEDEVICE).catch(() => {});
        await sendCmd(CMD_EXIT).catch(() => {});
        finishOk(parseRawPunches(raw));
      } catch (err) {
        finishError(err);
      }
    });
  });
}

async function readLogsFromDevice(dev) {
  try {
    return await readLogsTcp(dev);
  } catch (tcpErr) {
    if (String(tcpErr?.message || '').startsWith('AUTH_REJECTED:')) throw tcpErr;
    try {
      return await readLogsUdp(dev);
    } catch {
      throw tcpErr;
    }
  }
}

async function fetchActiveLanDevices() {
  try {
    const res = await fetch(\`\${SERVER_URL}/api/biometric/agent-devices\`, {
      headers: { 'x-agent-token': AGENT_TOKEN },
    });
    if (res.ok) {
      const json = await res.json();
      if (json.ok && Array.isArray(json.devices)) {
        return json.devices;
      }
    }
  } catch (err) {
    console.warn(\`  ! No se pudo refrescar la lista desde CemenQtime (\${err.message}); usando lista local de respaldo.\`);
  }
  return FALLBACK_DEVICES;
}

let isCycleRunning = false;

async function runSyncCycle() {
  if (isCycleRunning) return;
  isCycleRunning = true;
  try {
    const devices = await fetchActiveLanDevices();
    console.log(\`[\${new Date().toLocaleString()}] Sincronizando \${devices.length} reloj(es) LAN registrados en CemenQtime...\`);
    if (devices.length === 0) {
      console.log('  (No hay relojes en modo "Agente Red Local" registrados en CemenQtime todavía)');
      return;
    }

    for (let i = 0; i < devices.length; i++) {
      const dev = devices[i];
      const tag = \`[\${i + 1}/\${devices.length}] \${dev.name} (\${dev.ip}:\${dev.port || 4370})\`;
      try {
        const punches = await readLogsFromDevice(dev);
        const res = await fetch(\`\${SERVER_URL}/api/biometric/push\`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-agent-token': AGENT_TOKEN,
          },
          body: JSON.stringify({
            deviceId: dev.id,
            deviceName: dev.name,
            ip: dev.ip,
            punches,
          }),
        });
        const json = await res.json();
        console.log(\`  ✓ \${tag}: \${punches.length} leídas, \${json.added ?? 0} nuevas enviadas.\`);
      } catch (err) {
        console.error(\`  ✗ \${tag}: \${err.message}\`);
        await fetch(\`\${SERVER_URL}/api/biometric/push\`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-agent-token': AGENT_TOKEN },
          body: JSON.stringify({ deviceId: dev.id, deviceName: dev.name, ip: dev.ip, error: err.message, punches: [] }),
        }).catch(() => {});
      }
      if (i + 1 < devices.length) await sleep(350);
    }
  } finally {
    isCycleRunning = false;
  }
}

if (RUN_ONCE) {
  runSyncCycle()
    .then(() => {
      console.log('✓ Sincronización única finalizada. Cerrando agente.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('✗ Error en sincronización única:', err?.message || err);
      process.exit(1);
    });
} else {
  runSyncCycle();
  setInterval(runSyncCycle, INTERVAL_MINUTES * 60 * 1000);
}
`;
}
