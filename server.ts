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
import {
  canUserSeeSalaries,
  createRateLimiter,
  escapeHtml,
  getClientIp,
  getStateCacheTier,
  hashPassword,
  isAdminAccount,
  isAdminOrRhUser,
  isPasswordHashed,
  parseCookieHeader,
  safeEqualStrings,
  sanitizePortalStateForUser,
  sanitizeUserForClient,
  sanitizeUsersForActorRole,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './src/services/serverSecurity';
import {
  buildSecurityHeaders,
  safeErrorMessage,
  scopeSyncForNonAdmin,
  validateBase64Attachment,
  validateEmailSendPayload,
  validatePasswordStrength,
} from './src/services/serverValidation';
import {
  appendAuditEvent,
  detectPortalSyncAuditEvents,
  readAuditEvents,
  type AuditEventInput,
} from './src/services/serverAudit';
import {
  buildOtpAuthUri,
  generateTotpSecret,
  verifyTotpCode,
} from './src/services/totpService';
import type { ServerRouteContext } from './server/routes/types';
import { registerPresenceRoutes } from './server/routes/presenceRoutes';
import { registerFieldCheckinRoutes } from './server/routes/fieldCheckinRoutes';
import { registerBiometricRoutes } from './server/routes/biometricRoutes';
import { registerWhatsappRoutes } from './server/routes/whatsappRoutes';
import { registerImapInboundRoutes } from './server/routes/imapInboundRoutes';
import {
  initMysqlSchema,
  isMysqlEnabled,
  type SqlPool,
} from './server/db/mysqlPool';
import {
  appendAuditToMysql,
  enqueueMysqlWrite,
  loadBiometricHubFromMysql,
  loadBiometricVaultFromMysql,
  loadPortalDbFromMysql,
  loadWhatsappConfigFromMysql,
  queryAuditLogsSql,
  syncPortalPartialToMysql,
} from './server/db/mysqlStore';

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

let activeMysqlPool: SqlPool | null = null;
let mysqlOnlyMode = false;

function recordAudit(input: AuditEventInput): void {
  if (activeMysqlPool) {
    const entry = {
      id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      ts: input.ts || new Date().toISOString(),
      ...input,
    };
    const pool = activeMysqlPool;
    void enqueueMysqlWrite('audit_log', () => appendAuditToMysql(pool, entry));
    return;
  }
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

function resolveTrustedPortalUrl(emailCfg?: ServerEmailConfig): string {
  const candidates = [
    process.env.PORTAL_URL,
    process.env.APP_URL,
    emailCfg?.portalUrl,
    'https://recursoshumanos.cemenquin.tech',
  ];
  for (const raw of candidates) {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // ignorar URL inválida
    }
  }
  return 'https://recursoshumanos.cemenquin.tech';
}

function buildSupervisorPortalLink(
  baseUrl: string | undefined,
  semanaNumero: string | number,
  supervisorName: string
): string {
  const cleanBase = resolveTrustedPortalUrl(baseUrl ? { portalUrl: baseUrl } : undefined);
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
  companyFormatTemplates?: Record<string, any>;
  otpTrustDays?: number;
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
  const check = validateBase64Attachment(raw);
  if (!check.ok) {
    console.warn(`[Security] Adjunto bloqueado en ${fieldName}: ${check.error}`);
    return '';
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
const MAX_STATE_CACHE_TIERS = 8;
const cachedStateByTier = new Map<string, { gzip: Buffer; json?: string }>();

function setCachedStateTier(tier: string, entry: { gzip: Buffer; json?: string }): void {
  if (cachedStateByTier.has(tier)) {
    cachedStateByTier.delete(tier);
  } else if (cachedStateByTier.size >= MAX_STATE_CACHE_TIERS) {
    const oldestKey = cachedStateByTier.keys().next().value;
    if (oldestKey !== undefined) cachedStateByTier.delete(oldestKey);
  }
  cachedStateByTier.set(tier, entry);
}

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

function generateBootstrapPassword(): string {
  return crypto.randomBytes(12).toString('base64url');
}

function createInitialDefaultUsers(): Record<string, any>[] {
  const adminPass = process.env.ADMIN_DEFAULT_PASSWORD || generateBootstrapPassword();
  const rhPass = process.env.RH_DEFAULT_PASSWORD || generateBootstrapPassword();
  if (!process.env.ADMIN_DEFAULT_PASSWORD) {
    console.warn(`[Bootstrap] Contraseña inicial temporal para "admin": ${adminPass} (cambiar al iniciar sesión)`);
  }
  if (!process.env.RH_DEFAULT_PASSWORD) {
    console.warn(`[Bootstrap] Contraseña inicial temporal para "rh": ${rhPass} (cambiar al iniciar sesión)`);
  }
  return [
    {
      id: 'user_admin',
      name: 'Administrador General',
      username: 'admin',
      password: hashPassword(adminPass),
      mustChangePassword: !process.env.ADMIN_DEFAULT_PASSWORD,
      email: 'admin@empresa.com',
      role: 'admin',
      active: true,
      notes: 'Acceso total para crear usuarios, asignar listas y administrar el sistema.',
    },
    {
      id: 'user_rh',
      name: 'Lic. Mariana Morales (RH / Nóminas)',
      username: 'rh',
      password: hashPassword(rhPass),
      mustChangePassword: !process.env.RH_DEFAULT_PASSWORD,
      email: 'rh@empresa.com',
      role: 'rh',
      active: true,
      notes: 'Gestión global de checadas, dispersión semanal, autorización de incidencias y exportación a CONTPAQi.',
    },
  ];
}

function readDatabase(): ServerPortalDatabase {
  if (activeMysqlPool || mysqlOnlyMode) {
    if (!cachedMemoryDb) {
      cachedMemoryDb = { users: createInitialDefaultUsers() };
    }
    return cachedMemoryDb;
  }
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

    const resolveHashedUserPassword = (incomingPass: unknown, existingPass: unknown): string => {
      const raw = String(incomingPass ?? '').trim();
      if (!raw || raw === '••••••••') {
        const prev = String(existingPass ?? '').trim();
        if (prev) return isPasswordHashed(prev) ? prev : hashPassword(prev);
        return hashPassword(generateBootstrapPassword());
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
          password: resolveHashedUserPassword(incU.password, existingU.password),
          twoFactorSecret:
            incU.twoFactorSecret !== undefined ? incU.twoFactorSecret : existingU.twoFactorSecret,
        });
      } else {
        const hasExplicitPassword = Boolean(String(incU.password ?? '').trim()) && String(incU.password).trim() !== '••••••••';
        userMap.set(uid, {
          ...incU,
          password: resolveHashedUserPassword(incU.password, undefined),
          ...(hasExplicitPassword ? {} : { mustChangePassword: true }),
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

  if (activeMysqlPool) {
    const pool = activeMysqlPool;
    const changedKeys = new Set<string>(Object.keys(cleanPartial));
    if (mergedUsers) changedKeys.add('users');
    if (mergedDeletedUserIdsSet.size > 0) changedKeys.add('deletedUserIds');
    if (mergedHorarios) changedKeys.add('horarios');
    if (mergedDeletedHorariosSet.size > 0) changedKeys.add('deletedHorarioCodes');
    if (mergedReleases) changedKeys.add('releases');
    if (mergedIncidents) changedKeys.add('incidents');
    if (mergedEmpleadosDB) changedKeys.add('empleadosDB');
    if (mergedAsignaciones) changedKeys.add('asignaciones');
    if (mergedEventosDB) changedKeys.add('eventosDB');
    if (mergedReportes) changedKeys.add('reportes');
    if (mergedDispersals) changedKeys.add('dispersals');
    if (mergedConfig) changedKeys.add('config');
    if (mergedEmailConfig) changedKeys.add('emailConfig');
    if (mergedEvaluationCampaigns !== undefined) changedKeys.add('evaluationCampaigns');
    if (mergedEvaluationRecords !== undefined) changedKeys.add('evaluationRecords');
    if (mergedDepartmentsCatalog !== undefined) changedKeys.add('departmentsCatalog');
    changedKeys.add('updatedAt');

    invalidatePortalStateHttpCache();
    cachedMemoryDb = updated;
    void enqueueMysqlWrite('portal_db', () =>
      syncPortalPartialToMysql(pool, diskSnapshot as Record<string, any>, changedKeys)
    );
    return updated;
  }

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
  const storedBase: ServerEmailConfig = { ...fromConfig, ...fromRoot };
  let cleanOverride: Partial<ServerEmailConfig> = {};
  if (override && typeof override === 'object') {
    cleanOverride = { ...override };
    const storedHost = String(storedBase.smtpHost || '').trim().toLowerCase();
    const storedPort = Number(storedBase.smtpPort || 0);
    const storedUser = String(storedBase.smtpUser || '').trim().toLowerCase();

    const overrideHost = override.smtpHost !== undefined ? String(override.smtpHost || '').trim().toLowerCase() : '';
    const overridePort = override.smtpPort !== undefined ? Number(override.smtpPort || 0) : 0;
    const overrideUser = override.smtpUser !== undefined ? String(override.smtpUser || '').trim().toLowerCase() : '';

    const endpointChanged =
      (Boolean(overrideHost) && overrideHost !== storedHost) ||
      (Boolean(overridePort) && storedPort > 0 && overridePort !== storedPort) ||
      (Boolean(overrideUser) && overrideUser !== storedUser);

    if (endpointChanged) {
      // Nunca reutilizar smtpPass almacenada cuando el cliente apunta a otro host/puerto/usuario SMTP
      if (!override.smtpPass || override.smtpPass === '••••••••') {
        cleanOverride.smtpPass = '';
      }
    } else if (override.smtpPass === '••••••••') {
      cleanOverride.smtpPass = storedBase.smtpPass || '';
    }
  }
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
    ...storedBase,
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
            <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${escapeHtml(bodyText)}</div>
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
              <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">Tiempo Restante Estimado: ${escapeHtml(sampleVars.tiempo_restante)}</div>
              <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Vence el: ${escapeHtml(sampleVars.fecha_limite)}</div>
            </div>
            <div style="text-align: center; margin: 24px 0 12px 0;">
              <a href="${escapeHtml(actionUrl)}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                ${escapeHtml(buttonLabel)} &rarr;
              </a>
              <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                ¿No puedes ver el botón? Haz clic o copia este enlace:<br/>
                <a href="${escapeHtml(actionUrl)}" style="color: #b91c1c; word-break: break-all;">${escapeHtml(actionUrl)}</a>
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
                  <div style="color: #fecaca; font-size: 12px; margin-top: 4px;">Semana ${escapeHtml(disp.semanaNumero)} · Lista: ${escapeHtml(supName)}</div>
                </div>
                <div style="padding: 24px;">
                  <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6;">${escapeHtml(bodyText)}</div>
                  <div style="background: #fef2f2; border: 1px solid #fecaca; border-left: 4px solid #ef4444; border-radius: 8px; padding: 14px 16px; margin-top: 18px;">
                    <div style="color: #b91c1c; font-weight: bold; font-size: 12px; text-transform: uppercase;">⏳ Tiempo Restante: ${escapeHtml(tiempoRestanteStr)}</div>
                    <div style="color: #0f172a; font-size: 13px; font-weight: bold; margin-top: 4px;">Fecha y Hora Límite: ${escapeHtml(limiteFormatted)}</div>
                  </div>
                  <div style="text-align: center; margin: 24px 0 12px 0;">
                    <a href="${escapeHtml(actionUrl)}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #b91c1c; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(185, 28, 28, 0.25);">
                      ${escapeHtml(buttonLabel)} &rarr;
                    </a>
                    <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                      ¿No puedes ver el botón? Haz clic o copia este enlace:<br/>
                      <a href="${escapeHtml(actionUrl)}" style="color: #b91c1c; word-break: break-all;">${escapeHtml(actionUrl)}</a>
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
const sseClients = new Set<{ id: string; userId?: string; sid?: string; res: express.Response }>();

function broadcastRealtimeEvent(payload: Record<string, unknown>) {
  if (sseClients.size === 0) return;
  const enriched = {
    ...payload,
    timestamp: payload.timestamp || new Date().toISOString(),
  };
  let serialized = `data: ${JSON.stringify(enriched)}\n\n`;
  // Evitar frames SSE gigantes (>256 KB, p. ej. al dispersar snapshots de nómina) que proxies como Hostinger truncan o retrasan
  if (payload.type === 'portal_sync' && Buffer.byteLength(serialized, 'utf-8') > 256 * 1024) {
    serialized = `data: ${JSON.stringify({
      type: 'portal_sync_refresh',
      senderTabId: payload.senderTabId,
      timestamp: enriched.timestamp,
    })}\n\n`;
  }

  for (const client of sseClients) {
    try {
      client.res.write(serialized);
    } catch {
      sseClients.delete(client);
    }
  }
}

async function startServer() {
  let initialBiometricHub: { devices: any[]; punches: any[]; agentToken: string; updatedAt: string } | null = null;
  let initialBiometricVault: Record<string, any> | null = null;
  let initialWhatsappConfig: Record<string, any> | null = null;
  let mysqlInitErrorCode: string | null = null;

  if (isMysqlEnabled()) {
    mysqlOnlyMode = true;
    try {
      const pool = await initMysqlSchema();
      activeMysqlPool = pool;
      const loadedDb = await loadPortalDbFromMysql(pool);
      const hydrated = transformBase64FieldsDeep(loadedDb, 'hydrate') as ServerPortalDatabase;
      if (!Array.isArray(hydrated.users) || hydrated.users.length === 0) {
        hydrated.users = createInitialDefaultUsers();
        await syncPortalPartialToMysql(pool, transformBase64FieldsDeep(hydrated, 'offload') as Record<string, any>, ['users']);
      }
      cachedMemoryDb = hydrated;
      initialBiometricHub = await loadBiometricHubFromMysql(pool);
      initialBiometricVault = await loadBiometricVaultFromMysql(pool);
      initialWhatsappConfig = await loadWhatsappConfigFromMysql(pool);
      console.log('✓ Motor de base de datos activo: MySQL exclusivo (12 tablas InnoDB — consultas JSON desactivadas)');
    } catch (err: any) {
      activeMysqlPool = null;
      mysqlInitErrorCode = String(err?.code || err?.errno || err?.name || 'MYSQL_INIT_ERROR').slice(0, 64);
      console.error(
        `✗ Error inicializando MySQL (${mysqlInitErrorCode}). Modo MySQL estricto activo (sin fallback a JSON):`,
        err?.message || err
      );
    }
  } else {
    console.log('✓ Motor de base de datos activo: JSON local (data/)');
  }

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Redirección obligatoria HTTP -> HTTPS en producción (excluyendo /iclock/* de relojes ZKTeco y /api/health)
  app.use((req, res, next) => {
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const isHttps = req.secure || forwardedProto === 'https';
    if (
      process.env.NODE_ENV === 'production' &&
      !isHttps &&
      forwardedProto === 'http' &&
      !req.path.startsWith('/iclock') &&
      req.path !== '/api/health'
    ) {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
      if (host) {
        return res.redirect(301, `https://${host}${req.originalUrl}`);
      }
    }

    const secHeaders = buildSecurityHeaders({ isHttps });
    for (const [k, v] of Object.entries(secHeaders)) {
      res.setHeader(k, v);
    }

    // Monitor ligero de peticiones lentas (> 500 ms) sin overhead ni servicios externos
    if (req.path.startsWith('/api/') && req.path !== '/api/notifications/stream') {
      const startedAt = process.hrtime.bigint();
      res.on('finish', () => {
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        if (elapsedMs >= 500) {
          console.warn(`[Perf:Slow] ${req.method} ${req.path} ${elapsedMs.toFixed(0)}ms (HTTP ${res.statusCode})`);
        }
      });
    }
    return next();
  });

  // Cuando el servidor opera como puente ADMS dedicado (ADMS_FORWARD_URL configurado en VPS),
  // redirige cualquier visita web al portal principal y deja solo /iclock/* y /api/health locales.
  const admsForwardTarget = String(process.env.ADMS_FORWARD_URL || '').trim().replace(/\/+$/, '');
  if (admsForwardTarget) {
    app.use((req, res, next) => {
      if (req.path.startsWith('/iclock') || req.path === '/api/health') {
        return next();
      }
      return res.redirect(302, `${admsForwardTarget}${req.originalUrl}`);
    });
  }

  // Protección anti fuerza bruta en autenticación, 2FA, recuperación de contraseña y envío de correos
  const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 10 });
  const recoverLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 5 });
  const verify2faLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 10 });
  const emailLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, maxAttempts: 20 });

  // Límite estricto por defecto (2 MB) y límite ampliado (15 MB) únicamente en rutas de sincronización/adjuntos (#18)
  const captureRawBody = (req: any, _res: any, buf: Buffer) => {
    req.rawBody = buf;
  };
  const bulkJsonParser = express.json({ limit: '50mb', verify: captureRawBody });
  app.use(
    [
      '/api/portal/sync',
      '/api/notifications/send-email',
      '/api/biometric/push',
      '/api/biometric/upload-attlog',
      '/api/field-checkin/submit',
      '/api/company-formats',
    ],
    bulkJsonParser
  );
  app.use(express.json({ limit: '2mb', verify: captureRawBody }));

  // --- AUTENTICACIÓN DE SESIÓN POR COOKIE HTTP-ONLY FIRMADA (HMAC-SHA256) ---
  const sessionSecret = getOrCreateSessionSecret();

  const SESSION_IDLE_TIMEOUT_MS = Math.max(
    30_000,
    (Number.isFinite(Number(process.env.SESSION_IDLE_TIMEOUT_SEC))
      ? Number(process.env.SESSION_IDLE_TIMEOUT_SEC)
      : 360) * 1000
  );
  // Margen de 90s en servidor para evitar desconexiones prematuras cuando la pestaña duerme o el usuario escribe en el popup de desbloqueo
  const SERVER_IDLE_GRACE_MS = 90_000;

  interface ActiveUserSession {
    sid: string;
    ip: string;
    userAgent: string;
    startedAt: number;
    lastActivityAt: number;
  }
  const activeUserSessions = new Map<string, ActiveUserSession>();

  function getActiveSessionForUser(userId: string): ActiveUserSession | null {
    const uid = String(userId || '').trim();
    const s = activeUserSessions.get(uid);
    if (!s) return null;
    if (Date.now() - s.lastActivityAt > SESSION_IDLE_TIMEOUT_MS + SERVER_IDLE_GRACE_MS) {
      activeUserSessions.delete(uid);
      return null;
    }
    return s;
  }

  function hasOtherActiveSession(req: express.Request, userId: string): boolean {
    const active = getActiveSessionForUser(userId);
    if (!active) return false;
    const cookies = parseCookieHeader(req.headers.cookie);
    const payload = verifySessionToken(cookies[SESSION_COOKIE_NAME], sessionSecret);
    // Si el mismo navegador presenta exactamente el mismo sid vigente, no es otro dispositivo
    if (payload && String(payload.uid) === String(userId) && payload.sid === active.sid) {
      return false;
    }
    // Si es exactamente la misma IP y el mismo navegador (p. ej. cerró pestaña abruptamente o expiró cookie local),
    // permitir reemplazar su propia sesión sin bloquearlo con 409 durante 6 minutos
    const reqIp = getClientIp(req);
    const reqUa = String(req.headers['user-agent'] || '').slice(0, 180);
    if (reqIp && reqUa && active.ip === reqIp && active.userAgent === reqUa) {
      return false;
    }
    return true;
  }

  function releaseUserSessionFromReq(req: express.Request): Record<string, any> | null {
    const cookies = parseCookieHeader(req.headers.cookie);
    const payload = verifySessionToken(cookies[SESSION_COOKIE_NAME], sessionSecret);
    if (!payload) return null;
    const uid = String(payload.uid);
    const active = activeUserSessions.get(uid);
    if (active && (!payload.sid || active.sid === payload.sid)) {
      activeUserSessions.delete(uid);
    }
    const db = readDatabase();
    const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
    return usersList.find(u => u && String(u.id) === uid) || null;
  }

  function resolveUserAllowedRoles(user: Record<string, any>): string[] {
    const raw = Array.isArray(user?.roles) && user.roles.length > 0 ? user.roles : [user?.role];
    const out: string[] = [];
    for (const r of raw) {
      const clean = String(r || '').trim().toLowerCase();
      if ((clean === 'admin' || clean === 'rh' || clean === 'supervisor') && !out.includes(clean)) {
        out.push(clean);
      }
    }
    return out.length > 0 ? out : [String(user?.role || 'supervisor').toLowerCase()];
  }

  function getSessionUser(req: express.Request): Record<string, any> | null {
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    const payload = verifySessionToken(token, sessionSecret);
    if (!payload) return null;
    const uid = String(payload.uid);
    let active = getActiveSessionForUser(uid);
    if (!active) {
      // Si el proceso Node se reinició en Hostinger (RAM vacía) pero la cookie HMAC sigue vigente,
      // rehidratar la sesión en memoria sin expulsar al usuario (mantiene bloqueo de otro sid distinto).
      const now = Date.now();
      active = {
        sid: String(payload.sid || crypto.randomBytes(16).toString('hex')),
        ip: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
        startedAt: now,
        lastActivityAt: now,
      };
      activeUserSessions.set(uid, active);
    } else if (payload.sid && active.sid !== payload.sid) {
      return null;
    }
    active.lastActivityAt = Date.now();
    const db = readDatabase();
    const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
    const matched = usersList.find(u => u && u.active !== false && String(u.id) === uid);
    if (!matched) return null;
    const allowedRoles = resolveUserAllowedRoles(matched);
    const tokenRole = String(payload.role || '').toLowerCase();
    const effectiveRole = allowedRoles.includes(tokenRole) ? tokenRole : allowedRoles[0];
    return { ...matched, role: effectiveRole, roles: allowedRoles };
  }

  function setSessionCookie(
    req: express.Request,
    res: express.Response,
    user: Record<string, any>,
    roleOverride?: string
  ): void {
    const uid = String(user.id);
    const sid = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    activeUserSessions.set(uid, {
      sid,
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 140),
      startedAt: now,
      lastActivityAt: now,
    });
    const allowedRoles = resolveUserAllowedRoles(user);
    const cleanOverride = String(roleOverride || '').toLowerCase();
    const effectiveRole =
      cleanOverride && allowedRoles.includes(cleanOverride)
        ? cleanOverride
        : allowedRoles[0] || String(user.role || 'supervisor');
    const token = signSessionToken(
      { uid, role: effectiveRole, exp: now + SESSION_TTL_MS, sid },
      sessionSecret
    );
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    // Sin Max-Age: cookie de sesión de navegador (se elimina al cerrar el navegador)
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
    ];
    if (isHttps) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req: express.Request, res: express.Response): void {
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  // --- POLÍTICA OTP POR LAPSOS DE TIEMPO (ESTILO ORACLE NETSUITE) ---
  const OTP_TRUST_COOKIE_NAME = 'cemenqtime_otp_trust';
  const DEFAULT_OTP_TRUST_DAYS = Math.max(
    0,
    Math.min(30, Number.isFinite(Number(process.env.OTP_TRUST_DAYS)) ? Math.round(Number(process.env.OTP_TRUST_DAYS)) : 3)
  );

  function getOtpTrustDays(): number {
    const db = readDatabase();
    const raw = (db as any).otpTrustDays;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(0, Math.min(30, Math.round(raw)));
    }
    return DEFAULT_OTP_TRUST_DAYS;
  }

  function computeUserOtpFingerprint(user: Record<string, any>): string {
    const basis = `${String(user.twoFactorMethod || '')}:${String(user.twoFactorSecret || '')}:${String(user.password || '').slice(0, 20)}`;
    return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 16);
  }

  function hasValidOtpTrustCookie(req: express.Request, user: Record<string, any>): boolean {
    const days = getOtpTrustDays();
    if (days <= 0) return false;
    const cookies = parseCookieHeader(req.headers.cookie);
    const rawToken = cookies[OTP_TRUST_COOKIE_NAME];
    if (!rawToken) return false;
    const payload = verifySessionToken(rawToken, sessionSecret);
    if (!payload) return false;
    if (payload.uid !== String(user.id)) return false;
    if (payload.role !== computeUserOtpFingerprint(user)) return false;
    // Asegurar que la cookie no exceda el lapso actual si el admin redujo los días
    const maxAllowedExp = Date.now() + days * 24 * 60 * 60 * 1000 + 60_000;
    if (payload.exp > maxAllowedExp) return false;
    return true;
  }

  function setOtpTrustCookie(
    req: express.Request,
    res: express.Response,
    user: Record<string, any>
  ): number {
    const days = getOtpTrustDays();
    if (days <= 0) return 0;
    const maxAgeSec = days * 24 * 60 * 60;
    const token = signSessionToken(
      {
        uid: String(user.id),
        role: computeUserOtpFingerprint(user),
        exp: Date.now() + maxAgeSec * 1000,
      },
      sessionSecret
    );
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const parts = [
      `${OTP_TRUST_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isHttps) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
    return days;
  }

  function clearOtpTrustCookie(req: express.Request, res: express.Response): void {
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const parts = [
      `${OTP_TRUST_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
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
      dbEngine: activeMysqlPool ? 'mysql' : mysqlInitErrorCode ? 'json_fallback' : 'json',
      ...(mysqlInitErrorCode ? { mysqlErrorCode: mysqlInitErrorCode } : {}),
      uptime: Math.round(process.uptime()),
      connectedRealtimeClients: sseClients.size,
    });
  });

  // Stream de eventos en tiempo real (Server-Sent Events) para notificaciones Push sin refrescar la página
  app.get('/api/notifications/stream', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const userId = String(authUser?.id || '');
      const cookies = parseCookieHeader(req.headers.cookie);
      const tokenPayload = verifySessionToken(cookies[SESSION_COOKIE_NAME], sessionSecret);
      const sid = tokenPayload?.sid ? String(tokenPayload.sid) : undefined;

      // Limitar a máximo 4 streams SSE simultáneos por usuario (cerrar los más antiguos para evitar fugas)
      if (userId) {
        const sameUserClients = Array.from(sseClients).filter(c => c.userId === userId);
        while (sameUserClients.length >= 4) {
          const oldest = sameUserClients.shift();
          if (oldest) {
            sseClients.delete(oldest);
            try {
              oldest.res.end();
            } catch {
              // ignore
            }
          }
        }
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const clientId = String(req.query.clientId || `sse_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const clientEntry = { id: clientId, userId, sid, res };
      sseClients.add(clientEntry);

      res.write(
        `data: ${JSON.stringify({
          type: 'connected',
          clientId,
          timestamp: new Date().toISOString(),
        })}\n\n`
      );

      const cleanup = () => {
        clearInterval(heartbeat);
        sseClients.delete(clientEntry);
      };

      const heartbeat = setInterval(() => {
        try {
          if (res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          // Cerrar stream limpiamente si la sesión del usuario expiró o cambió de sid
          if (userId) {
            const active = getActiveSessionForUser(userId);
            if (!active || (sid && active.sid !== sid)) {
              try {
                res.write('event: session_expired\ndata: {}\n\n');
                res.end();
              } catch {
                // ignore
              }
              cleanup();
              return;
            }
          }
          res.write(': heartbeat\n\n');
        } catch {
          cleanup();
        }
      }, 25000);

      req.on('close', cleanup);
      res.on('error', cleanup);
    } catch {
      if (!res.headersSent) {
        res.status(204).end();
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
  });

  // Servir foto de checada de campo bajo demanda (evita incrustar cientos de KB base64 en /api/portal/state)
  app.get('/api/field-checkins/:id/photo', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const recordId = String(req.params.id || '').trim();
      if (!recordId) return res.status(400).end();
      const db = readDatabase();
      const visible = sanitizePortalStateForUser(db as Record<string, any>, authUser);
      const list = Array.isArray(visible.fieldCheckins) ? visible.fieldCheckins : [];
      const rec = list.find((fc: any) => fc && String(fc.id) === recordId);
      const rawPhoto = typeof rec?.photoBase64 === 'string' ? rec.photoBase64 : '';
      if (!rawPhoto) return res.status(404).end();

      const match = rawPhoto.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      const mime = match ? match[1] : 'image/jpeg';
      const b64 = match ? match[2] : rawPhoto;
      const buf = Buffer.from(b64, 'base64');
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.send(buf);
    } catch {
      return res.status(500).end();
    }
  });

  // Compacta el estado antes de enviarlo por HTTP sin afectar funcionalidad en UI
  function compactPortalStateForHttp(sanitized: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = { ...sanitized };

    // 1. Dispersiones: omitir reportesSnapshot en semanas cerradas/canceladas y registrosCrudosDia redundantes
    if (Array.isArray(out.dispersals)) {
      out.dispersals = out.dispersals.map((d: any) => {
        if (!d || typeof d !== 'object') return d;
        if (d.cerrada || d.cancelada) {
          const { reportesSnapshot: _omitted, ...meta } = d;
          return meta;
        }
        if (!Array.isArray(d.reportesSnapshot)) return d;
        return {
          ...d,
          reportesSnapshot: d.reportesSnapshot.map((rep: any) => ({
            ...rep,
            dias: Array.isArray(rep?.dias)
              ? rep.dias.map((day: any) => {
                  if (!day || typeof day !== 'object') return day;
                  const { registrosCrudosDia: _rc, ...cleanDay } = day;
                  return cleanDay;
                })
              : rep?.dias,
          })),
        };
      });
    }

    // 2. Checadas de campo: reemplazar data URI base64 gigante por URL autenticada bajo demanda
    if (Array.isArray(out.fieldCheckins)) {
      out.fieldCheckins = out.fieldCheckins.map((fc: any) => {
        if (!fc || typeof fc !== 'object') return fc;
        if (typeof fc.photoBase64 === 'string' && fc.photoBase64.startsWith('data:image/')) {
          return {
            ...fc,
            photoBase64: `/api/field-checkins/${encodeURIComponent(String(fc.id))}/photo`,
          };
        }
        return fc;
      });
    }

    // 3. Limitar historial de emailLogs en el payload inicial
    if (Array.isArray(out.emailLogs) && out.emailLogs.length > 30) {
      out.emailLogs = out.emailLogs.slice(0, 30);
    }

    return out;
  }

  // Obtener el estado centralizado del portal (sanitizado por rol, compactado y con caché LRU GZIP)
  app.get('/api/portal/state', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const tier = getStateCacheTier(authUser);
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Accept-Encoding');

    const cached = cachedStateByTier.get(tier);
    if (cached && acceptEncoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(cached.gzip);
    }

    const db = readDatabase();
    const sanitized = compactPortalStateForHttp(
      sanitizePortalStateForUser(db as Record<string, any>, authUser)
    );
    const jsonPayload = JSON.stringify({
      ...sanitized,
      serverInfo: {
        uptime: Math.round(process.uptime()),
      },
    });

    if (acceptEncoding.includes('gzip')) {
      zlib.gzip(jsonPayload, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
        if (err) {
          return res.send(jsonPayload);
        }
        // Guardar únicamente el buffer GZIP en caché LRU (sin duplicar el string JSON de varios MB en RAM)
        setCachedStateTier(tier, { gzip: compressed });
        res.setHeader('Content-Encoding', 'gzip');
        return res.send(compressed);
      });
      return;
    }

    return res.send(jsonPayload);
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

      // Evitar escalada de privilegios: solo un Administrador General puede crear, editar, eliminar o promover cuentas admin
      const isStrictAdmin = isAdminAccount(authUser);
      const beforeUsersList = Array.isArray(beforeDb.users) ? (beforeDb.users as any[]) : [];
      const existingAdminIds = new Set<string>(
        beforeUsersList.filter((u: any) => isAdminAccount(u)).map((u: any) => String(u.id))
      );
      const sanitizedUsers =
        allowAdminFields && Array.isArray(body.users)
          ? sanitizeUsersForActorRole(body.users, beforeUsersList, isStrictAdmin)
          : undefined;
      const sanitizedDeletedUserIds =
        allowAdminFields && Array.isArray(body.deletedUserIds)
          ? isStrictAdmin
            ? body.deletedUserIds
            : body.deletedUserIds.filter((id: unknown) => !existingAdminIds.has(String(id || '')))
          : undefined;

      // Validar cantidades numéricas en empleadosDB (sueldoDiario >= 0 y <= 1,000,000)
      let sanitizedEmpleadosDB: Record<string, any> | undefined;
      if (allowAdminFields && body.empleadosDB && typeof body.empleadosDB === 'object') {
        sanitizedEmpleadosDB = {};
        for (const [empKey, empVal] of Object.entries(body.empleadosDB as Record<string, any>)) {
          if (!empVal || typeof empVal !== 'object') continue;
          const cleanEmp = { ...empVal };
          if (cleanEmp.sueldoDiario !== undefined) {
            const num = Number(cleanEmp.sueldoDiario);
            cleanEmp.sueldoDiario = Number.isFinite(num) && num >= 0 && num <= 1_000_000 ? num : 0;
          }
          sanitizedEmpleadosDB[empKey] = cleanEmp;
        }
      }

      // Si el usuario no tiene permiso salarial, preservar campos de sueldo/incremento en evaluationRecords
      let sanitizedEvalRecords: any[] | undefined;
      if (Array.isArray(body.evaluationRecords)) {
        if (canUserSeeSalaries(authUser)) {
          sanitizedEvalRecords = body.evaluationRecords;
        } else {
          const prevById = new Map<string, Record<string, any>>();
          if (Array.isArray(beforeDb.evaluationRecords)) {
            for (const rec of beforeDb.evaluationRecords as Array<Record<string, any>>) {
              if (rec?.id) prevById.set(String(rec.id), rec);
            }
          }
          sanitizedEvalRecords = body.evaluationRecords.map((rec: any) => {
            if (!rec || typeof rec !== 'object') return rec;
            const prev = prevById.get(String(rec.id));
            return {
              ...rec,
              sueldoActual: prev?.sueldoActual,
              sueldoNuevo: prev?.sueldoNuevo,
              incrementoPesos: prev?.incrementoPesos,
              incrementoPorcentaje: prev?.incrementoPorcentaje,
              presupuestoAsignado: prev?.presupuestoAsignado,
            };
          });
        }
      }

      const nonAdminScoped = !allowAdminFields
        ? scopeSyncForNonAdmin(
            beforeDb as Record<string, any>,
            {
              incidents: body.incidents,
              releases: body.releases,
              evaluationRecords: sanitizedEvalRecords,
              reportes: body.reportes,
              dispersals: body.dispersals,
            },
            authUser
          )
        : null;

      const finalIncidents = allowAdminFields
        ? Array.isArray(body.incidents)
          ? body.incidents
          : undefined
        : nonAdminScoped?.incidents;
      const finalReleases = allowAdminFields
        ? body.releases && typeof body.releases === 'object'
          ? body.releases
          : undefined
        : nonAdminScoped?.releases;
      const finalEvalRecords = allowAdminFields
        ? sanitizedEvalRecords
        : nonAdminScoped?.evaluationRecords;
      const finalReportes = allowAdminFields
        ? Array.isArray(body.reportes)
          ? body.reportes
          : undefined
        : nonAdminScoped?.reportes;
      const finalDispersals = allowAdminFields
        ? Array.isArray(body.dispersals)
          ? body.dispersals
          : undefined
        : nonAdminScoped?.dispersals;

      const updated = writeDatabase({
        ...(sanitizedUsers ? { users: sanitizedUsers } : {}),
        ...(sanitizedDeletedUserIds ? { deletedUserIds: sanitizedDeletedUserIds } : {}),
        ...(Array.isArray(finalIncidents) ? { incidents: finalIncidents } : {}),
        ...(finalReleases && typeof finalReleases === 'object' ? { releases: finalReleases } : {}),
        ...(Array.isArray(finalDispersals) ? { dispersals: finalDispersals } : {}),
        ...(allowAdminFields && body.deleteDispersal ? { deleteDispersal: true } : {}),
        ...(Array.isArray(body.notifications) ? { notifications: body.notifications } : {}),
        ...(sanitizedEmpleadosDB ? { empleadosDB: sanitizedEmpleadosDB } : {}),
        ...(allowAdminFields && Array.isArray(body.deletedEmployeeIds) ? { deletedEmployeeIds: body.deletedEmployeeIds } : {}),
        ...(allowAdminFields && body.replaceEmpleadosDB ? { replaceEmpleadosDB: true } : {}),
        ...(allowAdminFields && body.eventosDB && typeof body.eventosDB === 'object' ? { eventosDB: body.eventosDB } : {}),
        ...(allowAdminFields && body.replaceEventosDB ? { replaceEventosDB: true } : {}),
        ...(allowAdminFields && body.vacacionesDB && typeof body.vacacionesDB === 'object' ? { vacacionesDB: body.vacacionesDB } : {}),
        ...(Array.isArray(finalReportes) ? { reportes: finalReportes } : {}),
        ...(allowAdminFields && body.clearReportes ? { clearReportes: true } : {}),
        ...(allowAdminFields && body.resumen !== undefined ? { resumen: body.resumen } : {}),
        ...(typeof body.selectedWeek === 'string' ? { selectedWeek: body.selectedWeek } : {}),
        ...(allowAdminFields && body.horarios && typeof body.horarios === 'object' ? { horarios: body.horarios } : {}),
        ...(allowAdminFields && Array.isArray(body.deletedHorarioCodes) ? { deletedHorarioCodes: body.deletedHorarioCodes } : {}),
        ...(allowAdminFields && body.asignaciones && typeof body.asignaciones === 'object' ? { asignaciones: body.asignaciones } : {}),
        ...(allowAdminFields && body.config && typeof body.config === 'object' ? { config: body.config } : {}),
        ...(allowAdminFields && body.emailConfig && typeof body.emailConfig === 'object'
          ? { emailConfig: body.emailConfig }
          : emailServerFromConfig
          ? { emailConfig: emailServerFromConfig }
          : {}),
        ...(allowAdminFields && Array.isArray(body.evaluationCampaigns)
          ? { evaluationCampaigns: body.evaluationCampaigns }
          : {}),
        ...(finalEvalRecords ? { evaluationRecords: finalEvalRecords } : {}),
        ...(allowAdminFields && Array.isArray(body.departmentsCatalog)
          ? { departmentsCatalog: body.departmentsCatalog }
          : {}),
      } as Partial<ServerPortalDatabase>);

      const hasEmployeeChanges =
        Boolean(sanitizedEmpleadosDB) ||
        (allowAdminFields && Array.isArray(body.deletedEmployeeIds));

      const shouldBroadcastReportes =
        (Array.isArray(finalReportes) && (finalReportes.length > 0 || Boolean(allowAdminFields && body.clearReportes))) ||
        (Array.isArray(finalDispersals) && Array.isArray(updated.reportes) && updated.reportes.length > 0);

      const hasRealtimeRelevantChanges =
        Array.isArray(body.incidents) ||
        Array.isArray(finalDispersals) ||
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
            ...(Array.isArray(finalDispersals) ? { dispersals: updated.dispersals } : {}),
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // ============================================================================
  // BIBLIOTECA DE FORMATOS OFICIALES DE LA EMPRESA POR TIPO DE INCIDENCIA
  // ============================================================================
  const ALLOWED_COMPANY_FORMAT_KEYS = new Set([
    'Tiempo Extra',
    'Vacaciones',
    'Permiso con goce',
    'Permiso sin goce',
    'Cambio de horario',
    'Permiso de viaje',
    'Home Office',
    'Pase Médico',
    'Incapacidad',
    'Checado sin Gafete',
    'Otro',
  ]);
  const ALLOWED_TEMPLATE_EXTENSIONS = /\.(pdf|docx|doc|xlsx|xls|png|jpg|jpeg|webp)$/i;
  const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024; // 5 MB

  app.get('/api/company-formats', requireAuth, (_req, res) => {
    const db = readDatabase();
    const rawMap =
      db.companyFormatTemplates && typeof db.companyFormatTemplates === 'object'
        ? (db.companyFormatTemplates as Record<string, any>)
        : {};
    const formats: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      if (!v || typeof v !== 'object') continue;
      formats[k] = {
        key: k,
        fileName: String(v.fileName || ''),
        mimeType: String(v.mimeType || 'application/octet-stream'),
        sizeBytes: Number(v.sizeBytes || 0),
        uploadedAt: String(v.uploadedAt || ''),
        uploadedBy: String(v.uploadedBy || ''),
      };
    }
    return res.json({ ok: true, formats });
  });

  app.get('/api/company-formats/:key/download', requireAuth, (req, res) => {
    const key = String(req.params.key || '').trim();
    const db = readDatabase();
    const rawMap =
      db.companyFormatTemplates && typeof db.companyFormatTemplates === 'object'
        ? (db.companyFormatTemplates as Record<string, any>)
        : {};
    const tpl = rawMap[key];
    if (!tpl || typeof tpl.dataBase64 !== 'string') {
      return res.status(404).json({ ok: false, error: 'No hay un formato personalizado cargado para este concepto.' });
    }
    const base64Part = tpl.dataBase64.includes(',') ? tpl.dataBase64.split(',')[1] : tpl.dataBase64;
    const buf = Buffer.from(base64Part, 'base64');
    const safeFileName = String(tpl.fileName || `formato_${key}.pdf`).replace(/[\r\n"\\]/g, '_');
    res.setHeader('Content-Type', String(tpl.mimeType || 'application/octet-stream'));
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(buf);
  });

  app.post('/api/company-formats/:key', requireAdminOrRh, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const key = String(req.params.key || '').trim();
      if (!ALLOWED_COMPANY_FORMAT_KEYS.has(key)) {
        return res.status(400).json({ ok: false, error: 'Tipo de formato de incidencia no válido.' });
      }
      const { fileName, mimeType, dataBase64 } = req.body || {};
      const cleanName = String(fileName || '').trim().slice(0, 180);
      if (!cleanName || !ALLOWED_TEMPLATE_EXTENSIONS.test(cleanName)) {
        return res.status(400).json({
          ok: false,
          error: 'Formato de archivo no permitido. Sube únicamente PDF, Word (.docx/.doc), Excel (.xlsx/.xls) o imagen (PNG/JPG/WebP).',
        });
      }
      const rawData = String(dataBase64 || '').trim();
      if (!rawData) {
        return res.status(400).json({ ok: false, error: 'Archivo vacío.' });
      }
      const base64Part = rawData.includes(',') ? rawData.split(',')[1] : rawData;
      const buf = Buffer.from(base64Part, 'base64');
      if (buf.length === 0 || buf.length > MAX_TEMPLATE_BYTES) {
        return res.status(400).json({
          ok: false,
          error: 'El archivo excede el tamaño máximo permitido (5 MB).',
        });
      }

      const db = readDatabase();
      const prevMap =
        db.companyFormatTemplates && typeof db.companyFormatTemplates === 'object'
          ? { ...(db.companyFormatTemplates as Record<string, any>) }
          : {};
      const nowIso = new Date().toISOString();
      const entry = {
        key,
        fileName: cleanName,
        mimeType: String(mimeType || 'application/octet-stream').slice(0, 120),
        sizeBytes: buf.length,
        dataBase64: rawData,
        uploadedAt: nowIso,
        uploadedBy: String(authUser?.name || authUser?.username || 'RH'),
      };
      prevMap[key] = entry;
      writeDatabase({ companyFormatTemplates: prevMap });

      recordAudit({
        category: 'system',
        action: 'company_format_uploaded',
        actorId: String(authUser?.id || ''),
        actorName: String(authUser?.name || authUser?.username || ''),
        actorRole: String(authUser?.role || ''),
        ip: getClientIp(req),
        summary: `Subió formato oficial de empresa para "${key}": ${cleanName} (${(buf.length / 1024).toFixed(1)} KB)`,
      });

      return res.json({
        ok: true,
        format: {
          key: entry.key,
          fileName: entry.fileName,
          mimeType: entry.mimeType,
          sizeBytes: entry.sizeBytes,
          uploadedAt: entry.uploadedAt,
          uploadedBy: entry.uploadedBy,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error guardando formato oficial.') });
    }
  });

  app.delete('/api/company-formats/:key', requireAdminOrRh, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const key = String(req.params.key || '').trim();
      const db = readDatabase();
      const prevMap =
        db.companyFormatTemplates && typeof db.companyFormatTemplates === 'object'
          ? { ...(db.companyFormatTemplates as Record<string, any>) }
          : {};
      if (!prevMap[key]) {
        return res.status(404).json({ ok: false, error: 'No existe formato personalizado para ese concepto.' });
      }
      const deletedName = String(prevMap[key]?.fileName || '');
      delete prevMap[key];
      writeDatabase({ companyFormatTemplates: prevMap });

      recordAudit({
        category: 'system',
        action: 'company_format_deleted',
        actorId: String(authUser?.id || ''),
        actorName: String(authUser?.name || authUser?.username || ''),
        actorRole: String(authUser?.role || ''),
        ip: getClientIp(req),
        summary: `Eliminó formato oficial de empresa para "${key}" (${deletedName})`,
      });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error eliminando formato oficial.') });
    }
  });

  // Consulta de bitácora de auditoría inmutable (solo lectura para Admin / RH)
  app.get('/api/audit/logs', requireAdminOrRh, async (req, res) => {
    const category = String(req.query.category || '').trim();
    const search = String(req.query.search || '').trim();
    const limit = Number(req.query.limit) || 200;
    if (activeMysqlPool) {
      try {
        const events = await queryAuditLogsSql(activeMysqlPool, { category, search, limit });
        return res.json({ ok: true, events });
      } catch (err) {
        return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error consultando auditoría.') });
      }
    }
    const events = readAuditEvents(AUDIT_LOG_FILE, { category, search, limit });
    return res.json({ ok: true, events });
  });

  // Descarga directa de respaldo completo (.tar.gz) — desde MySQL si está activo, o desde data/ en modo JSON
  app.get('/api/admin/backup', requireAuth, async (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    if (String(authUser?.role || '').toLowerCase() !== 'admin') {
      return res.status(403).json({ ok: false, error: 'Solo el Administrador General puede descargar respaldos completos.' });
    }
    ensureDataDir();

    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const filename = `cemenqtime-backup-${stamp}.tar.gz`;

    let targetDir = fs.existsSync(DATA_DIR) ? DATA_DIR : PERSISTENT_BACKUP_DIR;
    let tempExportDir: string | null = null;

    if (activeMysqlPool) {
      try {
        tempExportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cemenqtime-mysql-backup-'));
        const [portalSnap, bioSnap, waSnap, auditSnap] = await Promise.all([
          loadPortalDbFromMysql(activeMysqlPool),
          loadBiometricHubFromMysql(activeMysqlPool),
          loadWhatsappConfigFromMysql(activeMysqlPool),
          queryAuditLogsSql(activeMysqlPool, { limit: 1000 }),
        ]);
        fs.writeFileSync(path.join(tempExportDir, 'portal_db.json'), JSON.stringify(portalSnap, null, 2), 'utf-8');
        fs.writeFileSync(path.join(tempExportDir, 'biometric_hub.json'), JSON.stringify(bioSnap, null, 2), 'utf-8');
        if (waSnap) {
          fs.writeFileSync(path.join(tempExportDir, 'whatsapp_bot_config.json'), JSON.stringify(waSnap, null, 2), 'utf-8');
        }
        if (auditSnap.length > 0) {
          fs.writeFileSync(
            path.join(tempExportDir, 'audit_log.jsonl'),
            auditSnap.map((e) => JSON.stringify(e)).join('\n') + '\n',
            'utf-8'
          );
        }
        if (fs.existsSync(UPLOADS_DIR)) {
          fs.cpSync(UPLOADS_DIR, path.join(tempExportDir, 'uploads'), { recursive: true });
        }
        targetDir = tempExportDir;
      } catch (err) {
        if (tempExportDir) fs.rmSync(tempExportDir, { recursive: true, force: true });
        return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'No se pudo generar el respaldo desde MySQL.') });
      }
    } else if (!fs.existsSync(targetDir)) {
      return res.status(404).json({ ok: false, error: 'No existe carpeta de datos para respaldar.' });
    }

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

    const cleanupTemp = () => {
      if (tempExportDir) {
        try {
          fs.rmSync(tempExportDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
        tempExportDir = null;
      }
    };

    const tar = spawn('tar', ['-czf', '-', '--exclude=*.tmp.*', '-C', targetDir, '.']);
    tar.stdout.pipe(res);
    tar.on('close', cleanupTemp);
    tar.on('error', (err) => {
      console.error('[Backup] Error ejecutando tar:', err);
      cleanupTemp();
      if (!res.headersSent) {
        res.status(500).json({ ok: false, error: 'No se pudo generar el respaldo tar.gz en este servidor.' });
      } else {
        res.end();
      }
    });
    req.on('close', () => {
      if (!tar.killed) tar.kill();
      cleanupTemp();
    });
  });

  // Endpoint para verificar sesión activa vía cookie HttpOnly
  app.get('/api/auth/me', (req, res) => {
    const idleTimeoutSec = Math.round(SESSION_IDLE_TIMEOUT_MS / 1000);
    const user = getSessionUser(req);
    if (!user) {
      return res.json({ ok: true, authenticated: false, idleTimeoutSec });
    }
    return res.json({ ok: true, authenticated: true, idleTimeoutSec, user: sanitizeUserForClient(user) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const user = releaseUserSessionFromReq(req);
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
    clearSessionCookie(req, res);
    return res.json({ ok: true });
  });

  // Desbloqueo de sesión tras pantalla de inactividad (6 min): confirma contraseña sin cerrar la vista ni perder trabajo
  app.post('/api/auth/unlock-session', (req, res) => {
    try {
      const clientIp = getClientIp(req);
      const ipLimit = loginLimiter.check(`unlock:${clientIp}`);
      if (!ipLimit.allowed) {
        res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
        return res.status(429).json({
          ok: false,
          error: 'Demasiados intentos incorrectos. Espera unos minutos antes de reintentar.',
        });
      }

      const cleanPass = String(req.body?.password || '').trim();
      if (!cleanPass) {
        return res.status(400).json({ ok: false, error: 'Ingresa tu contraseña para continuar.' });
      }

      const cookies = parseCookieHeader(req.headers.cookie);
      const payload = verifySessionToken(cookies[SESSION_COOKIE_NAME], sessionSecret);
      const requestedUserId = String(payload?.uid || req.body?.userId || '').trim();
      if (!requestedUserId) {
        return res.status(401).json({ ok: false, error: 'Tu sesión expiró. Inicia sesión nuevamente.' });
      }

      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const matched = usersList.find((u) => u && u.active !== false && String(u.id) === requestedUserId);
      if (!matched) {
        return res.status(401).json({ ok: false, error: 'Usuario no disponible.' });
      }

      const storedPass = String(matched.password || matched.employeeId || '').trim();
      if (!storedPass || !verifyPassword(cleanPass, storedPass)) {
        loginLimiter.recordFailure(`unlock:${clientIp}`);
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta.' });
      }

      if (hasOtherActiveSession(req, String(matched.id))) {
        const idleMin = Math.max(1, Math.round(SESSION_IDLE_TIMEOUT_MS / 60000));
        return res.status(409).json({
          ok: false,
          error: `Tu usuario abrió sesión en otro dispositivo. Cierra la otra sesión o espera ${idleMin} min.`,
        });
      }

      loginLimiter.reset(`unlock:${clientIp}`);
      setSessionCookie(req, res, matched);
      recordAudit({
        category: 'auth',
        action: 'session_unlocked',
        actorId: String(matched.id),
        actorName: String(matched.name || matched.username),
        actorRole: String(matched.role || ''),
        ip: clientIp,
        summary: `Confirmó contraseña y reanudó sesión tras inactividad "${matched.name || matched.username}"`,
      });
      return res.json({ ok: true, user: sanitizeUserForClient(matched) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error validando contraseña.') });
    }
  });

  // Selección de rol activo para usuarios multi-rol (ej. Admin + Supervisor)
  app.post('/api/auth/select-role', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const chosenRole = String(req.body?.role || '').trim().toLowerCase();
      const allowedRoles = resolveUserAllowedRoles(authUser);
      if (!chosenRole || !allowedRoles.includes(chosenRole)) {
        return res.status(403).json({
          ok: false,
          error: 'No tienes permiso para iniciar sesión con ese rol.',
        });
      }

      setSessionCookie(req, res, authUser, chosenRole);
      recordAudit({
        category: 'auth',
        action: 'role_selected',
        actorId: String(authUser.id),
        actorName: String(authUser.name || authUser.username),
        actorRole: chosenRole,
        ip: getClientIp(req),
        summary: `Seleccionó rol activo "${chosenRole}" en su sesión multi-rol`,
      });
      return res.json({
        ok: true,
        user: { ...sanitizeUserForClient(authUser), role: chosenRole, roles: allowedRoles },
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error seleccionando rol.') });
    }
  });

  interface TwoFactorChallenge {
    userId: string;
    method: 'totp' | 'email';
    emailCode?: string;
    expiresAt: number;
    attempts: number;
  }
  const twoFactorLoginChallenges = new Map<string, TwoFactorChallenge>();
  const twoFactorSetupPending = new Map<
    string,
    { method: 'totp' | 'email'; secret?: string; emailCode?: string; expiresAt: number }
  >();

  function maskEmailAddress(email: string): string {
    const clean = String(email || '').trim();
    const parts = clean.split('@');
    if (parts.length !== 2) return '***';
    const name = parts[0];
    const visible = name.length <= 2 ? name[0] || '*' : `${name.slice(0, 2)}***`;
    return `${visible}@${parts[1]}`;
  }

  // Endpoint de autenticación validado en servidor (con verificación scrypt + 2FA OTP + rate limit anti fuerza bruta)
  app.post('/api/auth/login', async (req, res) => {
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
        const storedPass = String(u.password || u.employeeId || '').trim();
        if (!storedPass) return false;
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

      // Bloquear sesiones simultáneas: máximo 1 sesión activa por usuario
      if (hasOtherActiveSession(req, String(matched.id))) {
        const idleMin = Math.max(1, Math.round(SESSION_IDLE_TIMEOUT_MS / 60000));
        recordAudit({
          category: 'auth',
          action: 'login_blocked_concurrent_session',
          actorId: String(matched.id),
          actorName: String(matched.name || matched.username),
          actorRole: String(matched.role || ''),
          ip: clientIp,
          summary: `Bloqueado intento de sesión simultánea para "${matched.name || matched.username}" desde otro equipo/navegador`,
        });
        return res.status(409).json({
          ok: false,
          error: `Este usuario ya tiene una sesión activa en otro dispositivo o navegador. Cierra la sesión anterior o espera ${idleMin} min de inactividad para volver a iniciar sesión.`,
        });
      }

      // Si el usuario tiene 2FA activo, requerir código OTP solo si el navegador no tiene cookie confiable vigente
      const otpTrusted = matched.twoFactorEnabled === true && hasValidOtpTrustCookie(req, matched);
      if (matched.twoFactorEnabled === true && !otpTrusted) {
        const method: 'totp' | 'email' =
          matched.twoFactorMethod === 'email' || !matched.twoFactorSecret ? 'email' : 'totp';
        const challengeToken = crypto.randomBytes(24).toString('hex');
        let emailCode: string | undefined;
        let emailSent = false;

        if (method === 'email') {
          emailCode = String(crypto.randomInt(100000, 1000000));
          const targetEmail = String(matched.email || '').trim();
          const emailCfg = resolveEmailConfig();
          if (emailCfg.smtpUser && emailCfg.smtpPass && targetEmail.includes('@')) {
            try {
              const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
              await transporter.sendMail({
                from: `"${emailCfg.smtpFromName || 'CemenQtime Seguridad'}" <${cleanUser}>`,
                to: targetEmail,
                subject: `🔐 [CemenQtime] Tu código de acceso 2FA: ${emailCode}`,
                text: `Hola ${matched.name},\n\nTu código de verificación de 2 factores para iniciar sesión en CemenQtime es: ${emailCode}\n\nEste código expira en 5 minutos.\nSi no intentaste iniciar sesión, cambia tu contraseña de inmediato.`,
                html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;"><div style="background:#171821;padding:16px 20px;color:#fff;"><div style="color:#a9dfd8;font-size:11px;font-weight:bold;text-transform:uppercase;">CemenQtime · Verificación 2FA</div><h2 style="margin:4px 0 0;font-size:17px;">Código de Acceso</h2></div><div style="padding:20px;color:#334155;font-size:14px;"><p>Hola <strong>${String(matched.name || '').replace(/[<>&"]/g, '')}</strong>,</p><p>Ingresa este código de 6 dígitos para completar tu inicio de sesión (válido 5 minutos):</p><div style="background:#f8fafc;border:2px dashed #0f172a;border-radius:10px;padding:14px;text-align:center;font-size:28px;font-family:monospace;font-weight:900;letter-spacing:6px;color:#0f172a;margin:16px 0;">${emailCode}</div></div></div>`,
              });
              emailSent = true;
            } catch (mailErr) {
              console.warn('[2FA] Error enviando OTP por correo:', mailErr);
            }
          }
          if (!emailSent) {
            return res.status(503).json({
              ok: false,
              error: 'No se pudo enviar el código OTP a tu correo. Verifica la configuración SMTP o pide a un administrador restablecer tu 2FA.',
            });
          }
        }

        twoFactorLoginChallenges.set(challengeToken, {
          userId: String(matched.id),
          method,
          emailCode,
          expiresAt: Date.now() + 5 * 60 * 1000,
          attempts: 0,
        });

        return res.json({
          ok: true,
          requiresTwoFactor: true,
          method,
          challengeToken,
          otpTrustDays: getOtpTrustDays(),
          maskedEmail: maskEmailAddress(String(matched.email || '')),
        });
      }

      recordAudit({
        category: 'auth',
        action: otpTrusted ? 'login_success_trusted_otp' : 'login_success',
        actorId: String(matched.id),
        actorName: String(matched.name || matched.username),
        actorRole: String(matched.role || ''),
        ip: clientIp,
        summary: otpTrusted
          ? `Inició sesión "${matched.name || matched.username}" (${matched.role}) [OTP confiable vigente]`
          : `Inició sesión "${matched.name || matched.username}" (${matched.role})`,
      });

      setSessionCookie(req, res, matched);
      res.json({ ok: true, user: sanitizeUserForClient(matched) });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Paso 2 del login cuando el usuario tiene 2FA (TOTP o OTP por correo)
  app.post('/api/auth/verify-2fa', (req, res) => {
    try {
      const rate = verify2faLimiter.consume(`2fa:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({
          ok: false,
          error: 'Demasiados intentos de verificación 2FA. Espera unos minutos antes de reintentar.',
        });
      }
      const { challengeToken, code } = req.body || {};
      const token = String(challengeToken || '').trim();
      const cleanCode = String(code || '').replace(/\s+/g, '');
      if (!token || !/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({ ok: false, error: 'Ingresa el código de 6 dígitos.' });
      }
      const challenge = twoFactorLoginChallenges.get(token);
      if (!challenge || Date.now() > challenge.expiresAt) {
        twoFactorLoginChallenges.delete(token);
        return res.status(401).json({ ok: false, error: 'La verificación expiró. Vuelve a iniciar sesión.' });
      }
      if (challenge.attempts >= 5) {
        twoFactorLoginChallenges.delete(token);
        return res.status(429).json({ ok: false, error: 'Demasiados intentos incorrectos. Vuelve a iniciar sesión.' });
      }

      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const matched = usersList.find(u => u && u.active !== false && String(u.id) === challenge.userId);
      if (!matched) {
        twoFactorLoginChallenges.delete(token);
        return res.status(401).json({ ok: false, error: 'Usuario no disponible.' });
      }

      const valid =
        challenge.method === 'totp'
          ? verifyTotpCode(String(matched.twoFactorSecret || ''), cleanCode)
          : Boolean(challenge.emailCode && safeEqualStrings(challenge.emailCode, cleanCode));

      if (!valid) {
        challenge.attempts += 1;
        return res.status(401).json({
          ok: false,
          error: `Código incorrecto (${5 - challenge.attempts} intento(s) restante(s)).`,
        });
      }

      twoFactorLoginChallenges.delete(token);
      if (hasOtherActiveSession(req, String(matched.id))) {
        const idleMin = Math.max(1, Math.round(SESSION_IDLE_TIMEOUT_MS / 60000));
        return res.status(409).json({
          ok: false,
          error: `Este usuario ya tiene una sesión activa en otro dispositivo o navegador. Cierra la sesión anterior o espera ${idleMin} min de inactividad.`,
        });
      }
      recordAudit({
        category: 'auth',
        action: 'login_2fa_success',
        actorId: String(matched.id),
        actorName: String(matched.name || matched.username),
        actorRole: String(matched.role || ''),
        ip: getClientIp(req),
        summary: `Inició sesión con 2FA (${challenge.method}) "${matched.name || matched.username}"`,
      });

      setSessionCookie(req, res, matched);
      const trustedDays = setOtpTrustCookie(req, res, matched);
      return res.json({ ok: true, user: sanitizeUserForClient(matched), otpTrustDays: trustedDays });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Cambio de contraseña del propio usuario (obligatorio en primer ingreso tras invitación o voluntario)
  app.post('/api/auth/change-password', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const { currentPassword, newPassword } = req.body || {};
      const cleanCurrent = String(currentPassword || '').trim();
      const cleanNew = String(newPassword || '').trim();

      if (cleanNew.length < 6) {
        return res.status(400).json({
          ok: false,
          error: 'La nueva contraseña debe tener al menos 6 caracteres.',
        });
      }

      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const target = usersList.find(u => String(u.id) === String(authUser.id));
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
      }

      // Si no es cambio obligatorio, exigir contraseña actual; si es obligatorio también la validamos si viene
      if (!target.mustChangePassword || cleanCurrent) {
        const storedPass = String(target.password || target.employeeId || '').trim();
        if (!cleanCurrent || !storedPass || !verifyPassword(cleanCurrent, storedPass)) {
          return res.status(401).json({ ok: false, error: 'La contraseña actual no es correcta.' });
        }
      }

      const updatedUser = {
        ...target,
        password: hashPassword(cleanNew),
        mustChangePassword: false,
      };
      const nextUsers = usersList.map(u => (String(u.id) === String(target.id) ? updatedUser : u));
      writeDatabase({ users: nextUsers });

      recordAudit({
        category: 'auth',
        action: 'password_changed',
        actorId: String(target.id),
        actorName: String(target.name || target.username),
        actorRole: String(target.role || ''),
        ip: getClientIp(req),
        summary: `Actualizó su propia contraseña${target.mustChangePassword ? ' (primer inicio de sesión)' : ''}`,
      });

      return res.json({ ok: true, user: sanitizeUserForClient(updatedUser) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Iniciar configuración de 2FA (TOTP app autenticadora o OTP por correo) para el usuario en sesión
  app.post('/api/auth/2fa/setup', requireAuth, async (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const method: 'totp' | 'email' = req.body?.method === 'email' ? 'email' : 'totp';
      const userId = String(authUser.id);

      if (method === 'totp') {
        const secret = generateTotpSecret();
        const accountName = String(authUser.email || authUser.username || authUser.name || userId);
        const otpauthUri = buildOtpAuthUri({ secret, accountName, issuer: 'CemenQtime' });
        twoFactorSetupPending.set(userId, {
          method: 'totp',
          secret,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return res.json({
          ok: true,
          method: 'totp',
          secret,
          otpauthUri,
        });
      }

      const targetEmail = String(authUser.email || '').trim();
      if (!targetEmail.includes('@')) {
        return res.status(400).json({
          ok: false,
          error: 'Tu cuenta no tiene un correo electrónico válido configurado.',
        });
      }
      const emailCfg = resolveEmailConfig();
      if (!emailCfg.smtpUser || !emailCfg.smtpPass) {
        return res.status(400).json({
          ok: false,
          error: 'El servidor de correo SMTP aún no está configurado. Usa la opción de App Autenticadora (TOTP) o configura SMTP primero.',
        });
      }
      const emailCode = String(crypto.randomInt(100000, 1000000));
      const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
      await transporter.sendMail({
        from: `"${emailCfg.smtpFromName || 'CemenQtime Seguridad'}" <${cleanUser}>`,
        to: targetEmail,
        subject: `🔐 [CemenQtime] Confirma activación 2FA: ${emailCode}`,
        text: `Hola ${authUser.name},\n\nIngresa el código ${emailCode} en CemenQtime para activar la autenticación en 2 pasos por correo electrónico.`,
      });
      twoFactorSetupPending.set(userId, {
        method: 'email',
        emailCode,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
      return res.json({
        ok: true,
        method: 'email',
        maskedEmail: maskEmailAddress(targetEmail),
        message: `Código de confirmación enviado a ${maskEmailAddress(targetEmail)}.`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error iniciando 2FA.') });
    }
  });

  // Confirmar código de 6 dígitos y activar 2FA en la cuenta actual
  app.post('/api/auth/2fa/confirm', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const userId = String(authUser.id);
      const cleanCode = String(req.body?.code || '').replace(/\s+/g, '');
      const pending = twoFactorSetupPending.get(userId);
      if (!pending || Date.now() > pending.expiresAt) {
        twoFactorSetupPending.delete(userId);
        return res.status(400).json({ ok: false, error: 'La configuración 2FA expiró. Inicia de nuevo.' });
      }
      const valid =
        pending.method === 'totp'
          ? verifyTotpCode(pending.secret || '', cleanCode)
          : Boolean(pending.emailCode && safeEqualStrings(pending.emailCode, cleanCode));
      if (!valid) {
        return res.status(400).json({ ok: false, error: 'Código de 6 dígitos incorrecto.' });
      }

      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      let updatedUser: Record<string, any> | null = null;
      const nextUsers = usersList.map(u => {
        if (String(u.id) !== userId) return u;
        updatedUser = {
          ...u,
          twoFactorEnabled: true,
          twoFactorMethod: pending.method,
          twoFactorSecret: pending.method === 'totp' ? pending.secret : undefined,
        };
        return updatedUser;
      });
      if (!updatedUser) {
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
      }
      writeDatabase({ users: nextUsers });
      twoFactorSetupPending.delete(userId);

      recordAudit({
        category: 'auth',
        action: '2fa_enabled',
        actorId: userId,
        actorName: String(authUser.name || authUser.username),
        actorRole: String(authUser.role || ''),
        ip: getClientIp(req),
        summary: `Activó autenticación 2FA (${pending.method}) en su cuenta`,
      });

      const trustedDays = setOtpTrustCookie(req, res, updatedUser);
      return res.json({ ok: true, user: sanitizeUserForClient(updatedUser), otpTrustDays: trustedDays });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Consultar y configurar frecuencia de OTP por lapsos (estilo Oracle NetSuite)
  app.get('/api/auth/otp-policy', requireAuth, (_req, res) => {
    return res.json({ ok: true, otpTrustDays: getOtpTrustDays() });
  });

  app.post('/api/auth/otp-policy', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    if (String(authUser?.role || '').toLowerCase() !== 'admin') {
      return res.status(403).json({ ok: false, error: 'Solo el Administrador puede cambiar la política de frecuencia OTP.' });
    }
    const rawDays = Number(req.body?.otpTrustDays);
    if (!Number.isFinite(rawDays) || rawDays < 0 || rawDays > 30) {
      return res.status(400).json({ ok: false, error: 'El lapso OTP debe estar entre 0 y 30 días.' });
    }
    const otpTrustDays = Math.round(rawDays);
    writeDatabase({ otpTrustDays });
    recordAudit({
      category: 'auth',
      action: 'otp_policy_updated',
      actorId: String(authUser.id),
      actorName: String(authUser.name || authUser.username),
      actorRole: String(authUser.role || ''),
      ip: getClientIp(req),
      summary:
        otpTrustDays === 0
          ? 'Configuró OTP obligatorio en cada inicio de sesión'
          : `Configuró frecuencia OTP cada ${otpTrustDays} día(s) por navegador confiable`,
    });
    return res.json({ ok: true, otpTrustDays });
  });

  // Desactivar 2FA en la cuenta actual (requiere contraseña actual)
  app.post('/api/auth/2fa/disable', requireAuth, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const cleanPass = String(req.body?.password || '').trim();
      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const target = usersList.find(u => String(u.id) === String(authUser.id));
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
      }
      const storedPass = String(target.password || target.employeeId || '').trim();
      if (!cleanPass || !storedPass || !verifyPassword(cleanPass, storedPass)) {
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta.' });
      }
      const updatedUser = {
        ...target,
        twoFactorEnabled: false,
        twoFactorMethod: undefined,
        twoFactorSecret: undefined,
      };
      writeDatabase({
        users: usersList.map(u => (String(u.id) === String(target.id) ? updatedUser : u)),
      });
      recordAudit({
        category: 'auth',
        action: '2fa_disabled',
        actorId: String(target.id),
        actorName: String(target.name || target.username),
        actorRole: String(target.role || ''),
        ip: getClientIp(req),
        summary: `Desactivó autenticación 2FA en su cuenta`,
      });
      clearOtpTrustCookie(req, res);
      return res.json({ ok: true, user: sanitizeUserForClient(updatedUser) });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Enviar invitación por correo a un usuario (genera contraseña temporal y marca mustChangePassword=true)
  app.post('/api/admin/users/:id/invite', requireAdminOrRh, async (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const target = usersList.find(u => String(u.id) === String(req.params.id));
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
      }
      if (isAdminAccount(target) && !isAdminAccount(authUser)) {
        return res.status(403).json({
          ok: false,
          error: 'Solo un Administrador General puede invitar o restablecer cuentas de administrador.',
        });
      }
      const targetEmail = String(target.email || '').trim();
      if (!targetEmail || !targetEmail.includes('@')) {
        return res.status(400).json({
          ok: false,
          error: 'Este usuario no tiene un correo electrónico válido registrado.',
        });
      }

      // Generar contraseña temporal legible y segura (ej. CQ-A7K9-M2P4)
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const randChunk = (len: number) =>
        Array.from(crypto.randomBytes(len))
          .map(b => chars[b % chars.length])
          .join('');
      const tempPassword = `CQ-${randChunk(4)}-${randChunk(4)}`;
      const invitedAt = new Date().toISOString();

      const updatedUser = {
        ...target,
        password: hashPassword(tempPassword),
        mustChangePassword: true,
        invitedAt,
      };
      writeDatabase({
        users: usersList.map(u => (String(u.id) === String(target.id) ? updatedUser : u)),
      });

      const emailCfg = resolveEmailConfig();
      const portalUrl = resolveTrustedPortalUrl(emailCfg);
      let emailSent = false;
      let smtpError = '';

      if (emailCfg.smtpUser && emailCfg.smtpPass) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 10000);
          const safeName = escapeHtml(target.name || '');
          const safeUser = escapeHtml(target.username || targetEmail);
          const safePortalUrl = escapeHtml(portalUrl);
          await transporter.sendMail({
            from: `"${emailCfg.smtpFromName || 'CemenQtime Portal RH'}" <${cleanUser}>`,
            to: targetEmail,
            subject: `🎉 Bienvenido a CemenQtime — Tus credenciales de acceso`,
            text: `Hola ${target.name},\n\nHas sido invitado al portal CemenQtime.\n\nEnlace de acceso: ${portalUrl}\nUsuario: ${target.username || targetEmail}\nCorreo: ${targetEmail}\nContraseña temporal: ${tempPassword}\n\nPor seguridad, al iniciar sesión por primera vez el sistema te pedirá crear tu propia contraseña personal.\n\nAtentamente,\nRecursos Humanos · CemenQtime`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
                <div style="background: #171821; padding: 20px 24px; color: #ffffff;">
                  <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Portal RH y Nóminas</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 19px; color: #ffffff;">Bienvenido(a) al Sistema</h2>
                </div>
                <div style="padding: 24px; color: #334155; font-size: 14px; line-height: 1.6;">
                  <p style="margin-top: 0;">Hola <strong>${safeName}</strong>,</p>
                  <p>Se ha habilitado tu acceso al portal <strong>CemenQtime</strong>. Utiliza los siguientes datos para iniciar sesión:</p>
                  <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; margin: 18px 0;">
                    <div style="font-size: 12px; color: #475569; margin-bottom: 6px;"><strong>Usuario / Correo:</strong> ${safeUser}</div>
                    <div style="font-size: 12px; color: #475569; margin-bottom: 10px;"><strong>Enlace del portal:</strong> <a href="${safePortalUrl}" style="color: #0284c7;">${safePortalUrl}</a></div>
                    <div style="font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: bold;">Contraseña Temporal</div>
                    <div style="font-size: 22px; font-family: monospace; font-weight: 900; letter-spacing: 2px; color: #0f172a; margin-top: 4px;">${escapeHtml(tempPassword)}</div>
                  </div>
                  <p style="font-size: 13px; color: #475569;">Al iniciar sesión por primera vez, el sistema te solicitará <strong>establecer una nueva contraseña personal</strong>.</p>
                  <div style="margin-top: 20px; text-align: center;">
                    <a href="${safePortalUrl}" style="display: inline-block; background: #0f172a; color: #a9dfd8; text-decoration: none; font-weight: bold; padding: 12px 24px; border-radius: 10px; font-size: 13px;">Entrar a CemenQtime →</a>
                  </div>
                </div>
              </div>
            `,
          });
          emailSent = true;
        } catch (err: any) {
          smtpError = err?.message || 'Error al enviar correo SMTP';
          console.warn('[INVITE] Error enviando correo de invitación:', smtpError);
        }
      }

      recordAudit({
        category: 'users',
        action: 'user_invited',
        actorId: String(authUser?.id || ''),
        actorName: String(authUser?.name || authUser?.username || ''),
        actorRole: String(authUser?.role || ''),
        ip: getClientIp(req),
        summary: `Envió invitación de acceso a "${target.name}" (${targetEmail}) · correo=${emailSent ? 'enviado' : 'manual'}`,
        meta: { targetUserId: target.id, targetEmail, emailSent },
      });

      return res.json({
        ok: true,
        emailSent,
        smtpError: smtpError || undefined,
        tempPassword: emailSent ? undefined : tempPassword,
        user: sanitizeUserForClient(updatedUser),
        message: emailSent
          ? `Invitación enviada correctamente a ${targetEmail}. Al entrar deberá cambiar su contraseña.`
          : `Contraseña temporal generada (SMTP no configurado o falló${smtpError ? `: ${smtpError}` : ''}). Compártela manualmente; al entrar deberá cambiarla.`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Resetear 2FA de un usuario (soporte admin si perdió su teléfono)
  app.post('/api/admin/users/:id/reset-2fa', requireAdminOrRh, (req, res) => {
    try {
      const authUser = (req as any).authUser as Record<string, any>;
      const db = readDatabase();
      const usersList = (Array.isArray(db.users) ? db.users : []) as Array<Record<string, any>>;
      const target = usersList.find(u => String(u.id) === String(req.params.id));
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
      }
      if (isAdminAccount(target) && !isAdminAccount(authUser)) {
        return res.status(403).json({
          ok: false,
          error: 'Solo un Administrador General puede restablecer el 2FA de una cuenta de administrador.',
        });
      }
      const updatedUser = {
        ...target,
        twoFactorEnabled: false,
        twoFactorMethod: undefined,
        twoFactorSecret: undefined,
      };
      writeDatabase({
        users: usersList.map(u => (String(u.id) === String(target.id) ? updatedUser : u)),
      });
      recordAudit({
        category: 'users',
        action: 'admin_reset_2fa',
        actorId: String(authUser?.id || ''),
        actorName: String(authUser?.name || authUser?.username || ''),
        actorRole: String(authUser?.role || ''),
        ip: getClientIp(req),
        summary: `Restableció 2FA de "${target.name}"`,
        meta: { targetUserId: target.id },
      });
      return res.json({
        ok: true,
        user: sanitizeUserForClient(updatedUser),
        message: `2FA desactivado para ${target.name}.`,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Endpoint para probar conexión y credenciales SMTP
  app.post('/api/notifications/test-smtp', requireAdminOrRh, async (req, res) => {
    try {
      const rate = emailLimiter.consume(`smtp-test:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ ok: false, error: 'Demasiadas pruebas SMTP. Espera unos minutos.' });
      }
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
              <strong>Servidor:</strong> ${escapeHtml(host)}:${escapeHtml(port)}<br/>
              <strong>Cuenta conectada:</strong> ${escapeHtml(cleanUser)}<br/>
              <strong>Fecha:</strong> ${escapeHtml(new Date().toLocaleString())}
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
      } else if (rawMsg && process.env.NODE_ENV !== 'production') {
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
  app.post('/api/notifications/send-email', requireAdminOrRh, async (req, res) => {
    try {
      const rate = emailLimiter.consume(`send-email:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ ok: false, error: 'Demasiados envíos de correo. Espera unos minutos.' });
      }
      const validation = validateEmailSendPayload(req.body);
      if (!validation.ok) {
        return res.status(400).json({ ok: false, error: validation.error });
      }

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

      // Inicializar transporte usando EXCLUSIVAMENTE credenciales SMTP almacenadas en servidor (ignorar smtpHost/smtpUser/smtpPass/Host del cliente)
      const resolvedEmailConfig = resolveEmailConfig({
        ...(emailConfig?.textoBotonCorreo ? { textoBotonCorreo: emailConfig.textoBotonCorreo } : {}),
        ...(emailConfig?.asuntoDispersion ? { asuntoDispersion: emailConfig.asuntoDispersion } : {}),
        ...(emailConfig?.mensajeDispersion ? { mensajeDispersion: emailConfig.mensajeDispersion } : {}),
      });
      const trustedPortalUrl = resolveTrustedPortalUrl(resolvedEmailConfig);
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
                trustedPortalUrl,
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

              const safeActionUrl = escapeHtml(actionUrl);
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
                      <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">Nómina Semana ${escapeHtml(semanaNumero)} Lista para Revisión</h2>
                      <div style="color: #94a3b8; font-size: 12px; margin-top: 4px;">Período: ${escapeHtml(templateVars.periodo)} · Lista: ${escapeHtml(d.supervisorName)}</div>
                    </div>
                    <div style="padding: 24px;">
                      <div style="white-space: pre-line; color: #334155; font-size: 14px; line-height: 1.6; margin-top: 0;">${escapeHtml(renderedBodyText)}</div>
                      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #20aef3; border-radius: 8px; padding: 14px 16px; margin: 18px 0;">
                        <div style="color: #0369a1; font-weight: bold; font-size: 12px; text-transform: uppercase; margin-bottom: 4px;">⏳ Tiempo Límite para Liberar:</div>
                        <div style="color: #0f172a; font-size: 14px; font-weight: bold;">${escapeHtml(limiteText)}</div>
                        ${horasLimite ? `<div style="color: #64748b; font-size: 11px; margin-top: 2px;">(Plazo configurado de ${escapeHtml(horasLimite)} horas)</div>` : ''}
                      </div>
                      ${
                        d.attachmentFilename
                          ? `<div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 12px 14px; margin-bottom: 16px; font-size: 12px; color: #0f766e; line-height: 1.5;">
                              📎 <strong>Archivo Excel Adjunto:</strong> ${escapeHtml(d.attachmentFilename)}<br/>
                              <span>Puedes <strong>responder este correo adjuntando el Excel trabajado</strong> (usa la pestaña <em>Códigos e Instrucciones</em>: VAC, INC, PSG, PCG, FAL, CSG, PM, DES) para que el sistema libere tu lista automáticamente. Si a un empleado le faltan <strong>ambas checadas</strong> en un día, la lista se liberará pero deberás subir el formato firmado a RH en el sistema.</span>
                            </div>`
                          : ''
                      }
                      ${
                        mensaje
                          ? `<div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 8px; padding: 12px 14px; margin-bottom: 18px; font-size: 12px; color: #92400e;">
                              <strong>Instrucción de Nóminas:</strong> ${escapeHtml(mensaje)}
                            </div>`
                          : ''
                      }
                      <div style="text-align: center; margin: 24px 0 20px 0;">
                        <a href="${safeActionUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #0f172a; color: #ffffff; font-weight: bold; font-size: 14px; text-decoration: none; padding: 14px 28px; border-radius: 10px; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.18);">
                          ${escapeHtml(buttonLabel)} &rarr;
                        </a>
                        <div style="margin-top: 10px; font-size: 11px; color: #64748b;">
                          ¿No puedes hacer clic en el botón? Abre directamente este enlace:<br/>
                          <a href="${safeActionUrl}" style="color: #0284c7; word-break: break-all;">${safeActionUrl}</a>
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
    }
  });

  // Endpoint para verificar y enviar alertas automáticas cuando el plazo de liberación está por vencer
  app.post('/api/notifications/check-expiring', requireAdminOrRh, async (req, res) => {
    try {
      const { forceTest } = req.body || {};
      const result = await checkAndSendExpiringReminders({
        forceTest: Boolean(forceTest),
      });
      if (result.remindersSent > 0) {
        const db = readDatabase();
        const compactDispersals = Array.isArray(db.dispersals)
          ? db.dispersals.map((d: any) => {
              if (!d || typeof d !== 'object') return d;
              const { reportesSnapshot: _s, ...meta } = d;
              return meta;
            })
          : [];
        broadcastRealtimeEvent({
          type: 'expiring_reminder',
          summary: `Se enviaron ${result.remindersSent} alerta(s) por vencimiento próximo de nómina`,
          state: {
            dispersals: compactDispersals,
            notifications: db.notifications,
          },
        });
        return res.json({
          ok: true,
          ...result,
          dispersals: compactDispersals,
          notifications: db.notifications,
        });
      }
      return res.json({
        ok: true,
        ...result,
      });
    } catch (err: any) {
      res.status(200).json({
        ok: false,
        error: safeErrorMessage(err, 'Error al procesar recordatorios de vencimiento'),
      });
    }
  });

  // Revisión automática en segundo plano cada 60 segundos para detectar listas cuyo plazo está por vencer
  setInterval(() => {
    checkAndSendExpiringReminders()
      .then((result) => {
        if (result.remindersSent > 0) {
          const db = readDatabase();
          const compactDispersals = Array.isArray(db.dispersals)
            ? db.dispersals.map((d: any) => {
                if (!d || typeof d !== 'object') return d;
                const { reportesSnapshot: _s, ...meta } = d;
                return meta;
              })
            : [];
          broadcastRealtimeEvent({
            type: 'expiring_reminder',
            summary: `Se enviaron ${result.remindersSent} alerta(s) automáticas por vencimiento próximo`,
            state: {
              dispersals: compactDispersals,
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
  app.post('/api/notifications/cancel-email', requireAdminOrRh, async (req, res) => {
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno del servidor.') });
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

  const findActiveUserByIdentifier = (allUsers: any[], rawIdentifier: string): any | undefined => {
    const cleanId = String(rawIdentifier || '').trim().toLowerCase();
    if (!cleanId) return undefined;
    const cleanIdNumeric = cleanId.replace(/^0+/, '');
    return allUsers.find((u: any) => {
      if (!u || u.active === false) return false;
      const emailMatch = String(u.email || '').trim().toLowerCase() === cleanId;
      const usernameMatch = String(u.username || '').trim().toLowerCase() === cleanId;
      const empIdRaw = String(u.employeeId || '').trim().toLowerCase();
      const empIdMatch =
        Boolean(empIdRaw) &&
        (empIdRaw === cleanId || (Boolean(cleanIdNumeric) && empIdRaw.replace(/^0+/, '') === cleanIdNumeric));
      return emailMatch || usernameMatch || empIdMatch;
    });
  };

  // Endpoint para recuperación de contraseña por correo electrónico (sin enumeración de cuentas ni fallbackCode)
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
      const { identifier } = req.body || {};
      const cleanId = String(identifier || '').trim().toLowerCase();
      if (!cleanId || cleanId.length > 160) {
        return res.status(200).json({
          ok: false,
          error: 'Por favor ingresa tu correo electrónico, usuario o número de empleado.',
        });
      }

      const genericRecoveryResponse = {
        ok: true,
        emailSent: true,
        message:
          'Si los datos coinciden con una cuenta activa con correo registrado, enviamos un código de verificación de 6 dígitos.',
      };

      const db = readDatabase();
      const allUsers = Array.isArray(db.users) ? db.users : [];
      const matchedUser: any = findActiveUserByIdentifier(allUsers, cleanId);

      if (!matchedUser) {
        return res.status(200).json(genericRecoveryResponse);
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

      if (hasSmtpConfigured && targetEmail.includes('@')) {
        try {
          const { transporter, cleanUser } = createSmtpTransporter(emailCfg, 8000);
          await transporter.sendMail({
            from: `"${emailCfg.smtpFromName || 'CemenQtime Nóminas'}" <${cleanUser}>`,
            to: targetEmail,
            subject: `🔐 [CemenQtime] Código de Recuperación de Contraseña`,
            text: `Hola ${matchedUser.name},\n\nRecibimos una solicitud para recuperar tu contraseña de acceso al portal CemenQtime.\n\nCódigo de verificación: ${verificationCode}\nVigencia: 10 minutos\nUsuario: ${matchedUser.username || matchedUser.email}\n${matchedUser.employeeId ? `No. de Empleado: #${matchedUser.employeeId}\n` : ''}\nIngresa este código de 6 dígitos en la pantalla de recuperación del sistema para establecer tu nueva contraseña.\n\nAtentamente,\nCemenQtime · Recursos Humanos y Nóminas`,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
                <div style="background: #171821; padding: 18px 24px; color: #ffffff;">
                  <div style="color: #a9dfd8; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase;">CemenQtime · Seguridad de Cuenta</div>
                  <h2 style="margin: 6px 0 0 0; font-size: 18px; color: #ffffff;">🔐 Recuperación de Contraseña</h2>
                </div>
                <div style="padding: 24px; color: #334155; font-size: 14px; line-height: 1.6;">
                  <p style="margin-top: 0;">Hola <strong>${escapeHtml(matchedUser.name || '')}</strong>,</p>
                  <p>Recibimos una solicitud para restablecer tu contraseña de acceso al sistema <strong>CemenQtime</strong>. Utiliza el siguiente código de verificación de 6 dígitos (válido por 10 minutos):</p>
                  <div style="background: #f8fafc; border: 2px dashed #0f172a; border-radius: 12px; padding: 16px; text-align: center; margin: 20px 0;">
                    <div style="font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: bold; letter-spacing: 1px;">Código de Verificación</div>
                    <div style="font-size: 28px; font-family: monospace; font-weight: 900; letter-spacing: 6px; color: #0f172a; margin-top: 6px;">${escapeHtml(verificationCode)}</div>
                  </div>
                  <div style="background: #f1f5f9; border-radius: 8px; padding: 12px 14px; font-size: 12px; color: #475569;">
                    <strong>Datos de tu cuenta:</strong><br/>
                    Usuario: <strong>${escapeHtml(matchedUser.username || matchedUser.email || '')}</strong><br/>
                    Correo registrado: <strong>${escapeHtml(targetEmail)}</strong>
                    ${matchedUser.employeeId ? `<br/>No. de Empleado: <strong>#${escapeHtml(matchedUser.employeeId)}</strong>` : ''}
                  </div>
                  <p style="font-size: 12px; color: #64748b; margin-top: 18px; margin-bottom: 0;">
                    Si tú no solicitaste este cambio, puedes ignorar este mensaje.
                  </p>
                </div>
              </div>
            `,
          });
        } catch (err: any) {
          console.warn('[RECOVER] Error enviando correo de recuperación:', err?.message || err);
        }
      }

      return res.status(200).json(genericRecoveryResponse);
    } catch (err: any) {
      return res.status(200).json({
        ok: false,
        error: safeErrorMessage(err, 'Error al procesar la solicitud de recuperación.'),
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
      const { userId, identifier, code, newPassword } = req.body || {};
      const cleanCode = String(code || '').trim();
      const passCheck = validatePasswordStrength(newPassword, 8);

      const db = readDatabase();
      const baseUsers = Array.isArray(db.users) ? db.users : [];
      let cleanUserId = String(userId || '').trim();
      if (!cleanUserId && identifier) {
        const matched = findActiveUserByIdentifier(baseUsers, String(identifier));
        if (matched?.id) cleanUserId = String(matched.id);
      }

      if (!/^\d{6}$/.test(cleanCode)) {
        return res.status(200).json({
          ok: false,
          error: 'Datos incompletos o código de verificación inválido.',
        });
      }
      if (!passCheck.ok || !passCheck.value) {
        return res.status(200).json({
          ok: false,
          error: passCheck.error || 'La nueva contraseña debe tener al menos 8 caracteres.',
        });
      }
      const cleanPass = passCheck.value;

      const tokenEntry = cleanUserId ? passwordResetTokens.get(cleanUserId) : undefined;
      if (!tokenEntry) {
        return res.status(200).json({
          ok: false,
          error: 'Código de verificación inválido o expirado. Solicita un nuevo código.',
        });
      }

      if (Date.now() > tokenEntry.expiresAt) {
        passwordResetTokens.delete(cleanUserId);
        return res.status(200).json({
          ok: false,
          error: 'Código de verificación inválido o expirado. Solicita un nuevo código.',
        });
      }

      if (!safeEqualStrings(tokenEntry.code, cleanCode)) {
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

      if (baseUsers.length > 0) {
        const updatedUsers = baseUsers.map((u: any) =>
          String(u?.id) === cleanUserId ? { ...u, password: hashPassword(cleanPass), mustChangePassword: false } : u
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
        error: safeErrorMessage(err, 'Error al verificar el código y restablecer la contraseña.'),
      });
    }
  });

  // Registro de módulos de rutas independientes (server/routes/*)
  const routeCtx: ServerRouteContext = {
    app,
    requireAuth,
    requireAdminOrRh,
    readDatabase: () => readDatabase() as Record<string, any>,
    writeDatabase: (partial) => writeDatabase(partial as Partial<ServerPortalDatabase>) as Record<string, any>,
    broadcastRealtimeEvent,
    recordAudit,
    ensureDataDir,
    dataDir: DATA_DIR,
    persistentBackupDir: PERSISTENT_BACKUP_DIR,
    biometricHubFile: BIOMETRIC_HUB_FILE,
    persistentBackupBiometricFile: PERSISTENT_BACKUP_BIOMETRIC_FILE,
    whatsappBotFile: WHATSAPP_BOT_FILE,
    persistentBackupWhatsappFile: PERSISTENT_BACKUP_WHATSAPP_FILE,
    fieldCheckinTokens,
    mysqlPool: activeMysqlPool,
    initialBiometricHub,
    initialBiometricVault,
    initialWhatsappConfig,
  };

  registerPresenceRoutes(routeCtx);
  registerFieldCheckinRoutes(routeCtx);
  registerBiometricRoutes(routeCtx);
  registerWhatsappRoutes(routeCtx);
  registerImapInboundRoutes({
    app,
    requireAdminOrRh,
    readDatabase: () => readDatabase() as Record<string, any>,
    writeDatabase: (partial) => writeDatabase(partial as Partial<ServerPortalDatabase>) as Record<string, any>,
    resolveEmailConfig,
    broadcastRealtimeEvent,
    recordAudit: (ev) => recordAudit(ev as AuditEventInput),
    safeErrorMessage,
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const staticCompressedCache = new Map<
      string,
      { br?: Buffer; gzip?: Buffer; contentType: string; isAsset: boolean }
    >();
    const COMPRESSIBLE_MIME: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.svg': 'image/svg+xml; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
    };

    // Servir JS/CSS/HTML/SVG comprimidos con Brotli (br) o GZIP en memoria (~80% menos peso en móvil)
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const encoding: 'br' | 'gzip' | null = acceptEnc.includes('br')
        ? 'br'
        : acceptEnc.includes('gzip')
          ? 'gzip'
          : null;
      if (!encoding) return next();

      const rawPath = (req.path || '/').split('?')[0];
      const cleanUrl = rawPath === '/' ? '/index.html' : rawPath;
      const ext = path.extname(cleanUrl).toLowerCase();
      const contentType = COMPRESSIBLE_MIME[ext];
      if (!contentType) return next();

      const resolved = path.resolve(distPath, `.${cleanUrl}`);
      const normalizedDistPrefix = distPath.endsWith(path.sep) ? distPath : `${distPath}${path.sep}`;
      if (!resolved.startsWith(normalizedDistPrefix)) return next();

      let entry = staticCompressedCache.get(resolved);
      if (entry && entry[encoding]) {
        res.setHeader('Content-Type', entry.contentType);
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader(
          'Cache-Control',
          entry.isAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        return res.send(entry[encoding]);
      }

      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return next();
        const rawBuf = fs.readFileSync(resolved);
        const compressed =
          encoding === 'br'
            ? zlib.brotliCompressSync(rawBuf, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
              })
            : zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
        const isAsset = cleanUrl.startsWith('/assets/');
        entry = entry || { contentType, isAsset };
        entry[encoding] = compressed;
        staticCompressedCache.set(resolved, entry);

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader(
          'Cache-Control',
          isAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        return res.send(compressed);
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
