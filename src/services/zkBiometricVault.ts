/**
 * Motor puro de parseo y generación de comandos ZKTeco ADMS PUSH
 * para Respaldo y Migración Biométrica (Usuarios, Tarjetas RFID, Huellas VX10 y Rostros).
 */

import type {
  BiometricDeviceModel,
  BiometricFaceTemplate,
  BiometricFingerTemplate,
  BiometricUserRecord,
  BiometricVaultSnapshot,
} from '../types/biometric';

export function normalizeVaultPin(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return clean.padStart(5, '0');
  return clean.toUpperCase();
}

export function modelSupportsFace(model?: BiometricDeviceModel | string): boolean {
  const m = String(model || '').trim().toUpperCase();
  if (!m) return false;
  if (m.includes('UA860') || m.includes('K40') || m.includes('K50') || m.includes('ICLOCK')) {
    return false;
  }
  return m.includes('MB360') || m.includes('FACE') || m.includes('SPEEDFACE') || m.includes('SENSEFACE') || m.includes('UFS');
}

function parseKvTokens(rest: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = rest.split('\t');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key.toLowerCase()] = val;
  }
  return out;
}

/**
 * Parsea respuestas ADMS de `POST /iclock/cdata` con `table=OPERLOG`, `USERINFO`, `FINGERTMP`, `FACE` o `BIODATA`.
 */
export function parseAdmsOperlogPayload(
  rawBody: string,
  sourceSn: string,
  nowIso: string = new Date().toISOString()
): {
  users: BiometricUserRecord[];
  fingers: BiometricFingerTemplate[];
  faces: BiometricFaceTemplate[];
} {
  const users: BiometricUserRecord[] = [];
  const fingers: BiometricFingerTemplate[] = [];
  const faces: BiometricFaceTemplate[] = [];
  const sn = String(sourceSn || '').trim().toUpperCase();

  const lines = String(rawBody || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. Usuario: "USER PIN=615\tName=JUAN\tPri=0\tPasswd=\tCard=123456\tGrp=1\tTZ=..."
    if (/^USER\s+/i.test(line)) {
      const rest = line.replace(/^USER\s+/i, '');
      const kv = parseKvTokens(rest);
      const rawPin = kv.pin || '';
      const pin = normalizeVaultPin(rawPin);
      if (!pin) continue;
      const cardRaw = (kv.card || '').trim();
      const card = cardRaw && cardRaw !== '0' ? cardRaw : '';
      users.push({
        pin,
        rawPin,
        name: (kv.name || '').trim(),
        privilege: Number.isFinite(Number(kv.pri)) ? Number(kv.pri) : 0,
        password: (kv.passwd || '').trim(),
        card,
        group: (kv.grp || '1').trim(),
        tz: (kv.tz || '0000000100000000').trim(),
        sourceSn: sn,
        updatedAt: nowIso,
      });
      continue;
    }

    // 2. Huella digital: "FP PIN=615\tFID=0\tSize=648\tValid=1\tTMP=..."
    if (/^FP\s+/i.test(line)) {
      const rest = line.replace(/^FP\s+/i, '');
      const kv = parseKvTokens(rest);
      const rawPin = kv.pin || '';
      const pin = normalizeVaultPin(rawPin);
      const tmp = (kv.tmp || '').trim();
      if (!pin || !tmp) continue;
      const fid = Number.isFinite(Number(kv.fid)) ? Number(kv.fid) : 0;
      const size = Number.isFinite(Number(kv.size)) ? Number(kv.size) : tmp.length;
      const valid = Number.isFinite(Number(kv.valid)) ? Number(kv.valid) : 1;
      fingers.push({
        key: `${pin}|${fid}`,
        pin,
        rawPin,
        fid,
        size,
        valid,
        tmp,
        sourceSn: sn,
        updatedAt: nowIso,
      });
      continue;
    }

    // 3. Rostro clásico: "FACE PIN=615\tFID=0\tSize=...\tValid=1\tTMP=..."
    if (/^FACE\s+/i.test(line)) {
      const rest = line.replace(/^FACE\s+/i, '');
      const kv = parseKvTokens(rest);
      const rawPin = kv.pin || '';
      const pin = normalizeVaultPin(rawPin);
      const tmp = (kv.tmp || '').trim();
      if (!pin || !tmp) continue;
      const fid = Number.isFinite(Number(kv.fid)) ? Number(kv.fid) : 0;
      const size = Number.isFinite(Number(kv.size)) ? Number(kv.size) : tmp.length;
      const valid = Number.isFinite(Number(kv.valid)) ? Number(kv.valid) : 1;
      faces.push({
        key: `${pin}|face|${fid}`,
        pin,
        rawPin,
        fid,
        size,
        valid,
        tmp,
        format: 'face',
        sourceSn: sn,
        updatedAt: nowIso,
      });
      continue;
    }

    // 4. Rostro VisibleLight / BioData: "BIODATA Pin=615\tNo=0\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=58\tMinorVer=12\tFormat=0\tTmp=..."
    if (/^BIODATA\s+/i.test(line)) {
      const rest = line.replace(/^BIODATA\s+/i, '');
      const kv = parseKvTokens(rest);
      const rawPin = kv.pin || '';
      const pin = normalizeVaultPin(rawPin);
      const tmp = (kv.tmp || '').trim();
      if (!pin || !tmp) continue;
      const fid = Number.isFinite(Number(kv.no ?? kv.index)) ? Number(kv.no ?? kv.index) : 0;
      const valid = Number.isFinite(Number(kv.valid)) ? Number(kv.valid) : 1;
      faces.push({
        key: `${pin}|biodata|${fid}`,
        pin,
        rawPin,
        fid,
        size: tmp.length,
        valid,
        tmp,
        format: 'biodata',
        extraParams: rest,
        sourceSn: sn,
        updatedAt: nowIso,
      });
      continue;
    }
  }

  return { users, fingers, faces };
}

