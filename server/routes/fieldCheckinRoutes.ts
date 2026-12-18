import crypto from 'node:crypto';
import type { ServerFieldCheckinSession, ServerRouteContext } from './types';
import { calculateDistanceMeters } from '../../src/utils/geofence';
import { createRateLimiter, getClientIp } from '../../src/services/serverSecurity';
import { safeErrorMessage, validateFieldCheckinEvidence } from '../../src/services/serverValidation';

export function registerFieldCheckinRoutes(ctx: ServerRouteContext): void {
  const {
    app,
    requireAuth,
    requireAdminOrRh,
    readDatabase,
    writeDatabase,
    broadcastRealtimeEvent,
    fieldCheckinTokens,
  } = ctx;

  const publicFieldLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, maxAttempts: 30 });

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

  app.post('/api/field-checkin/token', requireAdminOrRh, (req, res) => {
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
        requireLocation: body.requireLocation !== false,
        requirePhoto: body.requirePhoto !== false,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
        used: false,
      };
      fieldCheckinTokens.set(token, session);

      return res.json({ ok: true, session });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error al generar token.') });
    }
  });

  app.get('/api/field-checkin/token/:token', (req, res) => {
    const rate = publicFieldLimiter.consume(`fc-token:${getClientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'Demasiadas solicitudes. Intenta de nuevo en unos minutos.' });
    }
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

  app.get('/api/field-checkin/records', requireAuth, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any> | undefined;
    const role = String(authUser?.role || '').toLowerCase();
    const db = readDatabase();
    const allRecords = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
    if (role === 'admin' || role === 'rh') {
      return res.json({ ok: true, records: allRecords });
    }
    const allowedSupervisors = new Set<string>(
      [
        authUser?.supervisorName,
        authUser?.name,
        ...(Array.isArray(authUser?.assignedLists) ? authUser.assignedLists : []),
      ]
        .filter(Boolean)
        .map((s: any) => String(s).trim().toUpperCase())
    );
    const records = allRecords.filter((r: any) =>
      allowedSupervisors.has(String(r?.supervisor || '').trim().toUpperCase())
    );
    return res.json({ ok: true, records });
  });

  const ALLOWED_PHOTO_DATA_URI = /^data:image\/(jpeg|jpg|png|webp);base64,/i;
  const MAX_PHOTO_BASE64_CHARS = 2_000_000; // ~1.5 MB en base64

  app.post(
    '/api/field-checkin/submit',
    (req, res, next) => {
      if (req.body?.source === 'whatsapp_simulator') {
        return requireAdminOrRh(req, res, next);
      }
      const rate = publicFieldLimiter.consume(`fc-submit:${getClientIp(req)}`);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ ok: false, error: 'Demasiados envíos de checada. Espera un momento.' });
      }
      return next();
    },
    (req, res) => {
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
      let activeSession: ServerFieldCheckinSession | undefined;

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
        activeSession = session;
        employeeId = session.employeeId;
        employeeName = session.employeeName;
        supervisor = session.supervisor;
        puesto = session.puesto;
        tipo = session.tipo;
      }

      if (!employeeName) {
        return res.status(400).json({ ok: false, error: 'Falta el nombre del promotor.' });
      }

      const lat = typeof body.latitude === 'number' && Number.isFinite(body.latitude) ? body.latitude : null;
      const lng = typeof body.longitude === 'number' && Number.isFinite(body.longitude) ? body.longitude : null;
      const accuracyMeters =
        typeof body.accuracyMeters === 'number' && Number.isFinite(body.accuracyMeters)
          ? Math.round(body.accuracyMeters)
          : null;

      if (typeof body.photoBase64 === 'string' && body.photoBase64.trim()) {
        if (!ALLOWED_PHOTO_DATA_URI.test(body.photoBase64)) {
          return res.status(400).json({
            ok: false,
            error: 'Formato de fotografía no permitido. Usa únicamente imagen JPEG, PNG o WebP.',
          });
        }
        if (body.photoBase64.length > MAX_PHOTO_BASE64_CHARS) {
          return res.status(400).json({
            ok: false,
            error: 'La fotografía excede el tamaño máximo permitido (1.5 MB).',
          });
        }
      }
      const photoBase64 =
        typeof body.photoBase64 === 'string' &&
        ALLOWED_PHOTO_DATA_URI.test(body.photoBase64) &&
        body.photoBase64.length <= MAX_PHOTO_BASE64_CHARS
          ? body.photoBase64
          : undefined;

      const evidenceCheck = validateFieldCheckinEvidence({
        latitude: lat,
        longitude: lng,
        accuracyMeters,
        photoBase64,
        requireLocation: Boolean(activeSession?.requireLocation || activeSession?.geofence),
        requirePhoto: Boolean(activeSession?.requirePhoto),
      });
      if (!evidenceCheck.ok) {
        return res.status(400).json({ ok: false, error: evidenceCheck.error });
      }

      let geofenceDistanceMeters: number | null = null;
      let geofenceName: string | undefined;

      // Validar requisitos obligatorios (GPS, Foto y Geocerca) ANTES de consumir el token
      if (activeSession) {
        const mustHaveLocation = Boolean(activeSession.requireLocation || activeSession.geofence);
        const mustHavePhoto = Boolean(activeSession.requirePhoto);

        if (mustHaveLocation && (lat === null || lng === null)) {
          return res.status(400).json({
            ok: false,
            error: 'Tu perfil requiere ubicación GPS obligatoria. Activa el GPS en tu celular y vuelve a intentarlo.',
          });
        }

        if (mustHavePhoto && !photoBase64) {
          return res.status(400).json({
            ok: false,
            error: 'Tu perfil requiere fotografía (selfie) obligatoria para registrar tu checada.',
          });
        }

        if (activeSession.geofence && lat !== null && lng !== null) {
          const dist = Math.round(
            calculateDistanceMeters(
              lat,
              lng,
              activeSession.geofence.latitude,
              activeSession.geofence.longitude
            )
          );
          geofenceDistanceMeters = dist;
          geofenceName = activeSession.geofence.name;
          if (dist > activeSession.geofence.radiusMeters) {
            return res.status(403).json({
              ok: false,
              error: `Estás fuera de la geocerca autorizada "${activeSession.geofence.name}" (distancia: ${dist} m · máximo permitido: ${activeSession.geofence.radiusMeters} m).`,
            });
          }
        }

        activeSession.used = true;
        fieldCheckinTokens.set(token, activeSession);
      }

      const now = new Date();
      const serverIsoDate = now.toISOString().slice(0, 10);
      // Evitar manipulación de fecha: aceptar isoDate del dispositivo solo dentro de ±1 día respecto al servidor
      let isoDate = serverIsoDate;
      if (typeof body.isoDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.isoDate)) {
        const diffDays = Math.abs(
          (new Date(`${body.isoDate}T12:00:00Z`).getTime() - new Date(`${serverIsoDate}T12:00:00Z`).getTime()) /
            86_400_000
        );
        if (Number.isFinite(diffDays) && diffDays <= 1) {
          isoDate = body.isoDate;
        }
      }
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
        latitude: lat,
        longitude: lng,
        accuracyMeters,
        puntoVenta: String(body.puntoVenta || geofenceName || 'Punto de Venta en Campo').trim(),
        geofenceName,
        geofenceDistanceMeters,
        notas: body.notas ? String(body.notas).trim() : undefined,
        photoBase64,
        clientIp: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
        source,
        injectedToPayroll: true,
      };

      const db = readDatabase();
      const prev = Array.isArray(db.fieldCheckins) ? db.fieldCheckins : [];
      const next = [record, ...prev].slice(0, 500);

      // Inyección automática al histórico (eventosDB) para que aparezca de inmediato en Nómina y Consulta de Asistencias
      const normEmpId = /^\d+$/.test(record.employeeId)
        ? record.employeeId.padStart(5, '0')
        : record.employeeId.trim().toUpperCase();
      const currentEventos = (db.eventosDB && typeof db.eventosDB === 'object' ? db.eventosDB : {}) as Record<string, Record<string, any>>;
      const empDays = { ...(currentEventos[normEmpId] || {}) };
      const prevDay = empDays[isoDate] || {
        entradas: {},
        salidas: {},
        rstHoras: [],
        registrosCrudos: [],
        isRST: false,
        ret: false,
        todas: [],
      };
      const nextEntradas: Record<string, string[]> = { ...(prevDay.entradas || {}) };
      const nextSalidas: Record<string, string[]> = { ...(prevDay.salidas || {}) };
      if (tipo === 'salida') {
        const list = Array.isArray(nextSalidas['WA']) ? [...nextSalidas['WA']] : [];
        if (!list.includes(hora)) list.push(hora);
        nextSalidas['WA'] = list.sort();
      } else {
        const list = Array.isArray(nextEntradas['WA']) ? [...nextEntradas['WA']] : [];
        if (!list.includes(hora)) list.push(hora);
        nextEntradas['WA'] = list.sort();
      }
      const todasSet = new Set<string>(Array.isArray(prevDay.todas) ? prevDay.todas : []);
      todasSet.add(hora);
      const nextCrudos = Array.isArray(prevDay.registrosCrudos) ? [...prevDay.registrosCrudos] : [];
      if (!nextCrudos.some((c: any) => c?.hora === hora && c?.codigo === (tipo === 'salida' ? 'WA_SAL' : 'WA_ENT'))) {
        nextCrudos.push({
          hora,
          tipo: tipo === 'salida' ? 'Salida (WhatsApp GPS)' : 'Entrada (WhatsApp GPS)',
          codigo: tipo === 'salida' ? 'WA_SAL' : 'WA_ENT',
          esEntrada: tipo === 'entrada',
          esSalida: tipo === 'salida',
        });
      }
      empDays[isoDate] = {
        ...prevDay,
        entradas: nextEntradas,
        salidas: nextSalidas,
        todas: Array.from(todasSet).sort(),
        registrosCrudos: nextCrudos,
      };
      const nextEventosDB = {
        ...currentEventos,
        [normEmpId]: empDays,
      };

      writeDatabase({ fieldCheckins: next, eventosDB: nextEventosDB });

      broadcastRealtimeEvent({
        type: 'field_checkin_update',
        records: next,
        latestRecord: record,
      });

      return res.json({ ok: true, record, records: next });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error al registrar checada.') });
    }
  });

  app.post('/api/field-checkin/records/:id/mark-injected', requireAdminOrRh, (req, res) => {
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
}
