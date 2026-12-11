import type { ServerRouteContext } from './types';
import { safeErrorMessage } from '../../src/services/serverValidation';

export function registerPresenceRoutes(ctx: ServerRouteContext): void {
  const { app, requireAuth, readDatabase, writeDatabase, broadcastRealtimeEvent } = ctx;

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

  function normalizeEmpIdServer(id: unknown): string {
    if (id === null || id === undefined) return '';
    const str = String(id).trim();
    if (!str) return '';
    const parsed = parseInt(str, 10);
    return isNaN(parsed) ? str : parsed.toString().padStart(5, '0');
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
    const db = readDatabase();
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno procesando presencia.') });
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno procesando presencia.') });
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
      res.status(500).json({ ok: false, error: safeErrorMessage(err, 'Error interno procesando presencia.') });
    }
  });
}
