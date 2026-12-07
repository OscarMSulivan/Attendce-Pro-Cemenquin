/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import zlib from 'zlib';
import { spawn } from 'child_process';
import nodemailer from 'nodemailer';
import { createServer as createViteServer } from 'vite';
import type { BiometricDevice, BiometricPunchRecord } from './src/types/biometric';
import {
  convertBiometricPunchesToEventsDB,
  fetchZKTecoAttendanceLogs,
  generateLocalSyncAgentScript,
  makeBiometricPunchId,
  normalizeBiometricEmpId,
  parseAdmsAttlogBody,
  testZKTecoTcpConnection,
} from './src/services/zkProtocol';
import {
  canUserSeeSalaries,
  createRateLimiter,
  getClientIp,
  getStateCacheTier,
  hashPassword,
  isAdminOrRhUser,
  isPasswordHashed,
  parseCookieHeader,
  sanitizePortalStateForUser,
  sanitizeUserForClient,
  signSessionToken,
  verifyMetaWebhookSignature,
  verifyPassword,
  verifySessionToken,
} from './src/services/serverSecurity';
import {
  appendAuditEvent,
  detectPortalSyncAuditEvents,
  readAuditEvents,
  type AuditEventInput,
} from './src/services/serverAudit';

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.CEMENQTIME_DATA_DIR
  ? path.resolve(process.env.CEMENQTIME_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'portal_db.json');
const BIOMETRIC_HUB_FILE = path.join(DATA_DIR, 'biometric_hub.json');
const WHATSAPP_BOT_FILE = path.join(DATA_DIR, 'whatsapp_bot_config.json');
const RUNTIME_TOKENS_FILE = path.join(DATA_DIR, 'runtime_tokens.json');
const SESSION_SECRET_FILE = path.join(DATA_DIR, '.session_secret');
const AUDIT_LOG_FILE = path.join(DATA_DIR, 'audit_log.jsonl');

// Espejo persistente fuera de la carpeta del repositorio git para que ningún git pull / rebuild borre usuarios ni datos
const PERSISTENT_BACKUP_DIR = path.join(os.homedir(), '.cemenqtime_data');
const PERSISTENT_BACKUP_UPLOADS_DIR = path.join(PERSISTENT_BACKUP_DIR, 'uploads');
const PERSISTENT_BACKUP_DB_FILE = path.join(PERSISTENT_BACKUP_DIR, 'portal_db.json');
const PERSISTENT_BACKUP_BIOMETRIC_FILE = path.join(PERSISTENT_BACKUP_DIR, 'biometric_hub.json');
const PERSISTENT_BACKUP_WHATSAPP_FILE = path.join(PERSISTENT_BACKUP_DIR, 'whatsapp_bot_config.json');
const PERSISTENT_BACKUP_SESSION_SECRET_FILE = path.join(PERSISTENT_BACKUP_DIR, '.session_secret');
const PERSISTENT_BACKUP_AUDIT_FILE = path.join(PERSISTENT_BACKUP_DIR, 'audit_log.jsonl');

function recordAudit(input: AuditEventInput): void {
  appendAuditEvent(AUDIT_LOG_FILE, PERSISTENT_BACKUP_AUDIT_FILE, input);
}
const SESSION_COOKIE_NAME = 'cemenqtime_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

interface ServerEmailConfig {
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  smtpSecure?: boolean;
  smtpFromName?: string;
  portalUrl?: string;
  textoBotonCorreo?: string;
  asuntoDispersion?: string;
  mensajeDispersion?: string;
  activarAlertaPorVencer?: boolean;
  horasAntesVencimiento?: number;
  asuntoPorVencer?: string;
  mensajePorVencer?: string;
  updatedAt?: string;
}

function renderServerEmailTemplate(template: string, vars: Record<string, string>): string {
  let out = template || '';
  Object.entries(vars).forEach(([k, v]) => {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'gi'), v ?? '');
  });
  return out;
}

function buildSupervisorPortalLink(
  baseUrl: string | undefined,
  semanaNumero: string | number,
  supervisorName: string
): string {
  const fallbackOrigin = process.env.APP_URL || `http://localhost:${PORT}`;
  const rawBase = String(baseUrl || fallbackOrigin).trim().replace(/\/+$/, '');
  const cleanBase = /^https?:\/\//i.test(rawBase) ? rawBase : `https://${rawBase}`;
  return `${cleanBase}/?action=liberar_nomina&semana=${encodeURIComponent(
    String(semanaNumero || '')
  )}&supervisor=${encodeURIComponent(String(supervisorName || ''))}`;
}

interface ServerPortalDatabase {
  users?: unknown[];
  deletedUserIds?: string[];
  incidents?: unknown[];
  releases?: Record<string, unknown>;
  dispersals?: unknown[];
  notifications?: unknown[];
  emailLogs?: unknown[];
  empleadosDB?: Record<string, unknown>;
  eventosDB?: Record<string, unknown>;
  vacacionesDB?: Record<string, unknown>;
  reportes?: unknown[];
  resumen?: unknown;
  selectedWeek?: string;
  horarios?: Record<string, unknown>;
  deletedHorarioCodes?: string[];
  asignaciones?: Record<string, string>;
  config?: Record<string, unknown>;
  emailConfig?: ServerEmailConfig;
  livePresence?: Record<string, any>;
  liveActivityFeed?: any[];
  evaluationCampaigns?: unknown[];
  evaluationRecords?: unknown[];
  departmentsCatalog?: unknown[];
  fieldCheckins?: unknown[];
  updatedAt?: string;
}

const MAX_UPLOAD_MEMORY_CACHE_ENTRIES = 150;
const uploadMemoryCache = new Map<string, string>();
let mirrorBackupQueue: Promise<void> = Promise.resolve();
let isCheckingExpiringReminders = false;

function setUploadMemoryCache(key: string, value: string): void {
  if (uploadMemoryCache.has(key)) {
    uploadMemoryCache.delete(key);
  }
  uploadMemoryCache.set(key, value);
  while (uploadMemoryCache.size > MAX_UPLOAD_MEMORY_CACHE_ENTRIES) {
    const oldestKey = uploadMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    uploadMemoryCache.delete(oldestKey);
  }
}

const BASE64_FIELDS = new Set([
  'formatoSubidoBase64',
  'archivoFormatoBase64',
  'excelTrabajadoBase64',
  'photoBase64',
]);

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  try {
    if (!fs.existsSync(PERSISTENT_BACKUP_DIR)) {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
    }
    if (!fs.existsSync(PERSISTENT_BACKUP_UPLOADS_DIR)) {
      fs.mkdirSync(PERSISTENT_BACKUP_UPLOADS_DIR, { recursive: true });
    }
  } catch {
    // ignore if home dir is read-only
  }
}

