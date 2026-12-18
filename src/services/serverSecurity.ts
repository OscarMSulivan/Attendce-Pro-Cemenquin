/**
 * Utilidades de seguridad del servidor (sin dependencias externas):
 * - Hashing de contraseñas con crypto.scryptSync + timingSafeEqual
 * - Sesiones firmadas con HMAC-SHA256 (cookies HttpOnly)
 * - Verificación de firma X-Hub-Signature-256 de Meta WhatsApp Webhook
 * - Sanitización del estado del portal por rol (oculta passwords, SMTP y salarios)
 */

import crypto from 'node:crypto';

const SCRYPT_PREFIX = 'scrypt$';
const SCRYPT_KEYLEN = 32;

export function isPasswordHashed(value: string | undefined | null): boolean {
  return typeof value === 'string' && value.startsWith(SCRYPT_PREFIX);
}

export function hashPassword(plain: string): string {
  const clean = String(plain ?? '').trim();
  if (!clean) return '';
  if (isPasswordHashed(clean)) return clean;
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, SCRYPT_KEYLEN).toString('hex');
  return `${SCRYPT_PREFIX}${salt}$${derived}`;
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyPassword(plainInput: string, stored: string): boolean {
  const cleanPass = String(plainInput ?? '').trim();
  const cleanStored = String(stored ?? '').trim();
  if (!cleanPass || !cleanStored) return false;

  const paddedPass = /^\d+$/.test(cleanPass) ? cleanPass.padStart(5, '0') : cleanPass;

  if (isPasswordHashed(cleanStored)) {
    const parts = cleanStored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    const checkCandidate = (candidate: string): boolean => {
      const derivedHex = crypto.scryptSync(candidate, salt, SCRYPT_KEYLEN).toString('hex');
      return safeEqualStrings(derivedHex, expectedHex);
    };
    return checkCandidate(cleanPass) || (paddedPass !== cleanPass && checkCandidate(paddedPass));
  }

  // Compatibilidad con contraseñas legadas en texto plano (se re-hashean al iniciar sesión)
  return safeEqualStrings(cleanStored, cleanPass) || safeEqualStrings(cleanStored, paddedPass);
}

export interface SessionTokenPayload {
  uid: string;
  role: string;
  exp: number;
  sid?: string;
}