function sanitizeAdmsValue(val: string): string {
  return String(val || '').replace(/[\r\n\t]+/g, ' ').trim();
}

export function buildAdmsUserUpdateCommand(
  user: BiometricUserRecord,
  options: { includeCard?: boolean } = {}
): string {
  const pin = sanitizeAdmsValue(user.rawPin || user.pin.replace(/^0+/, '') || user.pin);
  const name = sanitizeAdmsValue(user.name).slice(0, 24);
  const pri = Number.isFinite(user.privilege) ? user.privilege : 0;
  const passwd = sanitizeAdmsValue(user.password).slice(0, 8);
  const card = options.includeCard !== false ? sanitizeAdmsValue(user.card) : '';
  const grp = sanitizeAdmsValue(user.group || '1');
  const tz = sanitizeAdmsValue(user.tz || '0000000100000000');
  return `DATA UPDATE USERINFO PIN=${pin}\tName=${name}\tPri=${pri}\tPasswd=${passwd}\tCard=${card}\tGrp=${grp}\tTZ=${tz}`;
}

export function buildAdmsFingerUpdateCommand(fp: BiometricFingerTemplate): string {
  const pin = sanitizeAdmsValue(fp.rawPin || fp.pin.replace(/^0+/, '') || fp.pin);
  const fid = Number.isFinite(fp.fid) ? fp.fid : 0;
  const size = Number.isFinite(fp.size) && fp.size > 0 ? fp.size : fp.tmp.length;
  const valid = Number.isFinite(fp.valid) ? fp.valid : 1;
  const tmp = sanitizeAdmsValue(fp.tmp);
  return `DATA UPDATE FINGERTMP PIN=${pin}\tFID=${fid}\tSize=${size}\tValid=${valid}\tTMP=${tmp}`;
}

export function buildAdmsFaceUpdateCommand(face: BiometricFaceTemplate): string {
  if (face.format === 'biodata' && face.extraParams) {
    return `DATA UPDATE BIODATA ${face.extraParams.replace(/[\r\n]+/g, '')}`;
  }
  const pin = sanitizeAdmsValue(face.rawPin || face.pin.replace(/^0+/, '') || face.pin);
  const fid = Number.isFinite(face.fid) ? face.fid : 0;
  const size = Number.isFinite(face.size) && face.size > 0 ? face.size : face.tmp.length;
  const valid = Number.isFinite(face.valid) ? face.valid : 1;
  const tmp = sanitizeAdmsValue(face.tmp);
  return `DATA UPDATE FACE PIN=${pin}\tFID=${fid}\tSize=${size}\tValid=${valid}\tTMP=${tmp}`;
}

/**
 * Parsea respuestas ACK de `POST /iclock/devicecmd` (ej. `ID=1234&Return=0&CMD=DATA`).
 */
export function parseAdmsDeviceCmdAck(
  rawBody: string
): Array<{ id: number; returnCode: number; cmd: string }> {
  const results: Array<{ id: number; returnCode: number; cmd: string }> = [];
  const lines = String(rawBody || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.includes('ID=')) continue;
    const idMatch = line.match(/(?:^|&)ID=(\d+)/i);
    const retMatch = line.match(/(?:^|&)Return=(-?\d+)/i);
    const cmdMatch = line.match(/(?:^|&)CMD=([^&\s]+)/i);
    if (!idMatch) continue;
    results.push({
      id: Number(idMatch[1]),
      returnCode: retMatch ? Number(retMatch[1]) : 0,
      cmd: cmdMatch ? cmdMatch[1] : '',
    });
  }
  return results;
}

export function createEmptyBiometricVault(): BiometricVaultSnapshot {
  return {
    usersByPin: {},
    fingersByKey: {},
    facesByKey: {},
    updatedAt: new Date().toISOString(),
  };
}