function offloadBase64String(raw: string, fieldName: string): string {
  if (!raw || typeof raw !== 'string' || raw.length < 256 || raw.startsWith('@upload:')) {
    return raw;
  }
  try {
    ensureDataDir();
    const hash = crypto.createHash('sha1').update(raw).digest('hex');
    const fileName = `${fieldName}_${hash}.b64`;
    const filePath = path.join(UPLOADS_DIR, fileName);
    if (!fs.existsSync(filePath)) {
      const tmpUpload = `${filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpUpload, raw, 'utf-8');
      fs.renameSync(tmpUpload, filePath);
    }
    try {
      const backupUploadPath = path.join(PERSISTENT_BACKUP_UPLOADS_DIR, fileName);
      if (!fs.existsSync(backupUploadPath)) {
        fs.writeFileSync(backupUploadPath, raw, 'utf-8');
      }
    } catch {
      // ignore backup upload error
    }
    setUploadMemoryCache(fileName, raw);
    return `@upload:${fileName}`;
  } catch (err) {
    console.warn('No se pudo externalizar adjunto base64 a disco:', err);
    return raw;
  }
}

function hydrateBase64String(ref: string): string {
  if (!ref || typeof ref !== 'string' || !ref.startsWith('@upload:')) {
    return ref;
  }
  const fileName = path.basename(ref.slice('@upload:'.length));
  if (!fileName) return '';
  const cached = uploadMemoryCache.get(fileName);
  if (cached !== undefined) return cached;
  try {
    const filePath = path.join(UPLOADS_DIR, fileName);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8');
      setUploadMemoryCache(fileName, content);
      return content;
    }
    const backupFilePath = path.join(PERSISTENT_BACKUP_UPLOADS_DIR, fileName);
    if (fs.existsSync(backupFilePath)) {
      const content = fs.readFileSync(backupFilePath, 'utf-8');
      try {
        fs.writeFileSync(filePath, content, 'utf-8');
      } catch {
        // ignore restore write error
      }
      setUploadMemoryCache(fileName, content);
      return content;
    }
  } catch (err) {
    console.warn('Error leyendo adjunto desde data/uploads:', err);
  }
  return '';
}

const BASE64_CONTAINER_KEYS = new Set([
  'incidents',
  'releases',
  'dispersals',
  'reportes',
  'fieldCheckins',
]);

function transformBase64FieldsDeep(
  node: any,
  mode: 'offload' | 'hydrate',
  isRoot = true,
): any {
  if (node === null || node === undefined || typeof node !== 'object') {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => transformBase64FieldsDeep(item, mode, false));
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(node)) {
    // A nivel raíz solo recorrer colecciones que pueden contener adjuntos Base64
    // (evita recorrer decenas de miles de nodos de eventosDB / empleadosDB en cada escritura)
    if (isRoot && !BASE64_CONTAINER_KEYS.has(k)) {
      out[k] = v;
      continue;
    }
    if (BASE64_FIELDS.has(k) && typeof v === 'string' && v.length > 0) {
      out[k] = mode === 'offload' ? offloadBase64String(v, k) : hydrateBase64String(v);
    } else if (v !== null && typeof v === 'object') {
      out[k] = transformBase64FieldsDeep(v, mode, false);
    } else {
      out[k] = v;
    }
  }
  return out;
}

let cachedMemoryDb: ServerPortalDatabase | null = null;
let cachedDiskMtimeMs = 0;
const cachedStateByTier = new Map<string, { json: string; gzip: Buffer | null }>();

function invalidatePortalStateHttpCache(): void {
  cachedStateByTier.clear();
}

let cachedSessionSecret: string | null = null;
function getOrCreateSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedSessionSecret) return cachedSessionSecret;
  ensureDataDir();
  for (const fp of [SESSION_SECRET_FILE, PERSISTENT_BACKUP_SESSION_SECRET_FILE]) {
    try {
      if (fs.existsSync(fp)) {
        const val = fs.readFileSync(fp, 'utf-8').trim();
        if (val.length >= 32) {
          cachedSessionSecret = val;
          return val;
        }
      }
    } catch {
      // ignore
    }
  }
  const fresh = crypto.randomBytes(32).toString('hex');
  cachedSessionSecret = fresh;
  try {
    fs.writeFileSync(SESSION_SECRET_FILE, fresh, { mode: 0o600 });
    fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
    fs.writeFileSync(PERSISTENT_BACKUP_SESSION_SECRET_FILE, fresh, { mode: 0o600 });
  } catch {
    // ignore
  }
  return fresh;
}

function createInitialDefaultUsers(): Record<string, any>[] {
  return [
    {
      id: 'user_admin',
      name: 'Administrador General',
      username: 'admin',
      password: hashPassword(process.env.ADMIN_DEFAULT_PASSWORD || 'admin123'),
      email: 'admin@empresa.com',
      role: 'admin',
      active: true,
      notes: 'Acceso total para crear usuarios, asignar listas y administrar el sistema.',
    },
    {
      id: 'user_rh',
      name: 'Lic. Mariana Morales (RH / Nóminas)',
      username: 'rh',
      password: hashPassword(process.env.RH_DEFAULT_PASSWORD || 'rh123'),
      email: 'rh@empresa.com',
      role: 'rh',
      active: true,
      notes: 'Gestión global de checadas, dispersión semanal, autorización de incidencias y exportación a CONTPAQi.',
    },
  ];
}

function readDatabase(): ServerPortalDatabase {
  try {
    ensureDataDir();
    // Si la carpeta ./data del proyecto fue limpiada en un deploy/push, restaurar automáticamente del espejo en ~/.cemenqtime_data
    if (!fs.existsSync(DB_FILE) && fs.existsSync(PERSISTENT_BACKUP_DB_FILE)) {
      try {
        fs.copyFileSync(PERSISTENT_BACKUP_DB_FILE, DB_FILE);
      } catch (copyErr) {
        console.warn('Error restaurando espejo de base de datos:', copyErr);
      }
    }
    const targetFile = fs.existsSync(DB_FILE)
      ? DB_FILE
      : fs.existsSync(PERSISTENT_BACKUP_DB_FILE)
      ? PERSISTENT_BACKUP_DB_FILE
      : null;

    if (!targetFile) {
      cachedMemoryDb = { users: createInitialDefaultUsers() };
      cachedDiskMtimeMs = 0;
      return cachedMemoryDb;
    }
    const stat = fs.statSync(targetFile);
    if (cachedMemoryDb && stat.mtimeMs === cachedDiskMtimeMs) {
      return cachedMemoryDb;
    }
    const raw = fs.readFileSync(targetFile, 'utf-8');
    const parsed = JSON.parse(raw) as ServerPortalDatabase;
    cachedMemoryDb = transformBase64FieldsDeep(parsed, 'hydrate') as ServerPortalDatabase;
    if (!Array.isArray(cachedMemoryDb.users) || cachedMemoryDb.users.length === 0) {
      cachedMemoryDb.users = createInitialDefaultUsers();
    }
    cachedDiskMtimeMs = stat.mtimeMs;
    invalidatePortalStateHttpCache();
    return cachedMemoryDb;
  } catch (err) {
    console.warn('Error leyendo base de datos local:', err);
    return cachedMemoryDb || { users: createInitialDefaultUsers() };
  }
}

function normalizeEmpIdServer(id: unknown): string {
  if (id === null || id === undefined) return '';
  const str = String(id).trim();
  if (!str) return '';
  const parsed = parseInt(str, 10);
  return isNaN(parsed) ? str : parsed.toString().padStart(5, '0');
}

function mergeReportListsPreservingSupervisorEdits(
  currentList: unknown[] | undefined,
  incomingList: unknown[] | undefined,
  sameWeek: boolean
): unknown[] | undefined {
  if (!Array.isArray(incomingList)) return currentList;
  if (!sameWeek || !Array.isArray(currentList) || currentList.length === 0) return incomingList;

  const currentByEmp = new Map<string, any>();
  for (const rep of currentList as any[]) {
    const id = normalizeEmpIdServer(rep?.empleado?.id);
    if (id) currentByEmp.set(id, rep);
  }

  return (incomingList as any[]).map(incRep => {
    const id = normalizeEmpIdServer(incRep?.empleado?.id);
    const curRep = id ? currentByEmp.get(id) : undefined;
    if (!curRep || !Array.isArray(curRep.dias) || !Array.isArray(incRep?.dias)) {
      return incRep;
    }

    let anyPreserved = false;
    const mergedDias = incRep.dias.map((incDay: any) => {
      const curDay = curRep.dias.find((d: any) => d?.isoDate === incDay?.isoDate);
      if (!curDay) return incDay;

      const curEdited =
        Boolean(curDay.modificadoPorSupervisor) ||
        curDay.horasExtrasAutorizadas !== undefined ||
        Boolean(curDay.notaSupervisorDia) ||
        Boolean(curDay.formatoSubidoNombre);
      const incEdited =
        Boolean(incDay?.modificadoPorSupervisor) ||
        incDay?.horasExtrasAutorizadas !== undefined ||
        Boolean(incDay?.notaSupervisorDia) ||
        Boolean(incDay?.formatoSubidoNombre);

      // Si el día entrante sí viene editado por el supervisor, prevalece el cambio nuevo;
      // si viene sin editar (por ej. de otra pestaña con estado anterior), preservamos la edición existente.
      if (curEdited && !incEdited) {
        anyPreserved = true;
        return {
          ...curDay,
          horarioProgramado: incDay.horarioProgramado ?? curDay.horarioProgramado,
        };
      }
      return incDay;
    });

    if (!anyPreserved) return incRep;

    let sumNormal = 0;
    let sumExtra = 0;
    let asistencias = 0;
    let faltas = 0;
    let retardos = 0;
    for (const d of mergedDias) {
      sumNormal += Number(d.hNormal) || 0;
      if (d.horasExtrasAutorizadas === true) {
        sumExtra += Number(d.hExtra) || 0;
      }
      const incUp = String(d.incidencia || '').toUpperCase();
      if (d.incidencia === 'Asistencia' || (d.modificadoPorSupervisor && !incUp.includes('FALTA') && !incUp.includes('SIN GOCE') && !incUp.includes('RETARDO') && Number(d.hNormal) > 0)) {
        asistencias++;
      } else if (incUp.includes('FALTA')) {
        faltas++;
      } else if (incUp.includes('RETARDO')) {
        retardos++;
      }
    }

    return {
      ...incRep,
      dias: mergedDias,
      totalNormal: sumNormal,
      totalExtra: sumExtra,
      asistencias,
      faltas,
      retardos,
      asistenciaPerfecta: faltas === 0 && retardos === 0 && asistencias > 0,
    };
  });
}

function writeDatabase(partial: Partial<ServerPortalDatabase>): ServerPortalDatabase {
  ensureDataDir();
  const current = readDatabase();
  const currentEmailTime = current.emailConfig?.updatedAt
    ? new Date(current.emailConfig.updatedAt).getTime()
    : 0;
  const incomingEmailTime = partial.emailConfig?.updatedAt
    ? new Date(partial.emailConfig.updatedAt).getTime()
    : 0;

  // Si llega un sync rezagado con un timestamp más antiguo que el emailConfig actual en disco, preservar el más reciente
  const isIncomingEmailOlder =
    currentEmailTime > 0 && incomingEmailTime > 0 && incomingEmailTime < currentEmailTime;

  const cleanIncomingEmail =
    partial.emailConfig && typeof partial.emailConfig === 'object'
      ? {
          ...partial.emailConfig,
          smtpPass:
            partial.emailConfig.smtpPass === '••••••••'
              ? current.emailConfig?.smtpPass || ''
              : partial.emailConfig.smtpPass,
        }
      : undefined;

  const mergedEmailConfig: ServerEmailConfig | undefined = cleanIncomingEmail
    ? isIncomingEmailOlder
      ? { ...cleanIncomingEmail, ...(current.emailConfig || {}) }
      : { ...(current.emailConfig || {}), ...cleanIncomingEmail }
    : current.emailConfig;

  const mergedConfig: Record<string, unknown> | undefined =
    partial.config && typeof partial.config === 'object'
      ? {
          ...(current.config || {}),
          ...partial.config,
          ...(mergedEmailConfig ? { emailServer: mergedEmailConfig } : {}),
        }
      : mergedEmailConfig && current.config
      ? { ...current.config, emailServer: mergedEmailConfig }
      : current.config;

  const sameWeek =
    !partial.selectedWeek ||
    !current.selectedWeek ||
    partial.selectedWeek === current.selectedWeek;

  const explicitClearReportes = Boolean((partial as any).clearReportes);
  const explicitDeleteDispersal = Boolean((partial as any).deleteDispersal);

  const mergedReportes = Array.isArray(partial.reportes)
    ? partial.reportes.length === 0
      ? explicitClearReportes
        ? []
        : current.reportes
      : mergeReportListsPreservingSupervisorEdits(current.reportes, partial.reportes, sameWeek)
    : current.reportes;

  let mergedDispersals = current.dispersals;
  if (Array.isArray(partial.dispersals)) {
    if (
      partial.dispersals.length === 0 &&
      Array.isArray(current.dispersals) &&
      current.dispersals.length > 0 &&
      !explicitDeleteDispersal
    ) {
      mergedDispersals = current.dispersals;
    } else {
      const incomingMerged = partial.dispersals.map((incDisp: any) => {
        const curDisp = Array.isArray(current.dispersals)
          ? (current.dispersals as any[]).find(
              d => d?.semanaNumero === incDisp?.semanaNumero || d?.id === incDisp?.id
            )
          : undefined;
        if (curDisp && Array.isArray(curDisp.reportesSnapshot) && curDisp.reportesSnapshot.length > 0) {
          if (Array.isArray(incDisp?.reportesSnapshot) && incDisp.reportesSnapshot.length > 0) {
            return {
              ...incDisp,
              reportesSnapshot: mergeReportListsPreservingSupervisorEdits(
                curDisp.reportesSnapshot,
                incDisp.reportesSnapshot,
                true
              ),
            };
          }
          // Si el cliente envió una dispersión compactada sin reportesSnapshot (por límite de localStorage),
          // preservar el snapshot completo almacenado en el servidor
          return {
            ...incDisp,
            reportesSnapshot: curDisp.reportesSnapshot,
          };
        }
        return incDisp;
      });

      if (!explicitDeleteDispersal && Array.isArray(current.dispersals)) {
        const incomingWeeks = new Set(incomingMerged.map((d: any) => d?.semanaNumero));
        const missingFromIncoming = (current.dispersals as any[]).filter(
          d => d && !incomingWeeks.has(d.semanaNumero)
        );
        mergedDispersals = [...incomingMerged, ...missingFromIncoming];
      } else {
        mergedDispersals = incomingMerged;
      }
    }
  }

  // Fusión permanente de empleadosDB (soporte multi-empresa: subir una segunda base nunca borra la primera)
  const replaceEmpleadosDB = Boolean((partial as any).replaceEmpleadosDB);
  const deletedEmployeeIds = Array.isArray((partial as any).deletedEmployeeIds)
    ? new Set((partial as any).deletedEmployeeIds.map((id: unknown) => normalizeEmpIdServer(id)))
    : null;

  let mergedEmpleadosDB: Record<string, unknown> | undefined = current.empleadosDB;
  if (partial.empleadosDB && typeof partial.empleadosDB === 'object') {
    if (replaceEmpleadosDB) {
      mergedEmpleadosDB = { ...partial.empleadosDB };
    } else {
      const nextEmpDB: Record<string, any> = {};
      Object.entries(current.empleadosDB || {}).forEach(([k, v]) => {
        const normId = normalizeEmpIdServer((v as any)?.id || k) || k;
        if (!deletedEmployeeIds || !deletedEmployeeIds.has(normId)) {
          nextEmpDB[normId] = { ...(v as any), id: normId };
        }
      });
      Object.entries(partial.empleadosDB).forEach(([k, v]) => {
        if (!v || typeof v !== 'object') return;
        const inc = v as any;
        const normId = normalizeEmpIdServer(inc.id || k) || k;
        if (deletedEmployeeIds && deletedEmployeeIds.has(normId)) return;
        const existing = nextEmpDB[normId];
        if (existing) {
          const keepCustomList = Boolean(existing.listaPersonalizada && !inc.listaPersonalizada);
          nextEmpDB[normId] = {
            ...existing,
            ...inc,
            id: normId,
            nombre: inc.nombre || existing.nombre,
            jefe: keepCustomList
              ? existing.jefe
              : inc.jefe && inc.jefe !== 'GENERAL' && inc.jefe !== 'General'
              ? inc.jefe
              : existing.jefe || inc.jefe,
            listaPersonalizada: keepCustomList ? true : Boolean(inc.listaPersonalizada),
            horario: inc.horario || existing.horario || '',
            empresa: inc.empresa || existing.empresa || '',
            origenArchivo: inc.origenArchivo || existing.origenArchivo || '',
            sueldoDiario:
              inc.sueldoDiario !== undefined ? inc.sueldoDiario : existing.sueldoDiario,
          };
        } else {
          nextEmpDB[normId] = { ...inc, id: normId };
        }
      });
      mergedEmpleadosDB = nextEmpDB;
    }
  } else if (deletedEmployeeIds && current.empleadosDB) {
    const nextEmpDB: Record<string, any> = {};
    Object.entries(current.empleadosDB).forEach(([k, v]) => {
      const normId = normalizeEmpIdServer((v as any)?.id || k) || k;
      if (!deletedEmployeeIds.has(normId)) {
        nextEmpDB[normId] = v;
      }
    });
    mergedEmpleadosDB = nextEmpDB;
  }

  // Fusión permanente de usuarios del portal (nunca perder usuarios creados cuando una pestaña envía DEFAULT_USERS)
  const incomingDeletedUserIds = Array.isArray((partial as any).deletedUserIds)
    ? (partial as any).deletedUserIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : [];
  const existingDeletedUserIds = Array.isArray(current.deletedUserIds)
    ? current.deletedUserIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : [];
  const mergedDeletedUserIdsSet = new Set<string>([
    ...existingDeletedUserIds,
    ...incomingDeletedUserIds,
  ]);

  let mergedUsers: unknown[] | undefined = current.users;
  if (Array.isArray(partial.users)) {
    const userMap = new Map<string, any>();
    if (Array.isArray(current.users)) {
      for (const u of current.users as any[]) {
        const uid = String(u?.id || '').trim();
        if (uid && !mergedDeletedUserIdsSet.has(uid)) {
          userMap.set(uid, u);
        }
      }
    }

    // Si incoming trae únicamente los 4 usuarios por defecto sin ediciones mientras el servidor ya tiene usuarios personalizados,
    // sólo agregar los que falten sin sobrescribir cambios personalizados existentes
    const incomingList = partial.users as any[];
    const defaultIds = new Set(['user_admin', 'user_rh', 'user_sup_oscar', 'user_sup_eudis']);
    const isIncomingOnlyDefaultSeed =
      incomingList.length <= 4 &&
      incomingList.every(u => defaultIds.has(String(u?.id || ''))) &&
      userMap.size > incomingList.length;

    const resolveHashedUserPassword = (incomingPass: unknown, existingPass: unknown, fallbackEmpId?: unknown): string => {
      const raw = String(incomingPass ?? '').trim();
      if (!raw || raw === '••••••••') {
        const prev = String(existingPass ?? '').trim();
        if (prev) return isPasswordHashed(prev) ? prev : hashPassword(prev);
        return hashPassword(String(fallbackEmpId || '12345'));
      }
      return isPasswordHashed(raw) ? raw : hashPassword(raw);
    };

    for (const incU of incomingList) {
      const uid = String(incU?.id || '').trim();
      if (!uid || mergedDeletedUserIdsSet.has(uid)) continue;
      const existingU = userMap.get(uid);
      if (existingU) {
        if (isIncomingOnlyDefaultSeed) {
          continue;
        }
        userMap.set(uid, {
          ...existingU,
          ...incU,
          password: resolveHashedUserPassword(incU.password, existingU.password, incU.employeeId || existingU.employeeId),
        });
      } else {
        userMap.set(uid, {
          ...incU,
          password: resolveHashedUserPassword(incU.password, undefined, incU.employeeId),
        });
      }
    }
    mergedUsers = Array.from(userMap.values());
  } else if (incomingDeletedUserIds.length > 0 && Array.isArray(current.users)) {
    mergedUsers = (current.users as any[]).filter(
      u => u?.id && !mergedDeletedUserIdsSet.has(String(u.id).trim())
    );
  }

  // Fusión permanente de horarios programados
  const incomingDeletedHorarios = Array.isArray((partial as any).deletedHorarioCodes)
    ? (partial as any).deletedHorarioCodes.map((c: unknown) => String(c || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const existingDeletedHorarios = Array.isArray(current.deletedHorarioCodes)
    ? current.deletedHorarioCodes.map((c: unknown) => String(c || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const mergedDeletedHorariosSet = new Set<string>([
    ...existingDeletedHorarios,
    ...incomingDeletedHorarios,
  ]);

  let mergedHorarios: Record<string, unknown> | undefined = current.horarios;
  if (partial.horarios && typeof partial.horarios === 'object') {
    const nextHor: Record<string, unknown> = {};
    Object.entries(current.horarios || {}).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    Object.entries(partial.horarios).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    mergedHorarios = nextHor;
  } else if (incomingDeletedHorarios.length > 0 && current.horarios) {
    const nextHor: Record<string, unknown> = {};
    Object.entries(current.horarios).forEach(([code, cfg]) => {
      if (!mergedDeletedHorariosSet.has(code.trim().toUpperCase())) {
        nextHor[code] = cfg;
      }
    });
    mergedHorarios = nextHor;
  }

  // Fusión acumulativa de liberaciones (salvo cuando se elimina explícitamente una nómina)
  const mergedReleases: Record<string, unknown> | undefined =
    partial.releases && typeof partial.releases === 'object'
      ? explicitDeleteDispersal
        ? { ...partial.releases }
        : { ...(current.releases || {}), ...partial.releases }
      : current.releases;

  // Fusión acumulativa de incidencias por ID (preservando resoluciones más recientes)
  let mergedIncidents: unknown[] | undefined = current.incidents;
  if (Array.isArray(partial.incidents)) {
    const incMap = new Map<string, any>();
    if (Array.isArray(current.incidents)) {
      for (const inc of current.incidents as any[]) {
        if (inc?.id) incMap.set(String(inc.id), inc);
      }
    }
    for (const inc of partial.incidents as any[]) {
      if (!inc?.id) continue;
      const existing = incMap.get(String(inc.id));
      if (existing && existing.status !== 'pendiente' && inc.status === 'pendiente') {
        continue;
      }
      incMap.set(String(inc.id), existing ? { ...existing, ...inc } : inc);
    }
    mergedIncidents = Array.from(incMap.values());
  }

  // Fusión permanente de asignaciones de horario
  const mergedAsignaciones: Record<string, string> | undefined =
    partial.asignaciones && typeof partial.asignaciones === 'object'
      ? { ...(current.asignaciones || {}), ...partial.asignaciones }
      : current.asignaciones;

  // Fusión de eventosDB por colaborador y fecha (para conservar checadas de ambas empresas)
  const replaceEventosDB = Boolean((partial as any).replaceEventosDB);
  let mergedEventosDB: Record<string, unknown> | undefined = current.eventosDB;
  if (partial.eventosDB && typeof partial.eventosDB === 'object') {
    if (replaceEventosDB) {
      mergedEventosDB = { ...partial.eventosDB };
    } else {
      const nextEvt: Record<string, any> = { ...(current.eventosDB || {}) };
      Object.entries(partial.eventosDB).forEach(([empId, empDates]) => {
        if (!empDates || typeof empDates !== 'object') return;
        nextEvt[empId] = {
          ...(nextEvt[empId] || {}),
          ...(empDates as Record<string, any>),
        };
      });
      mergedEventosDB = nextEvt;
    }
  }

  const cleanPartial: Record<string, unknown> = { ...(partial as Record<string, unknown>) };
  delete cleanPartial.replaceEmpleadosDB;
  delete cleanPartial.deletedEmployeeIds;
  delete cleanPartial.deletedUserIds;
  delete cleanPartial.deletedHorarioCodes;
  delete cleanPartial.replaceEventosDB;
  delete cleanPartial.clearReportes;
  delete cleanPartial.deleteDispersal;

  if (cleanPartial.resumen === null && !explicitClearReportes && current.resumen) {
    cleanPartial.resumen = current.resumen;
  }

  const mergedEvaluationCampaigns: unknown[] | undefined = Array.isArray(partial.evaluationCampaigns)
    ? partial.evaluationCampaigns
    : current.evaluationCampaigns;

  const mergedEvaluationRecords: unknown[] | undefined = Array.isArray(partial.evaluationRecords)
    ? partial.evaluationRecords
    : current.evaluationRecords;

  const mergedDepartmentsCatalog: unknown[] | undefined = Array.isArray(partial.departmentsCatalog)
    ? partial.departmentsCatalog
    : current.departmentsCatalog;

  const updated: ServerPortalDatabase = {
    ...current,
    ...cleanPartial,
    ...(mergedUsers ? { users: mergedUsers } : {}),
    ...(mergedDeletedUserIdsSet.size > 0
      ? { deletedUserIds: Array.from(mergedDeletedUserIdsSet) }
      : {}),
    ...(mergedHorarios ? { horarios: mergedHorarios } : {}),
    ...(mergedDeletedHorariosSet.size > 0
      ? { deletedHorarioCodes: Array.from(mergedDeletedHorariosSet) }
      : {}),
    ...(mergedReleases ? { releases: mergedReleases } : {}),
    ...(mergedIncidents ? { incidents: mergedIncidents } : {}),
    ...(mergedEmpleadosDB ? { empleadosDB: mergedEmpleadosDB } : {}),
    ...(mergedAsignaciones ? { asignaciones: mergedAsignaciones } : {}),
    ...(mergedEventosDB ? { eventosDB: mergedEventosDB } : {}),
    ...(mergedReportes ? { reportes: mergedReportes } : {}),
    ...(mergedDispersals ? { dispersals: mergedDispersals } : {}),
    ...(mergedConfig ? { config: mergedConfig } : {}),
    ...(mergedEmailConfig ? { emailConfig: mergedEmailConfig } : {}),
    ...(mergedEvaluationCampaigns !== undefined
      ? { evaluationCampaigns: mergedEvaluationCampaigns }
      : {}),
    ...(mergedEvaluationRecords !== undefined
      ? { evaluationRecords: mergedEvaluationRecords }
      : {}),
    ...(mergedDepartmentsCatalog !== undefined
      ? { departmentsCatalog: mergedDepartmentsCatalog }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  const diskSnapshot = transformBase64FieldsDeep(updated, 'offload');
  const serializedJson = JSON.stringify(diskSnapshot);
  const uniqueSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpFile = `${DB_FILE}.tmp.${uniqueSuffix}`;
  fs.writeFileSync(tmpFile, serializedJson, 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);

  // Respaldo espejo asíncrono serializado para evitar colisiones o sobrescritura fuera de orden
  const tmpBackup = `${PERSISTENT_BACKUP_DB_FILE}.tmp.${uniqueSuffix}`;
  mirrorBackupQueue = mirrorBackupQueue
    .then(() => fs.promises.writeFile(tmpBackup, serializedJson, 'utf-8'))
    .then(() => fs.promises.rename(tmpBackup, PERSISTENT_BACKUP_DB_FILE))
    .catch(() => {
      fs.promises.unlink(tmpBackup).catch(() => {});
    });

  invalidatePortalStateHttpCache();
  try {
    cachedMemoryDb = updated;
    cachedDiskMtimeMs = fs.statSync(DB_FILE).mtimeMs;
  } catch {
    cachedMemoryDb = updated;
  }
  return updated;
}

function resolveEmailConfig(override?: Partial<ServerEmailConfig>): ServerEmailConfig {
  const db = readDatabase();
  const fromConfig = (db.config?.emailServer as ServerEmailConfig | undefined) || {};
  const fromRoot = db.emailConfig || {};
  const cleanOverride =
    override && typeof override === 'object'
      ? {
          ...override,
          ...(override.smtpPass === '••••••••'
            ? { smtpPass: fromRoot.smtpPass || fromConfig.smtpPass || '' }
            : {}),
        }
      : {};
  return {
    textoBotonCorreo: 'Ir al Sistema a Revisar y Liberar Nómina',
    asuntoDispersion: '[CemenQtime] Nómina Semana {semana} Lista para Validación — {supervisor}',
    mensajeDispersion:
      'Hola {nombre},\n\nTu lista de asistencia de la Semana {semana} ({periodo}) ha sido dispersada por {dispersado_por}.\n\nTienes una nómina pendiente por revisar, autorizar tiempos extras o formatos y liberar antes del {fecha_limite} ({horas_limite} horas de plazo).',
    activarAlertaPorVencer: true,
    horasAntesVencimiento: 2,
    asuntoPorVencer: '⚠️ [URGENTE] Tu tiempo para liberar la Nómina Semana {semana} está por finalizar — {supervisor}',
    mensajePorVencer:
      'Hola {nombre},\n\nTe recordamos que tienes la Nómina de la Semana {semana} ({periodo}) pendiente de liberar y el tiempo asignado está a punto de finalizar (restan aprox. {tiempo_restante}).\n\nFecha y hora límite: {fecha_limite}.\nPor favor ingresa de inmediato al portal para concluir la revisión y liberar tu lista.',
    ...fromConfig,
    ...fromRoot,
    ...cleanOverride,
  };
}

function createSmtpTransporter(emailConfig: ServerEmailConfig, timeoutMs = 8000) {
  const cleanUser = String(emailConfig.smtpUser || '').trim();
  const rawPass = String(emailConfig.smtpPass || '').trim();
  const host = String(
    emailConfig.smtpHost ||
      (cleanUser.toLowerCase().includes('@gmail') ? 'smtp.gmail.com' : 'smtp.office365.com')
  ).trim();
  const port = Number(emailConfig.smtpPort) || 587;
  const secure = Boolean(emailConfig.smtpSecure) || port === 465;

  // Si es Gmail / Google Workspace y el usuario pegó la Contraseña de Aplicación con espacios (ej. "abcd efgh ijkl mnop"), eliminar espacios
  const isGoogleHost = host.toLowerCase().includes('gmail') || cleanUser.toLowerCase().includes('@gmail');
  const cleanPass =
    isGoogleHost && /^[a-zA-Z]{4}(\s+[a-zA-Z]{4}){3}$/.test(rawPass)
      ? rawPass.replace(/\s+/g, '')
      : rawPass;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: cleanUser,
      pass: cleanPass,
    },
    connectionTimeout: timeoutMs,
  });

  return { transporter, cleanUser, cleanPass, host, port, secure };
}

/**
 * Revisa dispersiones activas cuyo tiempo límite esté próximo a finalizar (<= horasAntesVencimiento)
 * y envía automáticamente el segundo correo de recordatorio + notificación en el sistema
 * a los supervisores que aún no han liberado su nómina.
 */
async function checkAndSendExpiringReminders(options?: {
  forceTest?: boolean;
  overrideEmailConfig?: Partial<ServerEmailConfig>;
}): Promise<{
  checked: boolean;
  remindersSent: number;
  smtpSent: number;
  details: string[];
}> {
  if (isCheckingExpiringReminders && !options?.forceTest) {
    return { checked: false, remindersSent: 0, smtpSent: 0, details: ['Revisión ya en curso'] };
  }
  isCheckingExpiringReminders = true;
  try {
  const db = readDatabase();
  const emailCfg = resolveEmailConfig(options?.overrideEmailConfig);

  if (!options?.forceTest && emailCfg.activarAlertaPorVencer === false) {
    return { checked: false, remindersSent: 0, smtpSent: 0, details: ['Alerta por vencer desactivada'] };
  }

  const horasUmbral = Number(emailCfg.horasAntesVencimiento ?? 2) || 2;
  const umbralMs = horasUmbral * 3600000;
  const nowMs = Date.now();
  const nowISO = new Date().toISOString();

  // Si es una prueba forzada desde el panel de configuración y no hay dispersión próxima, enviar correo de prueba de vencimiento al remitente
  if (options?.forceTest) {
    if (!emailCfg.smtpUser || !emailCfg.smtpPass) {
      return {
        checked: true,
        remindersSent: 0,
        smtpSent: 0,
        details: ['Configura y guarda tus credenciales SMTP primero para enviar el correo de prueba.'],
      };
    }
    const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
    const actionUrl = buildSupervisorPortalLink(emailCfg.portalUrl, '43', 'OSCAR VALENZUELA');
    const buttonLabel = (emailCfg.textoBotonCorreo || '').trim() || 'Ir al Sistema a Revisar y Liberar Nómina';
    const sampleVars = {
      supervisor: 'OSCAR VALENZUELA',
      nombre: 'Óscar Valenzuela (Supervisor)',
      semana: '43',
      periodo: '2026-10-22 al 2026-10-28',
      dispersado_por: 'Recursos Humanos',
      fecha_limite: new Date(nowMs + umbralMs).toLocaleString('es-MX', {
        weekday: 'long',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
      horas_limite: '24',
      tiempo_restante: `${horasUmbral} hora(s)`,
      url_portal: actionUrl,
    };
    const subject = renderServerEmailTemplate(
      emailCfg.asuntoPorVencer ||
        '⚠️ [URGENTE] Tu tiempo para liberar la Nómina Semana {semana} está por finalizar — {supervisor}',
      sampleVars
    );
    const bodyText = renderServerEmailTemplate(
      emailCfg.mensajePorVencer ||
        'Hola {nombre}, el plazo para liberar la nómina de la Semana {semana} vence en {tiempo_restante} ({fecha_limite}).',
      sampleVars
    );

    await transporter.sendMail({
      from: `"${emailCfg.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
      to: cleanUser,
      subject: `[PRUEBA] ${subject}`,
      text: `${bodyText}\n\n👉 ${buttonLabel}:\n${actionUrl}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #fecaca; border-radius: 14px; overflow: hidden;">
          <div style="background: #7f1d1d; padding: 18px 24px; color: #ffffff;">
            <div style="color: #fca5a5; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Alerta Automática por Vencimiento</div>
            <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">⏳ Tiempo Límite a Punto de Finalizar</h2>
          </div>
          <div style="padding: 24px;">
            <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${bodyText}</div>
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
              <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">Tiempo Restante Estimado: ${sampleVars.tiempo_restante}</div>
              <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Vence el: ${sampleVars.fecha_limite}</div>
            </div>
            <div style="text-align: center; margin: 24px 0 12px 0;">
              <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                ${buttonLabel} &rarr;
              </a>
              <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                ¿No puedes ver el botón? Haz clic o copia este enlace:<br/>
                <a href="${actionUrl}" style="color: #b91c1c; word-break: break-all;">${actionUrl}</a>
              </div>
            </div>
          </div>
        </div>
      `,
    });
    return {
      checked: true,
      remindersSent: 1,
      smtpSent: 1,
      details: [`Correo de prueba de alerta por vencimiento enviado a ${cleanUser}`],
    };
  }

  const dispersals = Array.isArray(db.dispersals) ? (db.dispersals as any[]) : [];
  const releases = (db.releases && typeof db.releases === 'object' ? db.releases : {}) as Record<string, any>;
  const users = Array.isArray(db.users) ? (db.users as any[]) : [];
  const notifications = Array.isArray(db.notifications) ? (db.notifications as any[]) : [];

  let remindersSent = 0;
  let smtpSent = 0;
  let dbModified = false;
  const details: string[] = [];

  for (const disp of dispersals) {
    if (!disp || disp.cancelada || !disp.limiteLiberacion) continue;
    const deadlineMs = new Date(disp.limiteLiberacion).getTime();
    if (isNaN(deadlineMs)) continue;

    const remainingMs = deadlineMs - nowMs;
    // Disparar si queda tiempo positivo y es menor o igual al umbral configurado (ej. <= 2 horas)
    if (remainingMs <= 0 || remainingMs > umbralMs) continue;

    const alreadyReminded: string[] = Array.isArray(disp.recordatoriosVencimientoEnviados)
      ? disp.recordatoriosVencimientoEnviados.map((s: string) => String(s).toUpperCase())
      : [];

    const notifiedSups: string[] = Array.isArray(disp.supervisoresNotificados)
      ? disp.supervisoresNotificados.map((s: string) => String(s).toUpperCase())
      : [];

    const pendingSupsToRemind = notifiedSups.filter(supName => {
      if (alreadyReminded.includes(supName)) return false;
      const relKey = `${disp.semanaNumero}_${supName}`;
      const rel = releases[relKey];
      return !rel || rel.status !== 'liberado';
    });

    if (pendingSupsToRemind.length === 0) continue;

    const minsLeft = Math.max(1, Math.round(remainingMs / 60000));
    const hoursLeft = Math.floor(minsLeft / 60);
    const remMins = minsLeft % 60;
    const tiempoRestanteStr =
      hoursLeft > 0 ? `${hoursLeft}h ${remMins}m` : `${minsLeft} minutos`;

    const limiteFormatted = new Date(deadlineMs).toLocaleString('es-MX', {
      weekday: 'long',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

    for (const supName of pendingSupsToRemind) {
      const matchedUser = users.find((u: any) => {
        if (!u || !u.active || u.role !== 'supervisor') return false;
        const supMain = String(u.supervisorName || '').trim().toUpperCase();
        const assigned = Array.isArray(u.assignedLists)
          ? u.assignedLists.map((l: string) => String(l).trim().toUpperCase())
          : [];
        return supMain === supName || assigned.includes(supName);
      });

      const recipientEmail =
        matchedUser?.email || `${supName.toLowerCase().replace(/\s+/g, '.')}@empresa.com`;
      const recipientName = matchedUser?.name || supName;

      const actionUrl = buildSupervisorPortalLink(emailCfg.portalUrl, disp.semanaNumero, supName);
      const buttonLabel = (emailCfg.textoBotonCorreo || '').trim() || 'Ir al Sistema a Revisar y Liberar Nómina';

      const vars = {
        supervisor: supName,
        nombre: recipientName,
        semana: String(disp.semanaNumero),
        periodo: String(disp.semanaPeriodo || '').replace('|', ' al '),
        dispersado_por: String(disp.dispersadoPor || 'Nóminas / RH'),
        fecha_limite: limiteFormatted,
        horas_limite: String(disp.horasLimite || 24),
        tiempo_restante: tiempoRestanteStr,
        url_portal: actionUrl,
      };

      const subject = renderServerEmailTemplate(
        emailCfg.asuntoPorVencer ||
          '⚠️ [URGENTE] Tu tiempo para liberar la Nómina Semana {semana} está por finalizar — {supervisor}',
        vars
      );
      const bodyText = renderServerEmailTemplate(
        emailCfg.mensajePorVencer ||
          'Hola {nombre},\n\nTe recordamos que tienes la Nómina de la Semana {semana} ({periodo}) pendiente de liberar y el tiempo asignado está a punto de finalizar (restan aprox. {tiempo_restante}).\n\nFecha y hora límite: {fecha_limite}.\nPor favor ingresa de inmediato al portal para concluir la revisión y liberar tu lista.',
        vars
      );

      // Crear notificación en el sistema
      const newNotif = {
        id: `notif_exp_${disp.semanaNumero}_${supName.replace(/\s+/g, '_')}_${Date.now()}`,
        targetSupervisor: supName,
        targetUserId: matchedUser?.id,
        recipientEmail,
        semanaNumero: disp.semanaNumero,
        semanaPeriodo: disp.semanaPeriodo,
        titulo: `⏳ Tiempo por Vencer (${tiempoRestanteStr}) — Nómina Semana ${disp.semanaNumero}`,
        mensaje: bodyText,
        enviadoPor: 'Alerta Automática de Vencimiento',
        fechaEnvio: nowISO,
        leida: false,
        emailEnviado: Boolean(emailCfg.smtpUser && emailCfg.smtpPass),
      };
      notifications.unshift(newNotif);

      // Enviar por SMTP si hay credenciales
      if (emailCfg.smtpUser && emailCfg.smtpPass) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
          await transporter.sendMail({
            from: `"${emailCfg.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
            to: recipientEmail,
            subject,
            text: `${bodyText}\n\n👉 ${buttonLabel}:\n${actionUrl}`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #fecaca; border-radius: 14px; overflow: hidden;">
                <div style="background: #7f1d1d; padding: 18px 24px; color: #ffffff;">
                  <div style="color: #fca5a5; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Alerta Automática por Vencimiento</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">⏳ Tiempo Límite a Punto de Finalizar</h2>
                  <div style="color: #fecaca; font-size: 12px; margin-top: 4px;">Semana ${disp.semanaNumero} · Lista: ${supName}</div>
                </div>
                <div style="padding: 24px;">
                  <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${bodyText}</div>
                  <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
                    <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">⏳ Tiempo Restante: ${tiempoRestanteStr}</div>
                    <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Fecha y Hora Límite: ${limiteFormatted}</div>
                  </div>
                  <div style="text-align: center; margin: 24px 0 12px 0;">
                    <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                      ${buttonLabel} &rarr;
                    </a>
                    <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                      ¿No puedes ver el botón? Haz clic o copia este enlace:<br/>
                      <a href="${actionUrl}" style="color: #b91c1c; word-break: break-all;">${actionUrl}</a>
                    </div>
                  </div>
                </div>
              </div>
            `,
          });
          smtpSent++;
        } catch {
          // Continuar aunque falle el envío individual
        }
      }

      alreadyReminded.push(supName);
      remindersSent++;
      details.push(`${supName} (${recipientEmail}) — restan ${tiempoRestanteStr}`);
    }

    disp.recordatoriosVencimientoEnviados = Array.from(new Set(alreadyReminded));
    dbModified = true;
  }

  if (dbModified) {
    writeDatabase({
      dispersals,
      notifications: notifications.slice(0, 120),
    });
  }

  return {
    checked: true,
    remindersSent,
    smtpSent,
    details,
  };
  } finally {
    isCheckingExpiringReminders = false;
  }
}

