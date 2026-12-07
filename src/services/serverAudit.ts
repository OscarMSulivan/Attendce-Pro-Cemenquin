/**
 * Bitácora de auditoría inmutable (append-only JSONL) para CemenQtime.
 * Registra eventos críticos de seguridad, usuarios, sueldos, calibración, incidencias y nómina.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type AuditCategory =
  | 'auth'
  | 'users'
  | 'salaries'
  | 'payroll'
  | 'incidents'
  | 'biometric'
  | 'whatsapp'
  | 'system';

export interface AuditEvent {
  id: string;
  ts: string;
  category: AuditCategory;
  action: string;
  actorId?: string;
  actorName?: string;
  actorRole?: string;
  ip?: string;
  summary: string;
  meta?: Record<string, unknown>;
}

export type AuditEventInput = Omit<AuditEvent, 'id' | 'ts'> & { ts?: string };

const MAX_AUDIT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB por archivo antes de rotar

function rotateIfOversized(filePath: string): void {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_AUDIT_FILE_BYTES) {
      const prevPath = filePath.replace(/\.jsonl$/, '.prev.jsonl');
      fs.renameSync(filePath, prevPath);
    }
  } catch {
    // ignore rotation errors
  }
}

export function appendAuditEvent(
  filePath: string,
  backupFilePath: string | null,
  input: AuditEventInput
): AuditEvent {
  const entry: AuditEvent = {
    id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    ts: input.ts || new Date().toISOString(),
    category: input.category,
    action: input.action,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.actorName ? { actorName: input.actorName } : {}),
    ...(input.actorRole ? { actorRole: input.actorRole } : {}),
    ...(input.ip ? { ip: input.ip } : {}),
    summary: input.summary,
    ...(input.meta && Object.keys(input.meta).length > 0 ? { meta: input.meta } : {}),
  };

  const line = `${JSON.stringify(entry)}\n`;

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    rotateIfOversized(filePath);
    fs.appendFileSync(filePath, line, 'utf-8');
  } catch (err) {
    console.warn('[AuditLog] Error escribiendo auditoría:', err);
  }

  if (backupFilePath) {
    try {
      fs.mkdirSync(path.dirname(backupFilePath), { recursive: true });
      rotateIfOversized(backupFilePath);
      fs.appendFileSync(backupFilePath, line, 'utf-8');
    } catch {
      // ignore backup mirror errors
    }
  }

  return entry;
}

export function readAuditEvents(
  filePath: string,
  opts: { category?: string; search?: string; limit?: number } = {}
): AuditEvent[] {
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
  const catFilter = String(opts.category || '').trim().toLowerCase();
  const q = String(opts.search || '').trim().toLowerCase();

  if (!fs.existsSync(filePath)) return [];

  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split('\n');
    const out: AuditEvent[] = [];

    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as AuditEvent;
        if (catFilter && catFilter !== 'all' && ev.category !== catFilter) continue;
        if (q) {
          const hay = `${ev.summary} ${ev.actorName || ''} ${ev.action} ${ev.ip || ''} ${JSON.stringify(ev.meta || '')}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push(ev);
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Compara el estado anterior del portal contra el payload entrante de /api/portal/sync
 * y genera eventos de auditoría de alta señal únicamente cuando hay cambios reales.
 */
