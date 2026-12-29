import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  BiometricCloneMode,
  BiometricDevice,
  BiometricMigrationJob,
  BiometricPunchRecord,
  BiometricVaultSnapshot,
} from '../../src/types/biometric';
import {
  convertBiometricPunchesToEventsDB,
  fetchZKTecoAttendanceLogs,
  generateLocalSyncAgentScript,
  getClockPartsForUtcOffset,
  getZKTecoDeviceTime,
  makeBiometricPunchId,
  normalizeBiometricEmpId,
  parseAdmsAttlogBody,
  parseUsbAttlogDat,
  setZKTecoDeviceTime,
  testZKTecoTcpConnection,
} from '../../src/services/zkProtocol';
import {
  buildAdmsFaceUpdateCommand,
  buildAdmsFingerUpdateCommand,
  buildAdmsUserUpdateCommand,
  createEmptyBiometricVault,
  modelSupportsFace,
  normalizeVaultPin,
  parseAdmsDeviceCmdAck,
  parseAdmsOperlogPayload,
} from '../../src/services/zkBiometricVault';
import { getClientIp, isAdminOrRhUser, safeEqualStrings } from '../../src/services/serverSecurity';
import { validateDevicePayload } from '../../src/services/serverValidation';
import {
  enqueueMysqlWrite,
  queryBiometricPunchesSql,
  syncBiometricHubToMysql,
  syncBiometricVaultToMysql,
} from '../db/mysqlStore';
import type { ServerRouteContext } from './types';