export function signSessionToken(payload: SessionTokenPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined | null,
  secret: string
): SessionTokenPayload | null {
  if (!token || typeof token !== 'string' || !secret) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionTokenPayload;
    if (!parsed?.uid || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined,
  appSecret: string,
  options?: { requireSecret?: boolean }
): boolean {
  if (!appSecret) return options?.requireSecret ? false : true;
  if (!rawBody || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected = `sha256=${crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex')}`;
  return safeEqualStrings(signatureHeader.trim(), expected);
}

export function sanitizeUserForClient<T extends Record<string, any>>(user: T): Omit<T, 'password' | 'twoFactorSecret'> {
  if (!user || typeof user !== 'object') return user;
  const { password: _omitted, twoFactorSecret: _secret, ...safe } = user;
  return safe;
}

export function isAdminOrRhUser(user: Record<string, any> | null | undefined): boolean {
  const role = String(user?.role || '').toLowerCase();
  return role === 'admin' || role === 'rh';
}

export function canUserSeeSalaries(user: Record<string, any> | null | undefined): boolean {
  if (!user) return false;
  if (isAdminOrRhUser(user)) return true;
  if (user.isGerente === true) return true;
  if (Array.isArray(user.allowedModules) && user.allowedModules.includes('calibracion')) return true;
  return false;
}

export function getStateCacheTier(user: Record<string, any> | null | undefined): 'admin_rh' | 'gerente' | 'supervisor' {
  if (isAdminOrRhUser(user)) return 'admin_rh';
  if (canUserSeeSalaries(user)) return 'gerente';
  return 'supervisor';
}

export function sanitizePortalStateForUser(
  db: Record<string, any>,
  user: Record<string, any>
): Record<string, any> {
  const adminOrRh = isAdminOrRhUser(user);
  const canSeeSalaries = canUserSeeSalaries(user);

  const sanitizedUsers = Array.isArray(db.users)
    ? db.users.map((u: any) => sanitizeUserForClient(u))
    : db.users;

  let sanitizedEmailConfig = db.emailConfig;
  let sanitizedConfig = db.config;

  if (!adminOrRh) {
    if (db.emailConfig && typeof db.emailConfig === 'object') {
      const { smtpPass: _p, ...restEmail } = db.emailConfig;
      sanitizedEmailConfig = restEmail;
    }
    if (db.config && typeof db.config === 'object') {
      const nextCfg = { ...db.config };
      if (nextCfg.emailServer && typeof nextCfg.emailServer === 'object') {
        const { smtpPass: _p, ...restSrv } = nextCfg.emailServer;
        nextCfg.emailServer = restSrv;
      }
      sanitizedConfig = nextCfg;
    }
  } else {
    // Incluso para admin/RH, enmascarar smtpPass en la lectura general (writeDatabase preserva '••••••••')
    if (db.emailConfig && typeof db.emailConfig === 'object' && db.emailConfig.smtpPass) {
      sanitizedEmailConfig = { ...db.emailConfig, smtpPass: '••••••••' };
    }
    if (
      db.config &&
      typeof db.config === 'object' &&
      db.config.emailServer &&
      typeof db.config.emailServer === 'object' &&
      db.config.emailServer.smtpPass
    ) {
      sanitizedConfig = {
        ...db.config,
        emailServer: { ...db.config.emailServer, smtpPass: '••••••••' },
      };
    }
  }

  let sanitizedEmpleadosDB = db.empleadosDB;
  let sanitizedEvalRecords = db.evaluationRecords;

  if (!canSeeSalaries) {
    if (db.empleadosDB && typeof db.empleadosDB === 'object') {
      const nextEmp: Record<string, any> = {};
      for (const [k, emp] of Object.entries(db.empleadosDB)) {
        if (emp && typeof emp === 'object') {
          const { sueldoDiario: _s, ...restEmp } = emp as Record<string, any>;
          nextEmp[k] = restEmp;
        } else {
          nextEmp[k] = emp;
        }
      }
      sanitizedEmpleadosDB = nextEmp;
    }
    if (Array.isArray(db.evaluationRecords)) {
      sanitizedEvalRecords = db.evaluationRecords.map((rec: any) => {
        if (!rec || typeof rec !== 'object') return rec;
        const {
          sueldoActual: _sa,
          sueldoNuevo: _sn,
          incrementoPesos: _ip,
          incrementoPorcentaje: _ipc,
          incrementoSugeridoPorcentaje: _isp,
          incrementoSugeridoPesos: _ispe,
          ...restRec
        } = rec;
        return restRec;
      });
    }
  }

  return {
    ...db,
    users: sanitizedUsers,
    emailConfig: sanitizedEmailConfig,
    config: sanitizedConfig,
    empleadosDB: sanitizedEmpleadosDB,
    evaluationRecords: sanitizedEvalRecords,
  };
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string, nowMs?: number): RateLimitResult;
  recordFailure(key: string, nowMs?: number): RateLimitResult;
  consume(key: string, nowMs?: number): RateLimitResult;
  reset(key: string): void;
}

export function createRateLimiter(opts: { windowMs: number; maxAttempts: number }): RateLimiter {
  // shortcut: almacenamiento en memoria por proceso; migrar a Redis solo si escalas a múltiples instancias PM2 en cluster
  const store = new Map<string, { count: number; resetAt: number }>();

  const prune = (now: number) => {
    if (store.size < 500) return;
    for (const [k, v] of store.entries()) {
      if (v.resetAt <= now) store.delete(k);
    }
  };

  const check = (key: string, nowMs = Date.now()): RateLimitResult => {
    const entry = store.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      if (entry) store.delete(key);
      return { allowed: true, remaining: opts.maxAttempts, retryAfterSec: 0 };
    }
    const remaining = Math.max(0, opts.maxAttempts - entry.count);
    const allowed = entry.count < opts.maxAttempts;
    return {
      allowed,
      remaining,
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)),
    };
  };

  const recordFailure = (key: string, nowMs = Date.now()): RateLimitResult => {
    prune(nowMs);
    const entry = store.get(key);
    if (!entry || entry.resetAt <= nowMs) {
      const next = { count: 1, resetAt: nowMs + opts.windowMs };
      store.set(key, next);
      const allowed = next.count < opts.maxAttempts;
      return {
        allowed,
        remaining: Math.max(0, opts.maxAttempts - next.count),
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(opts.windowMs / 1000)),
      };
    }
    entry.count += 1;
    const allowed = entry.count < opts.maxAttempts;
    return {
      allowed,
      remaining: Math.max(0, opts.maxAttempts - entry.count),
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)),
    };
  };

  const consume = (key: string, nowMs = Date.now()): RateLimitResult => {
    const current = check(key, nowMs);
    if (!current.allowed) return current;
    recordFailure(key, nowMs);
    return {
      allowed: true,
      remaining: Math.max(0, current.remaining - 1),
      retryAfterSec: 0,
    };
  };

  const reset = (key: string) => {
    store.delete(key);
  };

  return { check, recordFailure, consume, reset };
}

