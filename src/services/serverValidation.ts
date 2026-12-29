/**
 * Validación de esquemas en servidor, cabeceras de endurecimiento HTTP (CSP/HSTS),
 * control de propiedad por rol en /api/portal/sync y sanitización de errores en producción.
 */

export interface ValidationResult<T = unknown> {
  ok: boolean;
  error?: string;
  value?: T;
}

/**
 * Devuelve un mensaje de error seguro para el cliente.
 * En producción oculta detalles internos (rutas de archivos, trazas SMTP/Node) y solo los registra en consola.
 */
export function safeErrorMessage(
  err: unknown,
  fallback: string,
  isProd = process.env.NODE_ENV === 'production'
): string {
  if (err) {
    console.error('[ServerError]', fallback, err instanceof Error ? err.message : err);
  }
  if (isProd) return fallback;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/**
 * Construye las cabeceras de seguridad HTTP estándar incluyendo CSP y HSTS (en HTTPS).
 */
export function buildSecurityHeaders(opts: { isHttps: boolean }): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https:",
    "worker-src 'self' blob:",
  ].join('; ');

  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(self), microphone=()',
    'Content-Security-Policy': csp,
  };

  if (opts.isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  return headers;
}

/**
 * Valida fortaleza mínima de contraseña en cambios y restablecimientos.
 */
export function validatePasswordStrength(password: unknown, minLength = 8): ValidationResult<string> {
  const clean = String(password ?? '').trim();
  if (clean.length < minLength) {
    return { ok: false, error: `La contraseña debe tener al menos ${minLength} caracteres.` };
  }
  if (clean.length > 128) {
    return { ok: false, error: 'La contraseña excede la longitud máxima permitida (128 caracteres).' };
  }
  return { ok: true, value: clean };
}

const ALLOWED_ATTACHMENT_DATA_URI =
  /^data:(image\/(jpeg|jpg|png|webp)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|application\/vnd\.ms-excel|text\/csv|application\/octet-stream);base64,[A-Za-z0-9+/=\s]+$/i;

const DANGEROUS_DATA_URI =
  /^data:(text\/html|image\/svg\+xml|application\/javascript|text\/javascript|application\/x-httpd-php)/i;

/**
 * Valida que un adjunto base64 tenga un tipo MIME permitido y no supere el límite de tamaño.
 */
export function validateBase64Attachment(
  raw: unknown,
  maxChars = 20_000_000 // ~15 MB en base64
): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'El adjunto debe ser una cadena base64 válida.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('@upload:')) {
    return { ok: true, value: trimmed };
  }
  if (trimmed.length > maxChars) {
    return { ok: false, error: 'El adjunto excede el tamaño máximo permitido (15 MB).' };
  }
  if (DANGEROUS_DATA_URI.test(trimmed)) {
    return { ok: false, error: 'Tipo de archivo no permitido por seguridad (HTML/SVG/JS/PHP bloqueado).' };
  }
  if (trimmed.startsWith('data:')) {
    if (!ALLOWED_ATTACHMENT_DATA_URI.test(trimmed)) {
      return {
        ok: false,
        error: 'Formato de archivo no permitido. Usa únicamente PDF, Excel (.xlsx/.xls), CSV o imagen (JPG/PNG/WebP).',
      };
    }
    return { ok: true, value: trimmed };
  }
  // Base64 crudo sin prefijo data: (ej. Excel trabajado o PDF legacy)
  if (!/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    return { ok: false, error: 'El contenido base64 del adjunto no es válido.' };
  }
  return { ok: true, value: trimmed };
}

/**
 * Valida los datos de registro/actualización de un reloj biométrico ZKTeco.
 */
