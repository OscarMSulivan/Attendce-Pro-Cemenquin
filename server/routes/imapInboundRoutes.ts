/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type express from 'express';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  parseReturnedPayrollExcel,
  type ParsedReturnedPayrollExcel,
} from '../../src/services/payrollEmailWorkbook';

export interface ImapInboundRouteDeps {
  app: express.Express;
  requireAdminOrRh: express.RequestHandler;
  readDatabase: () => Record<string, any>;
  writeDatabase: (partial: Record<string, any>) => Record<string, any>;
  resolveEmailConfig: () => {
    smtpHost?: string;
    smtpPort?: number;
    smtpUser?: string;
    smtpPass?: string;
  };
  broadcastRealtimeEvent: (payload: Record<string, unknown>) => void;
  recordAudit: (ev: Record<string, any>) => void;
  safeErrorMessage: (err: unknown, fallback: string) => string;
}

export function inferImapServer(smtpHost?: string, smtpUser?: string): { host: string; port: number } | null {
  const envHost = String(process.env.IMAP_HOST || '').trim();
  const envPort = Number(process.env.IMAP_PORT || 993);
  if (envHost) {
    return { host: envHost, port: Number.isFinite(envPort) ? envPort : 993 };
  }

  const h = String(smtpHost || '').trim().toLowerCase();
  const userDomain = String(smtpUser || '').split('@')[1]?.trim().toLowerCase() || '';

  if (h.includes('gmail') || userDomain === 'gmail.com') {
    return { host: 'imap.gmail.com', port: 993 };
  }
  if (h.includes('hostinger')) {
    return { host: 'imap.hostinger.com', port: 993 };
  }
  if (h.includes('titan.email')) {
    return { host: 'imap.titan.email', port: 993 };
  }
  if (
    h.includes('office365') ||
    h.includes('outlook') ||
    userDomain === 'outlook.com' ||
    userDomain === 'hotmail.com'
  ) {
    return { host: 'outlook.office365.com', port: 993 };
  }
  if (h.startsWith('smtp.')) {
    return { host: `imap.${h.slice(5)}`, port: 993 };
  }
  if (h) {
    return { host: h, port: 993 };
  }
  return null;
}