export function getClientIp(req: {
  ip?: string;
  headers?: Record<string, any>;
  socket?: { remoteAddress?: string };
}): string {
  // Preferir req.ip (resuelto por Express usando `trust proxy`), evitando confiar ciegamente en X-Forwarded-For del cliente
  const expressIp = String(req.ip || '').trim();
  if (expressIp) return expressIp;
  return String(req.socket?.remoteAddress || 'unknown').trim();
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isAdminAccount(user: Record<string, any> | null | undefined): boolean {
  if (!user || typeof user !== 'object') return false;
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  if (Array.isArray(user.roles)) {
    return user.roles.some((r: unknown) => String(r || '').toLowerCase() === 'admin');
  }
  return false;
}

/**
 * Evita escalada de privilegios RH -> Admin en /api/portal/sync:
 * - Si el actor es admin estricto, permite gestionar todos los usuarios.
 * - Si el actor es RH (no admin), las cuentas admin existentes se preservan intactas
 *   (no puede editarlas, borrarlas ni cambiarles contraseña/2FA/roles) y ninguna cuenta
 *   no-admin puede recibir role='admin' ni 'admin' dentro de roles[].
 */
export function sanitizeUsersForActorRole(
  incomingUsers: any[],
  existingUsers: any[],
  isStrictAdmin: boolean
): any[] {
  if (isStrictAdmin) return incomingUsers;

  const existingAdminById = new Map<string, any>();
  for (const u of existingUsers) {
    if (u && typeof u === 'object' && isAdminAccount(u)) {
      const id = String(u.id || '').trim();
      if (id) existingAdminById.set(id, u);
    }
  }

  const seenAdminIds = new Set<string>();
  const result = incomingUsers.map((u: any) => {
    if (!u || typeof u !== 'object') return u;
    const id = String(u.id || '').trim();
    if (id && existingAdminById.has(id)) {
      seenAdminIds.add(id);
      return existingAdminById.get(id);
    }
    const next: Record<string, any> = { ...u };
    if (String(next.role || '').toLowerCase() === 'admin') {
      next.role = 'rh';
    }
    if (Array.isArray(next.roles)) {
      next.roles = next.roles.filter((r: unknown) => String(r || '').toLowerCase() !== 'admin');
      if (next.roles.length === 0) {
        next.roles = [next.role || 'rh'];
      }
    }
    return next;
  });

  // Asegurar que RH no pueda eliminar cuentas admin omitiéndolas del arreglo
  for (const [adminId, adminObj] of existingAdminById.entries()) {
    if (!seenAdminIds.has(adminId)) {
      result.unshift(adminObj);
    }
  }

  return result;
}