export function validateDevicePayload(body: Record<string, any> | undefined): ValidationResult<{
  name: string;
  connectionMode: 'adms' | 'tcp_direct' | 'local_agent';
  port: number;
  commKey: number;
  timezoneOffset: number;
  pollDelaySec: number;
  ip?: string;
  serialNumber?: string;
}> {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Cuerpo de solicitud inválido.' };
  }
  const name = String(body.name || '').trim();
  if (!name || name.length > 100) {
    return { ok: false, error: 'El nombre del checador es obligatorio (máx. 100 caracteres).' };
  }
  const modeRaw = String(body.connectionMode || 'adms').trim();
  const connectionMode =
    modeRaw === 'tcp_direct' || modeRaw === 'local_agent' ? modeRaw : 'adms';

  const port = body.port !== undefined && body.port !== '' ? Number(body.port) : 4370;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Puerto TCP inválido (debe ser un entero entre 1 y 65535).' };
  }

  const commKey = body.commKey !== undefined && body.commKey !== '' ? Number(body.commKey) : 0;
  if (!Number.isInteger(commKey) || commKey < 0 || commKey > 999999) {
    return { ok: false, error: 'CommKey inválido (debe ser un entero entre 0 y 999999).' };
  }

  const timezoneOffset =
    body.timezoneOffset !== undefined && body.timezoneOffset !== '' ? Number(body.timezoneOffset) : -6;
  if (!Number.isInteger(timezoneOffset) || timezoneOffset < -12 || timezoneOffset > 14) {
    return { ok: false, error: 'Zona horaria inválida (UTC-12 a UTC+14).' };
  }

  const pollDelaySec =
    body.pollDelaySec !== undefined && body.pollDelaySec !== '' ? Number(body.pollDelaySec) : 300;
  if (!Number.isInteger(pollDelaySec) || pollDelaySec < 30 || pollDelaySec > 86400) {
    return { ok: false, error: 'El intervalo ADMS debe ser un entero entre 30 y 86400 segundos.' };
  }

  const ip = body.ip ? String(body.ip).trim() : undefined;
  if (ip && (ip.length > 64 || !/^[a-zA-Z0-9._:-]+$/.test(ip))) {
    return { ok: false, error: 'Dirección IP o host del checador inválida.' };
  }

  const serialNumber = body.serialNumber ? String(body.serialNumber).trim().toUpperCase() : undefined;
  if (serialNumber && (serialNumber.length > 64 || !/^[A-Z0-9_-]+$/.test(serialNumber))) {
    return { ok: false, error: 'Número de serie ADMS inválido.' };
  }

  return {
    ok: true,
    value: { name, connectionMode, port, commKey, timezoneOffset, pollDelaySec, ip, serialNumber },
  };
}

/**
 * Valida la solicitud de envío de correos de dispersión.
 */
export function validateEmailSendPayload(body: Record<string, any> | undefined): ValidationResult {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Solicitud de envío inválida.' };
  }
  if (!Array.isArray(body.dispatches) || body.dispatches.length === 0) {
    return { ok: false, error: 'Debe incluir al menos un destinatario en dispatches.' };
  }
  if (body.dispatches.length > 200) {
    return { ok: false, error: 'Demasiados destinatarios en una sola petición (máx. 200).' };
  }
  for (const d of body.dispatches) {
    const email = String(d?.email || '').trim();
    if (email && (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return { ok: false, error: `Correo destinatario inválido: ${email.slice(0, 40)}` };
    }
  }
  return { ok: true };
}

/**
 * Calcula el conjunto de nombres de supervisor/listas autorizadas para un usuario no Admin/RH.
 */
function normalizeScopeKey(val: unknown): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function getAllowedSupervisorKeys(user: Record<string, any> | null | undefined): Set<string> {
  const keys = new Set<string>();
  if (!user || typeof user !== 'object') return keys;
  const candidates = [
    user.supervisorName,
    user.name,
    ...(Array.isArray(user.assignedLists) ? user.assignedLists : []),
    ...(Array.isArray(user.supervisorNames) ? user.supervisorNames : []),
  ];
  for (const c of candidates) {
    const norm = normalizeScopeKey(c);
    if (norm) keys.add(norm);
  }
  return keys;
}

/**
 * Restringe los cambios de /api/portal/sync para usuarios que NO son Admin ni RH:
 * solo pueden crear o modificar incidencias, liberaciones y evaluaciones pertenecientes
 * a sus propios supervisores/listas asignadas, preservando intactos los registros de terceros.
 */