export function detectPortalSyncAuditEvents(
  beforeDb: Record<string, any>,
  body: Record<string, any>,
  actor: { id?: string; name?: string; role?: string },
  ip?: string
): AuditEventInput[] {
  const events: AuditEventInput[] = [];
  const baseActor = {
    actorId: actor.id ? String(actor.id) : undefined,
    actorName: actor.name ? String(actor.name) : undefined,
    actorRole: actor.role ? String(actor.role) : undefined,
    ip,
  };

  // 1. Cambios en usuarios (altas, bajas, cambio de rol o estado activo)
  if (Array.isArray(body.users) && Array.isArray(beforeDb.users)) {
    const prevMap = new Map<string, any>();
    for (const u of beforeDb.users) if (u?.id) prevMap.set(String(u.id), u);
    const nextIds = new Set<string>();
    for (const u of body.users) {
      if (!u?.id) continue;
      const uid = String(u.id);
      nextIds.add(uid);
      const prev = prevMap.get(uid);
      if (!prev) {
        events.push({
          ...baseActor,
          category: 'users',
          action: 'user_created',
          summary: `Creó usuario "${u.name || u.username}" (${u.role || 'supervisor'})`,
          meta: { targetUserId: uid, role: u.role },
        });
      } else if (prev.role !== u.role || prev.active !== u.active || prev.isGerente !== u.isGerente) {
        events.push({
          ...baseActor,
          category: 'users',
          action: 'user_updated',
          summary: `Modificó permisos/estado de "${u.name || u.username}" (rol: ${prev.role}→${u.role}, activo: ${u.active !== false})`,
          meta: { targetUserId: uid, prevRole: prev.role, nextRole: u.role, active: u.active !== false },
        });
      }
    }
    if (Array.isArray(body.deletedUserIds) && body.deletedUserIds.length > 0) {
      const prevDeleted = new Set(Array.isArray(beforeDb.deletedUserIds) ? beforeDb.deletedUserIds : []);
      for (const delId of body.deletedUserIds) {
        if (!prevDeleted.has(delId)) {
          const prev = prevMap.get(String(delId));
          events.push({
            ...baseActor,
            category: 'users',
            action: 'user_deleted',
            summary: `Eliminó usuario "${prev?.name || delId}"`,
            meta: { targetUserId: String(delId) },
          });
        }
      }
    }
  }

  // 2. Cambios en sueldoDiario de empleados
  if (body.empleadosDB && typeof body.empleadosDB === 'object') {
    const prevEmps = (beforeDb.empleadosDB && typeof beforeDb.empleadosDB === 'object' ? beforeDb.empleadosDB : {}) as Record<string, any>;
    const salaryChanges: Array<{ id: string; nombre: string; prev: number | null; next: number | null }> = [];
    for (const [k, rawEmp] of Object.entries(body.empleadosDB)) {
      const emp = rawEmp as any;
      if (!emp || typeof emp !== 'object' || emp.sueldoDiario === undefined) continue;
      const prev = prevEmps[k] || prevEmps[emp.id];
      const prevSal = prev?.sueldoDiario !== undefined && prev?.sueldoDiario !== null ? Number(prev.sueldoDiario) : null;
      const nextSal = emp.sueldoDiario !== null ? Number(emp.sueldoDiario) : null;
      if (prevSal !== nextSal && (prevSal !== null || nextSal !== null)) {
        salaryChanges.push({ id: String(emp.id || k), nombre: String(emp.nombre || k), prev: prevSal, next: nextSal });
      }
    }
    if (salaryChanges.length > 0 && salaryChanges.length <= 5) {
      for (const c of salaryChanges) {
        events.push({
          ...baseActor,
          category: 'salaries',
          action: 'salary_updated',
          summary: `Cambió sueldo diario de #${c.id} ${c.nombre}: $${c.prev ?? 0} → $${c.next ?? 0}`,
          meta: c,
        });
      }
    } else if (salaryChanges.length > 5) {
      events.push({
        ...baseActor,
        category: 'salaries',
        action: 'salary_bulk_updated',
        summary: `Actualizó sueldo diario masivamente para ${salaryChanges.length} empleados`,
        meta: { count: salaryChanges.length, sample: salaryChanges.slice(0, 5) },
      });
    }
  }

  // 3. Cambios en calibración salarial (incrementos o confirmación)
  if (Array.isArray(body.evaluationRecords) && Array.isArray(beforeDb.evaluationRecords)) {
    const prevRecs = new Map<string, any>();
    for (const r of beforeDb.evaluationRecords) if (r?.id) prevRecs.set(String(r.id), r);
    let calibChanged = 0;
    let confirmedNow = 0;
    for (const r of body.evaluationRecords) {
      const prev = r?.id ? prevRecs.get(String(r.id)) : undefined;
      if (!prev) continue;
      if (prev.incrementoPesos !== r.incrementoPesos || prev.incrementoPorcentaje !== r.incrementoPorcentaje) {
        calibChanged++;
      }
      if (!prev.calibracionConfirmada && r.calibracionConfirmada) {
        confirmedNow++;
      }
    }
    if (confirmedNow > 0) {
      events.push({
        ...baseActor,
        category: 'salaries',
        action: 'calibration_confirmed',
        summary: `Confirmó calibración salarial de ${confirmedNow} colaborador(es)`,
        meta: { confirmedNow },
      });
    } else if (calibChanged > 0) {
      events.push({
        ...baseActor,
        category: 'salaries',
        action: 'calibration_adjusted',
        summary: `Ajustó montos de calibración salarial en ${calibChanged} registro(s)`,
        meta: { calibChanged },
      });
    }
  }

  // 4. Cambios de estatus en incidencias (aprobada / rechazada)
  if (Array.isArray(body.incidents) && Array.isArray(beforeDb.incidents)) {
    const prevInc = new Map<string, any>();
    for (const i of beforeDb.incidents) if (i?.id) prevInc.set(String(i.id), i);
    for (const inc of body.incidents) {
      if (!inc?.id) continue;
      const prev = prevInc.get(String(inc.id));
      if (prev && prev.status !== inc.status) {
        events.push({
          ...baseActor,
          category: 'incidents',
          action: `incident_${inc.status}`,
          summary: `Cambió incidencia "${inc.tipo}" de #${inc.empleadoId} (${inc.empleadoNombre || ''}): ${prev.status} → ${inc.status}`,
          meta: { incidentId: inc.id, employeeId: inc.empleadoId, prevStatus: prev.status, nextStatus: inc.status },
        });
      }
    }
  }

  // 5. Liberaciones de nómina
  if (body.releases && typeof body.releases === 'object') {
    const prevRel = (beforeDb.releases && typeof beforeDb.releases === 'object' ? beforeDb.releases : {}) as Record<string, any>;
    for (const [k, rel] of Object.entries(body.releases)) {
      const r = rel as any;
      const prev = prevRel[k];
      if (!prev && r) {
        events.push({
          ...baseActor,
          category: 'payroll',
          action: 'payroll_released',
          summary: `Liberó nómina lista "${r.supervisorNombre || k}" (Semana ${r.semanaNumero || '?'})`,
          meta: { releaseKey: k, supervisor: r.supervisorNombre, semana: r.semanaNumero },
        });
      } else if (prev && r && prev.status !== r.status) {
        events.push({
          ...baseActor,
          category: 'payroll',
          action: 'payroll_release_status',
          summary: `Actualizó liberación "${r.supervisorNombre || k}": ${prev.status} → ${r.status}`,
          meta: { releaseKey: k, prevStatus: prev.status, nextStatus: r.status },
        });
      }
    }
  }

  // 6. Dispersiones de nómina (nueva o eliminada)
  if (Array.isArray(body.dispersals)) {
    const prevDisps = Array.isArray(beforeDb.dispersals) ? beforeDb.dispersals : [];
    const prevIds = new Set(prevDisps.map((d: any) => String(d?.id || d?.semanaNumero)));
    for (const d of body.dispersals) {
      const key = String(d?.id || d?.semanaNumero);
      if (key && !prevIds.has(key)) {
        events.push({
          ...baseActor,
          category: 'payroll',
          action: 'payroll_dispersed',
          summary: `Dispersó nómina Semana ${d?.semanaNumero || key}`,
          meta: { semana: d?.semanaNumero, id: d?.id },
        });
      }
    }
    if (body.deleteDispersal && body.dispersals.length < prevDisps.length) {
      events.push({
        ...baseActor,
        category: 'payroll',
        action: 'payroll_dispersal_deleted',
        summary: `Eliminó dispersión de nómina (${prevDisps.length} → ${body.dispersals.length})`,
      });
    }
  }

  // 7. Configuración SMTP
  if (body.emailConfig && typeof body.emailConfig === 'object') {
    const prevHost = beforeDb.emailConfig?.smtpHost || '';
    const prevUser = beforeDb.emailConfig?.smtpUser || '';
    if (body.emailConfig.smtpHost !== prevHost || body.emailConfig.smtpUser !== prevUser) {
      events.push({
        ...baseActor,
        category: 'system',
        action: 'smtp_config_updated',
        summary: `Actualizó configuración SMTP (${body.emailConfig.smtpHost || 'sin host'} / ${body.emailConfig.smtpUser || 'sin usuario'})`,
      });
    }
  }

  return events;
}