function normKey(v: unknown): string {
  return String(v || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function normEmpId(v: unknown): string {
  const s = String(v || '').trim().replace(/^#/, '');
  if (!s) return '';
  return /^\d+$/.test(s) ? String(parseInt(s, 10)).padStart(5, '0') : s.toUpperCase();
}

function applyParsedExcelToReports(
  reports: any[],
  parsed: ParsedReturnedPayrollExcel
): { updated: any[]; appliedCount: number } {
  if (!Array.isArray(reports) || reports.length === 0 || parsed.dayUpdates.length === 0) {
    return { updated: reports, appliedCount: 0 };
  }
  const updatesByKey = new Map<string, (typeof parsed.dayUpdates)[number]>();
  for (const upd of parsed.dayUpdates) {
    updatesByKey.set(`${normEmpId(upd.empId)}|${upd.isoDate}`, upd);
  }

  let appliedCount = 0;
  const updated = reports.map(rep => {
    const repId = normEmpId(rep?.empleado?.id);
    if (!repId || !Array.isArray(rep?.dias)) return rep;
    let repChanged = false;
    const nextDias = rep.dias.map((d: any) => {
      const upd = updatesByKey.get(`${repId}|${d?.isoDate}`);
      if (!upd) return d;
      repChanged = true;
      appliedCount++;
      const nextEntrada = upd.newEntrada || d.entrada;
      const nextSalida = upd.newSalida || d.salida;
      const nextInc =
        upd.newIncidence ||
        (upd.addedPunchesCount > 0 ? 'Checado sin Gafete' : d.incidencia);
      const formatNote =
        upd.addedPunchesCount > 0 && upd.missingBothOriginally
          ? 'Requiere subir formato firmado a RH en el sistema.'
          : '';
      const teNote =
        upd.overtimeApproved === true
          ? 'Tiempo extra autorizado por correo'
          : upd.overtimeApproved === false
          ? 'Tiempo extra NO autorizado por correo'
          : '';
      const combinedNote = [d.notaSupervisorDia, upd.newNote, teNote, formatNote]
        .map(s => String(s || '').trim())
        .filter(Boolean)
        .filter((v, idx, arr) => arr.indexOf(v) === idx)
        .join(' · ');

      return {
        ...d,
        entrada: nextEntrada,
        salida: nextSalida,
        incidencia: nextInc,
        ...(typeof upd.overtimeApproved === 'boolean'
          ? { horasExtrasAutorizadas: upd.overtimeApproved }
          : {}),
        modificadoPorSupervisor: true,
        tipoModificacionSupervisor:
          upd.addedPunchesCount > 0 ? 'checada_manual' : 'incidencia_manual',
        ...(combinedNote ? { notaSupervisorDia: combinedNote } : {}),
      };
    });
    if (!repChanged) return rep;
    const nextTotalExtra = nextDias.reduce(
      (acc: number, day: any) =>
        acc + (day?.horasExtrasAutorizadas === true ? Number(day?.hExtra || 0) : 0),
      0
    );
    return { ...rep, dias: nextDias, totalExtra: nextTotalExtra };
  });

  return { updated, appliedCount };
}

export function registerImapInboundRoutes(deps: ImapInboundRouteDeps): void {
  const {
    app,
    requireAdminOrRh,
    readDatabase,
    writeDatabase,
    resolveEmailConfig,
    broadcastRealtimeEvent,
    recordAudit,
    safeErrorMessage,
  } = deps;

  let isPollingImap = false;
  let lastImapCheckAt: string | null = null;
  let lastImapError: string | null = null;

  async function processInboundPayrollEmails(): Promise<{
    ok: boolean;
    checkedCount: number;
    processed: Array<{
      semanaNumero: number;
      supervisorName: string;
      senderEmail: string;
      fileName: string;
      updatesApplied: number;
      csgAutoApproved: number;
      csgPendingFormat: number;
    }>;
    error?: string;
  }> {
    if (isPollingImap) {
      return { ok: true, checkedCount: 0, processed: [] };
    }

    const emailCfg = resolveEmailConfig();
    const user = String(emailCfg.smtpUser || '').trim();
    const pass = String(emailCfg.smtpPass || '').trim();
    const imapServer = inferImapServer(emailCfg.smtpHost, user);

    if (!user || !pass || !imapServer) {
      return {
        ok: false,
        checkedCount: 0,
        processed: [],
        error: 'Configura primero el correo SMTP (usuario, contraseña y servidor) para recibir respuestas por IMAP.',
      };
    }

    isPollingImap = true;
    const processed: Array<{
      semanaNumero: number;
      supervisorName: string;
      senderEmail: string;
      fileName: string;
      updatesApplied: number;
      csgAutoApproved: number;
      csgPendingFormat: number;
    }> = [];
    let checkedCount = 0;

    const client = new ImapFlow({
      host: imapServer.host,
      port: imapServer.port,
      secure: imapServer.port === 993,
      auth: { user, pass },
      logger: false,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        const unseenUids = await client.search({ seen: false }, { uid: true });
        const targetUids = Array.isArray(unseenUids) ? unseenUids.slice(-25) : [];
        checkedCount = targetUids.length;

        for (const uid of targetUids) {
          const msg = await client.fetchOne(uid, { source: true }, { uid: true });
          if (!msg || !msg.source) continue;

          const parsedMail = await simpleParser(msg.source as Buffer);
          const attachments = Array.isArray(parsedMail.attachments) ? parsedMail.attachments : [];
          const xlsxAtts = attachments.filter(att => {
            const fname = String(att.filename || '').toLowerCase();
            return fname.endsWith('.xlsx') && att.content && att.content.length > 0;
          });
          if (xlsxAtts.length === 0) continue;

          const senderEmail = parsedMail.from?.value?.[0]?.address || '';
          let matchedCemenqExcel = false;

          for (const att of xlsxAtts) {
            const result = await parseReturnedPayrollExcel(att.content, senderEmail);
            if (!result) continue;
            matchedCemenqExcel = true;

            const db = readDatabase();
            const nowIso = new Date().toISOString();
            const supKey = result.supervisorName.trim().toUpperCase();
            const releaseKey = `${result.semanaNumero}_${supKey}`;

            // 1. Aplicar cambios de entradas/salidas/códigos a reportes y snapshot de dispersión
            const repApplied = applyParsedExcelToReports(
              Array.isArray(db.reportes) ? db.reportes : [],
              result
            );
            let totalApplied = repApplied.appliedCount;

            const nextDispersals = Array.isArray(db.dispersals)
              ? db.dispersals.map((d: any) => {
                  if (!d || Number(d.semanaNumero) !== result.semanaNumero) return d;
                  if (!Array.isArray(d.reportesSnapshot)) return d;
                  const snapRes = applyParsedExcelToReports(d.reportesSnapshot, result);
                  totalApplied = Math.max(totalApplied, snapRes.appliedCount);
                  return { ...d, reportesSnapshot: snapRes.updated };
                })
              : db.dispersals;

            // 2. Registrar incidencias automáticas de Checado sin Gafete (sin duplicar)
            const prevIncidents = Array.isArray(db.incidents) ? db.incidents : [];
            const existingIncIds = new Set(prevIncidents.map((i: any) => String(i?.id || '')));
            const freshIncidents = result.autoIncidents.filter(i => !existingIncIds.has(i.id));
            const nextIncidents = [...freshIncidents, ...prevIncidents];

            // 3. Liberar automáticamente la lista del supervisor
            const prevReleases =
              db.releases && typeof db.releases === 'object' ? { ...db.releases } : {};
            const summaryNote = [
              `Liberada automáticamente al recibir Excel por correo (${senderEmail || supKey}).`,
              result.dayUpdates.length > 0 ? `${result.dayUpdates.length} día(s) actualizados.` : 'Sin cambios respecto al envío original.',
              result.overtimeApprovedCount > 0 ? `${result.overtimeApprovedCount} día(s) con Tiempo Extra autorizado.` : '',
              result.overtimeRejectedCount > 0 ? `${result.overtimeRejectedCount} día(s) con Tiempo Extra NO autorizado.` : '',
              result.autoApprovedCsgCount > 0 ? `${result.autoApprovedCsgCount} Checado sin Gafete auto-aprobado(s).` : '',
              result.pendingFormatCount > 0
                ? `⚠️ ${result.pendingFormatCount} caso(s) con 2 checadas faltantes requieren formato firmado en RH.`
                : '',
            ]
              .filter(Boolean)
              .join(' ');

            prevReleases[releaseKey] = {
              ...(prevReleases[releaseKey] || {}),
              id: releaseKey,
              semanaNumero: result.semanaNumero,
              semanaPeriodo:
                (Array.isArray(db.dispersals)
                  ? db.dispersals.find((d: any) => Number(d?.semanaNumero) === result.semanaNumero)
                      ?.semanaPeriodo
                  : undefined) ||
                db.selectedWeek ||
                '',
              supervisorNombre: supKey,
              status: 'liberado',
              liberadoPor: senderEmail ? `Correo (${senderEmail})` : supKey,
              fechaLiberacion: nowIso,
              empleadosCount: result.totalEmployeesInSheet,
              comentarios: summaryNote,
              archivoTrabajadoNombre: att.filename || `nomina_sem_${result.semanaNumero}.xlsx`,
            };

            // 4. Notificación en tiempo real para RH / Nóminas
            const prevNotifs = Array.isArray(db.notifications) ? db.notifications : [];
            const notif = {
              id: `notif_mail_rel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              tipo: 'liberacion',
              titulo: `📬 Nómina Liberada por Correo — ${supKey} (Sem ${result.semanaNumero})`,
              mensaje: summaryNote,
              fecha: nowIso,
              leida: false,
              semanaNumero: result.semanaNumero,
              targetSupervisor: supKey,
              targetRole: 'rh',
            };
            const nextNotifications = [notif, ...prevNotifs].slice(0, 100);

            writeDatabase({
              reportes: repApplied.updated,
              dispersals: nextDispersals,
              incidents: nextIncidents,
              releases: prevReleases,
              notifications: nextNotifications,
            });

            broadcastRealtimeEvent({
              type: 'portal_sync_refresh',
              timestamp: nowIso,
            });

            recordAudit({
              category: 'payroll',
              action: 'email_excel_auto_release',
              actorId: 'email_inbound',
              actorName: senderEmail || supKey,
              actorRole: 'supervisor',
              summary: `Auto-liberó Semana ${result.semanaNumero} (${supKey}) vía Excel por correo: ${result.dayUpdates.length} ajuste(s), ${freshIncidents.length} Checado sin Gafete`,
            });

            processed.push({
              semanaNumero: result.semanaNumero,
              supervisorName: supKey,
              senderEmail,
              fileName: att.filename || 'nomina.xlsx',
              updatesApplied: totalApplied,
              csgAutoApproved: result.autoApprovedCsgCount,
              csgPendingFormat: result.pendingFormatCount,
            });
          }

          // Marcar como leído únicamente si contenía un Excel de nómina CemenQtime procesado
          if (matchedCemenqExcel) {
            await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
          }
        }
      } finally {
        lock.release();
      }

      await client.logout();
      lastImapCheckAt = new Date().toISOString();
      lastImapError = null;
      return { ok: true, checkedCount, processed };
    } catch (err: any) {
      lastImapError = safeErrorMessage(err, 'No se pudo conectar al buzón IMAP.');
      try {
        client.close();
      } catch {
        // ignore
      }
      return {
        ok: false,
        checkedCount,
        processed,
        error: lastImapError,
      };
    } finally {
      isPollingImap = false;
    }
  }

  // Endpoint manual para RH / Admin: revisar el correo entrante al instante
  app.post('/api/notifications/check-inbound-emails', requireAdminOrRh, async (_req, res) => {
    const result = await processInboundPayrollEmails();
    return res.status(result.ok ? 200 : 400).json({
      ...result,
      lastImapCheckAt,
      lastImapError,
    });
  });

  // Revisión automática en segundo plano cada 4 minutos (solo si hay credenciales SMTP/IMAP configuradas)
  setInterval(() => {
    const cfg = resolveEmailConfig();
    if (!cfg.smtpUser || !cfg.smtpPass) return;
    void processInboundPayrollEmails().then(r => {
      if (r.processed.length > 0) {
        console.log(
          `[IMAP-AUTO] Procesados ${r.processed.length} Excel(es) de nómina por correo: ${r.processed
            .map(p => `${p.supervisorName} Sem ${p.semanaNumero}`)
            .join(', ')}`
        );
      }
    });
  }, 4 * 60 * 1000);
}