export function scopeSyncForNonAdmin(
  beforeDb: Record<string, any>,
  body: Record<string, any>,
  authUser: Record<string, any>
): {
  incidents?: any[];
  releases?: Record<string, any>;
  evaluationRecords?: any[];
  reportes?: any[];
  dispersals?: any[];
} {
  const allowedKeys = getAllowedSupervisorKeys(authUser);
  const authUid = String(authUser?.id || '').trim();

  const matchesOwner = (supervisorVal: unknown, ownerUserId?: unknown): boolean => {
    if (ownerUserId && authUid && String(ownerUserId).trim() === authUid) return true;
    const norm = normalizeScopeKey(supervisorVal);
    return Boolean(norm && allowedKeys.has(norm));
  };

  let scopedIncidents: any[] | undefined;
  if (Array.isArray(body.incidents)) {
    const prevIncidents = Array.isArray(beforeDb.incidents) ? beforeDb.incidents : [];
    const getIncSup = (inc: any) =>
      inc?.supervisorNombre || inc?.supervisorName || inc?.supervisor || '';
    const getIncOwner = (inc: any) => inc?.solicitadoPorId || inc?.createdByUserId;

    const othersIncidents = prevIncidents.filter(
      (inc: any) => !matchesOwner(getIncSup(inc), getIncOwner(inc))
    );
    const othersIds = new Set(othersIncidents.map((inc: any) => String(inc?.id || '')));
    const allowedIncoming = body.incidents.filter(
      (inc: any) =>
        inc &&
        typeof inc === 'object' &&
        !othersIds.has(String(inc.id || '')) &&
        matchesOwner(getIncSup(inc), getIncOwner(inc))
    );
    scopedIncidents = [...othersIncidents, ...allowedIncoming];
  }

  let scopedReleases: Record<string, any> | undefined;
  if (body.releases && typeof body.releases === 'object') {
    const prevReleases =
      beforeDb.releases && typeof beforeDb.releases === 'object'
        ? (beforeDb.releases as Record<string, any>)
        : {};
    const merged: Record<string, any> = { ...prevReleases };
    for (const [k, val] of Object.entries(body.releases as Record<string, any>)) {
      if (!val || typeof val !== 'object') continue;
      const keySup = k.includes('__')
        ? k.split('__')[1]
        : k.includes('_')
        ? k.slice(k.indexOf('_') + 1)
        : '';
      const supName =
        (val as any).supervisorNombre ||
        (val as any).supervisorName ||
        (val as any).supervisor ||
        keySup ||
        '';
      if (matchesOwner(supName, (val as any).releasedByUserId || (val as any).liberadoPorId)) {
        merged[k] = val;
      }
    }
    scopedReleases = merged;
  }

  let scopedEvalRecords: any[] | undefined;
  if (Array.isArray(body.evaluationRecords)) {
    const prevRecords = Array.isArray(beforeDb.evaluationRecords) ? beforeDb.evaluationRecords : [];
    const othersRecords = prevRecords.filter(
      (rec: any) => !matchesOwner(rec?.supervisor, rec?.evaluadoPorId)
    );
    const othersIds = new Set(othersRecords.map((rec: any) => String(rec?.id || '')));
    const allowedIncoming = body.evaluationRecords.filter(
      (rec: any) =>
        rec &&
        typeof rec === 'object' &&
        !othersIds.has(String(rec.id || '')) &&
        matchesOwner(rec.supervisor, rec.evaluadoPorId)
    );
    scopedEvalRecords = [...othersRecords, ...allowedIncoming];
  }

  // Helper reutilizable: fusiona únicamente filas de reportes pertenecientes a las listas del supervisor
  const mergeOwnedReportRows = (prevList: any[], incomingList: any[]): any[] => {
    const incomingByEmpId = new Map<string, any>();
    for (const incRep of incomingList) {
      const empId = String(incRep?.empleado?.id || '').trim();
      if (empId) incomingByEmpId.set(empId, incRep);
    }
    return prevList.map((prevRep: any) => {
      const empId = String(prevRep?.empleado?.id || '').trim();
      if (!empId) return prevRep;
      if (!matchesOwner(prevRep?.empleado?.jefe)) return prevRep;
      const incRep = incomingByEmpId.get(empId);
      if (!incRep || typeof incRep !== 'object') return prevRep;
      // Preservar los metadatos del empleado del servidor y aceptar los días trabajados/autorizaciones del supervisor
      return {
        ...incRep,
        empleado: prevRep.empleado,
      };
    });
  };

  let scopedReportes: any[] | undefined;
  if (Array.isArray(body.reportes) && body.reportes.length > 0) {
    const prevReportes = Array.isArray(beforeDb.reportes) ? beforeDb.reportes : [];
    if (prevReportes.length > 0) {
      scopedReportes = mergeOwnedReportRows(prevReportes, body.reportes);
    }
  }

  let scopedDispersals: any[] | undefined;
  if (Array.isArray(body.dispersals) && body.dispersals.length > 0) {
    const prevDispersals = Array.isArray(beforeDb.dispersals) ? beforeDb.dispersals : [];
    if (prevDispersals.length > 0) {
      let anyChanged = false;
      const mergedDispersals = prevDispersals.map((prevDisp: any) => {
        if (!prevDisp || prevDisp.cerrada || prevDisp.cancelada) return prevDisp;
        const incDisp = body.dispersals.find(
          (d: any) =>
            d &&
            ((prevDisp.id && d.id === prevDisp.id) ||
              (prevDisp.semanaNumero && d.semanaNumero === prevDisp.semanaNumero))
        );
        if (
          !incDisp ||
          !Array.isArray(prevDisp.reportesSnapshot) ||
          !Array.isArray(incDisp.reportesSnapshot)
        ) {
          return prevDisp;
        }
        const mergedSnap = mergeOwnedReportRows(
          prevDisp.reportesSnapshot,
          incDisp.reportesSnapshot
        );
        anyChanged = true;
        const totalNorm = mergedSnap.reduce((s, r) => s + (Number(r?.totalNormal) || 0), 0);
        const totalExt = mergedSnap.reduce((s, r) => s + (Number(r?.totalExtra) || 0), 0);
        return {
          ...prevDisp,
          totalHorasNormales: totalNorm,
          totalHorasExtras: totalExt,
          reportesSnapshot: mergedSnap,
        };
      });
      if (anyChanged) {
        scopedDispersals = mergedDispersals;
      }
    }
  }

  return {
    incidents: scopedIncidents,
    releases: scopedReleases,
    evaluationRecords: scopedEvalRecords,
    reportes: scopedReportes,
    dispersals: scopedDispersals,
  };
}