// Clientes conectados en tiempo real mediante Server-Sent Events (SSE) para Web Push sin recargar la página
const sseClients = new Set<{ id: string; res: express.Response }>();

function broadcastRealtimeEvent(payload: Record<string, unknown>) {
  if (sseClients.size === 0) return;
  const serialized = `data: ${JSON.stringify({
    ...payload,
    timestamp: payload.timestamp || new Date().toISOString(),
  })}\n\n`;

  for (const client of sseClients) {
    try {
      client.res.write(serialized);
    } catch {
      sseClients.delete(client);
    }
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  // Cabeceras básicas de endurecimiento HTTP (clickjacking, MIME sniffing y política de permisos)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=()');
    next();
  });

  // Protección anti fuerza bruta en autenticación y recuperación de contraseña
  const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 10 });
  const recoverLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 5 });

  // Soporte para subida de formatos firmados y Excels trabajados en base64 (hasta 50 MB)
  // y captura de rawBody para verificación HMAC de webhooks (Meta WhatsApp)
  app.use(
    express.json({
      limit: '50mb',
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    })
  );

  // --- AUTENTICACIÓN DE SESIÓN POR COOKIE HTTP-ONLY FIRMADA (HMAC-SHA256) ---
  const sessionSecret = getOrCreateSessionSecret();

  function getSessionUser(req: express.Request): Record<string, any> | null {
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    const payload = verifySessionToken(token, sessionSecret);
    if (!payload) return null;
    const db = readDatabase();
    const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
    const matched = usersList.find(u => u && u.active !== false && String(u.id) === String(payload.uid));
    return matched || null;
  }

  function setSessionCookie(req: express.Request, res: express.Response, user: Record<string, any>): void {
    const token = signSessionToken(
      { uid: String(user.id), role: String(user.role || 'supervisor'), exp: Date.now() + SESSION_TTL_MS },
      sessionSecret
    );
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isHttps) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(res: express.Response): void {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    );
  }

  const requireAuth: express.RequestHandler = (req, res, next) => {
    const user = getSessionUser(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Sesión requerida. Inicia sesión en CemenQtime.' });
    }
    (req as any).authUser = user;
    return next();
  };

  const requireAdminOrRh: express.RequestHandler = (req, res, next) => {
    const user = getSessionUser(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Sesión requerida.' });
    }
    if (!isAdminOrRhUser(user)) {
      return res.status(403).json({ ok: false, error: 'Se requiere perfil Administrador o RH.' });
    }
    (req as any).authUser = user;
    return next();
  };

  // Endpoint de diagnóstico para Hostinger VPS KVM 2
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'CemenQtime — Servidor RH, Nóminas y CONTPAQi',
      uptime: Math.round(process.uptime()),
      connectedRealtimeClients: sseClients.size,
    });
  });

  // Stream de eventos en tiempo real (Server-Sent Events) para notificaciones Push sin refrescar la página
  app.get('/api/notifications/stream', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clientId = String(req.query.clientId || `sse_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const clientEntry = { id: clientId, res };
    sseClients.add(clientEntry);

    res.write(
      `data: ${JSON.stringify({
        type: 'connected',
        clientId,
        timestamp: new Date().toISOString(),
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(clientEntry);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(clientEntry);
    });
  });

  // Obtener el estado centralizado del portal (sanitizado por rol y con compresión GZIP cacheada por nivel)
  app.get('/api/portal/state', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const tier = getStateCacheTier(authUser);
    const db = readDatabase();
    let cached = cachedStateByTier.get(tier);
    if (!cached) {
      const sanitized = sanitizePortalStateForUser(db as Record<string, any>, authUser);
      cached = {
        json: JSON.stringify({
          ...sanitized,
          serverInfo: {
            hostname: os.hostname(),
            uptime: Math.round(process.uptime()),
          },
        }),
        gzip: null,
      };
      cachedStateByTier.set(tier, cached);
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Accept-Encoding');

    if (acceptEncoding.includes('gzip')) {
      if (cached.gzip) {
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(cached.gzip);
      }
      const payloadToCompress = cached.json;
      zlib.gzip(payloadToCompress, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
        if (err) {
          return res.send(payloadToCompress);
        }
        const entry = cachedStateByTier.get(tier);
        if (entry && entry.json === payloadToCompress) {
          entry.gzip = compressed;
        }
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(compressed);
      });
      return;
    }

    return res.send(cached.json);
  });

  // Sincronizar cambios (usuarios, listas asignadas, incidencias, liberaciones, dispersiones, notificaciones y nómina activa)
  app.post('/api/portal/sync', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const allowAdminFields = isAdminOrRhUser(authUser);
      const body = req.body || {};
      const beforeDb = readDatabase();
      const pendingAuditEvents = detectPortalSyncAuditEvents(
        beforeDb as Record<string, any>,
        body,
        { id: authUser.id, name: authUser.name || authUser.username, role: authUser.role },
        getClientIp(req)
      );
      const emailServerFromConfig =
        allowAdminFields && body.config && typeof body.config === 'object' && body.config.emailServer
          ? (body.config.emailServer as ServerEmailConfig)
          : undefined;
      const updated = writeDatabase({
        ...(allowAdminFields && Array.isArray(body.users) ? { users: body.users } : {}),
        ...(allowAdminFields && Array.isArray(body.deletedUserIds) ? { deletedUserIds: body.deletedUserIds } : {}),
        ...(Array.isArray(body.incidents) ? { incidents: body.incidents } : {}),
        ...(body.releases && typeof body.releases === 'object' ? { releases: body.releases } : {}),
        ...(Array.isArray(body.dispersals) ? { dispersals: body.dispersals } : {}),
        ...(allowAdminFields && body.deleteDispersal ? { deleteDispersal: true } : {}),
        ...(Array.isArray(body.notifications) ? { notifications: body.notifications } : {}),
        ...(body.empleadosDB && typeof body.empleadosDB === 'object' ? { empleadosDB: body.empleadosDB } : {}),
        ...(allowAdminFields && Array.isArray(body.deletedEmployeeIds) ? { deletedEmployeeIds: body.deletedEmployeeIds } : {}),
        ...(allowAdminFields && body.replaceEmpleadosDB ? { replaceEmpleadosDB: true } : {}),
        ...(body.eventosDB && typeof body.eventosDB === 'object' ? { eventosDB: body.eventosDB } : {}),
        ...(allowAdminFields && body.replaceEventosDB ? { replaceEventosDB: true } : {}),
        ...(body.vacacionesDB && typeof body.vacacionesDB === 'object' ? { vacacionesDB: body.vacacionesDB } : {}),
        ...(Array.isArray(body.reportes) ? { reportes: body.reportes } : {}),
        ...(allowAdminFields && body.clearReportes ? { clearReportes: true } : {}),
        ...(body.resumen !== undefined ? { resumen: body.resumen } : {}),
        ...(typeof body.selectedWeek === 'string' ? { selectedWeek: body.selectedWeek } : {}),
        ...(body.horarios && typeof body.horarios === 'object' ? { horarios: body.horarios } : {}),
        ...(allowAdminFields && Array.isArray(body.deletedHorarioCodes) ? { deletedHorarioCodes: body.deletedHorarioCodes } : {}),
        ...(body.asignaciones && typeof body.asignaciones === 'object' ? { asignaciones: body.asignaciones } : {}),
        ...(allowAdminFields && body.config && typeof body.config === 'object' ? { config: body.config } : {}),
        ...(allowAdminFields && body.emailConfig && typeof body.emailConfig === 'object'
          ? { emailConfig: body.emailConfig }
          : emailServerFromConfig
          ? { emailConfig: emailServerFromConfig }
          : {}),
        ...(allowAdminFields && Array.isArray(body.evaluationCampaigns)
          ? { evaluationCampaigns: body.evaluationCampaigns }
          : {}),
        ...(Array.isArray(body.evaluationRecords) && canUserSeeSalaries(authUser)
          ? { evaluationRecords: body.evaluationRecords }
          : Array.isArray(body.evaluationRecords)
          ? { evaluationRecords: body.evaluationRecords }
          : {}),
        ...(allowAdminFields && Array.isArray(body.departmentsCatalog)
          ? { departmentsCatalog: body.departmentsCatalog }
          : {}),
      } as Partial<ServerPortalDatabase>);

      const hasEmployeeChanges =
        (body.empleadosDB && typeof body.empleadosDB === 'object') ||
        (allowAdminFields && Array.isArray(body.deletedEmployeeIds));

      const shouldBroadcastReportes =
        (Array.isArray(body.reportes) && (body.reportes.length > 0 || Boolean(allowAdminFields && body.clearReportes))) ||
        (Array.isArray(body.dispersals) && Array.isArray(updated.reportes) && updated.reportes.length > 0);

      const hasRealtimeRelevantChanges =
        Array.isArray(body.incidents) ||
        Array.isArray(body.dispersals) ||
        Array.isArray(body.notifications) ||
        (body.releases && typeof body.releases === 'object') ||
        shouldBroadcastReportes ||
        (allowAdminFields && Array.isArray(body.users)) ||
        hasEmployeeChanges ||
        (allowAdminFields && Array.isArray(body.evaluationCampaigns)) ||
        Array.isArray(body.evaluationRecords) ||
        (allowAdminFields && Array.isArray(body.departmentsCatalog));

      if (hasRealtimeRelevantChanges) {
        const safeUsersBroadcast =
          allowAdminFields && Array.isArray(body.users) && Array.isArray(updated.users)
            ? updated.users.map((u: any) => sanitizeUserForClient(u))
            : undefined;
        broadcastRealtimeEvent({
          type: 'portal_sync',
          senderTabId: body.senderTabId,
          state: {
            ...(safeUsersBroadcast ? { users: safeUsersBroadcast } : {}),
            ...(Array.isArray(body.incidents) ? { incidents: updated.incidents } : {}),
            ...(body.releases && typeof body.releases === 'object' ? { releases: updated.releases } : {}),
            ...(Array.isArray(body.dispersals) ? { dispersals: updated.dispersals } : {}),
            ...(Array.isArray(body.notifications) ? { notifications: updated.notifications } : {}),
            ...(allowAdminFields && Array.isArray(body.evaluationCampaigns)
              ? { evaluationCampaigns: updated.evaluationCampaigns }
              : {}),
            ...(Array.isArray(body.departmentsCatalog) && allowAdminFields
              ? { departmentsCatalog: updated.departmentsCatalog }
              : {}),
            ...(shouldBroadcastReportes
              ? {
                  reportes: updated.reportes,
                  resumen: updated.resumen,
                  selectedWeek: updated.selectedWeek,
                  ...(allowAdminFields && body.clearReportes ? { clearReportes: true } : {}),
                }
              : {}),
          },
        });
      }

      for (const ev of pendingAuditEvents) {
        recordAudit(ev);
      }

      res.json({ ok: true, updatedAt: updated.updatedAt });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Consulta de bitácora de auditoría inmutable (solo lectura para Admin / RH)
  app.get('/api/audit/logs', requireAdminOrRh, (req, res) => {
    const category = String(req.query.category || '').trim();
    const search = String(req.query.search || '').trim();
    const limit = Number(req.query.limit) || 200;
    const events = readAuditEvents(AUDIT_LOG_FILE, { category, search, limit });
    return res.json({ ok: true, events });
  });

  // Descarga directa de respaldo completo (data/ en .tar.gz) — exclusivo para perfil Administrador
  app.get('/api/admin/backup', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    if (String(authUser?.role || '').toLowerCase() !== 'admin') {
      return res.status(403).json({ ok: false, error: 'Solo el Administrador General puede descargar respaldos completos.' });
    }
    ensureDataDir();
    const targetDir = fs.existsSync(DATA_DIR) ? DATA_DIR : PERSISTENT_BACKUP_DIR;
    if (!fs.existsSync(targetDir)) {
      return res.status(404).json({ ok: false, error: 'No existe carpeta de datos para respaldar.' });
    }

    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const filename = `cemenqtime-backup-${stamp}.tar.gz`;
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');

    recordAudit({
      category: 'system',
      action: 'backup_downloaded',
      actorId: String(authUser.id || ''),
      actorName: String(authUser.name || authUser.username || ''),
      actorRole: String(authUser.role || ''),
      ip: getClientIp(req),
      summary: `Descargó respaldo completo del servidor (${filename})`,
    });

    const tar = spawn('tar', ['-czf', '-', '--exclude=*.tmp.*', '-C', targetDir, '.']);
    tar.stdout.pipe(res);
    tar.on('error', (err) => {
      console.error('[Backup] Error ejecutando tar:', err);
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: 'No se pudo generar el respaldo tar.gz en este servidor.' });
      } else {
        res.end();
      }
    });
    req.on('close', () => {
      if (!tar.killed) tar.kill();
    });
  });

  // Endpoint para verificar sesión activa vía cookie HttpOnly
  app.get('/api/auth/me', (req, res) => {
    const user = getSessionUser(req);
    if (!user) {
      return res.json({ ok: true, authenticated: false });
    }
    return res.json({ ok: true, authenticated: true, user: sanitizeUserForClient(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const user = getSessionUser(req);
    if (user) {
      recordAudit({
        category: 'auth',
        action: 'logout',
        actorId: String(user.id),
        actorName: String(user.name || user.username),
        actorRole: String(user.role || ''),
        ip: getClientIp(req),
        summary: `Cerró sesión "${user.name || user.username}"`,
      });
    }
    clearSessionCookie(res);
    return res.json({ ok: true });
  });

  // Endpoint de autenticación validado en servidor (con verificación scrypt + rate limit anti fuerza bruta)
  app.post('/api/auth/login', (req, res) => {
    try {
      const { identifier, password } = req.body || {};
      const cleanId = String(identifier || '').trim().toLowerCase();
      const cleanPass = String(password || '').trim();
      if (!cleanId || !cleanPass) {
        return res.status(400).json({ ok: false, error: 'Credenciales incompletas.' });
      }

      const clientIp = getClientIp(req);
      const userKey = `${clientIp}:${cleanId}`;
      const ipLimit = loginLimiter.check(clientIp);
      const userLimit = loginLimiter.check(userKey);
      if (!ipLimit.allowed || !userLimit.allowed) {
        const retrySec = Math.max(ipLimit.retryAfterSec, userLimit.retryAfterSec);
        res.setHeader('Retry-After', String(retrySec));
        const waitMin = Math.max(1, Math.ceil(retrySec / 60));
        recordAudit({
          category: 'auth',
          action: 'login_rate_limited',
          ip: clientIp,
          summary: `Intento bloqueado por límite de velocidad para "${cleanId}"`,
          meta: { identifier: cleanId, retrySec },
        });
        return res.status(429).json({
          ok: false,
          error: `Demasiados intentos fallidos. Espera ${waitMin} minuto(s) antes de volver a intentar.`,
        });
      }

      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const paddedId = /^\d+$/.test(cleanId) ? cleanId.padStart(5, '0') : cleanId;

      const matched = usersList.find((u) => {
        if (!u || !u.active) return false;
        const uName = String(u.username || '').trim().toLowerCase();
        const uEmail = String(u.email || '').trim().toLowerCase();
        const uEmpId = String(u.employeeId || '').trim().toLowerCase();
        const emailPrefix = uEmail.split('@')[0];
        const matchesIdentity =
          uName === cleanId ||
          uName === paddedId ||
          uEmail === cleanId ||
          emailPrefix === cleanId ||
          (uEmpId && (uEmpId === cleanId || uEmpId === paddedId));
        if (!matchesIdentity) return false;
        const storedPass = String(u.password || u.employeeId || '12345');
        return verifyPassword(cleanPass, storedPass);
      });

      if (!matched) {
        loginLimiter.recordFailure(clientIp);
        loginLimiter.recordFailure(userKey);
        recordAudit({
          category: 'auth',
          action: 'login_failed',
          ip: clientIp,
          summary: `Inicio de sesión fallido para "${cleanId}"`,
          meta: { identifier: cleanId },
        });
        return res.status(401).json({
          ok: false,
          error: 'Usuario, número de empleado o contraseña incorrectos.',
        });
      }

      loginLimiter.reset(userKey);

      // Migrar automáticamente contraseña legada en texto plano a hash scrypt
      if (!isPasswordHashed(matched.password)) {
        const upgradedUsers = usersList.map(u =>
          String(u.id) === String(matched.id) ? { ...u, password: hashPassword(cleanPass) } : u
        );
        writeDatabase({ users: upgradedUsers });
      }

      recordAudit({
        category: 'auth',
        action: 'login_success',
        actorId: String(matched.id),
        actorName: String(matched.name || matched.username),
        actorRole: String(matched.role || ''),
        ip: clientIp,
        summary: `Inició sesión "${matched.name || matched.username}" (${matched.role})`,
      });

      setSessionCookie(req, res, matched);
      res.json({ ok: true, user: sanitizeUserForClient(matched) });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---------------------------------------------------------------------------
  // MONITOREO EN VIVO DE USUARIOS (THE OFFICE PIXEL ART — SOLO ADMINISTRADOR)
  // ---------------------------------------------------------------------------
  interface ServerActivityEntry {
    id: string;
    userId: string;
    userName: string;
    userRole: 'admin' | 'rh' | 'supervisor';
    action: string;
    tab: string;
    supervisorList?: string;
    timestamp: string;
  }

  interface ServerUserPresence {
    userId: string;
    userName: string;
    userRole: 'admin' | 'rh' | 'supervisor';
    email?: string;
    employeeId?: string;
    supervisorList?: string;
    status: 'working' | 'idle' | 'offline';
    activeTab: string;
    currentAction: string;
    lastActionAt: string;
    lastHeartbeatAt: string;
    connectedSince?: string;
    recentActions: ServerActivityEntry[];
  }

  const livePresenceMap = new Map<string, ServerUserPresence>();
  const liveGlobalActivityFeed: ServerActivityEntry[] = [];

  function computeEffectivePresenceRecord(
    existing: ServerUserPresence,
    nowMs: number,
    overrides?: Partial<ServerUserPresence>
  ): ServerUserPresence {
    const lastHbMs = existing.lastHeartbeatAt ? new Date(existing.lastHeartbeatAt).getTime() : 0;
    const lastActMs = existing.lastActionAt
      ? new Date(existing.lastActionAt).getTime()
      : lastHbMs;
    const elapsedHbSec = lastHbMs > 0 ? (nowMs - lastHbMs) / 1000 : 999999;
    const elapsedActSec = lastActMs > 0 ? (nowMs - lastActMs) / 1000 : 999999;

    let effectiveStatus: 'working' | 'idle' | 'offline' = existing.status;
    if (existing.status === 'offline' || elapsedHbSec > 110) {
      effectiveStatus = 'offline';
    } else if (existing.status === 'idle' || elapsedActSec > 90) {
      effectiveStatus = 'idle';
    } else {
      effectiveStatus = 'working';
    }

    return {
      ...existing,
      ...overrides,
      status: effectiveStatus,
      currentAction:
        effectiveStatus === 'offline'
          ? 'Desconectado del portal'
          : effectiveStatus === 'idle'
          ? 'En la cafetería / Sin actividad reciente'
          : existing.currentAction || 'Trabajando en el portal',
    };
  }

  function findMatchingPresenceForCatalogUser(u: Record<string, any>): ServerUserPresence | undefined {
    const uid = String(u.id || '').trim();
    if (uid && livePresenceMap.has(uid)) {
      return livePresenceMap.get(uid);
    }
    const uEmpNorm = normalizeEmpIdServer(u.employeeId);
    const uEmail = String(u.email || '').trim().toLowerCase();
    const uName = String(u.name || '').trim().toUpperCase();

    for (const entry of livePresenceMap.values()) {
      if (uEmpNorm && normalizeEmpIdServer(entry.employeeId) === uEmpNorm) {
        return entry;
      }
      if (uEmail && entry.email && entry.email.trim().toLowerCase() === uEmail) {
        return entry;
      }
      if (uName && entry.userName && entry.userName.trim().toUpperCase() === uName) {
        return entry;
      }
    }
    return undefined;
  }

  function buildFullPresenceSnapshot(): Record<string, ServerUserPresence> {
    const db = cachedMemoryDb || readDatabase();
    const users = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
    const nowMs = Date.now();
    const result: Record<string, ServerUserPresence> = {};
    const consumedPresenceKeys = new Set<string>();

    users.forEach((u) => {
      if (!u || !u.id) return;
      const uid = String(u.id);
      const existing = findMatchingPresenceForCatalogUser(u);
      if (existing) {
        consumedPresenceKeys.add(existing.userId);
      }
      const role = (u.role === 'admin' || u.role === 'rh' ? u.role : 'supervisor') as
        | 'admin'
        | 'rh'
        | 'supervisor';
      const supList =
        u.supervisorName ||
        (Array.isArray(u.assignedLists) && u.assignedLists.length > 0 ? u.assignedLists[0] : undefined);

      if (!existing) {
        result[uid] = {
          userId: uid,
          userName: String(u.name || 'Usuario'),
          userRole: role,
          email: u.email,
          employeeId: u.employeeId,
          supervisorList: supList,
          status: 'offline',
          activeTab: 'offline',
          currentAction: 'Desconectado del portal',
          lastActionAt: '',
          lastHeartbeatAt: '',
          recentActions: [],
        };
        return;
      }

      result[uid] = computeEffectivePresenceRecord(existing, nowMs, {
        userId: uid,
        userName: String(u.name || existing.userName || 'Usuario'),
        userRole: role,
        email: u.email || existing.email,
        employeeId: u.employeeId || existing.employeeId,
        supervisorList: existing.supervisorList || supList,
      });
    });

    // Garantizar que CUALQUIER usuario en livePresenceMap aparezca en el snapshot aunque db.users esté vacío o tenga otro ID
    for (const [uid, existing] of livePresenceMap.entries()) {
      const computed = computeEffectivePresenceRecord(existing, nowMs);
      if (!result[uid]) {
        result[uid] = computed;
      } else if (consumedPresenceKeys.has(uid) && computed.status !== 'offline') {
        result[uid] = computed;
      }
    }

    return result;
  }

  app.get('/api/portal/presence', requireAuth, (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const snapshot = buildFullPresenceSnapshot();
      res.json({
        ok: true,
        presence: snapshot,
        activityFeed: liveGlobalActivityFeed.slice(0, 50),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/portal/presence', requireAuth, (req, res) => {
    try {
      const body = req.body || {};
      const userId = String(body.userId || '').trim();
      if (!userId) {
        return res.status(400).json({ ok: false, error: 'userId requerido' });
      }

      const nowISO = new Date().toISOString();
      const prev = livePresenceMap.get(userId);
      const incomingStatus =
        body.status === 'offline' || body.status === 'idle' || body.status === 'working'
          ? body.status
          : 'working';
      const activeTab = String(body.activeTab || prev?.activeTab || 'inicio');
      const currentAction = String(
        body.currentAction || prev?.currentAction || 'Trabajando en el sistema'
      );
      const userName = String(body.userName || prev?.userName || 'Usuario');
      const userRole = (
        body.userRole === 'admin' || body.userRole === 'rh' ? body.userRole : 'supervisor'
      ) as 'admin' | 'rh' | 'supervisor';
      const supervisorList = body.supervisorList
        ? String(body.supervisorList)
        : prev?.supervisorList;

      const isActionChange =
        Boolean(body.recordAction) ||
        !prev ||
        prev.status !== incomingStatus ||
        prev.activeTab !== activeTab ||
        prev.supervisorList !== supervisorList ||
        (body.currentAction && body.currentAction !== prev.currentAction);

      const recentActions = prev && Array.isArray(prev.recentActions) ? [...prev.recentActions] : [];

      if (isActionChange && incomingStatus !== 'offline') {
        const entry: ServerActivityEntry = {
          id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          userId,
          userName,
          userRole,
          action: currentAction,
          tab: activeTab,
          supervisorList,
          timestamp: nowISO,
        };
        recentActions.unshift(entry);
        if (recentActions.length > 15) recentActions.length = 15;
        liveGlobalActivityFeed.unshift(entry);
        if (liveGlobalActivityFeed.length > 60) liveGlobalActivityFeed.length = 60;
      }

      const updatedUserPresence: ServerUserPresence = {
        userId,
        userName,
        userRole,
        email: body.email || prev?.email,
        employeeId: body.employeeId || prev?.employeeId,
        supervisorList,
        status: incomingStatus,
        activeTab,
        currentAction,
        lastActionAt:
          incomingStatus === 'working' && (body.recordAction || !prev || prev.status !== 'working')
            ? nowISO
            : prev?.lastActionAt || nowISO,
        lastHeartbeatAt: nowISO,
        connectedSince:
          incomingStatus === 'offline'
            ? undefined
            : prev?.connectedSince && prev.status !== 'offline'
            ? prev.connectedSince
            : nowISO,
        recentActions,
      };

      livePresenceMap.set(userId, updatedUserPresence);

      const fullSnapshot = buildFullPresenceSnapshot();
      const feedSnapshot = liveGlobalActivityFeed.slice(0, 50);

      // Solo emitir evento SSE cuando hubo un cambio real de estado/acción/pestaña (evita tráfico innecesario en heartbeats silenciosos)
      if (isActionChange) {
        broadcastRealtimeEvent({
          type: 'presence_update',
          actorId: userId,
          actorName: userName,
          presence: fullSnapshot,
          activityFeed: feedSnapshot,
        });
      }

      res.json({
        ok: true,
        changed: isActionChange,
        presence: fullSnapshot,
        activityFeed: feedSnapshot,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/portal/presence/ping', requireAuth, (req, res) => {
    try {
      const body = req.body || {};
      const targetUserId = String(body.targetUserId || '').trim();
      const targetUserName = String(body.targetUserName || 'Usuario').trim();
      const fromAdminName = String(body.fromAdminName || 'Administrador General').trim();
      const message = String(
        body.message || '¡Hola! Dirección está revisando el avance de nómina en vivo.'
      ).trim();
      const kind =
        body.kind === 'recordatorio' || body.kind === 'urgente' || body.kind === 'felicitacion'
          ? body.kind
          : 'saludo';

      if (!targetUserId) {
        return res.status(400).json({ ok: false, error: 'targetUserId requerido' });
      }

      const nowISO = new Date().toISOString();
      const pingPayload = {
        id: `ping_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        targetUserId,
        targetUserName,
        fromAdminName,
        message,
        kind,
        timestamp: nowISO,
      };

      const feedEntry: ServerActivityEntry = {
        id: pingPayload.id,
        userId: 'user_admin',
        userName: fromAdminName,
        userRole: 'admin',
        action: `📢 Envió toque en vivo a ${targetUserName}: "${message}"`,
        tab: 'oficina_live',
        timestamp: nowISO,
      };
      liveGlobalActivityFeed.unshift(feedEntry);
      if (liveGlobalActivityFeed.length > 60) liveGlobalActivityFeed.length = 60;

      broadcastRealtimeEvent({
        type: 'admin_ping',
        ping: pingPayload,
        activityFeed: liveGlobalActivityFeed.slice(0, 50),
      });

      res.json({ ok: true, ping: pingPayload });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Endpoint para probar conexión y credenciales SMTP
  app.post('/api/notifications/test-smtp', requireAdminOrRh, async (req, res) => {
    try {
      const activeEmailConfig = resolveEmailConfig(req.body || {});
      const { transporter, cleanUser, cleanPass, host, port } = createSmtpTransporter(activeEmailConfig, 8000);

      if (!cleanUser || !cleanPass) {
        return res.status(200).json({
          ok: false,
          error: 'Faltan credenciales: se requiere Correo de Nóminas y Contraseña / Clave de aplicación.',
        });
      }

      await transporter.verify();

      // Persistir la configuración únicamente después de verificar que conecta correctamente
      writeDatabase({
        emailConfig: activeEmailConfig,
        config: { emailServer: activeEmailConfig },
      });

      // Enviar correo de prueba al mismo remitente
      const info = await transporter.sendMail({
        from: `"${activeEmailConfig.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
        to: cleanUser,
        subject: '✓ [CemenQtime] Prueba de Conexión Exitosa',
        text: `Hola,\n\nEste es un mensaje de prueba para verificar que el servidor de correo está correctamente conectado y listo para enviar alertas automáticas de nómina.\n\nServidor: ${host}:${port}\nUsuario: ${cleanUser}\nFecha: ${new Date().toLocaleString()}`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
            <div style="background: #0f172a; padding: 12px 18px; border-radius: 8px; color: #a9dfd8; font-weight: bold; font-size: 14px; margin-bottom: 16px;">
              CemenQtime · Validación SMTP
            </div>
            <h2 style="color: #0f172a; margin-top: 0; font-size: 18px;">✓ Conexión de Correo Exitosa</h2>
            <p style="color: #475569; font-size: 13px; line-height: 1.5;">
              Tu servidor de correo ha sido verificado correctamente. A partir de ahora, cuando Nóminas / RH disperse una lista, se enviará automáticamente la alerta a cada supervisor.
            </p>
            <div style="background: #f8fafc; border-left: 4px solid #a9dfd8; padding: 10px 14px; margin: 16px 0; font-size: 12px; color: #334155;">
              <strong>Servidor:</strong> ${host}:${port}<br/>
              <strong>Cuenta conectada:</strong> ${cleanUser}<br/>
              <strong>Fecha:</strong> ${new Date().toLocaleString()}
            </div>
          </div>
        `,
      });

      return res.status(200).json({
        ok: true,
        message: `Conexión verificada con éxito. Se envió un correo de prueba a ${cleanUser}.`,
        messageId: info.messageId,
      });
    } catch (err: any) {
      const rawMsg = String(err?.message || '');
      let friendlyError = 'No se pudo autenticar con el servidor SMTP. Verifica el correo y la contraseña.';
      let requiresAppPassword = false;

      if (rawMsg.includes("Cannot find package 'nodemailer'") || err?.code === 'ERR_MODULE_NOT_FOUND') {
        friendlyError =
          "El paquete 'nodemailer' aún no está instalado en este servidor VPS. Para activarlo, ejecuta en la terminal de tu servidor: npm install y luego reinicia con pm2 restart all.";
      } else if (rawMsg.includes('534-5.7.9') || rawMsg.toLowerCase().includes('application-specific password required')) {
        requiresAppPassword = true;
        friendlyError =
          'Google exige una "Contraseña de Aplicación" de 16 letras (no tu contraseña normal de Gmail). Activa la Verificación en 2 pasos en tu cuenta de Google y genera una Contraseña de Aplicación en myaccount.google.com/apppasswords.';
      } else if (rawMsg.includes('535') || rawMsg.toLowerCase().includes('username and password not accepted')) {
        requiresAppPassword = true;
        friendlyError =
          'Usuario o contraseña rechazados por el servidor (Código 535). Si usas Gmail u Office 365, asegúrate de colocar una Contraseña de Aplicación de 16 caracteres en lugar de tu contraseña habitual.';
      } else if (rawMsg) {
        friendlyError = `No se pudo conectar al servidor SMTP: ${rawMsg}`;
      }

      return res.status(200).json({
        ok: false,
        requiresAppPassword,
        error: friendlyError,
      });
    }
  });

  // Endpoint para envío y registro de notificaciones por correo electrónico empresarial al dispersar listas
  app.post('/api/notifications/send-email', requireAuth, async (req, res) => {
    try {
      const {
        dispatches,
        semanaNumero,
        semanaPeriodo,
        dispersadoPor,
        emailConfig,
        portalUrl,
        limiteLiberacion,
        horasLimite,
        mensaje,
      } = req.body || {};

      let smtpSuccessCount = 0;
      const deliveryResults: Array<{ email: string; ok: boolean; info?: string }> = [];

      const requestOrigin =
        portalUrl ||
        emailConfig?.portalUrl ||
        (req.headers.origin ? String(req.headers.origin) : `${req.protocol}://${req.get('host')}`);

      // Inicializar transporte usando el estado emailConfig del proyecto (combinado con lo enviado en la petición)
      const resolvedEmailConfig = resolveEmailConfig({
        ...(emailConfig || {}),
        ...(requestOrigin && !emailConfig?.portalUrl ? { portalUrl: requestOrigin } : {}),
      });
      const buttonLabel =
        (resolvedEmailConfig.textoBotonCorreo || '').trim() ||
        'Ir al Sistema a Revisar y Liberar Nómina';

      if (resolvedEmailConfig.smtpUser && resolvedEmailConfig.smtpPass && Array.isArray(dispatches)) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(resolvedEmailConfig, 10000);

          for (const d of dispatches) {
            try {
              const limiteText = limiteLiberacion
                ? new Date(limiteLiberacion).toLocaleString('es-MX', {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : horasLimite
                ? `${horasLimite} horas posteriores a este aviso`
                : 'A la brevedad posible';

              const actionUrl = buildSupervisorPortalLink(
                resolvedEmailConfig.portalUrl || requestOrigin,
                semanaNumero,
                String(d.supervisorName || '')
              );

              const templateVars = {
                supervisor: String(d.supervisorName || ''),
                nombre: String(d.recipientName || d.supervisorName || ''),
                semana: String(semanaNumero || ''),
                periodo: String(semanaPeriodo || '').replace('|', ' al '),
                dispersado_por: String(dispersadoPor || 'Nóminas / RH'),
                fecha_limite: limiteText,
                horas_limite: String(horasLimite || 24),
                tiempo_restante: `${horasLimite || 24} horas`,
                url_portal: actionUrl,
              };

              const renderedSubject =
                d.subject ||
                renderServerEmailTemplate(
                  resolvedEmailConfig.asuntoDispersion ||
                    '[CemenQtime] Nómina Semana {semana} Lista para Validación — {supervisor}',
                  templateVars
                );

              const renderedBodyText = renderServerEmailTemplate(
                d.customBody ||
                  resolvedEmailConfig.mensajeDispersion ||
                  `Hola {nombre},\n\nEl área de Nóminas ({dispersado_por}) ha dispersado tu lista de asistencia para la Semana {semana} ({periodo}).\n\nTIEMPO LÍMITE DE LIBERACIÓN: {fecha_limite}\n\nPor favor ingresa al portal CemenQtime para revisar tu equipo y liberar tu nómina dentro del plazo establecido.`,
                templateVars
              );

              const attachments =
                d.attachmentBase64 && d.attachmentFilename
                  ? [
                      {
                        filename: String(d.attachmentFilename),
                        content: Buffer.from(String(d.attachmentBase64), 'base64'),
                        contentType:
                          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                      },
                    ]
                  : undefined;

              await transporter.sendMail({
                from: `"${resolvedEmailConfig.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
                to: d.recipientEmail,
                subject: renderedSubject,
                attachments,
                text:
                  renderedBodyText +
                  (mensaje ? `\n\nNota adicional: ${mensaje}` : '') +
                  `\n\n👉 ${buttonLabel}:\n${actionUrl}` +
                  `\n\nAtentamente,\nRecursos Humanos / Nóminas`,
                html: `
                  <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">
                    <div style="background: #171821; padding: 18px 24px; color: #ffffff;">
                      <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Notificación de Nómina</div>
                      <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">Nómina Semana ${semanaNumero} Lista para Revisión</h2>
                      <div style="color: #94a3b8; font-size: 12px; margin-top: 4px;">Período: ${templateVars.periodo} · Lista: ${d.supervisorName}</div>
                    </div>
                    <div style="padding: 24px;">
                      <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6; margin-top: 0;">${renderedBodyText}</div>
                      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #20aef3; border-radius: 8px; padding: 14px 16px; margin: 18px 0;">
                        <div style="color: #0369a1; font-weight: bold; font-size: 12px; text-transform: uppercase; margin-bottom: 4px;">⏳ Tiempo Límite para Liberar:</div>
                        <div style="color: #0f172a; font-size: 14px; font-weight: bold;">${limiteText}</div>
                        ${horasLimite ? `<div style="color: #64748b; font-size: 11px; margin-top: 2px;">(Plazo configurado de ${horasLimite} horas)</div>` : ''}
                      </div>
                      ${
                        d.attachmentFilename
                          ? `<div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; font-size: 12px; color: #0f766e;">
                              📎 <strong>Archivo Excel Adjunto:</strong> ${d.attachmentFilename}
                            </div>`
                          : ''
                      }
                      ${
                        mensaje
                          ? `<div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 8px; padding: 12px 14px; margin-bottom: 18px; font-size: 12px; color: #92400e;">
                              <strong>Instrucción de Nóminas:</strong> ${mensaje}
                            </div>`
                          : ''
                      }
                      <div style="text-align: center; margin: 24px 0 20px 0;">
                        <a href="${actionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #0f172a; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.18);">
                          ${buttonLabel} &rarr;
                        </a>
                        <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                          ¿No puedes hacer clic en el botón? Abre directamente este enlace:<br/>
                          <a href="${actionUrl}" style="color: #0284c7; word-break: break-all;">${actionUrl}</a>
                        </div>
                      </div>
                      <p style="color: #64748b; font-size: 12px; line-height: 1.4; margin-bottom: 0;">
                        Ingresa a tu cuenta de supervisor en el sistema para autorizar tiempos extras, agregar formatos de checada sin gafete y liberar la lista a tiempo.
                      </p>
                    </div>
                  </div>
                `,
              });
              smtpSuccessCount++;
              deliveryResults.push({ email: d.recipientEmail, ok: true });
            } catch (singleErr: any) {
              deliveryResults.push({ email: d.recipientEmail, ok: false, info: singleErr.message });
            }
          }
        } catch (_smtpInitErr: any) {
          // Transporter initialization error captured in delivery results
        }
      }

      const current = readDatabase();
      const prevLogs = Array.isArray(current.emailLogs) ? current.emailLogs : [];
      const sanitizedDispatches = Array.isArray(dispatches)
        ? dispatches.map(({ attachmentBase64: _b64, ...rest }: any) => rest)
        : [];
      const newEntry = {
        id: `mail_${Date.now()}`,
        semanaNumero,
        semanaPeriodo,
        dispersadoPor,
        dispatches: sanitizedDispatches,
        smtpSuccessCount,
        deliveryResults,
        sentAt: new Date().toISOString(),
      };
      const updatedDb = writeDatabase({
        emailLogs: [newEntry, ...prevLogs].slice(0, 200),
      });

      broadcastRealtimeEvent({
        type: 'notification_dispatched',
        actorName: dispersadoPor,
        summary: `Nueva nómina enviada por correo (Semana ${semanaNumero})`,
        state: {
          dispersals: updatedDb.dispersals,
          notifications: updatedDb.notifications,
          releases: updatedDb.releases,
        },
      });

      res.json({
        ok: true,
        sentCount: sanitizedDispatches.length,
        smtpSentCount: smtpSuccessCount,
        smtpConfigured: Boolean(resolvedEmailConfig.smtpUser && resolvedEmailConfig.smtpPass),
        deliveryResults,
        timestamp: newEntry.sentAt,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Endpoint para verificar y enviar alertas automáticas cuando el plazo de liberación está por vencer
  app.post('/api/notifications/check-expiring', requireAuth, async (req, res) => {
    try {
      const { forceTest, emailConfig } = req.body || {};
      const result = await checkAndSendExpiringReminders({
        forceTest: Boolean(forceTest),
        overrideEmailConfig: emailConfig,
      });
      const db = readDatabase();
      if (result.remindersSent > 0) {
        broadcastRealtimeEvent({
          type: 'expiring_reminder',
          summary: `Se enviaron ${result.remindersSent} alerta(s) por vencimiento próximo de nómina`,
          state: {
            dispersals: db.dispersals,
            notifications: db.notifications,
          },
        });
      }
      res.json({
        ok: true,
        ...result,
        dispersals: db.dispersals,
        notifications: db.notifications,
      });
    } catch (err: any) {
      res.status(200).json({
        ok: false,
        error: err?.message || 'Error al procesar recordatorios de vencimiento',
      });
    }
  });

  // Revisión automática en segundo plano cada 60 segundos para detectar listas cuyo plazo está por vencer
  setInterval(() => {
    checkAndSendExpiringReminders()
      .then((result) => {
        if (result.remindersSent > 0) {
          const db = readDatabase();
          broadcastRealtimeEvent({
            type: 'expiring_reminder',
            summary: `Se enviaron ${result.remindersSent} alerta(s) automáticas por vencimiento próximo`,
            state: {
              dispersals: db.dispersals,
              notifications: db.notifications,
            },
          });
        }
      })
      .catch(() => {
        // ignore background timer errors
      });
  }, 60000);

  // Endpoint para registrar cancelación de nómina dispersada
  app.post('/api/notifications/cancel-email', requireAuth, async (req, res) => {
    try {
      const { semanaNumero, canceladoPor, targetSupervisors, motivo } = req.body || {};
      const current = readDatabase();
      const prevLogs = Array.isArray(current.emailLogs) ? current.emailLogs : [];
      const cancelEntry = {
        id: `mail_cancel_${Date.now()}`,
        type: 'cancellation',
        semanaNumero,
        canceladoPor,
        targetSupervisors,
        motivo,
        cancelledAt: new Date().toISOString(),
      };
      const updatedDb = writeDatabase({
        emailLogs: [cancelEntry, ...prevLogs].slice(0, 200),
      });

      broadcastRealtimeEvent({
        type: 'dispersal_cancelled',
        actorName: canceladoPor,
        summary: `Dispersión de Semana ${semanaNumero} cancelada`,
        state: {
          dispersals: updatedDb.dispersals,
          notifications: updatedDb.notifications,
          releases: updatedDb.releases,
        },
      });

      res.json({ ok: true, timestamp: cancelEntry.cancelledAt });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Almacén persistente en disco (data/runtime_tokens.json) para que pm2 restart no invalide códigos ni enlaces activos
  interface PasswordResetEntry {
    code: string;
    userId: string;
    userEmail: string;
    expiresAt: number;
    attempts: number;
  }
  interface ServerFieldCheckinSession {
    token: string;
    employeeId: string;
    employeeName: string;
    supervisor: string;
    puesto?: string;
    tipo: 'entrada' | 'salida';
    createdAt: string;
    expiresAt: string;
    used: boolean;
  }

  const loadRuntimeTokensFromDisk = (): {
    passwordResets: Array<[string, PasswordResetEntry]>;
    fieldCheckins: Array<[string, ServerFieldCheckinSession]>;
  } => {
    try {
      if (fs.existsSync(RUNTIME_TOKENS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(RUNTIME_TOKENS_FILE, 'utf-8'));
        const now = Date.now();
        const passwordResets = Array.isArray(parsed?.passwordResets)
          ? parsed.passwordResets.filter(([, v]: any) => v && Number(v.expiresAt) > now)
          : [];
        const fieldCheckins = Array.isArray(parsed?.fieldCheckins)
          ? parsed.fieldCheckins.filter(([, v]: any) => v && new Date(v.expiresAt).getTime() > now)
          : [];
        return { passwordResets, fieldCheckins };
      }
    } catch {
      // ignore corrupted token file
    }
    return { passwordResets: [], fieldCheckins: [] };
  };

  const initialRuntimeTokens = loadRuntimeTokensFromDisk();
  const passwordResetTokens = new Map<string, PasswordResetEntry>(initialRuntimeTokens.passwordResets);
  const fieldCheckinTokens = new Map<string, ServerFieldCheckinSession>(initialRuntimeTokens.fieldCheckins);

  const persistRuntimeTokens = () => {
    try {
      ensureDataDir();
      const payload = JSON.stringify({
        passwordResets: Array.from(passwordResetTokens.entries()),
        fieldCheckins: Array.from(fieldCheckinTokens.entries()),
      });
      const tmp = `${RUNTIME_TOKENS_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, payload, 'utf-8');
      fs.renameSync(tmp, RUNTIME_TOKENS_FILE);
    } catch {
      // ignore disk errors for ephemeral tokens
    }
  };

  const origResetSet = passwordResetTokens.set.bind(passwordResetTokens);
  const origResetDel = passwordResetTokens.delete.bind(passwordResetTokens);
  passwordResetTokens.set = (k, v) => {
    const res = origResetSet(k, v);
    persistRuntimeTokens();
    return res;
  };
  passwordResetTokens.delete = (k) => {
    const res = origResetDel(k);
    if (res) persistRuntimeTokens();
    return res;
  };

  const origFieldSet = fieldCheckinTokens.set.bind(fieldCheckinTokens);
  const origFieldDel = fieldCheckinTokens.delete.bind(fieldCheckinTokens);
  fieldCheckinTokens.set = (k, v) => {
    const res = origFieldSet(k, v);
    persistRuntimeTokens();
    return res;
  };
  fieldCheckinTokens.delete = (k) => {
    const res = origFieldDel(k);
    if (res) persistRuntimeTokens();
    return res;
  };

  // Endpoint para recuperación de contraseña por correo electrónico (sin exponer el código cuando el correo fue enviado)
  app.post('/api/auth/recover-password', async (req, res) => {
    try {
      const rate = recoverLimiter.consume(`recover:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        const waitMin = Math.max(1, Math.ceil(rate.retryAfterSec / 60));
        return res.status(429).json({
          ok: false,
          error: `Demasiadas solicitudes de recuperación. Espera ${waitMin} minuto(s) e intenta de nuevo.`,
        });
      }
      const { identifier, users: clientUsers } = req.body || {};
      const cleanId = String(identifier || '').trim().toLowerCase();
      if (!cleanId) {
        return res.status(200).json({
          ok: false,
          error: 'Por favor ingresa tu correo electrónico, usuario o número de empleado.',
        });
      }

      const db = readDatabase();
      const allUsers =
        Array.isArray(db.users) && db.users.length > 0
          ? db.users
          : Array.isArray(clientUsers) && clientUsers.length > 0
          ? clientUsers
          : [];

      const cleanIdNumeric = cleanId.replace(/^0+/, '');
      const matchedUser: any = allUsers.find((u: any) => {
        if (!u || u.active === false) return false;
        const emailMatch = String(u.email || '').trim().toLowerCase() === cleanId;
        const usernameMatch = String(u.username || '').trim().toLowerCase() === cleanId;
        const empIdRaw = String(u.employeeId || '').trim().toLowerCase();
        const empIdMatch =
          Boolean(empIdRaw) &&
          (empIdRaw === cleanId || (Boolean(cleanIdNumeric) && empIdRaw.replace(/^0+/, '') === cleanIdNumeric));
        return emailMatch || usernameMatch || empIdMatch;
      });

      if (!matchedUser) {
        return res.status(200).json({
          ok: false,
          error: 'No se encontró ningún usuario activo con ese correo, usuario o número de empleado.',
        });
      }

      const targetEmail = String(matchedUser.email || '').trim();
      const verificationCode = String(crypto.randomInt(100000, 1000000));
      const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutos de vigencia
      passwordResetTokens.set(String(matchedUser.id), {
        code: verificationCode,
        userId: String(matchedUser.id),
        userEmail: targetEmail,
        expiresAt,
        attempts: 0,
      });

      const emailCfg = resolveEmailConfig();
      const hasSmtpConfigured = Boolean(emailCfg.smtpUser && emailCfg.smtpPass);

      let emailSent = false;
      let smtpErrorMsg = '';

      if (hasSmtpConfigured && targetEmail.includes('@')) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
          await transporter.sendMail({
            from: `"${emailCfg.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
            to: targetEmail,
            subject: `🔐 [CemenQtime] Código de Recuperación de Contraseña — ${matchedUser.name}`,
            text: `Hola ${matchedUser.name},\n\nRecibimos una solicitud para recuperar tu contraseña de acceso al portal CemenQtime.\n\nCódigo de verificación: ${verificationCode}\nVigencia: 10 minutos\nUsuario: ${matchedUser.username || matchedUser.email}\n${matchedUser.employeeId ? `No. de Empleado: #${matchedUser.employeeId}\n` : ''}\nIngresa este código de 6 dígitos en la pantalla de recuperación del sistema para establecer tu nueva contraseña.\n\nAtentamente,\nCemenQtime · Recursos Humanos y Nóminas`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
                <div style="background: #171821; padding: 18px 24px; color: #ffffff;">
                  <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Seguridad de Cuenta</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">🔐 Recuperación de Contraseña</h2>
                </div>
                <div style="padding: 24px; color: #334155; font-size: 14px; line-height: 1.6;">
                  <p style="margin-top: 0;">Hola <strong>${String(matchedUser.name || '').replace(/[<>&"]/g, '')}</strong>,</p>
                  <p>Recibimos una solicitud para restablecer tu contraseña de acceso al sistema <strong>CemenQtime</strong>. Utiliza el siguiente código de verificación de 6 dígitos (válido por 10 minutos):</p>
                  <div style="background: #f8fafc; border: 2px dashed #0f172a; border-radius: 12px; padding: 16px; text-align: center; margin: 20px 0;">
                    <div style="font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: bold; letter-spacing: 1px;">Código de Verificación</div>
                    <div style="font-size: 28px; font-family: monospace; font-weight: 900; letter-spacing: 6px; color: #0f172a; margin-top: 6px;">${verificationCode}</div>
                  </div>
                  <div style="background: #f1f5f9; border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #475569;">
                    <strong>Datos de tu cuenta:</strong><br/>
                    Usuario: <strong>${String(matchedUser.username || matchedUser.email || '').replace(/[<>&"]/g, '')}</strong><br/>
                    Correo registrado: <strong>${targetEmail.replace(/[<>&"]/g, '')}</strong>
                    ${matchedUser.employeeId ? `<br/>No. de Empleado: <strong>#${String(matchedUser.employeeId).replace(/[<>&"]/g, '')}</strong>` : ''}
                  </div>
                  <p style="font-size: 12px; color: #64748b; margin-top: 18px; margin-bottom: 0;">
                    Si tú no solicitaste este cambio, puedes ignorar este mensaje.
                  </p>
                </div>
              </div>
            `,
          });
          emailSent = true;
        } catch (err: any) {
          smtpErrorMsg = String(err?.message || '');
        }
      }

      return res.status(200).json({
        ok: true,
        emailSent,
        userId: matchedUser.id,
        userName: matchedUser.name,
        userEmail: targetEmail,
        // Nunca exponer fallbackCode si el servidor SMTP está configurado (evita secuestro si SMTP falla)
        ...(!hasSmtpConfigured && !emailSent ? { fallbackCode: verificationCode } : {}),
        smtpErrorMsg: smtpErrorMsg || undefined,
      });
    } catch (err: any) {
      return res.status(200).json({
        ok: false,
        error: err?.message || 'Error al procesar la solicitud de recuperación.',
      });
    }
  });

  // Endpoint para verificar el código de 6 dígitos en el servidor y actualizar la contraseña de forma segura
  app.post('/api/auth/verify-reset-password', (req, res) => {
    try {
      const rate = recoverLimiter.consume(`verify:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        const waitMin = Math.max(1, Math.ceil(rate.retryAfterSec / 60));
        return res.status(429).json({
          ok: false,
          error: `Demasiados intentos de verificación. Espera ${waitMin} minuto(s) e intenta de nuevo.`,
        });
      }
      const { userId, code, newPassword, users: clientUsers } = req.body || {};
      const cleanUserId = String(userId || '').trim();
      const cleanCode = String(code || '').trim();
      const cleanPass = String(newPassword || '').trim();

      if (!cleanUserId || !cleanCode || cleanPass.length < 4) {
        return res.status(200).json({
          ok: false,
          error: 'Datos incompletos o contraseña menor a 4 caracteres.',
        });
      }

      const tokenEntry = passwordResetTokens.get(cleanUserId);
      if (!tokenEntry) {
        return res.status(200).json({
          ok: false,
          error: 'No existe una solicitud activa de recuperación o ya fue utilizada. Solicita un nuevo código.',
        });
      }

      if (Date.now() > tokenEntry.expiresAt) {
        passwordResetTokens.delete(cleanUserId);
        return res.status(200).json({
          ok: false,
          error: 'El código de verificación ha expirado (vigencia de 10 minutos). Solicita uno nuevo.',
        });
      }

      if (tokenEntry.code !== cleanCode) {
        tokenEntry.attempts += 1;
        if (tokenEntry.attempts >= 5) {
          passwordResetTokens.delete(cleanUserId);
          return res.status(200).json({
            ok: false,
            error: 'Demasiados intentos fallidos. Solicita un nuevo código de verificación.',
          });
        }
        return res.status(200).json({
          ok: false,
          error: `El código de verificación ingresado no es válido (intento ${tokenEntry.attempts}/5).`,
        });
      }

      // Invalidar el código tras su uso exitoso
      passwordResetTokens.delete(cleanUserId);

      const db = readDatabase();
      const baseUsers =
        Array.isArray(db.users) && db.users.length > 0
          ? db.users
          : Array.isArray(clientUsers)
          ? clientUsers
          : [];

      if (baseUsers.length > 0) {
        const updatedUsers = baseUsers.map((u: any) =>
          String(u?.id) === cleanUserId ? { ...u, password: cleanPass } : u
        );
        writeDatabase({ users: updatedUsers });
      }

      recordAudit({
        category: 'auth',
        action: 'password_reset',
        actorId: cleanUserId,
        ip: getClientIp(req),
        summary: `Restableció contraseña mediante código de verificación (usuario ${cleanUserId})`,
      });

      return res.status(200).json({
        ok: true,
        userId: cleanUserId,
      });
    } catch (err: any) {
      return res.status(200).json({
        ok: false,
        error: err?.message || 'Error al verificar el código y restablecer la contraseña.',
      });
    }
  });

  // ============================================================================
  // PILOTO: CHECADOR DE CAMPO / WHATSAPP (TOKENS 1-TOQUE + GPS + SELFIE + SSE)
  // ============================================================================
  const cleanupExpiredFieldTokens = () => {
    const now = Date.now();
    for (const [k, v] of fieldCheckinTokens.entries()) {
      if (new Date(v.expiresAt).getTime() < now) {
        fieldCheckinTokens.delete(k);
      }
    }
  };

  app.post('/api/field-checkin/token', requireAuth, (req, res) => {
    try {
      cleanupExpiredFieldTokens();
      const body = req.body || {};
      const employeeId = String(body.employeeId || '').trim();
      const employeeName = String(body.employeeName || '').trim();
      const supervisor = String(body.supervisor || 'PROMOTORES CAMPO').trim();
      const puesto = body.puesto ? String(body.puesto).trim() : undefined;
      const tipo = body.tipo === 'salida' ? 'salida' : 'entrada';

      if (!employeeName) {
        return res.status(400).json({ ok: false, error: 'Nombre del promotor requerido.' });
      }

      const token = crypto.randomBytes(12).toString('hex');
      const now = Date.now();
      const session: ServerFieldCheckinSession = {
        token,
        employeeId: employeeId || '00000',
        employeeName,
        supervisor,
        puesto,
        tipo,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 60 * 1000).toISOString(), // 30 min para demo/campo
        used: false,
      };
      fieldCheckinTokens.set(token, session);

      return res.json({ ok: true, session });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Error al generar token.' });
    }
  });

  app.get('/api/field-checkin/token/:token', (req, res) => {
    cleanupExpiredFieldTokens();
    const token = String(req.params.token || '').trim();
    const session = fieldCheckinTokens.get(token);
    if (!session) {
      return res.status(404).json({
        ok: false,
        error: 'Este enlace de checada expiró o no es válido. Solicita uno nuevo en WhatsApp.',
      });
    }
    return res.json({ ok: true, session });
  });

  app.get('/api/field-checkin/records', requireAuth, (_req, res) => {
    const db = readDatabase();
    const records = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
    return res.json({ ok: true, records });
  });

  app.post('/api/field-checkin/submit', (req, res) => {
    try {
      cleanupExpiredFieldTokens();
      const body = req.body || {};
      const token = body.token ? String(body.token).trim() : '';
      const source = body.source === 'whatsapp_simulator' ? 'whatsapp_simulator' : 'whatsapp_mobile';

      let employeeId = String(body.employeeId || '').trim();
      let employeeName = String(body.employeeName || '').trim();
      let supervisor = String(body.supervisor || 'PROMOTORES CAMPO').trim();
      let puesto = body.puesto ? String(body.puesto).trim() : undefined;
      let tipo: 'entrada' | 'salida' = body.tipo === 'salida' ? 'salida' : 'entrada';

      if (source === 'whatsapp_mobile') {
        const session = fieldCheckinTokens.get(token);
        if (!session) {
          return res.status(404).json({
            ok: false,
            error: 'El enlace expiró o no es válido. Solicita un nuevo enlace en WhatsApp.',
          });
        }
        if (session.used) {
          return res.status(409).json({
            ok: false,
            error: 'Este enlace ya fue utilizado para registrar una checada.',
          });
        }
        employeeId = session.employeeId;
        employeeName = session.employeeName;
        supervisor = session.supervisor;
        puesto = session.puesto;
        tipo = session.tipo;
        session.used = true;
        fieldCheckinTokens.set(token, session);
      }

      if (!employeeName) {
        return res.status(400).json({ ok: false, error: 'Falta el nombre del promotor.' });
      }

      const now = new Date();
      // Fecha/hora local enviada por el dispositivo (o servidor como fallback)
      const isoDate =
        typeof body.isoDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.isoDate)
          ? body.isoDate
          : now.toISOString().slice(0, 10);
      const hora =
        typeof body.hora === 'string' && /^\d{2}:\d{2}$/.test(body.hora)
          ? body.hora
          : `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      const record = {
        id: `fc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        token: token || undefined,
        employeeId: employeeId || '00000',
        employeeName,
        supervisor,
        puesto,
        tipo,
        timestamp: now.toISOString(),
        isoDate,
        hora,
        latitude: typeof body.latitude === 'number' && Number.isFinite(body.latitude) ? body.latitude : null,
        longitude: typeof body.longitude === 'number' && Number.isFinite(body.longitude) ? body.longitude : null,
        accuracyMeters:
          typeof body.accuracyMeters === 'number' && Number.isFinite(body.accuracyMeters)
            ? Math.round(body.accuracyMeters)
            : null,
        puntoVenta: String(body.puntoVenta || 'Punto de Venta en Campo').trim(),
        notas: body.notas ? String(body.notas).trim() : undefined,
        photoBase64:
          typeof body.photoBase64 === 'string' && body.photoBase64.startsWith('data:image/')
            ? body.photoBase64
            : undefined,
        source,
        injectedToPayroll: false,
      };

      const db = readDatabase();
      const prev = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
      const next = [record, ...prev].slice(0, 200);
      writeDatabase({ fieldCheckins: next });

      broadcastRealtimeEvent({
        type: 'field_checkin_update',
        records: next,
        latestRecord: record,
      });

      return res.json({ ok: true, record, records: next });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Error al registrar checada.' });
    }
  });

  app.post('/api/field-checkin/records/:id/mark-injected', requireAuth, (req, res) => {
    const id = String(req.params.id || '').trim();
    const db = readDatabase();
    const prev = Array.isArray(db.fieldCheckins) ? (db.fieldCheckins as any[]) : [];
    const next = prev.map((r) => (r?.id === id ? { ...r, injectedToPayroll: true } : r));
    writeDatabase({ fieldCheckins: next });
    broadcastRealtimeEvent({ type: 'field_checkin_update', records: next });
    return res.json({ ok: true, records: next });
  });

  app.delete('/api/field-checkin/records/:id', requireAdminOrRh, (req, res) => {
    const id = String(req.params.id || '').trim();
    const db = readDatabase();
    const prev = Array.isArray(db.fieldCheckins) ? (db.fieldCheckins as any[]) : [];
    const next = prev.filter((r) => r?.id !== id);
    writeDatabase({ fieldCheckins: next });
    broadcastRealtimeEvent({ type: 'field_checkin_update', records: next });
    return res.json({ ok: true, records: next });
  });

  app.delete('/api/field-checkin/records', requireAdminOrRh, (_req, res) => {
    writeDatabase({ fieldCheckins: [] });
    broadcastRealtimeEvent({ type: 'field_checkin_update', records: [] });
    return res.json({ ok: true, records: [] });
  });

  // ============================================================================
  // CENTRO DE RELOJES CHECADORES BIOMÉTRICOS (ZKTeco ADMS + TCP + Agente Local)
  // ============================================================================

  interface BiometricHubStore {
    devices: BiometricDevice[];
    punches: BiometricPunchRecord[];
    agentToken: string;
    updatedAt: string;
  }

  const MAX_STORED_BIOMETRIC_PUNCHES = 50000;

  function readBiometricHub(): BiometricHubStore {
    ensureDataDir();
    const candidates = [BIOMETRIC_HUB_FILE, PERSISTENT_BACKUP_BIOMETRIC_FILE];
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf-8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            return {
              devices: Array.isArray(parsed.devices) ? parsed.devices : [],
              punches: Array.isArray(parsed.punches) ? parsed.punches : [],
              agentToken:
                typeof parsed.agentToken === 'string' && parsed.agentToken.length >= 16
                  ? parsed.agentToken
                  : crypto.randomBytes(24).toString('hex'),
              updatedAt: parsed.updatedAt || new Date().toISOString(),
            };
          }
        }
      } catch (err) {
        console.warn(`[BiometricHub] No se pudo leer ${filePath}:`, err);
      }
    }
    const fresh: BiometricHubStore = {
      devices: [],
      punches: [],
      agentToken: crypto.randomBytes(24).toString('hex'),
      updatedAt: new Date().toISOString(),
    };
    writeBiometricHub(fresh);
    return fresh;
  }

  function writeBiometricHub(store: BiometricHubStore): void {
    ensureDataDir();
    store.updatedAt = new Date().toISOString();
    const payload = JSON.stringify(store);
    const tmp = `${BIOMETRIC_HUB_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, payload, 'utf-8');
    fs.renameSync(tmp, BIOMETRIC_HUB_FILE);

    // Espejo asíncrono en respaldo persistente fuera del repo
    try {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
      const bakTmp = `${PERSISTENT_BACKUP_BIOMETRIC_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(bakTmp, payload, 'utf-8');
      fs.renameSync(bakTmp, PERSISTENT_BACKUP_BIOMETRIC_FILE);
    } catch {
      // ignore backup error
    }
  }

  function upsertBiometricPunches(
    store: BiometricHubStore,
    incoming: BiometricPunchRecord[]
  ): number {
    if (!incoming.length) return 0;
    const existingIds = new Set(store.punches.map(p => p.id));
    let added = 0;
    for (const p of incoming) {
      if (!p.id || existingIds.has(p.id)) continue;
      existingIds.add(p.id);
      store.punches.push(p);
      added += 1;
    }
    if (added > 0) {
      store.punches.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      if (store.punches.length > MAX_STORED_BIOMETRIC_PUNCHES) {
        store.punches = store.punches.slice(0, MAX_STORED_BIOMETRIC_PUNCHES);
      }
    }
    return added;
  }

  function touchOrRegisterAdmsDevice(
    store: BiometricHubStore,
    sn: string,
    addedPunches = 0
  ): BiometricDevice {
    const cleanSn = sn.trim().toUpperCase();
    const nowIso = new Date().toISOString();
    let dev = store.devices.find(
      d => d.serialNumber && d.serialNumber.trim().toUpperCase() === cleanSn
    );
    if (!dev) {
      dev = {
        id: `zk_adms_${cleanSn}`,
        name: `ZKTeco ADMS (${cleanSn})`,
        location: 'Detectado automáticamente',
        model: 'MB360ID',
        connectionMode: 'adms',
        serialNumber: cleanSn,
        active: true,
        lastSeenAt: nowIso,
        lastSyncAt: addedPunches > 0 ? nowIso : undefined,
        lastSyncCount: addedPunches > 0 ? addedPunches : 0,
        totalPunchesReceived: addedPunches,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.devices.push(dev);
    } else {
      dev.lastSeenAt = nowIso;
      dev.lastError = undefined;
      if (addedPunches > 0) {
        dev.lastSyncAt = nowIso;
        dev.lastSyncCount = addedPunches;
        dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + addedPunches;
      }
      dev.updatedAt = nowIso;
    }
    return dev;
  }

  // Rastreo en memoria del último heartbeat ADMS para evitar reescribir biometric_hub.json en cada poll /iclock/getrequest
  const admsLastSeenMem = new Map<string, string>();
  const ADMS_TIMEZONE = String(process.env.ADMS_TIMEZONE || '-6').trim();

  // --- PROTOCOLO ZKTECO ADMS / ICLOCK (HTTP directo desde el reloj) ---
  app.get('/iclock/cdata', (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    if (sn) {
      admsLastSeenMem.set(sn, new Date().toISOString());
      const store = readBiometricHub();
      const exists = store.devices.some(d => d.serialNumber && d.serialNumber.trim().toUpperCase() === sn);
      if (!exists) {
        touchOrRegisterAdmsDevice(store, sn, 0);
        writeBiometricHub(store);
      }
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    // Respuesta estándar ADMS para inicializar el reloj en modo tiempo real
    return res.send(
      [
        `GET OPTION FROM: ${sn}`,
        'ATTLOGStamp=0',
        'OPERLOGStamp=9999',
        'ATTPHOTOStamp=None',
        'ErrorDelay=30',
        'Delay=10',
        'TransTimes=00:00;14:05',
        'TransInterval=1',
        'TransFlag=1111000000',
        `TimeZone=${ADMS_TIMEZONE}`,
        'Realtime=1',
        'Encrypt=0',
        '',
      ].join('\n')
    );
  });

  app.post(
    '/iclock/cdata',
    express.text({ type: '*/*', limit: '10mb' }),
    (req, res) => {
      const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
      const table = String(req.query.table || '').trim().toUpperCase();
      const rawBody = typeof req.body === 'string' ? req.body : '';

      let added = 0;
      if (sn) {
        admsLastSeenMem.set(sn, new Date().toISOString());
      }

      if (table === 'ATTLOG' || (!table && rawBody.includes('\t'))) {
        const store = readBiometricHub();
        const dev = sn ? touchOrRegisterAdmsDevice(store, sn, 0) : undefined;
        const parsed = parseAdmsAttlogBody(rawBody, {
          deviceSn: sn || undefined,
          deviceId: dev?.id,
          deviceName: dev?.name || (sn ? `ZKTeco ${sn}` : 'ZKTeco ADMS'),
        });
        added = upsertBiometricPunches(store, parsed);
        if (sn) {
          touchOrRegisterAdmsDevice(store, sn, added);
        }
        if (added > 0 || !dev) {
          writeBiometricHub(store);
        }
        console.log(
          `[ADMS] SN=${sn || 'N/A'} table=${table || 'ATTLOG'} leídas=${parsed.length} nuevas=${added}`
        );
      } else if (sn) {
        const store = readBiometricHub();
        const exists = store.devices.some(d => d.serialNumber && d.serialNumber.trim().toUpperCase() === sn);
        if (!exists) {
          touchOrRegisterAdmsDevice(store, sn, 0);
          writeBiometricHub(store);
        }
      }

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.send(`OK: ${added}\n`);
    }
  );

  app.get('/iclock/getrequest', (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    if (sn) {
      admsLastSeenMem.set(sn, new Date().toISOString());
      const store = readBiometricHub();
      const exists = store.devices.some(d => d.serialNumber && d.serialNumber.trim().toUpperCase() === sn);
      if (!exists) {
        touchOrRegisterAdmsDevice(store, sn, 0);
        writeBiometricHub(store);
      }
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send('OK\n');
  });

  app.post('/iclock/devicecmd', express.text({ type: '*/*', limit: '2mb' }), (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send('OK\n');
  });

  // --- API REST DEL PORTAL PARA GESTIÓN DE CHECADORES ---
  app.get('/api/biometric/status', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const store = readBiometricHub();
    const totalPunches = store.punches.length;
    const minDate = totalPunches > 0 ? store.punches[totalPunches - 1].date : '';
    const maxDate = totalPunches > 0 ? store.punches[0].date : '';
    const devicesWithLiveSeen = store.devices.map(d => {
      const snKey = d.serialNumber ? d.serialNumber.trim().toUpperCase() : '';
      const memSeen = snKey ? admsLastSeenMem.get(snKey) : undefined;
      return memSeen && (!d.lastSeenAt || memSeen > d.lastSeenAt) ? { ...d, lastSeenAt: memSeen } : d;
    });
    return res.json({
      ok: true,
      devices: devicesWithLiveSeen,
      agentToken: isAdminOrRhUser(authUser) ? store.agentToken : undefined,
      totalPunches,
      lastPunchAt: totalPunches > 0 ? store.punches[0].timestamp : undefined,
      dateRange: totalPunches > 0 ? { minDate, maxDate } : null,
      recentPunches: store.punches.slice(0, 60),
    });
  });

  app.post('/api/biometric/devices', requireAdminOrRh, (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) {
      return res.status(400).json({ ok: false, error: 'El nombre del checador es obligatorio.' });
    }
    const store = readBiometricHub();
    const nowIso = new Date().toISOString();
    const id = String(body.id || '').trim() || `zk_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const idx = store.devices.findIndex(d => d.id === id);

    const device: BiometricDevice = {
      ...(idx !== -1 ? store.devices[idx] : {}),
      id,
      name,
      location: String(body.location || '').trim() || 'Planta Principal',
      model: body.model || 'K40',
      connectionMode: body.connectionMode || 'adms',
      serialNumber: String(body.serialNumber || '').trim().toUpperCase() || undefined,
      ip: String(body.ip || '').trim() || undefined,
      port: Number(body.port) > 0 ? Number(body.port) : 4370,
      commKey: Number.isFinite(Number(body.commKey)) ? Number(body.commKey) : 0,
      active: body.active !== false,
      createdAt: idx !== -1 ? store.devices[idx].createdAt : nowIso,
      updatedAt: nowIso,
    };

    if (idx !== -1) {
      store.devices[idx] = device;
    } else {
      store.devices.push(device);
    }
    writeBiometricHub(store);
    const authUser = (req as any).authUser as Record<string, any>;
    recordAudit({
      category: 'biometric',
      action: idx !== -1 ? 'biometric_device_updated' : 'biometric_device_created',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || ''),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `${idx !== -1 ? 'Actualizó' : 'Registró'} checador "${device.name}" (${device.model}, ${device.connectionMode})`,
      meta: { deviceId: device.id, ip: device.ip, sn: device.serialNumber },
    });
    return res.json({ ok: true, device, devices: store.devices });
  });

  app.delete('/api/biometric/devices/:id', requireAdminOrRh, (req, res) => {
    const store = readBiometricHub();
    const target = store.devices.find(d => d.id === req.params.id);
    store.devices = store.devices.filter(d => d.id !== req.params.id);
    writeBiometricHub(store);
    const authUser = (req as any).authUser as Record<string, any>;
    recordAudit({
      category: 'biometric',
      action: 'biometric_device_deleted',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || ''),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Eliminó checador "${target?.name || req.params.id}"`,
      meta: { deviceId: req.params.id },
    });
    return res.json({ ok: true, devices: store.devices });
  });

  app.post('/api/biometric/devices/:id/test', requireAdminOrRh, async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find(d => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: 'Checador no encontrado.' });
    }
    if (!dev.ip) {
      return res.status(400).json({ ok: false, error: 'Este checador no tiene IP configurada.' });
    }
    const result = await testZKTecoTcpConnection({
      ip: dev.ip,
      port: dev.port || 4370,
      commKey: dev.commKey || 0,
      timeoutMs: 8000,
    });
    const nowIso = new Date().toISOString();
    if (result.ok) {
      dev.lastSeenAt = nowIso;
      dev.lastError = undefined;
    } else {
      dev.lastError = result.message;
    }
    dev.updatedAt = nowIso;
    writeBiometricHub(store);
    return res.json({ ...result, device: dev });
  });

  app.post('/api/biometric/devices/:id/sync', requireAdminOrRh, async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find(d => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: 'Checador no encontrado.' });
    }
    if (!dev.ip) {
      return res.status(400).json({ ok: false, error: 'Configura la IP y puerto del checador.' });
    }
    const nowIso = new Date().toISOString();
    try {
      const logs = await fetchZKTecoAttendanceLogs({
        ip: dev.ip,
        port: dev.port || 4370,
        commKey: dev.commKey || 0,
        timeoutMs: 15000,
        deviceId: dev.id,
        deviceName: dev.name,
        deviceSn: dev.serialNumber,
        source: 'tcp_direct',
      });
      const added = upsertBiometricPunches(store, logs);
      dev.lastSeenAt = nowIso;
      dev.lastSyncAt = nowIso;
      dev.lastSyncCount = added;
      dev.lastError = undefined;
      dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + added;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: true,
        readCount: logs.length,
        addedCount: added,
        device: dev,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error descargando checadas por TCP.';
      dev.lastError = msg;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.status(502).json({ ok: false, error: msg, device: dev });
    }
  });

  // Endpoint seguro para que el Agente Local (LAN K40) empuje checadas a Hostinger
  app.post('/api/biometric/push', (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers['x-agent-token'] || req.body?.token || '').trim();
    if (!incomingToken || incomingToken !== store.agentToken) {
      return res.status(401).json({ ok: false, error: 'Token de agente inválido.' });
    }

    const body = req.body || {};
    const nowIso = new Date().toISOString();
    const devId = String(body.deviceId || '').trim();
    const devIp = String(body.ip || '').trim();
    const devName = String(body.deviceName || '').trim() || `Reloj LAN (${devIp || 'local'})`;

    let dev = store.devices.find(
      d => (devId && d.id === devId) || (devIp && d.ip === devIp && d.connectionMode === 'local_agent')
    );

    if (body.error) {
      if (dev) {
        dev.lastError = String(body.error);
        dev.updatedAt = nowIso;
        writeBiometricHub(store);
      }
      return res.json({ ok: true, added: 0 });
    }

    const rawList = Array.isArray(body.punches) ? body.punches : [];
    const normalized: BiometricPunchRecord[] = [];
    for (const item of rawList) {
      const empId = normalizeBiometricEmpId(item?.employeeId);
      const date = String(item?.date || '').trim();
      const time = String(item?.time || '').trim();
      if (!empId || !date || !time) continue;
      normalized.push({
        id: makeBiometricPunchId(empId, date, time),
        employeeId: empId,
        date,
        time,
        timestamp: String(item?.timestamp || `${date} ${time}:00`),
        punchState: String(item?.punchState ?? '0'),
        verifyMode: item?.verifyMode ? String(item.verifyMode) : undefined,
        deviceId: dev?.id || devId || undefined,
        deviceName: dev?.name || devName,
        source: 'local_agent',
        receivedAt: nowIso,
      });
    }

    const added = upsertBiometricPunches(store, normalized);
    if (dev) {
      dev.lastSeenAt = nowIso;
      dev.lastSyncAt = nowIso;
      dev.lastSyncCount = added;
      dev.lastError = undefined;
      dev.totalPunchesReceived = (dev.totalPunchesReceived || 0) + added;
      dev.updatedAt = nowIso;
    }
    writeBiometricHub(store);
    return res.json({ ok: true, received: normalized.length, added });
  });

  app.get('/api/biometric/events', requireAuth, (req, res) => {
    const startDate = String(req.query.startDate || '').trim() || undefined;
    const endDate = String(req.query.endDate || '').trim() || undefined;
    const store = readBiometricHub();
    const converted = convertBiometricPunchesToEventsDB(store.punches, { startDate, endDate });
    return res.json({
      ok: true,
      ...converted,
      totalStoredPunches: store.punches.length,
    });
  });

  app.get('/api/biometric/punches', requireAuth, (req, res) => {
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const rawEmp = String(req.query.employeeId || '').trim();
    const normEmp = rawEmp ? normalizeBiometricEmpId(rawEmp) : '';
    const store = readBiometricHub();

    const filtered = store.punches.filter(p => {
      if (startDate && p.date < startDate) return false;
      if (endDate && p.date > endDate) return false;
      if (normEmp && p.employeeId !== normEmp) return false;
      return true;
    });

    return res.json({
      ok: true,
      punches: filtered.slice(0, 5000),
      totalMatched: filtered.length,
      totalStored: store.punches.length,
    });
  });

  // Lista dinámica de todos los relojes LAN registrados en CemenQtime (el agente la consulta en cada ciclo)
  app.get('/api/biometric/agent-devices', (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers['x-agent-token'] || req.query.token || '').trim();
    if (!incomingToken || incomingToken !== store.agentToken) {
      return res.status(401).json({ ok: false, error: 'Token de agente inválido.' });
    }
    const devices = store.devices
      .filter(d => d.connectionMode === 'local_agent' && d.active !== false && d.ip)
      .map(d => ({
        id: d.id,
        name: d.name,
        ip: String(d.ip || '').trim(),
        port: Number(d.port) > 0 ? Number(d.port) : 4370,
        commKey: Number.isFinite(Number(d.commKey)) ? Number(d.commKey) : 0,
      }));
    return res.json({ ok: true, devices });
  });

  app.get('/api/biometric/agent-download', requireAdminOrRh, (req, res) => {
    const store = readBiometricHub();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https');
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000');
    const serverUrl = `${proto}://${host}`;
    const lanDevices = store.devices
      .filter(d => d.connectionMode === 'local_agent' && d.active && d.ip)
      .map(d => ({
        id: d.id,
        name: d.name,
        ip: d.ip || '',
        port: d.port || 4370,
        commKey: d.commKey || 0,
      }));

    const script = generateLocalSyncAgentScript({
      serverUrl,
      agentToken: store.agentToken,
      devices:
        lanDevices.length > 0
          ? lanDevices
          : [
              {
                id: 'zk_lan_ejemplo',
                name: 'Ejemplo K40 Red Local (Edita esta IP)',
                ip: '192.168.1.201',
                port: 4370,
                commKey: 0,
              },
            ],
      intervalMinutes: 10,
    });

    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cemenqtime-zk-agent.mjs"');
    return res.send(script);
  });

  // ============================================================================
  // BOT REAL DE WHATSAPP (META WHATSAPP CLOUD API — WEBHOOK + CONFIGURACIÓN)
  // ============================================================================

  interface WhatsAppPhoneBinding {
    empleadoId: string;
    nombre: string;
    supervisor: string;
    puesto?: string;
    linkedAt: string;
  }

  interface WhatsAppBotLogEntry {
    id: string;
    time: string;
    direction: 'in' | 'out';
    phone: string;
    text: string;
    status?: string;
  }

  interface WhatsAppBotConfig {
    enabled: boolean;
    phoneNumberId: string;
    accessToken: string;
    appSecret?: string;
    verifyToken: string;
    portalUrl: string;
    phoneBindings: Record<string, WhatsAppPhoneBinding>;
    recentLogs: WhatsAppBotLogEntry[];
    updatedAt: string;
  }

  function normalizeWaPhoneKey(rawPhone: string): string {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    return digits.length > 10 ? digits.slice(-10) : digits;
  }

  function maskSecretToken(token: string): string {
    if (!token) return '';
    if (token.length <= 12) return '••••••••';
    return `${token.slice(0, 6)}••••••••${token.slice(-6)}`;
  }

  function readWhatsAppBotConfig(): WhatsAppBotConfig {
    ensureDataDir();
    const candidates = [WHATSAPP_BOT_FILE, PERSISTENT_BACKUP_WHATSAPP_FILE];
    for (const fp of candidates) {
      try {
        if (fs.existsSync(fp)) {
          const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
          if (parsed && typeof parsed === 'object') {
            return {
              enabled: Boolean(parsed.enabled),
              phoneNumberId: String(parsed.phoneNumberId || '').trim(),
              accessToken: String(parsed.accessToken || '').trim(),
              appSecret: String(parsed.appSecret || '').trim(),
              verifyToken:
                String(parsed.verifyToken || '').trim() ||
                `cemenqtime_wa_${crypto.randomBytes(6).toString('hex')}`,
              portalUrl: String(parsed.portalUrl || '').trim(),
              phoneBindings:
                parsed.phoneBindings && typeof parsed.phoneBindings === 'object'
                  ? parsed.phoneBindings
                  : {},
              recentLogs: Array.isArray(parsed.recentLogs) ? parsed.recentLogs.slice(0, 40) : [],
              updatedAt: parsed.updatedAt || new Date().toISOString(),
            };
          }
        }
      } catch (err) {
        console.warn(`[WhatsAppBot] No se pudo leer ${fp}:`, err);
      }
    }
    const fresh: WhatsAppBotConfig = {
      enabled: false,
      phoneNumberId: '',
      accessToken: '',
      appSecret: '',
      verifyToken: `cemenqtime_wa_${crypto.randomBytes(6).toString('hex')}`,
      portalUrl: '',
      phoneBindings: {},
      recentLogs: [],
      updatedAt: new Date().toISOString(),
    };
    writeWhatsAppBotConfig(fresh);
    return fresh;
  }

  function writeWhatsAppBotConfig(cfg: WhatsAppBotConfig): void {
    ensureDataDir();
    cfg.updatedAt = new Date().toISOString();
    cfg.recentLogs = (cfg.recentLogs || []).slice(0, 40);
    const payload = JSON.stringify(cfg);
    const tmp = `${WHATSAPP_BOT_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, payload, 'utf-8');
    fs.renameSync(tmp, WHATSAPP_BOT_FILE);
    try {
      fs.mkdirSync(PERSISTENT_BACKUP_DIR, { recursive: true });
      const bakTmp = `${PERSISTENT_BACKUP_WHATSAPP_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(bakTmp, payload, 'utf-8');
      fs.renameSync(bakTmp, PERSISTENT_BACKUP_WHATSAPP_FILE);
    } catch {
      // ignore backup error
    }
  }

  function appendWhatsAppLog(
    cfg: WhatsAppBotConfig,
    direction: 'in' | 'out',
    phone: string,
    text: string,
    status?: string
  ): void {
    cfg.recentLogs.unshift({
      id: `walog_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      time: new Date().toISOString(),
      direction,
      phone,
      text: text.slice(0, 260),
      status,
    });
    if (cfg.recentLogs.length > 40) {
      cfg.recentLogs = cfg.recentLogs.slice(0, 40);
    }
  }

  async function sendWhatsAppGraphMessage(
    cfg: WhatsAppBotConfig,
    to: string,
    messageBody: Record<string, unknown>,
    logPreview: string
  ): Promise<{ ok: boolean; error?: string; data?: any }> {
    if (!cfg.phoneNumberId || !cfg.accessToken) {
      return { ok: false, error: 'Falta configurar Phone Number ID o Access Token.' };
    }
    try {
      const url = `https://graph.facebook.com/v22.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          ...messageBody,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = json?.error?.message || `HTTP ${res.status}`;
        appendWhatsAppLog(cfg, 'out', to, logPreview, `Error: ${errMsg}`);
        writeWhatsAppBotConfig(cfg);
        return { ok: false, error: errMsg, data: json };
      }
      appendWhatsAppLog(cfg, 'out', to, logPreview, 'Enviado');
      writeWhatsAppBotConfig(cfg);
      return { ok: true, data: json };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error de red con Meta Graph API';
      appendWhatsAppLog(cfg, 'out', to, logPreview, `Error: ${msg}`);
      writeWhatsAppBotConfig(cfg);
      return { ok: false, error: msg };
    }
  }

  function sendCheckinInteractiveButtons(
    cfg: WhatsAppBotConfig,
    to: string,
    greetingText: string
  ) {
    return sendWhatsAppGraphMessage(
      cfg,
      to,
      {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: greetingText },
          action: {
            buttons: [
              { type: 'reply', reply: { id: 'btn_entrada', title: 'Registrar Entrada' } },
              { type: 'reply', reply: { id: 'btn_salida', title: 'Registrar Salida' } },
            ],
          },
        },
      },
      `[Botones Entrada/Salida] ${greetingText}`
    );
  }

  // --- ENDPOINTS DE CONFIGURACIÓN DEL PORTAL ---
  app.get('/api/whatsapp/config', requireAdminOrRh, (req, res) => {
    const cfg = readWhatsAppBotConfig();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https');
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000');
    const suggestedOrigin = `${proto}://${host}`;
    return res.json({
      ok: true,
      enabled: cfg.enabled,
      phoneNumberId: cfg.phoneNumberId,
      hasAccessToken: Boolean(cfg.accessToken),
      maskedAccessToken: maskSecretToken(cfg.accessToken),
      hasAppSecret: Boolean(cfg.appSecret || process.env.WHATSAPP_APP_SECRET),
      maskedAppSecret: maskSecretToken(cfg.appSecret || ''),
      verifyToken: cfg.verifyToken,
      portalUrl: cfg.portalUrl || suggestedOrigin,
      webhookUrl: `${(cfg.portalUrl || suggestedOrigin).replace(/\/+$/, '')}/api/whatsapp/webhook`,
      phoneBindings: cfg.phoneBindings,
      recentLogs: cfg.recentLogs,
      updatedAt: cfg.updatedAt,
    });
  });

  app.post('/api/whatsapp/config', requireAdminOrRh, (req, res) => {
    const body = req.body || {};
    const cfg = readWhatsAppBotConfig();
    if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
    if (typeof body.phoneNumberId === 'string') cfg.phoneNumberId = body.phoneNumberId.trim();
    if (typeof body.accessToken === 'string' && body.accessToken.trim()) {
      cfg.accessToken = body.accessToken.trim();
    }
    if (typeof body.appSecret === 'string' && body.appSecret.trim()) {
      cfg.appSecret = body.appSecret.trim();
    }
    if (typeof body.verifyToken === 'string' && body.verifyToken.trim()) {
      cfg.verifyToken = body.verifyToken.trim();
    }
    if (typeof body.portalUrl === 'string') {
      cfg.portalUrl = body.portalUrl.trim().replace(/\/+$/, '');
    }
    writeWhatsAppBotConfig(cfg);
    const authUser = (req as any).authUser as Record<string, any>;
    recordAudit({
      category: 'whatsapp',
      action: 'whatsapp_config_updated',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || ''),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Actualizó configuración de Bot WhatsApp (activo: ${cfg.enabled ? 'sí' : 'no'}, Phone ID: ${cfg.phoneNumberId || 'N/A'})`,
    });
    return res.json({
      ok: true,
      enabled: cfg.enabled,
      phoneNumberId: cfg.phoneNumberId,
      hasAccessToken: Boolean(cfg.accessToken),
      maskedAccessToken: maskSecretToken(cfg.accessToken),
      hasAppSecret: Boolean(cfg.appSecret || process.env.WHATSAPP_APP_SECRET),
      maskedAppSecret: maskSecretToken(cfg.appSecret || ''),
      verifyToken: cfg.verifyToken,
      portalUrl: cfg.portalUrl,
    });
  });

  app.post('/api/whatsapp/test', requireAdminOrRh, async (req, res) => {
    const body = req.body || {};
    const cfg = readWhatsAppBotConfig();
    const phoneNumberId = String(body.phoneNumberId || cfg.phoneNumberId || '').trim();
    const accessToken = String(body.accessToken || cfg.accessToken || '').trim();

    if (!phoneNumberId || !accessToken) {
      return res.status(400).json({
        ok: false,
        error: 'Ingresa el Phone Number ID y el Access Token para probar la conexión.',
      });
    }

    try {
      const url = `https://graph.facebook.com/v22.0/${encodeURIComponent(
        phoneNumberId
      )}?fields=display_phone_number,verified_name,quality_rating`;
      const metaRes = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await metaRes.json().catch(() => ({}));
      if (!metaRes.ok) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            `Meta respondió con código ${metaRes.status}. Revisa el Phone Number ID y el Token.`,
        });
      }
      return res.json({
        ok: true,
        displayPhoneNumber: data.display_phone_number || '',
        verifiedName: data.verified_name || '',
        qualityRating: data.quality_rating || '',
        message: `Conexión exitosa con Meta: ${data.verified_name || 'WhatsApp Business'} (${
          data.display_phone_number || phoneNumberId
        })`,
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error de red contactando a Meta.',
      });
    }
  });

  app.post('/api/whatsapp/send-test', requireAdminOrRh, async (req, res) => {
    const body = req.body || {};
    const to = String(body.to || '').replace(/\D/g, '');
    if (!to || to.length < 10) {
      return res.status(400).json({
        ok: false,
        error: 'Ingresa un número de WhatsApp destino con código de país (ej. 523312345678).',
      });
    }
    const cfg = readWhatsAppBotConfig();
    const text =
      String(body.message || '').trim() ||
      '✅ Prueba exitosa: tu Bot de Asistencia CemenQtime ya está conectado a Meta WhatsApp Cloud API.';
    const result = await sendWhatsAppGraphMessage(
      cfg,
      to,
      { type: 'text', text: { body: text } },
      text
    );
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, message: `Mensaje enviado a +${to}.` });
  });

  app.delete('/api/whatsapp/bindings/:phoneKey', requireAdminOrRh, (req, res) => {
    const cfg = readWhatsAppBotConfig();
    delete cfg.phoneBindings[req.params.phoneKey];
    writeWhatsAppBotConfig(cfg);
    return res.json({ ok: true, phoneBindings: cfg.phoneBindings });
  });

  // --- WEBHOOK OFICIAL DE META WHATSAPP CLOUD API ---
  app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = String(req.query['hub.mode'] || '');
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');
    const cfg = readWhatsAppBotConfig();

    if (mode === 'subscribe' && token && token === cfg.verifyToken) {
      console.log('[WhatsAppBot] Webhook verificado exitosamente por Meta.');
      return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
  });

  app.post('/api/whatsapp/webhook', async (req, res) => {
    const cfg = readWhatsAppBotConfig();
    const webhookSecret = String(cfg.appSecret || process.env.WHATSAPP_APP_SECRET || '').trim();
    if (webhookSecret) {
      const sigHeader = String(req.headers['x-hub-signature-256'] || '');
      const rawBody = (req as any).rawBody as Buffer | undefined;
      if (!verifyMetaWebhookSignature(rawBody, sigHeader, webhookSecret)) {
        console.warn('[WhatsAppBot] Firma X-Hub-Signature-256 inválida; solicitud rechazada.');
        return res.sendStatus(401);
      }
    }

    // Responder 200 inmediatamente para cumplir el SLA de Meta
    res.sendStatus(200);

    try {
      if (!cfg.enabled || !cfg.phoneNumberId || !cfg.accessToken) return;

      const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
      for (const entry of entries) {
        const changes = Array.isArray(entry?.changes) ? entry.changes : [];
        for (const change of changes) {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          for (const msg of messages) {
            const from = String(msg?.from || '').trim();
            if (!from) continue;
            const phoneKey = normalizeWaPhoneKey(from);

            let incomingText = '';
            let buttonId = '';
            if (msg.type === 'text') {
              incomingText = String(msg.text?.body || '').trim();
            } else if (msg.type === 'interactive' && msg.interactive?.button_reply) {
              buttonId = String(msg.interactive.button_reply.id || '').trim();
              incomingText = String(msg.interactive.button_reply.title || buttonId).trim();
            } else {
              incomingText = `[${msg.type || 'mensaje'}]`;
            }

            appendWhatsAppLog(cfg, 'in', from, incomingText, 'Recibido');
            writeWhatsAppBotConfig(cfg);

            const lower = incomingText.toLowerCase();
            const binding = cfg.phoneBindings[phoneKey];

            // Permitir desvincular si el colaborador escribe "cambiar" o "desvincular"
            if (binding && (lower === 'cambiar' || lower === 'desvincular')) {
              delete cfg.phoneBindings[phoneKey];
              writeWhatsAppBotConfig(cfg);
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: 'text',
                  text: {
                    body: '🔄 Tu WhatsApp fue desvinculado.\n\nResponde ahora únicamente con tu *Número de Empleado* (ejemplo: 00615) para vincularlo nuevamente.',
                  },
                },
                'Desvinculado por solicitud del usuario'
              );
              continue;
            }

            // Si el número NO está vinculado, intentar vincular por Número de Empleado
            if (!binding) {
              const onlyDigits = incomingText.replace(/^#/, '').trim();
              if (/^\d{1,6}$/.test(onlyDigits)) {
                const padded = onlyDigits.padStart(5, '0');
                const db = readDatabase();
                const empMap = (db.empleadosDB || {}) as Record<string, any>;
                const foundEmp =
                  empMap[padded] ||
                  empMap[onlyDigits] ||
                  Object.values(empMap).find(
                    e => e && String(e.id || '').replace(/^0+/, '') === onlyDigits.replace(/^0+/, '')
                  );

                if (foundEmp && (foundEmp.status || 'activo') !== 'inactivo') {
                  cfg.phoneBindings[phoneKey] = {
                    empleadoId: String(foundEmp.id || padded),
                    nombre: String(foundEmp.nombre || `Empleado ${padded}`),
                    supervisor: String(foundEmp.jefe || 'PROMOTORES CAMPO'),
                    puesto: foundEmp.puesto ? String(foundEmp.puesto) : undefined,
                    linkedAt: new Date().toISOString(),
                  };
                  writeWhatsAppBotConfig(cfg);
                  await sendCheckinInteractiveButtons(
                    cfg,
                    from,
                    `✅ ¡Hola ${foundEmp.nombre}! Tu WhatsApp quedó vinculado al ID #${foundEmp.id || padded}.\n\n¿Qué deseas registrar ahora?`
                  );
                  continue;
                }

                await sendWhatsAppGraphMessage(
                  cfg,
                  from,
                  {
                    type: 'text',
                    text: {
                      body: `⚠️ No encontré un colaborador activo con el número *${padded}* en el padrón de CemenQtime.\n\nVerifica tu número de empleado e inténtalo de nuevo o avisa a RH.`,
                    },
                  },
                  `ID ${padded} no encontrado`
                );
                continue;
              }

              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: 'text',
                  text: {
                    body: '👋 ¡Hola! Soy el asistente de checador *CemenQtime*.\n\nPara vincular tu WhatsApp por primera vez, responde únicamente con tu *Número de Empleado* (ejemplo: 00615).',
                  },
                },
                'Solicitud de Número de Empleado'
              );
              continue;
            }

            // Ya está vinculado: detectar si pidió Entrada o Salida
            const wantsEntrada =
              buttonId === 'btn_entrada' ||
              lower === 'entrada' ||
              lower.includes('registrar entrada');
            const wantsSalida =
              buttonId === 'btn_salida' ||
              lower === 'salida' ||
              lower.includes('registrar salida');

            if (wantsEntrada || wantsSalida) {
              cleanupExpiredFieldTokens();
              const tipo: 'entrada' | 'salida' = wantsSalida ? 'salida' : 'entrada';
              const token = crypto.randomBytes(12).toString('hex');
              const now = Date.now();
              fieldCheckinTokens.set(token, {
                token,
                employeeId: binding.empleadoId,
                employeeName: binding.nombre,
                supervisor: binding.supervisor,
                puesto: binding.puesto,
                tipo,
                createdAt: new Date(now).toISOString(),
                expiresAt: new Date(now + 20 * 60 * 1000).toISOString(),
                used: false,
              });

              const baseUrl = (cfg.portalUrl || '').replace(/\/+$/, '');
              const link = baseUrl
                ? `${baseUrl}/?checkin=${token}`
                : `/?checkin=${token}`;

              const label = tipo === 'entrada' ? 'ENTRADA' : 'SALIDA';
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: 'text',
                  text: {
                    preview_url: true,
                    body: `📍 *${binding.nombre}* (#${binding.empleadoId})\n\nToca este enlace para registrar tu *${label}* con selfie y ubicación GPS (válido 20 min):\n\n${link}`,
                  },
                },
                `Enlace ${label} enviado (?checkin=${token.slice(0, 6)}...)`
              );
              continue;
            }

            // Cualquier otro saludo / mensaje → enviar botones de Entrada / Salida
            await sendCheckinInteractiveButtons(
              cfg,
              from,
              `👋 ¡Hola *${binding.nombre}*!\n\nSelecciona qué movimiento deseas registrar:`
            );
          }
        }
      }
    } catch (err) {
      console.error('[WhatsAppBot] Error procesando webhook:', err);
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const staticGzipCache = new Map<string, { buf: Buffer; contentType: string; isAsset: boolean }>();
    const COMPRESSIBLE_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };

    // Servir JS/CSS/HTML/SVG comprimidos con GZIP en memoria (reduce ~75% el peso en carga inicial)
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      if (!acceptEnc.includes('gzip')) return next();

      const cleanUrl = (req.path || '/').split('?')[0];
      const ext = path.extname(cleanUrl).toLowerCase();
      const contentType = COMPRESSIBLE_MIME[ext];
      if (!contentType) return next();

      const resolved = path.resolve(distPath, `.${cleanUrl}`);
      const normalizedDistPrefix = distPath.endsWith(path.sep) ? distPath : `${distPath}${path.sep}`;
      if (!resolved.startsWith(normalizedDistPrefix)) return next();

      const cached = staticGzipCache.get(resolved);
      if (cached) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader(
          'Cache-Control',
          cached.isAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        return res.send(cached.buf);
      }

      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return next();
        const rawBuf = fs.readFileSync(resolved);
        const gzBuf = zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
        const isAsset = cleanUrl.startsWith('/assets/');
        staticGzipCache.set(resolved, { buf: gzBuf, contentType, isAsset });

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader(
          'Cache-Control',
          isAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        return res.send(gzBuf);
      } catch {
        return next();
      }
    });

    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(distPath, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`✓ CemenQtime Server corriendo en http://0.0.0.0:${PORT}`);
  });
}

startServer();
