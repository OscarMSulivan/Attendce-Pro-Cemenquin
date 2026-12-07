import express from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { BiometricDevice, BiometricPunchRecord } from '../../src/types/biometric';
import {
  convertBiometricPunchesToEventsDB,
  fetchZKTecoAttendanceLogs,
  generateLocalSyncAgentScript,
  makeBiometricPunchId,
  normalizeBiometricEmpId,
  parseAdmsAttlogBody,
  testZKTecoTcpConnection,
} from '../../src/services/zkProtocol';
import { getClientIp, isAdminOrRhUser } from '../../src/services/serverSecurity';
import type { ServerRouteContext } from './types';

export function registerBiometricRoutes(ctx: ServerRouteContext): void {
  const {
    app,
    requireAuth,
    requireAdminOrRh,
    ensureDataDir,
    recordAudit,
    persistentBackupDir: PERSISTENT_BACKUP_DIR,
    biometricHubFile: BIOMETRIC_HUB_FILE,
    persistentBackupBiometricFile: PERSISTENT_BACKUP_BIOMETRIC_FILE,
  } = ctx;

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

  // Lector tolerante para cuerpos ADMS de relojes ZKTeco (evita BadRequestError: request aborted de raw-body
  // cuando el firmware del reloj cierra el socket antes de completar Content-Length o usa HTTP/1.0)
  function readAdmsTextBody(req: express.Request, maxBytes = 10 * 1024 * 1024): Promise<string> {
    if (typeof req.body === 'string') return Promise.resolve(req.body);
    return new Promise(resolve => {
      const chunks: Buffer[] = [];
      let total = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks).toString('utf-8'));
      };
      req.on('data', (chunk: Buffer | string) => {
        if (done) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
        if (total + buf.length <= maxBytes) {
          chunks.push(buf);
          total += buf.length;
        }
      });
      req.on('end', finish);
      req.on('aborted', finish);
      req.on('close', finish);
      req.on('error', finish);
    });
  }

  // --- PROTOCOLO ZKTECO ADMS / ICLOCK (HTTP directo desde el reloj) ---
  const ADMS_FORWARD_URL = String(process.env.ADMS_FORWARD_URL || '').trim().replace(/\/+$/, '');

  app.use('/iclock', async (req, res, next) => {
    const ip = getClientIp(req);
    console.log(`[ADMS] ${req.method} ${req.originalUrl} (ip=${ip})`);

    // Modo puente HTTP -> HTTPS (ej. VPS recibe relojes por IP HTTP:80 y reenvía a portal HTTPS)
    if (ADMS_FORWARD_URL && !req.headers['x-cemenq-adms-forwarded']) {
      try {
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const rawBody = hasBody ? await readAdmsTextBody(req, 10 * 1024 * 1024) : undefined;
        const targetUrl = `${ADMS_FORWARD_URL}${req.originalUrl}`;
        const upstream = await fetch(targetUrl, {
          method: req.method,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Cemenq-Adms-Forwarded': '1',
            'X-Forwarded-For': ip,
          },
          body: rawBody,
          signal: AbortSignal.timeout(15_000),
        });
        const upstreamText = await upstream.text();
        console.log(
          `[ADMS-BRIDGE] ${req.method} ${req.originalUrl} -> ${upstream.status} (${upstreamText.length}B)`
        );
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('X-Adms-Bridge', '1');
        return res.status(upstream.status).send(upstreamText);
      } catch (err: any) {
        console.error(`[ADMS-BRIDGE] Error reenviando a ${ADMS_FORWARD_URL}:`, err?.message || err);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(502).send('ERROR\n');
      }
    }

    return next();
  });

  app.get(['/iclock/cdata', '/iclock/cdata.aspx'], (req, res) => {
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
    // Respuesta estándar ADMS (incluye Stamp=0 para firmwares UA860 y ATTLOGStamp=0 para Push v2+)
    return res.send(
      [
        `GET OPTION FROM: ${sn}`,
        'Stamp=0',
        'ATTLOGStamp=0',
        'OpStamp=9999',
        'OPERLOGStamp=9999',
        'PhotoStamp=None',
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

  app.post(['/iclock/cdata', '/iclock/cdata.aspx'], async (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    const table = String(req.query.table || '').trim().toUpperCase();
    const rawBody = await readAdmsTextBody(req, 10 * 1024 * 1024);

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
        `[ADMS] SN=${sn || 'N/A'} table=${table || 'ATTLOG'} bytes=${rawBody.length} leídas=${parsed.length} nuevas=${added}`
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
  });

  app.get(['/iclock/getrequest', '/iclock/getrequest.aspx'], (req, res) => {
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

  app.post(['/iclock/devicecmd', '/iclock/devicecmd.aspx'], async (req, res) => {
    await readAdmsTextBody(req, 2 * 1024 * 1024);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send('OK\n');
  });

  app.all(['/iclock/ping', '/iclock/registry'], async (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    if (sn) {
      admsLastSeenMem.set(sn, new Date().toISOString());
    }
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
}