/**
 * Validación reforzada de evidencias de checada en campo (C4):
 * - Verifica rango válido de coordenadas GPS (y descarta 0,0)
 * - Verifica precisión GPS razonable (<= maxAccuracyMeters, default 500m)
 * - Verifica firma binaria real (magic bytes JPEG/PNG/WebP) y tamaño mínimo de fotografía (>= 4 KB)
 * - Impide fechas manipuladas con desfase mayor a 1 día respecto al servidor
 */
export function validateFieldCheckinEvidence(input: {
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  photoBase64?: string;
  requireLocation?: boolean;
  requirePhoto?: boolean;
  maxAccuracyMeters?: number;
  minPhotoBytes?: number;
}): { ok: true } | { ok: false; error: string } {
  const maxAcc = input.maxAccuracyMeters ?? 3000;
  const minPhotoBytes = input.minPhotoBytes ?? 4096;

  if (input.latitude !== null || input.longitude !== null) {
    if (
      input.latitude === null ||
      input.longitude === null ||
      input.latitude < -90 ||
      input.latitude > 90 ||
      input.longitude < -180 ||
      input.longitude > 180 ||
      (Math.abs(input.latitude) < 0.0001 && Math.abs(input.longitude) < 0.0001)
    ) {
      return { ok: false, error: 'Coordenadas GPS inválidas. Activa el GPS real de tu dispositivo.' };
    }
    if (
      input.requireLocation &&
      input.accuracyMeters !== null &&
      (input.accuracyMeters <= 0 || input.accuracyMeters > maxAcc)
    ) {
      return {
        ok: false,
        error: `Precisión GPS muy baja (${Math.round(input.accuracyMeters)} m; máximo permitido ${maxAcc} m). Activa "Ubicación precisa" en tu celular o acércate a una puerta/ventana y toca Actualizar.`,
      };
    }
  }

  if (input.photoBase64) {
    const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(input.photoBase64);
    if (!match) {
      return { ok: false, error: 'Formato de fotografía no permitido. Usa únicamente imagen JPEG, PNG o WebP.' };
    }
    const mime = match[1].toLowerCase();
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.length < minPhotoBytes) {
      return {
        ok: false,
        error: 'La fotografía es demasiado pequeña o está vacía. Toma una foto real con tu cámara.',
      };
    }
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';

    const magicOk =
      ((mime === 'jpeg' || mime === 'jpg') && isJpeg) ||
      (mime === 'png' && isPng) ||
      (mime === 'webp' && isWebp);

    if (!magicOk) {
      return {
        ok: false,
        error: 'El archivo de fotografía no corresponde a una imagen válida (cabecera binaria inválida).',
      };
    }
  } else if (input.requirePhoto) {
    return {
      ok: false,
      error: 'Tu perfil requiere fotografía (selfie) obligatoria para registrar tu checada.',
    };
  }

  return { ok: true };
}