export function registerBiometricRoutes(ctx: ServerRouteContext): void {
  const {
    app,
    requireAuth,
    requireAdminOrRh,
    ensureDataDir,
    recordAudit,
    dataDir: DATA_DIR,
    persistentBackupDir: PERSISTENT_BACKUP_DIR,
    biometricHubFile: BIOMETRIC_HUB_FILE,
    persistentBackupBiometricFile: PERSISTENT_BACKUP_BIOMETRIC_FILE,
    mysqlPool,
    initialBiometricHub,
    initialBiometricVault,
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
  let cachedBiometricHub: BiometricHubStore | null = null;
  let cachedBiometricMtimeMs = 0;
  const knownAdmsSerials = new Set<string>();

  // --- BÓVEDA BIOMÉTRICA (USUARIOS, TARJETAS RFID, HUELLAS Y ROSTROS) ---
  const BIOMETRIC_VAULT_FILE = path.join(DATA_DIR, 'biometric_vault.json');
  let cachedBiometricVault: BiometricVaultSnapshot | null = null;
  if (mysqlPool && initialBiometricVault && typeof initialBiometricVault === 'object') {
    cachedBiometricVault = {
      usersByPin:
        initialBiometricVault.usersByPin && typeof initialBiometricVault.usersByPin === 'object'
          ? initialBiometricVault.usersByPin
          : {},
      fingersByKey:
        initialBiometricVault.fingersByKey && typeof initialBiometricVault.fingersByKey === 'object'
          ? initialBiometricVault.fingersByKey
          : {},
      facesByKey:
        initialBiometricVault.facesByKey && typeof initialBiometricVault.facesByKey === 'object'
          ? initialBiometricVault.facesByKey
          : {},
      updatedAt: String(initialBiometricVault.updatedAt || new Date().toISOString()),
    };
  }

  function readBiometricVault(): BiometricVaultSnapshot {
    if (cachedBiometricVault) return cachedBiometricVault;
    if (!mysqlPool) {
      try {
        if (fs.existsSync(BIOMETRIC_VAULT_FILE)) {
          const parsed = JSON.parse(fs.readFileSync(BIOMETRIC_VAULT_FILE, 'utf-8'));
          if (parsed && typeof parsed === 'object') {
            cachedBiometricVault = {
              usersByPin: parsed.usersByPin || {},
              fingersByKey: parsed.fingersByKey || {},
              facesByKey: parsed.facesByKey || {},
              updatedAt: parsed.updatedAt || new Date().toISOString(),
            };
            return cachedBiometricVault;
          }
        }
      } catch {
        // ignore read error
      }
    }
    cachedBiometricVault = createEmptyBiometricVault();
    return cachedBiometricVault;
  }

  function writeBiometricVault(vault: BiometricVaultSnapshot): void {
    vault.updatedAt = new Date().toISOString();
    cachedBiometricVault = vault;
    if (mysqlPool) {
      const snapshot = { ...vault };
      void enqueueMysqlWrite('biometric_vault', () => syncBiometricVaultToMysql(mysqlPool, snapshot));
      return;
    }
    try {
      ensureDataDir();
      const tmp = `${BIOMETRIC_VAULT_FILE}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(vault), 'utf-8');
      fs.renameSync(tmp, BIOMETRIC_VAULT_FILE);
    } catch {
      // ignore local fallback error
    }
  }

  function refreshKnownSerials(store: BiometricHubStore): void {
    knownAdmsSerials.clear();
    for (const d of store.devices) {
      const sn = d.serialNumber?.trim().toUpperCase();
      if (sn) knownAdmsSerials.add(sn);
    }
  }

  if (mysqlPool && initialBiometricHub) {
    cachedBiometricHub = {
      devices: Array.isArray(initialBiometricHub.devices) ? initialBiometricHub.devices : [],
      punches: Array.isArray(initialBiometricHub.punches) ? initialBiometricHub.punches : [],
      agentToken:
        typeof initialBiometricHub.agentToken === 'string' && initialBiometricHub.agentToken.length >= 16
          ? initialBiometricHub.agentToken
          : crypto.randomBytes(24).toString('hex'),
      updatedAt: initialBiometricHub.updatedAt || new Date().toISOString(),
    };
    refreshKnownSerials(cachedBiometricHub);
  }

  function readBiometricHub(): BiometricHubStore {
    if (mysqlPool) {
      if (!cachedBiometricHub) {
        cachedBiometricHub = {
          devices: [],
          punches: [],
          agentToken: crypto.randomBytes(24).toString('hex'),
          updatedAt: new Date().toISOString(),
        };
        writeBiometricHub(cachedBiometricHub);
      }
      return cachedBiometricHub;
    }

    ensureDataDir();
    const candidates = [BIOMETRIC_HUB_FILE, PERSISTENT_BACKUP_BIOMETRIC_FILE];
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          if (cachedBiometricHub && filePath === BIOMETRIC_HUB_FILE && stat.mtimeMs === cachedBiometricMtimeMs) {
            return cachedBiometricHub;
          }
          const raw = fs.readFileSync(filePath, 'utf-8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const loaded: BiometricHubStore = {
              devices: Array.isArray(parsed.devices) ? parsed.devices : [],
              punches: Array.isArray(parsed.punches) ? parsed.punches : [],
              agentToken:
                typeof parsed.agentToken === 'string' && parsed.agentToken.length >= 16
                  ? parsed.agentToken
                  : crypto.randomBytes(24).toString('hex'),
              updatedAt: parsed.updatedAt || new Date().toISOString(),
            };
            cachedBiometricHub = loaded;
            cachedBiometricMtimeMs = stat.mtimeMs;
            refreshKnownSerials(loaded);
            return loaded;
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

  function writeBiometricHub(store: BiometricHubStore, onlyNewPunches?: BiometricPunchRecord[]): void {
    store.updatedAt = new Date().toISOString();
    cachedBiometricHub = store;
    refreshKnownSerials(store);

    if (mysqlPool) {
      const snapshot = {
        devices: [...store.devices],
        punches: onlyNewPunches ? [...onlyNewPunches] : [...store.punches],
        agentToken: store.agentToken,
        updatedAt: store.updatedAt,
      };
      void enqueueMysqlWrite('biometric_hub', () =>
        syncBiometricHubToMysql(mysqlPool, snapshot, onlyNewPunches ? { onlyNewPunches } : undefined)
      );
      return;
    }

    ensureDataDir();
    const payload = JSON.stringify(store);
    const tmp = `${BIOMETRIC_HUB_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, payload, 'utf-8');
    fs.renameSync(tmp, BIOMETRIC_HUB_FILE);
    try {
      cachedBiometricMtimeMs = fs.statSync(BIOMETRIC_HUB_FILE).mtimeMs;
    } catch {
      cachedBiometricMtimeMs = Date.now();
    }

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

  // Rastreo en memoria del último heartbeat ADMS y ventanas de descarga manual (5 min tras clic de admin)
  const admsLastSeenMem = new Map<string, string>();
  const admsManualSyncWindow = new Map<string, number>();
  const DEFAULT_ADMS_TZ = Number.isFinite(Number(process.env.ADMS_TIMEZONE))
    ? Number(process.env.ADMS_TIMEZONE)
    : -6;

  function parseDeviceTimestampToMs(ts: string): number | null {
    const m = ts.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] || 0)
    );
  }

  function computeDriftSeconds(deviceTimestamp: string, timezoneOffset: number): number | undefined {
    const devMs = parseDeviceTimestampToMs(deviceTimestamp);
    if (devMs === null) return undefined;
    const expected = getClockPartsForUtcOffset(timezoneOffset);
    const expMs = parseDeviceTimestampToMs(expected.timestamp);
    if (expMs === null) return undefined;
    return Math.round((devMs - expMs) / 1000);
  }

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
  const ADMS_POLL_DELAY_MANUAL = Math.max(
    30,
    Number.isFinite(Number(process.env.ADMS_POLL_DELAY_SEC))
      ? Number(process.env.ADMS_POLL_DELAY_SEC)
      : 300
  );
  const ADMS_POLL_DELAY_REALTIME = Math.max(
    20,
    Math.min(60, ADMS_POLL_DELAY_MANUAL)
  );

  app.use('/iclock', async (req, res, next) => {
    const ip = getClientIp(req);
    const isRoutinePoll =
      req.method === 'GET' && /^\/iclock\/getrequest(\.aspx)?/i.test(req.path);
    if (!isRoutinePoll) {
      console.log(`[ADMS] ${req.method} ${req.originalUrl} (ip=${ip})`);
    }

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
        if (!isRoutinePoll || upstreamText.trim() !== 'OK') {
          console.log(
            `[ADMS-BRIDGE] ${req.method} ${req.originalUrl} -> ${upstream.status} (${upstreamText.length}B)`
          );
        }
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

  const isAdmsAutoRegisterAllowed = () => process.env.ADMS_ALLOW_AUTO_REGISTER === 'true';

  function resolveAuthorizedAdmsDevice(
    store: BiometricHubStore,
    sn: string
  ): { ok: true; device: BiometricDevice; created: boolean } | { ok: false; reason: string } {
    if (!sn) {
      return { ok: false, reason: 'missing_sn' };
    }
    const existing = store.devices.find(
      d => d.serialNumber && d.serialNumber.trim().toUpperCase() === sn
    );
    if (existing) {
      if (existing.active === false) {
        return { ok: false, reason: 'inactive_device' };
      }
      knownAdmsSerials.add(sn);
      return { ok: true, device: existing, created: false };
    }
    if (isAdmsAutoRegisterAllowed()) {
      const created = touchOrRegisterAdmsDevice(store, sn, 0);
      created.syncMode = 'manual';
      created.timezoneOffset = DEFAULT_ADMS_TZ;
      return { ok: true, device: created, created: true };
    }
    return { ok: false, reason: 'unregistered_sn' };
  }

  app.get(['/iclock/cdata', '/iclock/cdata.aspx'], (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    const store = readBiometricHub();
    const authDev = resolveAuthorizedAdmsDevice(store, sn);
    if (!authDev.ok) {
      console.warn(`[ADMS-BLOCKED] GET /iclock/cdata SN=${sn || 'EMPTY'} reason=${authDev.reason} ip=${getClientIp(req)}`);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send('ERROR: UNREGISTERED DEVICE\n');
    }
    const dev = authDev.device;
    admsLastSeenMem.set(sn, new Date().toISOString());
    if (authDev.created) {
      writeBiometricHub(store);
    }
    const isRealtime = dev?.syncMode === 'realtime';
    const tzOffset = Number.isFinite(Number(dev?.timezoneOffset))
      ? Number(dev?.timezoneOffset)
      : DEFAULT_ADMS_TZ;
    const customDelay = Number(dev?.pollDelaySec);
    const pollDelay =
      Number.isFinite(customDelay) && customDelay >= 30 && customDelay <= 3600
        ? Math.round(customDelay)
        : isRealtime
          ? ADMS_POLL_DELAY_REALTIME
          : ADMS_POLL_DELAY_MANUAL;

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    // En modo 'manual' (por defecto), Realtime=0, Stamp=9999 y Delay=120s reducen >90% el tráfico
    // de /iclock/getrequest hacia el servidor y evitan descargas en vivo no solicitadas.
    return res.send(
      [
        `GET OPTION FROM: ${sn}`,
        isRealtime ? 'Stamp=0' : 'Stamp=9999',
        isRealtime ? 'ATTLOGStamp=0' : 'ATTLOGStamp=9999',
        'OpStamp=9999',
        'OPERLOGStamp=9999',
        'PhotoStamp=None',
        'ATTPHOTOStamp=None',
        'ErrorDelay=60',
        `Delay=${pollDelay}`,
        isRealtime ? 'TransTimes=00:00;14:05' : 'TransTimes=00:00',
        isRealtime ? 'TransInterval=1' : 'TransInterval=9999',
        isRealtime ? 'TransFlag=1111000000' : 'TransFlag=1000000000',
        `TimeZone=${tzOffset}`,
        `Realtime=${isRealtime ? '1' : '0'}`,
        'Encrypt=0',
        '',
      ].join('\n')
    );
  });

  app.post(['/iclock/cdata', '/iclock/cdata.aspx'], async (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    const table = String(req.query.table || '').trim().toUpperCase();
    const store = readBiometricHub();
    const authDev = resolveAuthorizedAdmsDevice(store, sn);
    if (!authDev.ok) {
      console.warn(`[ADMS-BLOCKED] POST /iclock/cdata SN=${sn || 'EMPTY'} table=${table || 'N/A'} reason=${authDev.reason} ip=${getClientIp(req)}`);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send('ERROR: UNREGISTERED DEVICE\n');
    }

    const dev = authDev.device;
    const rawBody = await readAdmsTextBody(req, 10 * 1024 * 1024);

    let added = 0;
    admsLastSeenMem.set(sn, new Date().toISOString());

    if (table === 'ATTLOG' || (!table && rawBody.includes('\t'))) {
      const isRealtime = dev?.syncMode === 'realtime';
      const manualWindowUntil = admsManualSyncWindow.get(sn) || 0;
      const isManualAllowed = Date.now() <= manualWindowUntil;

      if (!isRealtime && !isManualAllowed) {
        console.log(
          `[ADMS] SN=${sn} en modo manual: se omitió envío automático en vivo (${rawBody.length}B). Usa "Descargar checadas" para importar.`
        );
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.send('OK: 0\n');
      }

      const parsed = parseAdmsAttlogBody(rawBody, {
        deviceSn: sn,
        deviceId: dev.id,
        deviceName: dev.name || `ZKTeco ${sn}`,
      });
      added = upsertBiometricPunches(store, parsed);
      touchOrRegisterAdmsDevice(store, sn, added);
      if (added > 0 || authDev.created) {
        writeBiometricHub(store);
      }
      console.log(
        `[ADMS] SN=${sn} table=${table || 'ATTLOG'} bytes=${rawBody.length} leídas=${parsed.length} nuevas=${added}`
      );
    } else if (
      table === 'OPERLOG' ||
      table === 'USERINFO' ||
      table === 'FINGERTMP' ||
      table === 'FACE' ||
      table === 'BIODATA'
    ) {
      const parsed = parseAdmsOperlogPayload(rawBody, sn);
      const totalVaultItems = parsed.users.length + parsed.fingers.length + parsed.faces.length;
      if (totalVaultItems > 0) {
        const vault = readBiometricVault();
        for (const u of parsed.users) {
          const prev = vault.usersByPin[u.pin];
          vault.usersByPin[u.pin] = {
            ...(prev || {}),
            ...u,
            name: u.name || prev?.name || '',
            card: u.card || prev?.card || '',
          };
        }
        for (const f of parsed.fingers) {
          vault.fingersByKey[f.key] = f;
        }
        for (const fc of parsed.faces) {
          vault.facesByKey[fc.key] = fc;
        }
        writeBiometricVault(vault);
        added = totalVaultItems;
        console.log(
          `[ADMS-VAULT] SN=${sn} (${table}): +${parsed.users.length} usuario(s), +${parsed.fingers.length} huella(s), +${parsed.faces.length} rostro(s) guardados en Bóveda.`
        );
      }
    } else if (authDev.created) {
      writeBiometricHub(store);
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send(`OK: ${added}\n`);
  });

  // Cola de comandos remotos ADMS por número de serie (despacho seguro en lotes de 15 comandos por poll)
  const ADMS_CMD_BATCH_SIZE = 15;
  let admsCmdSeq = Math.floor(Date.now() / 1000) % 100000;
  const admsCommandQueue = new Map<string, Array<{ id: number; cmd: string; jobId?: string }>>();
  const migrationJobs: BiometricMigrationJob[] = [];
  const cmdIdToJobId = new Map<number, string>();

  function enqueueAdmsCommands(sn: string, cmds: string[], jobId?: string): number[] {
    const key = sn.trim().toUpperCase();
    const list = admsCommandQueue.get(key) || [];
    const ids: number[] = [];
    for (const cmd of cmds) {
      admsCmdSeq += 1;
      list.push({ id: admsCmdSeq, cmd, jobId });
      ids.push(admsCmdSeq);
      if (jobId) {
        cmdIdToJobId.set(admsCmdSeq, jobId);
      }
    }
    admsCommandQueue.set(key, list);
    return ids;
  }

  app.get(['/iclock/getrequest', '/iclock/getrequest.aspx'], (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    if (!knownAdmsSerials.has(sn)) {
      const store = readBiometricHub();
      const authDev = resolveAuthorizedAdmsDevice(store, sn);
      if (!authDev.ok) {
        console.warn(`[ADMS-BLOCKED] GET /iclock/getrequest SN=${sn || 'EMPTY'} reason=${authDev.reason} ip=${getClientIp(req)}`);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(403).send('ERROR: UNREGISTERED DEVICE\n');
      }
      if (authDev.created) {
        writeBiometricHub(store);
      }
    }
    if (sn) {
      admsLastSeenMem.set(sn, new Date().toISOString());
      const pending = admsCommandQueue.get(sn);
      if (pending && pending.length > 0) {
        const batch = pending.splice(0, ADMS_CMD_BATCH_SIZE);
        if (pending.length === 0) {
          admsCommandQueue.delete(sn);
        } else {
          admsCommandQueue.set(sn, pending);
        }
        for (const item of batch) {
          if (item.jobId) {
            const job = migrationJobs.find(j => j.id === item.jobId);
            if (job && job.status !== 'cancelled') {
              job.status = 'running';
              job.sentCommands += 1;
            }
          }
        }
        const payload = batch.map(c => `C:${c.id}:${c.cmd}`).join('\n') + '\n';
        console.log(
          `[ADMS-CMD] Enviando lote de ${batch.length} comando(s) a SN=${sn} (restantes en cola: ${pending.length})`
        );
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.send(payload);
      }
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send('OK\n');
  });

  app.post(['/iclock/devicecmd', '/iclock/devicecmd.aspx'], async (req, res) => {
    const sn = String(req.query.SN || req.query.sn || '').trim().toUpperCase();
    const body = await readAdmsTextBody(req, 2 * 1024 * 1024);
    if (sn) admsLastSeenMem.set(sn, new Date().toISOString());
    if (body.trim()) {
      console.log(`[ADMS-CMD-ACK] SN=${sn || 'N/A'} -> ${body.trim().slice(0, 200)}`);
      const acks = parseAdmsDeviceCmdAck(body);
      for (const ack of acks) {
        const jobId = cmdIdToJobId.get(ack.id);
        if (jobId) {
          cmdIdToJobId.delete(ack.id);
          const job = migrationJobs.find(j => j.id === jobId);
          if (job && job.status !== 'cancelled') {
            if (ack.returnCode === 0) {
              job.ackCommands += 1;
            } else {
              job.failedCommands += 1;
              job.lastError = `Comando #${ack.id} (${ack.cmd || 'DATA'}) devolvió Return=${ack.returnCode}`;
            }
            if (job.ackCommands + job.failedCommands >= job.totalCommands) {
              job.status = job.failedCommands > 0 && job.ackCommands === 0 ? 'failed' : 'completed';
              job.finishedAt = new Date().toISOString();
            }
          }
        }
      }
      const dtMatch = body.match(/(?:DateTime|DeviceTime|~DeviceTime)\s*=\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/i);
      if (sn && dtMatch?.[1]) {
        const store = readBiometricHub();
        const dev = store.devices.find(d => d.serialNumber && d.serialNumber.trim().toUpperCase() === sn);
        if (dev) {
          const reportedTs = dtMatch[1].replace('T', ' ');
          const tz = Number.isFinite(Number(dev.timezoneOffset)) ? Number(dev.timezoneOffset) : DEFAULT_ADMS_TZ;
          dev.deviceTime = reportedTs;
          dev.deviceTimeCheckedAt = new Date().toISOString();
          dev.deviceTimeDriftSec = computeDriftSeconds(reportedTs, tz);
          writeBiometricHub(store);
        }
      }
    }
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
    const validated = validateDevicePayload(body);
    if (!validated.ok || !validated.value) {
      return res.status(400).json({ ok: false, error: validated.error || 'Datos del checador inválidos.' });
    }
    const name = validated.value.name;
    const store = readBiometricHub();
    const nowIso = new Date().toISOString();
    const id = String(body.id || '').trim() || `zk_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const idx = store.devices.findIndex(d => d.id === id);

    const parsedTz = Number(body.timezoneOffset);
    const timezoneOffset =
      Number.isFinite(parsedTz) && parsedTz >= -12 && parsedTz <= 14
        ? parsedTz
        : idx !== -1 && Number.isFinite(Number(store.devices[idx].timezoneOffset))
          ? Number(store.devices[idx].timezoneOffset)
          : DEFAULT_ADMS_TZ;

    const parsedDelay = Number(body.pollDelaySec);
    const pollDelaySec =
      Number.isFinite(parsedDelay) && parsedDelay >= 30 && parsedDelay <= 3600
        ? Math.round(parsedDelay)
        : idx !== -1 && Number.isFinite(Number(store.devices[idx].pollDelaySec))
          ? Number(store.devices[idx].pollDelaySec)
          : ADMS_POLL_DELAY_MANUAL;

    const prevDelay = idx !== -1 ? store.devices[idx].pollDelaySec : undefined;

    const device: BiometricDevice = {
      ...(idx !== -1 ? store.devices[idx] : {}),
      id,
      name,
      location: String(body.location || '').trim() || 'Planta Principal',
      model: body.model || 'K40',
      connectionMode: body.connectionMode || 'adms',
      syncMode: body.syncMode === 'realtime' ? 'realtime' : 'manual',
      pollDelaySec,
      timezoneOffset,
      serialNumber: String(body.serialNumber || '').trim().toUpperCase() || undefined,
      ip: String(body.ip || '').trim() || undefined,
      port: Number(body.port) > 0 ? Number(body.port) : 4370,
      commKey: Number.isFinite(Number(body.commKey)) ? Number(body.commKey) : 0,
      active: body.active !== false,
      createdAt: idx !== -1 ? store.devices[idx].createdAt : nowIso,
      updatedAt: nowIso,
    };

    if (device.connectionMode === 'adms' && device.serialNumber && prevDelay !== pollDelaySec) {
      enqueueAdmsCommands(device.serialNumber, [`SET OPTION Delay=${pollDelaySec}`, 'CHECK']);
    }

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
    const nowIso = new Date().toISOString();

    if (dev.connectionMode === 'adms') {
      const snKey = (dev.serialNumber || '').trim().toUpperCase();
      const memSeen = snKey ? admsLastSeenMem.get(snKey) : undefined;
      const lastSeen = memSeen && (!dev.lastSeenAt || memSeen > dev.lastSeenAt) ? memSeen : dev.lastSeenAt;
      if (snKey) {
        enqueueAdmsCommands(snKey, ['INFO']);
      }
      if (!lastSeen) {
        return res.json({
          ok: false,
          message: `Sin señal ADMS aún${snKey ? ` para SN ${snKey}` : ''}. Verifica la red del checador.`,
          device: dev,
        });
      }
      const ageSec = Math.max(0, Math.round((Date.now() - new Date(lastSeen).getTime()) / 1000));
      const devDelay = Number.isFinite(Number(dev.pollDelaySec))
        ? Number(dev.pollDelaySec)
        : ADMS_POLL_DELAY_MANUAL;
      const online = ageSec <= Math.max(300, devDelay * 2);
      const ageLabel =
        ageSec < 60 ? `${ageSec} seg` : ageSec < 3600 ? `${Math.round(ageSec / 60)} min` : `${Math.round(ageSec / 3600)} h`;
      dev.lastSeenAt = lastSeen;
      dev.lastError = online ? undefined : `Sin señal ADMS desde hace ${ageLabel}.`;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: online,
        message: online
          ? `Conexión ADMS activa (último pulso hace ${ageLabel}).`
          : `Sin pulso ADMS reciente (última señal hace ${ageLabel}). Revisa internet del reloj.`,
        device: dev,
      });
    }

    if (dev.connectionMode === 'local_agent') {
      const lastSeen = dev.lastSeenAt;
      if (!lastSeen) {
        return res.json({
          ok: false,
          message: 'El Agente LAN aún no ha reportado este reloj. Verifica que el agente esté corriendo en la red local.',
          device: dev,
        });
      }
      const ageMin = Math.max(0, Math.round((Date.now() - new Date(lastSeen).getTime()) / 60000));
      const online = ageMin <= 30;
      return res.json({
        ok: online,
        message: online
          ? `Agente LAN conectado (último reporte hace ${ageMin < 1 ? 'menos de 1 min' : `${ageMin} min`}).`
          : `Sin reporte del Agente LAN desde hace ${ageMin} min. Verifica que cemenqtime-zk-agent.mjs siga activo.`,
        device: dev,
      });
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
    const nowIso = new Date().toISOString();

    if (dev.connectionMode === 'adms') {
      const snKey = (dev.serialNumber || '').trim().toUpperCase();
      if (!snKey) {
        return res.status(400).json({
          ok: false,
          error: 'Este reloj ADMS no tiene Número de Serie (SN) registrado.',
        });
      }
      const pollDelaySec =
        Number.isFinite(Number(dev.pollDelaySec)) && Number(dev.pollDelaySec) >= 30
          ? Math.round(Number(dev.pollDelaySec))
          : ADMS_POLL_DELAY_MANUAL;
      // Ventana mínima de 15 min (o 2.5× el Delay del reloj) para que nunca expire antes del siguiente poll
      const windowMs = Math.max(15 * 60 * 1000, Math.round(pollDelaySec * 2.5 * 1000));
      admsManualSyncWindow.set(snKey, Date.now() + windowMs);

      // Fecha segura para time_t de 32 bits en firmwares ZKTeco UA860 (evitar 2099 que desborda 2038 y devuelve 0 registros)
      const safeEndDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const cmdIds = enqueueAdmsCommands(snKey, [
        'SET OPTION TransFlag=1000000000',
        `DATA QUERY ATTLOG StartTime=2020-01-01 00:00:00\tEndTime=${safeEndDate} 23:59:59`,
        'LOG',
        'CHECK',
      ]);
      dev.lastError = undefined;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: true,
        queued: true,
        commandIds: cmdIds,
        message: `Descarga manual iniciada para ${dev.name} (${snKey}). El reloj recogerá la orden en su próximo contacto (Delay actual: ${pollDelaySec}s; ventana abierta ${Math.round(windowMs / 60000)} min).`,
        device: dev,
      });
    }

    if (dev.connectionMode === 'local_agent') {
      return res.json({
        ok: true,
        queued: true,
        message: `El reloj "${dev.name}" sincroniza vía Agente LAN (cemenqtime-zk-agent.mjs). Si deseas descarga inmediata, ejecuta el agente en tu PC local.`,
        device: dev,
      });
    }

    if (!dev.ip) {
      return res.status(400).json({ ok: false, error: 'Configura la IP y puerto del checador.' });
    }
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

  // Consultar la hora actual y zona horaria del checador
  app.post('/api/biometric/devices/:id/time-check', requireAdminOrRh, async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find(d => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: 'Checador no encontrado.' });
    }
    const tz = Number.isFinite(Number(dev.timezoneOffset)) ? Number(dev.timezoneOffset) : DEFAULT_ADMS_TZ;
    const expected = getClockPartsForUtcOffset(tz);
    const nowIso = new Date().toISOString();

    if (dev.connectionMode === 'tcp_direct') {
      if (!dev.ip) {
        return res.status(400).json({ ok: false, error: 'Este checador no tiene IP configurada.' });
      }
      const result = await getZKTecoDeviceTime({
        ip: dev.ip,
        port: dev.port || 4370,
        commKey: dev.commKey || 0,
        timeoutMs: 8000,
      });
      if (result.ok && result.deviceTime) {
        const driftSec = computeDriftSeconds(result.deviceTime, tz);
        dev.deviceTime = result.deviceTime;
        dev.deviceTimeCheckedAt = nowIso;
        dev.deviceTimeDriftSec = driftSec;
        dev.lastSeenAt = nowIso;
        dev.lastError = undefined;
        dev.updatedAt = nowIso;
        writeBiometricHub(store);
        return res.json({
          ok: true,
          deviceTime: result.deviceTime,
          expectedTime: expected.timestamp,
          timezoneOffset: tz,
          driftSec,
          message:
            driftSec !== undefined && Math.abs(driftSec) > 120
              ? `Reloj desfasado (${Math.round(driftSec / 60)} min). Reloj: ${result.deviceTime} vs Esperada: ${expected.timestamp}.`
              : `Reloj en hora correcta (${result.deviceTime}, UTC${tz >= 0 ? `+${tz}` : tz}).`,
          device: dev,
        });
      }
      return res.status(502).json({ ok: false, error: result.message, device: dev });
    }

    if (dev.connectionMode === 'adms') {
      const snKey = (dev.serialNumber || '').trim().toUpperCase();
      if (snKey) {
        enqueueAdmsCommands(snKey, ['INFO', 'CHECK']);
      }
      const driftSec = dev.deviceTime ? computeDriftSeconds(dev.deviceTime, tz) : undefined;
      return res.json({
        ok: true,
        queued: true,
        deviceTime: dev.deviceTime || null,
        expectedTime: expected.timestamp,
        timezoneOffset: tz,
        driftSec,
        message: dev.deviceTime
          ? `Última hora reportada: ${dev.deviceTime}. Se solicitó actualización (INFO) al reloj; hora esperada: ${expected.timestamp} (UTC${tz >= 0 ? `+${tz}` : tz}).`
          : `Se solicitó lectura de hora (INFO) al reloj ADMS. Hora esperada en UTC${tz >= 0 ? `+${tz}` : tz}: ${expected.timestamp}.`,
        device: dev,
      });
    }

    return res.json({
      ok: true,
      deviceTime: dev.deviceTime || null,
      expectedTime: expected.timestamp,
      timezoneOffset: tz,
      message: `Hora esperada para zona UTC${tz >= 0 ? `+${tz}` : tz}: ${expected.timestamp}.`,
      device: dev,
    });
  });

  // Sincronizar fecha/hora y zona horaria correcta al checador
  app.post('/api/biometric/devices/:id/sync-time', requireAdminOrRh, async (req, res) => {
    const store = readBiometricHub();
    const dev = store.devices.find(d => d.id === req.params.id);
    if (!dev) {
      return res.status(404).json({ ok: false, error: 'Checador no encontrado.' });
    }
    const reqTz = Number(req.body?.timezoneOffset);
    const tz =
      Number.isFinite(reqTz) && reqTz >= -12 && reqTz <= 14
        ? reqTz
        : Number.isFinite(Number(dev.timezoneOffset))
          ? Number(dev.timezoneOffset)
          : DEFAULT_ADMS_TZ;

    dev.timezoneOffset = tz;
    const target = getClockPartsForUtcOffset(tz);
    const nowIso = new Date().toISOString();

    if (dev.connectionMode === 'tcp_direct') {
      if (!dev.ip) {
        return res.status(400).json({ ok: false, error: 'Este checador no tiene IP configurada.' });
      }
      const result = await setZKTecoDeviceTime({
        ip: dev.ip,
        port: dev.port || 4370,
        commKey: dev.commKey || 0,
        timeoutMs: 8000,
        timezoneOffset: tz,
      });
      if (!result.ok) {
        return res.status(502).json({ ok: false, error: result.message, device: dev });
      }
      dev.deviceTime = target.timestamp;
      dev.deviceTimeCheckedAt = nowIso;
      dev.deviceTimeDriftSec = 0;
      dev.lastSeenAt = nowIso;
      dev.lastError = undefined;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: true,
        deviceTime: target.timestamp,
        timezoneOffset: tz,
        message: result.message,
        device: dev,
      });
    }

    if (dev.connectionMode === 'adms') {
      const snKey = (dev.serialNumber || '').trim().toUpperCase();
      if (!snKey) {
        return res.status(400).json({
          ok: false,
          error: 'Este reloj ADMS no tiene Número de Serie (SN) registrado.',
        });
      }
      // En ZKTeco ADMS, fijar TimeZone y DateTime explícitamente evita que el reloj tome UTC+0
      const cmdIds = enqueueAdmsCommands(snKey, [
        `SET OPTION TimeZone=${tz}`,
        `SET OPTION DateTime=${target.zkEncoded}`,
        'CHECK',
        'INFO',
      ]);
      dev.deviceTime = target.timestamp;
      dev.deviceTimeCheckedAt = nowIso;
      dev.deviceTimeDriftSec = 0;
      dev.lastError = undefined;
      dev.updatedAt = nowIso;
      writeBiometricHub(store);
      return res.json({
        ok: true,
        queued: true,
        commandIds: cmdIds,
        deviceTime: target.timestamp,
        timezoneOffset: tz,
        message: `Sincronización de hora enviada a ${dev.name} (${target.timestamp}, UTC${tz >= 0 ? `+${tz}` : tz}). El reloj la aplicará en ~15 segundos.`,
        device: dev,
      });
    }

    writeBiometricHub(store);
    return res.json({
      ok: true,
      deviceTime: target.timestamp,
      timezoneOffset: tz,
      message: `Zona horaria UTC${tz >= 0 ? `+${tz}` : tz} guardada para ${dev.name}.`,
      device: dev,
    });
  });

  // Endpoint seguro para que el Agente Local (LAN K40) empuje checadas a Hostinger
  app.post('/api/biometric/push', (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers['x-agent-token'] || req.body?.token || '').trim();
    if (!incomingToken || !store.agentToken || !safeEqualStrings(incomingToken, store.agentToken)) {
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

  const getAllowedEmpIdsForBiometricUser = (
    db: Record<string, any>,
    authUser: Record<string, any> | undefined
  ): Set<string> | null => {
    if (isAdminOrRhUser(authUser)) return null;
    const normList = (v: unknown) =>
      String(v || '')
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .toUpperCase();
    const lists = new Set<string>();
    const addL = (v: unknown) => {
      const k = normList(v);
      if (k) lists.add(k);
    };
    addL(authUser?.supervisorName);
    addL(authUser?.name);
    if (Array.isArray(authUser?.assignedLists)) authUser.assignedLists.forEach(addL);

    const managedDepts = new Set<string>();
    if (Array.isArray(authUser?.managedDepartments)) {
      authUser.managedDepartments.forEach((d: unknown) => {
        const k = normList(d);
        if (k) managedDepts.add(k);
      });
    }

    const allowed = new Set<string>();
    const empleadosDB = db.empleadosDB && typeof db.empleadosDB === 'object' ? db.empleadosDB : {};
    for (const [k, emp] of Object.entries(empleadosDB as Record<string, any>)) {
      if (!emp || typeof emp !== 'object') continue;
      const inList = lists.has(normList(emp.jefe));
      const inDept = managedDepts.size > 0 && managedDepts.has(normList(emp.departamento));
      if (inList || inDept) {
        const nid = normalizeBiometricEmpId(String(emp.id || k));
        if (nid) allowed.add(nid);
      }
    }
    return allowed;
  };

  app.get('/api/biometric/events', requireAuth, (req, res) => {
    const startDate = String(req.query.startDate || '').trim() || undefined;
    const endDate = String(req.query.endDate || '').trim() || undefined;
    const authUser = (req as any).authUser as Record<string, any> | undefined;
    const store = readBiometricHub();

    // Unificar checadas de Relojes Biométricos + Checadas de WhatsApp/Campo almacenadas en BD
    const db = ctx.readDatabase();
    const allowedEmpIds = getAllowedEmpIdsForBiometricUser(db as Record<string, any>, authUser);
    const fieldCheckins = Array.isArray(db.fieldCheckins) ? (db.fieldCheckins as any[]) : [];
    const waPunches: BiometricPunchRecord[] = fieldCheckins
      .filter(fc => fc && fc.employeeId && fc.isoDate && fc.hora)
      .map(fc => {
        const ts = String(fc.timestamp || `${fc.isoDate}T${fc.hora}:00`);
        return {
          id: String(fc.id || `wa_${fc.employeeId}_${fc.isoDate}_${fc.hora}`),
          deviceId: 'whatsapp_gps',
          deviceName: `WhatsApp GPS (${fc.puntoVenta || 'Campo'})`,
          employeeId: normalizeBiometricEmpId(String(fc.employeeId)),
          timestamp: ts,
          date: String(fc.isoDate),
          time: String(fc.hora).slice(0, 5),
          punchState: fc.tipo === 'salida' ? '1' : '0',
          verifyMode: 'WhatsApp GPS',
          source: 'adms',
          receivedAt: ts,
        };
      });

    const combinedRaw = [...store.punches, ...waPunches];
    const combinedPunches = allowedEmpIds
      ? combinedRaw.filter(p => allowedEmpIds.has(normalizeBiometricEmpId(p.employeeId)))
      : combinedRaw;
    const converted = convertBiometricPunchesToEventsDB(combinedPunches, { startDate, endDate });
    return res.json({
      ok: true,
      ...converted,
      biometricStoredPunches: allowedEmpIds ? combinedPunches.length : store.punches.length,
      whatsappStoredPunches: allowedEmpIds ? 0 : waPunches.length,
      totalStoredPunches: combinedPunches.length,
    });
  });

  app.get('/api/biometric/punches', requireAuth, async (req, res) => {
    const startDate = String(req.query.startDate || '').trim();
    const endDate = String(req.query.endDate || '').trim();
    const rawEmp = String(req.query.employeeId || '').trim();
    const normEmp = rawEmp ? normalizeBiometricEmpId(rawEmp) : '';
    const authUser = (req as any).authUser as Record<string, any> | undefined;
    const store = readBiometricHub();
    const allowedEmpIds = getAllowedEmpIdsForBiometricUser(ctx.readDatabase() as Record<string, any>, authUser);

    if (allowedEmpIds && normEmp && !allowedEmpIds.has(normEmp)) {
      return res.json({ ok: true, punches: [], totalMatched: 0, totalStored: 0 });
    }

    if (mysqlPool && !allowedEmpIds) {
      try {
        const sqlRes = await queryBiometricPunchesSql(mysqlPool, {
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          employeeId: normEmp || undefined,
          limit: 5000,
        });
        return res.json({
          ok: true,
          punches: sqlRes.punches,
          totalMatched: sqlRes.totalMatched,
          totalStored: store.punches.length,
        });
      } catch (err) {
        console.warn('[BiometricHub] Fallback a caché en memoria tras error SQL:', err);
      }
    }

    const filtered = store.punches.filter(p => {
      if (allowedEmpIds && !allowedEmpIds.has(normalizeBiometricEmpId(p.employeeId))) return false;
      if (startDate && p.date < startDate) return false;
      if (endDate && p.date > endDate) return false;
      if (normEmp && p.employeeId !== normEmp) return false;
      return true;
    });

    return res.json({
      ok: true,
      punches: filtered.slice(0, 5000),
      totalMatched: filtered.length,
      totalStored: allowedEmpIds ? filtered.length : store.punches.length,
    });
  });

  // Agregar checada manual desde el módulo de Revisión de Checadas (persiste en MySQL con source='manual')
  app.post('/api/biometric/punches/manual', requireAdminOrRh, (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawEmp = String(body.employeeId || '').trim();
    const normEmp = normalizeBiometricEmpId(rawEmp);
    const date = String(body.date || '').trim();
    const rawTime = String(body.time || '').trim();
    const tipo = String(body.tipo || 'entrada').trim().toLowerCase() === 'salida' ? 'salida' : 'entrada';
    const motivo = String(body.motivo || '').trim().slice(0, 240);

    if (!normEmp) {
      return res.status(400).json({ ok: false, error: 'Número de empleado inválido.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ ok: false, error: 'Fecha inválida (formato esperado YYYY-MM-DD).' });
    }
    const timeMatch = rawTime.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!timeMatch) {
      return res.status(400).json({ ok: false, error: 'Hora inválida (formato esperado HH:MM).' });
    }
    const hh = Number(timeMatch[1]);
    const mm = Number(timeMatch[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return res.status(400).json({ ok: false, error: 'Hora fuera de rango (00:00 a 23:59).' });
    }
    const time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;

    const authUser = (req as any).authUser as Record<string, any> | undefined;
    const actorName = String(authUser?.name || authUser?.username || 'Administrador').trim();
    const nowIso = new Date().toISOString();

    const record: BiometricPunchRecord = {
      id: `${normEmp}|${date}|${time}`,
      employeeId: normEmp,
      date,
      time,
      timestamp: `${date} ${time}:00`,
      punchState: tipo === 'salida' ? '1' : '0',
      verifyMode: 'Manual',
      deviceId: 'manual_rh',
      deviceName: `Checada Manual (${actorName})`,
      source: 'manual',
      addedBy: actorName,
      ...(motivo ? { manualReason: motivo } : {}),
      receivedAt: nowIso,
    };

    const store = readBiometricHub();
    const inserted = upsertBiometricPunches(store, [record]);
    if (inserted === 0) {
      // Si ya existía exactamente el mismo minuto, reemplazar con el registro manual solo si era manual; si era ZKTeco avisar
      const existing = store.punches.find(p => p.id === record.id);
      if (existing && existing.source !== 'manual') {
        return res.status(409).json({
          ok: false,
          error: `Ya existe una checada de reloj biométrico para #${normEmp} el ${date} a las ${time}.`,
        });
      }
      store.punches = store.punches.map(p => (p.id === record.id ? record : p));
    }
    writeBiometricHub(store, [record]);

    recordAudit({
      category: 'biometric',
      action: 'manual_punch_added',
      actorId: String(authUser?.id || 'admin'),
      actorName,
      actorRole: String(authUser?.role || 'admin'),
      summary: `Agregó checada manual (${tipo.toUpperCase()}) para #${normEmp} el ${date} a las ${time}${motivo ? ` — ${motivo}` : ''}`,
    });

    return res.json({ ok: true, punch: record });
  });

  // Lista dinámica de todos los relojes LAN registrados en CemenQtime (el agente la consulta en cada ciclo)
  app.get('/api/biometric/agent-devices', (req, res) => {
    const store = readBiometricHub();
    const incomingToken = String(req.headers['x-agent-token'] || '').trim();
    if (!incomingToken || !store.agentToken || !safeEqualStrings(incomingToken, store.agentToken)) {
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

    const runOnce = String(req.query.mode || '').trim().toLowerCase() === 'once';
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
      runOnce,
    });

    const filename = runOnce ? 'cemenqtime-zk-agent-once.mjs' : 'cemenqtime-zk-agent.mjs';
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(script);
  });

  // ============================================================================
  // API DE BÓVEDA BIOMÉTRICA Y MIGRACIÓN ENTRE CHECADORES (ej. MB360 -> UA860)
  // ============================================================================

  app.get('/api/biometric/vault', requireAdminOrRh, (_req, res) => {
    const vault = readBiometricVault();
    const fingerCountByPin: Record<string, number> = {};
    for (const f of Object.values(vault.fingersByKey)) {
      fingerCountByPin[f.pin] = (fingerCountByPin[f.pin] || 0) + 1;
    }
    const faceCountByPin: Record<string, number> = {};
    for (const fc of Object.values(vault.facesByKey)) {
      faceCountByPin[fc.pin] = (faceCountByPin[fc.pin] || 0) + 1;
    }
    const users = Object.values(vault.usersByPin)
      .map(u => ({
        pin: u.pin,
        rawPin: u.rawPin,
        name: u.name,
        privilege: u.privilege,
        hasPassword: Boolean(u.password),
        card: u.card || '',
        sourceSn: u.sourceSn,
        updatedAt: u.updatedAt,
        fingerCount: fingerCountByPin[u.pin] || 0,
        faceCount: faceCountByPin[u.pin] || 0,
      }))
      .sort((a, b) => a.pin.localeCompare(b.pin, 'es'));

    const totalCards = users.filter(u => Boolean(u.card)).length;
    const totalFingers = Object.keys(vault.fingersByKey).length;
    const totalFaces = Object.keys(vault.facesByKey).length;

    return res.json({
      ok: true,
      updatedAt: vault.updatedAt,
      totals: {
        users: users.length,
        cards: totalCards,
        fingers: totalFingers,
        faces: totalFaces,
      },
      users,
      jobs: migrationJobs.slice(0, 15),
    });
  });

  app.post('/api/biometric/vault/backup', requireAdminOrRh, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const deviceId = String(req.body?.deviceId || '').trim();
    const store = readBiometricHub();
    const dev = store.devices.find(
      d => d.id === deviceId || (d.serialNumber && d.serialNumber.trim().toUpperCase() === deviceId.toUpperCase())
    );
    if (!dev) {
      return res.status(404).json({ ok: false, error: 'Checador origen no encontrado.' });
    }
    const sn = String(dev.serialNumber || '').trim().toUpperCase();
    if (!sn) {
      return res.status(400).json({
        ok: false,
        error: 'El checador origen no tiene Número de Serie ADMS registrado. Conéctalo por ADMS primero.',
      });
    }

    const normalDelay =
      Number.isFinite(Number(dev.pollDelaySec)) && Number(dev.pollDelaySec) >= 30
        ? Math.round(Number(dev.pollDelaySec))
        : ADMS_POLL_DELAY_MANUAL;
    const supportsFace = modelSupportsFace(dev.model);
    const cmds: string[] = [
      'SET OPTION Delay=5',
      'DATA QUERY USERINFO',
      'DATA QUERY FINGERTMP',
    ];
    if (supportsFace) {
      cmds.push('DATA QUERY FACE');
    }
    cmds.push(`SET OPTION Delay=${normalDelay}`);

    const job: BiometricMigrationJob = {
      id: `job_bkp_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      type: 'backup',
      sourceSn: sn,
      targetName: dev.name,
      status: 'queued',
      totalCommands: cmds.length,
      sentCommands: 0,
      ackCommands: 0,
      failedCommands: 0,
      includeUsers: true,
      includeCards: true,
      includeFingers: true,
      includeFaces: supportsFace,
      startedAt: new Date().toISOString(),
    };
    migrationJobs.unshift(job);
    if (migrationJobs.length > 25) migrationJobs.length = 25;
    enqueueAdmsCommands(sn, cmds, job.id);

    recordAudit({
      category: 'biometric',
      action: 'biometric_vault_backup_started',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || 'Admin'),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Inició respaldo biométrico (usuarios/tarjetas/huellas${supportsFace ? '/rostros' : ''}) desde ${dev.name} (SN=${sn})`,
    });

    return res.json({
      ok: true,
      job,
      message: `Respaldo encolado para ${dev.name} (${sn}). En el próximo contacto del reloj descargará usuarios, tarjetas y huellas hacia tu Bóveda MySQL.`,
    });
  });

  app.post('/api/biometric/vault/clone', requireAdminOrRh, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const body = req.body || {};
    const targetDeviceId = String(body.targetDeviceId || '').trim();
    const mode: BiometricCloneMode = body.mode === 'replace' ? 'replace' : 'additive';
    const includeUsers = body.includeUsers !== false;
    const includeCards = body.includeCards !== false;
    const includeFingers = body.includeFingers !== false;
    const includeFacesRequested = Boolean(body.includeFaces);
    const requestedPins: string[] | null = Array.isArray(body.pins)
      ? body.pins.map((p: unknown) => normalizeVaultPin(String(p || ''))).filter(Boolean)
      : null;

    const store = readBiometricHub();
    const target = store.devices.find(
      d => d.id === targetDeviceId || (d.serialNumber && d.serialNumber.trim().toUpperCase() === targetDeviceId.toUpperCase())
    );
    if (!target) {
      return res.status(404).json({ ok: false, error: 'Checador destino no encontrado.' });
    }
    const targetSn = String(target.serialNumber || '').trim().toUpperCase();
    if (!targetSn) {
      return res.status(400).json({
        ok: false,
        error: 'El checador destino no tiene Número de Serie ADMS registrado.',
      });
    }

    const vault = readBiometricVault();
    const allUsers = Object.values(vault.usersByPin);
    const pinFilter = requestedPins && requestedPins.length > 0 ? new Set(requestedPins) : null;
    const selectedUsers = pinFilter
      ? allUsers.filter(u => pinFilter.has(u.pin))
      : allUsers;

    if (selectedUsers.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'No hay usuarios seleccionados en la Bóveda Biométrica para transferir.',
      });
    }

    const selectedPinSet = new Set(selectedUsers.map(u => u.pin));
    const targetSupportsFace = modelSupportsFace(target.model);
    const includeFaces = includeFacesRequested && targetSupportsFace;

    const normalDelay =
      Number.isFinite(Number(target.pollDelaySec)) && Number(target.pollDelaySec) >= 30
        ? Math.round(Number(target.pollDelaySec))
        : ADMS_POLL_DELAY_MANUAL;

    const cmds: string[] = ['SET OPTION Delay=5'];
    if (mode === 'replace') {
      cmds.push('CLEAR DATA');
    }

    if (includeUsers || includeCards) {
      for (const u of selectedUsers) {
        cmds.push(buildAdmsUserUpdateCommand(u, { includeCard: includeCards }));
      }
    }

    if (includeFingers) {
      for (const fp of Object.values(vault.fingersByKey)) {
        if (selectedPinSet.has(fp.pin)) {
          cmds.push(buildAdmsFingerUpdateCommand(fp));
        }
      }
    }

    let skippedFacesCount = 0;
    const matchingFaces = Object.values(vault.facesByKey).filter(fc => selectedPinSet.has(fc.pin));
    if (includeFaces) {
      for (const fc of matchingFaces) {
        cmds.push(buildAdmsFaceUpdateCommand(fc));
      }
    } else if (includeFacesRequested && !targetSupportsFace) {
      skippedFacesCount = matchingFaces.length;
    }

    cmds.push(`SET OPTION Delay=${normalDelay}`);

    const job: BiometricMigrationJob = {
      id: `job_cln_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      type: 'clone',
      sourceSn: 'VAULT',
      targetSn,
      targetName: target.name,
      mode,
      status: 'queued',
      totalCommands: cmds.length,
      sentCommands: 0,
      ackCommands: 0,
      failedCommands: 0,
      selectedUsersCount: selectedUsers.length,
      includeUsers,
      includeCards,
      includeFingers,
      includeFaces,
      skippedFacesCount,
      startedAt: new Date().toISOString(),
    };
    migrationJobs.unshift(job);
    if (migrationJobs.length > 25) migrationJobs.length = 25;
    enqueueAdmsCommands(targetSn, cmds, job.id);

    recordAudit({
      category: 'biometric',
      action: 'biometric_vault_clone_started',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || 'Admin'),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Inició migración (${mode}) de ${selectedUsers.length} colaborador(es) (${cmds.length} comandos) hacia ${target.name} (SN=${targetSn})`,
    });

    return res.json({
      ok: true,
      job,
      message: `Migración encolada hacia ${target.name} (${targetSn}): ${selectedUsers.length} colaborador(es) en ${cmds.length} comandos por lotes de ${ADMS_CMD_BATCH_SIZE}.`,
    });
  });

  app.post('/api/biometric/vault/jobs/:id/cancel', requireAdminOrRh, (req, res) => {
    const jobId = String(req.params.id || '').trim();
    const job = migrationJobs.find(j => j.id === jobId);
    if (!job) {
      return res.status(404).json({ ok: false, error: 'Trabajo no encontrado.' });
    }
    const snKey = (job.targetSn || job.sourceSn || '').trim().toUpperCase();
    const pending = admsCommandQueue.get(snKey);
    if (pending) {
      const remaining = pending.filter(c => c.jobId !== jobId);
      if (remaining.length === 0) {
        admsCommandQueue.delete(snKey);
      } else {
        admsCommandQueue.set(snKey, remaining);
      }
    }
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
    return res.json({ ok: true, job });
  });

  app.get('/api/biometric/vault/export', requireAdminOrRh, (_req, res) => {
    const vault = readBiometricVault();
    const filename = `cemenqtime_boveda_biometrica_${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(JSON.stringify(vault, null, 2));
  });

  app.post('/api/biometric/vault/import', requireAdminOrRh, (req, res) => {
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || (!payload.usersByPin && !payload.fingersByKey)) {
      return res.status(400).json({ ok: false, error: 'Archivo de respaldo biométrico inválido.' });
    }
    const vault = readBiometricVault();
    let usersAdded = 0;
    let fingersAdded = 0;
    let facesAdded = 0;
    if (payload.usersByPin && typeof payload.usersByPin === 'object') {
      for (const [k, u] of Object.entries(payload.usersByPin)) {
        if (u && typeof u === 'object') {
          vault.usersByPin[k] = u as any;
          usersAdded++;
        }
      }
    }
    if (payload.fingersByKey && typeof payload.fingersByKey === 'object') {
      for (const [k, f] of Object.entries(payload.fingersByKey)) {
        if (f && typeof f === 'object') {
          vault.fingersByKey[k] = f as any;
          fingersAdded++;
        }
      }
    }
    if (payload.facesByKey && typeof payload.facesByKey === 'object') {
      for (const [k, fc] of Object.entries(payload.facesByKey)) {
        if (fc && typeof fc === 'object') {
          vault.facesByKey[k] = fc as any;
          facesAdded++;
        }
      }
    }
    writeBiometricVault(vault);
    return res.json({
      ok: true,
      imported: { users: usersAdded, fingers: fingersAdded, faces: facesAdded },
    });
  });

  // Subir archivo USB descargado del checador (*_attlog.dat) directamente a la BD biométrica (MySQL)
  app.post('/api/biometric/upload-attlog', requireAdminOrRh, (req, res) => {
    const authUser = (req as any).authUser as Record<string, any>;
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const fileName = String(req.body?.fileName || 'usb_attlog.dat').trim().slice(0, 140);
    const deviceId = String(req.body?.deviceId || '').trim();

    if (!content.trim()) {
      return res.status(400).json({ ok: false, error: 'El archivo _attlog.dat está vacío.' });
    }
    if (content.length > 20 * 1024 * 1024) {
      return res.status(413).json({ ok: false, error: 'El archivo excede el tamaño máximo permitido (20 MB).' });
    }

    const store = readBiometricHub();
    const linkedDevice = deviceId ? store.devices.find(d => d.id === deviceId) : undefined;

    const parsed = parseUsbAttlogDat(content, {
      deviceId: linkedDevice?.id,
      deviceSn: linkedDevice?.serialNumber,
      deviceName: linkedDevice?.name,
      fileName,
    });

    if (parsed.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'No se encontraron checadas válidas en el archivo. Verifica que sea un archivo _attlog.dat tabulado de ZKTeco.',
      });
    }

    const added = upsertBiometricPunches(store, parsed);
    const nowIso = new Date().toISOString();
    if (linkedDevice) {
      linkedDevice.lastSeenAt = nowIso;
      linkedDevice.lastSyncAt = nowIso;
      linkedDevice.lastSyncCount = added;
      linkedDevice.totalPunchesReceived = (linkedDevice.totalPunchesReceived || 0) + added;
      linkedDevice.updatedAt = nowIso;
    }
    writeBiometricHub(store);

    const empSet = new Set(parsed.map(p => p.employeeId));
    const dates = parsed.map(p => p.date).sort();
    const minDate = dates[0] || '';
    const maxDate = dates[dates.length - 1] || '';

    recordAudit({
      category: 'biometric',
      action: 'biometric_usb_attlog_uploaded',
      actorId: String(authUser?.id || ''),
      actorName: String(authUser?.name || authUser?.username || 'Admin'),
      actorRole: String(authUser?.role || ''),
      ip: getClientIp(req),
      summary: `Subió archivo USB "${fileName}": ${parsed.length} leídas, ${added} nuevas (${empSet.size} colaboradores, ${minDate} a ${maxDate})`,
    });

    return res.json({
      ok: true,
      fileName,
      totalParsed: parsed.length,
      added,
      duplicatesSkipped: parsed.length - added,
      employeesCount: empSet.size,
      dateRange: { minDate, maxDate },
      totalStoredPunches: store.punches.length,
    });
  });
}


