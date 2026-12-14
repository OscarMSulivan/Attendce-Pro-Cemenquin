import fs from 'node:fs';
import crypto from 'node:crypto';
import { getClientIp, verifyMetaWebhookSignature } from '../../src/services/serverSecurity';
import type { GeofenceConfig } from '../../src/utils/geofence';
import { enqueueMysqlWrite, syncWhatsappConfigToMysql } from '../db/mysqlStore';
import type { ServerRouteContext } from './types';

export function registerWhatsappRoutes(ctx: ServerRouteContext): void {
  const {
    app,
    requireAdminOrRh,
    readDatabase,
    ensureDataDir,
    recordAudit,
    fieldCheckinTokens,
    persistentBackupDir: PERSISTENT_BACKUP_DIR,
    whatsappBotFile: WHATSAPP_BOT_FILE,
    persistentBackupWhatsappFile: PERSISTENT_BACKUP_WHATSAPP_FILE,
    mysqlPool,
    initialWhatsappConfig,
  } = ctx;

  const cleanupExpiredFieldTokens = () => {
    const now = Date.now();
    for (const [k, v] of fieldCheckinTokens.entries()) {
      if (new Date(v.expiresAt).getTime() < now) fieldCheckinTokens.delete(k);
    }
  };

  // ============================================================================
  // BOT REAL DE WHATSAPP (META WHATSAPP CLOUD API — WEBHOOK + CONFIGURACIÓN)
  // ============================================================================

  interface WhatsAppPhoneBinding {
    empleadoId: string;
    nombre: string;
    supervisor: string;
    puesto?: string;
    requireLocation?: boolean;
    requirePhoto?: boolean;
    geofenceId?: string;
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
    geofences: GeofenceConfig[];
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

  let cachedWhatsappConfig: WhatsAppBotConfig | null = null;
  if (mysqlPool && initialWhatsappConfig && typeof initialWhatsappConfig === 'object') {
    cachedWhatsappConfig = {
      enabled: Boolean(initialWhatsappConfig.enabled),
      phoneNumberId: String(initialWhatsappConfig.phoneNumberId || '').trim(),
      accessToken: String(initialWhatsappConfig.accessToken || '').trim(),
      appSecret: String(initialWhatsappConfig.appSecret || '').trim(),
      verifyToken:
        String(initialWhatsappConfig.verifyToken || '').trim() ||
        `cemenqtime_wa_${crypto.randomBytes(6).toString('hex')}`,
      portalUrl: String(initialWhatsappConfig.portalUrl || '').trim(),
      geofences: Array.isArray(initialWhatsappConfig.geofences) ? initialWhatsappConfig.geofences : [],
      phoneBindings:
        initialWhatsappConfig.phoneBindings && typeof initialWhatsappConfig.phoneBindings === 'object'
          ? initialWhatsappConfig.phoneBindings
          : {},
      recentLogs: Array.isArray(initialWhatsappConfig.recentLogs)
        ? initialWhatsappConfig.recentLogs.slice(0, 40)
        : [],
      updatedAt: initialWhatsappConfig.updatedAt || new Date().toISOString(),
    };
  }

  function readWhatsAppBotConfig(): WhatsAppBotConfig {
    if (mysqlPool) {
      if (!cachedWhatsappConfig) {
        cachedWhatsappConfig = {
          enabled: false,
          phoneNumberId: '',
          accessToken: '',
          appSecret: '',
          verifyToken: `cemenqtime_wa_${crypto.randomBytes(6).toString('hex')}`,
          portalUrl: '',
          geofences: [],
          phoneBindings: {},
          recentLogs: [],
          updatedAt: new Date().toISOString(),
        };
        writeWhatsAppBotConfig(cachedWhatsappConfig);
      }
      return cachedWhatsappConfig;
    }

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
              geofences: Array.isArray(parsed.geofences) ? parsed.geofences : [],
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
      geofences: [],
      phoneBindings: {},
      recentLogs: [],
      updatedAt: new Date().toISOString(),
    };
    writeWhatsAppBotConfig(fresh);
    return fresh;
  }

  function writeWhatsAppBotConfig(cfg: WhatsAppBotConfig): void {
    cfg.updatedAt = new Date().toISOString();
    cfg.recentLogs = (cfg.recentLogs || []).slice(0, 40);
    cachedWhatsappConfig = cfg;

    if (mysqlPool) {
      const snapshot = { ...cfg };
      void enqueueMysqlWrite('whatsapp_config', () => syncWhatsappConfigToMysql(mysqlPool, snapshot));
      return;
    }

    ensureDataDir();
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
        signal: AbortSignal.timeout(10_000),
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
      geofences: cfg.geofences || [],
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
        signal: AbortSignal.timeout(10_000),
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

  app.post('/api/whatsapp/geofences', requireAdminOrRh, (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const radiusMeters = Math.max(20, Math.min(50000, Math.round(Number(body.radiusMeters) || 150)));

    if (
      !name ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({
        ok: false,
        error: 'Ingresa nombre, latitud (-90 a 90) y longitud (-180 a 180) válidos para la geocerca.',
      });
    }

    const cfg = readWhatsAppBotConfig();
    const id = String(body.id || '').trim() || `geo_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const geofence: GeofenceConfig = { id, name, latitude, longitude, radiusMeters };
    const idx = cfg.geofences.findIndex(g => g.id === id);
    if (idx !== -1) cfg.geofences[idx] = geofence;
    else cfg.geofences.push(geofence);
    writeWhatsAppBotConfig(cfg);

    const authUser = (req as any).authUser as Record<string, any>;
    recordAudit({
      category: 'whatsapp',
      action: 'whatsapp_geofence_saved',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || ''),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Guardó geocerca "${name}" (${latitude.toFixed(5)}, ${longitude.toFixed(5)}, radio ${radiusMeters}m)`,
    });

    return res.json({ ok: true, geofence, geofences: cfg.geofences });
  });

  app.delete('/api/whatsapp/geofences/:id', requireAdminOrRh, (req, res) => {
    const cfg = readWhatsAppBotConfig();
    cfg.geofences = cfg.geofences.filter(g => g.id !== req.params.id);
    // Quitar referencia de empleados que usaban esa geocerca
    Object.values(cfg.phoneBindings).forEach(b => {
      if (b.geofenceId === req.params.id) b.geofenceId = undefined;
    });
    writeWhatsAppBotConfig(cfg);
    return res.json({ ok: true, geofences: cfg.geofences, phoneBindings: cfg.phoneBindings });
  });

  app.post('/api/whatsapp/bindings', requireAdminOrRh, (req, res) => {
    const body = req.body || {};
    const rawEmpId = String(body.employeeId || '').trim();
    const rawPhone = String(body.phone || '').trim();
    const phoneKey = normalizeWaPhoneKey(rawPhone);

    if (!rawEmpId) {
      return res.status(400).json({ ok: false, error: 'Selecciona un empleado válido.' });
    }
    if (!phoneKey || phoneKey.length < 10) {
      return res.status(400).json({ ok: false, error: 'Ingresa un número de WhatsApp válido (mínimo 10 dígitos).' });
    }

    const paddedEmpId = /^\d+$/.test(rawEmpId) ? rawEmpId.padStart(5, '0') : rawEmpId.toUpperCase();
    const cfg = readWhatsAppBotConfig();

    // Regla estricta 1 Empleado <-> 1 Número de WhatsApp
    const existingForEmp = Object.entries(cfg.phoneBindings).find(
      ([k, b]) => k !== phoneKey && String(b?.empleadoId || '').trim().toUpperCase() === paddedEmpId
    );
    if (existingForEmp) {
      return res.status(409).json({
        ok: false,
        error: `El empleado #${paddedEmpId} ya está vinculado al número ${existingForEmp[0]}. Desvincúlalo primero si deseas cambiar su teléfono.`,
      });
    }
    const existingForPhone = cfg.phoneBindings[phoneKey];
    if (
      existingForPhone &&
      String(existingForPhone.empleadoId || '').trim().toUpperCase() !== paddedEmpId
    ) {
      return res.status(409).json({
        ok: false,
        error: `El número ${phoneKey} ya pertenece a #${existingForPhone.empleadoId} (${existingForPhone.nombre}). Desvincúlalo primero.`,
      });
    }

    const db = readDatabase();
    const empRecord = (db.empleadosDB && (db.empleadosDB[paddedEmpId] || db.empleadosDB[rawEmpId])) as any;
    const nombre = String(body.nombre || empRecord?.nombre || existingForPhone?.nombre || `Empleado #${paddedEmpId}`).trim();
    const supervisor = String(body.supervisor || empRecord?.jefe || existingForPhone?.supervisor || 'GENERAL').trim();
    const geofenceId = body.geofenceId ? String(body.geofenceId).trim() : undefined;

    cfg.phoneBindings[phoneKey] = {
      empleadoId: paddedEmpId,
      nombre,
      supervisor,
      requireLocation: body.requireLocation !== undefined ? Boolean(body.requireLocation) : (existingForPhone?.requireLocation ?? true),
      requirePhoto: body.requirePhoto !== undefined ? Boolean(body.requirePhoto) : (existingForPhone?.requirePhoto ?? true),
      geofenceId: geofenceId || undefined,
      linkedAt: existingForPhone?.linkedAt || new Date().toISOString(),
    };
    writeWhatsAppBotConfig(cfg);

    const authUser = (req as any).authUser as Record<string, any>;
    recordAudit({
      category: 'whatsapp',
      action: existingForPhone ? 'whatsapp_employee_updated' : 'whatsapp_employee_authorized',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || ''),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `${existingForPhone ? 'Actualizó reglas' : 'Dio de alta'} en Checador WhatsApp a #${paddedEmpId} ${nombre} (tel: ${phoneKey}, GPS: ${cfg.phoneBindings[phoneKey].requireLocation ? 'sí' : 'no'}, Foto: ${cfg.phoneBindings[phoneKey].requirePhoto ? 'sí' : 'no'})`,
      meta: { employeeId: paddedEmpId, phoneKey, geofenceId },
    });

    return res.json({ ok: true, phoneBindings: cfg.phoneBindings });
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
    const requireSecret = process.env.NODE_ENV === 'production' && Boolean(cfg.enabled);
    if (webhookSecret || requireSecret) {
      const sigHeader = String(req.headers['x-hub-signature-256'] || '');
      const rawBody = (req as any).rawBody as Buffer | undefined;
      if (!verifyMetaWebhookSignature(rawBody, sigHeader, webhookSecret, { requireSecret })) {
        console.warn('[WhatsAppBot] Firma X-Hub-Signature-256 ausente o inválida; solicitud rechazada.');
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

            // Por seguridad (1 usuario = 1 número), solo RH/Admin puede desvincular desde el portal
            if (binding && (lower === 'cambiar' || lower === 'desvincular')) {
              await sendWhatsAppGraphMessage(
                cfg,
                from,
                {
                  type: 'text',
                  text: {
                    body: '🔒 Por seguridad, tu cuenta está limitada a *1 solo número de WhatsApp*.\n\nSi cambiaste de celular, solicita a RH que desvincule tu número anterior desde CemenQtime.',
                  },
                },
                'Cambio bloqueado: solo RH puede desvincular'
              );
              continue;
            }

            // Si el número NO está vinculado, intentar vincular por Número de Empleado (estrictamente 1 usuario = 1 número)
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
                  const targetEmpId = String(foundEmp.id || padded).trim().toUpperCase();
                  const alreadyBound = Object.entries(cfg.phoneBindings).find(
                    ([k, b]) =>
                      k !== phoneKey &&
                      String(b?.empleadoId || '').trim().toUpperCase() === targetEmpId
                  );

                  if (alreadyBound) {
                    const last4 = alreadyBound[0].slice(-4);
                    await sendWhatsAppGraphMessage(
                      cfg,
                      from,
                      {
                        type: 'text',
                        text: {
                          body: `⛔ El colaborador *#${targetEmpId}* ya está vinculado a otro número de WhatsApp (terminación *••••${last4}*).\n\nPor seguridad solo se permite *1 número por usuario*. Si cambiaste de celular, pide a RH que desvincule tu teléfono anterior.`,
                        },
                      },
                      `Bloqueo 1:1 para #${targetEmpId}`
                    );
                    continue;
                  }

                  cfg.phoneBindings[phoneKey] = {
                    empleadoId: targetEmpId,
                    nombre: String(foundEmp.nombre || `Empleado ${padded}`),
                    supervisor: String(foundEmp.jefe || 'PROMOTORES CAMPO'),
                    puesto: foundEmp.puesto ? String(foundEmp.puesto) : undefined,
                    requireLocation: true,
                    requirePhoto: true,
                    linkedAt: new Date().toISOString(),
                  };
                  writeWhatsAppBotConfig(cfg);
                  await sendCheckinInteractiveButtons(
                    cfg,
                    from,
                    `✅ ¡Hola ${foundEmp.nombre}! Tu WhatsApp quedó vinculado al ID #${targetEmpId}.\n\n¿Qué deseas registrar ahora?`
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
              const assignedGeofence = binding.geofenceId
                ? cfg.geofences.find(g => g.id === binding.geofenceId)
                : undefined;

              fieldCheckinTokens.set(token, {
                token,
                employeeId: binding.empleadoId,
                employeeName: binding.nombre,
                supervisor: binding.supervisor,
                puesto: binding.puesto,
                tipo,
                requireLocation: binding.requireLocation !== false,
                requirePhoto: binding.requirePhoto !== false,
                geofence: assignedGeofence,
                createdAt: new Date(now).toISOString(),
                expiresAt: new Date(now + 30 * 60 * 1000).toISOString(),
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
}
