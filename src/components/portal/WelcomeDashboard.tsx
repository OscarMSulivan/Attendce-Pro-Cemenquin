/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  FileText,
  FileSpreadsheet,
  Users,
  Clock,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  FileCheck,
  Send,
  Award,
  Building2,
  Cpu,
  Calendar,
  MessageCircle,
} from 'lucide-react';
import {
  PortalUser,
  PayrollDispersal,
  userHasModuleAccess,
  getUserAllowedModules,
} from '../../types/portal';
import { DispersalCountdownTimer } from './DispersalCountdownTimer';
import { AnimatedNumber } from '../ui/AnimatedNumber';

interface WelcomeDashboardProps {
  currentUser: PortalUser;
  selectedWeek: string;
  currentWeekNumber: number;
  reportesCount: number;
  hasEmployees: boolean;
  hasEvents: boolean;
  onNavigateTab: (tab: string) => void;
  pendingIncidentsCount: number;
  pendingReleasesCount: number;
  isPayrollReleased?: boolean;
  supervisorPendingOvertimeCount?: number;
  supervisorPendingMissingPunchCount?: number;
  supervisorBlockingNoFormatCount?: number;
  supervisorTotalPendingTasks?: number;
  assignedSupervisorList?: string;
  onOpenSchedules?: () => void;
  onOpenAssign?: () => void;
  activeDispersal?: PayrollDispersal;
  horasLimiteLiberacion?: number;
}

export const WelcomeDashboard: React.FC<WelcomeDashboardProps> = ({
  currentUser,
  selectedWeek,
  currentWeekNumber,
  reportesCount,
  hasEmployees,
  hasEvents,
  onNavigateTab,
  pendingIncidentsCount,
  pendingReleasesCount,
  isPayrollReleased = false,
  supervisorPendingOvertimeCount = 0,
  supervisorPendingMissingPunchCount = 0,
  supervisorBlockingNoFormatCount = 0,
  supervisorTotalPendingTasks = 0,
  assignedSupervisorList,
  activeDispersal,
  horasLimiteLiberacion = 24,
}) => {
  const isSupervisor = currentUser.role === 'supervisor';
  const isSupervisorOnly = isSupervisor && !userHasModuleAccess(currentUser, 'nomina');
  const firstName = (currentUser.name || 'Usuario').split(/\s+/)[0];

  getUserAllowedModules(currentUser);

  const effectiveHorasLimite = activeDispersal?.horasLimite ?? horasLimiteLiberacion;
  const effectiveLimiteLiberacion = React.useMemo(() => {
    if (!activeDispersal) return undefined;
    if (activeDispersal.limiteLiberacion) return activeDispersal.limiteLiberacion;
    if (activeDispersal.fechaDispersion && effectiveHorasLimite > 0) {
      const dispTime = new Date(activeDispersal.fechaDispersion).getTime();
      if (!isNaN(dispTime)) {
        return new Date(dispTime + effectiveHorasLimite * 3600000).toISOString();
      }
    }
    return undefined;
  }, [activeDispersal, effectiveHorasLimite]);

  const isCancelledForUser = Boolean(
    activeDispersal &&
      (activeDispersal.cancelada ||
        (isSupervisor &&
          assignedSupervisorList &&
          activeDispersal.supervisoresCancelados?.some(
            s => s.trim().toUpperCase() === assignedSupervisorList.trim().toUpperCase()
          )))
  );

  // Construir lista accionable de pendientes reales (sin cajas anidadas)
  const priorityTasks = React.useMemo(() => {
    const rows: Array<{
      id: string;
      level: 'danger' | 'warn' | 'ok';
      title: string;
      desc: string;
      cta: string;
      tab: string;
    }> = [];

    if (isSupervisorOnly) {
      if (supervisorBlockingNoFormatCount > 0) {
        rows.push({
          id: 'sup-formats',
          level: 'danger',
          title: `${supervisorBlockingNoFormatCount} formato(s) de permiso/incidencia por adjuntar`,
          desc: 'Requerido antes de poder liberar tu lista semanal a Recursos Humanos.',
          cta: 'Adjuntar →',
          tab: 'trabajar_listas',
        });
      }
      if (supervisorPendingOvertimeCount > 0) {
        rows.push({
          id: 'sup-ot',
          level: 'warn',
          title: `${supervisorPendingOvertimeCount} jornada(s) con tiempo extra por autorizar`,
          desc: 'Confirma SÍ o NO para incluir o descartar las horas extras en pago.',
          cta: 'Autorizar →',
          tab: 'trabajar_listas',
        });
      }
      if (supervisorPendingMissingPunchCount > 0) {
        rows.push({
          id: 'sup-missing',
          level: 'warn',
          title: `${supervisorPendingMissingPunchCount} checada(s) incompleta(s) o falta(s) por revisar`,
          desc: 'Justifica o corrige los registros antes del cierre de semana.',
          cta: 'Revisar →',
          tab: 'trabajar_listas',
        });
      }
      if (rows.length === 0) {
        rows.push({
          id: 'sup-ok',
          level: 'ok',
          title: isPayrollReleased
            ? `Lista de Semana ${currentWeekNumber} liberada correctamente`
            : 'Sin pendientes bloqueantes en tu lista',
          desc: isPayrollReleased
            ? 'Recursos Humanos ya recibió tu lista validada.'
            : 'Tu lista está lista para revisión final y liberación.',
          cta: 'Ver lista →',
          tab: 'trabajar_listas',
        });
      }
    } else {
      if (!hasEmployees || !hasEvents) {
        rows.push({
          id: 'rh-files',
          level: 'warn',
          title: !hasEmployees
            ? 'Falta cargar el padrón de empleados'
            : 'Sin checadas cargadas para la semana activa',
          desc: !hasEmployees
            ? 'Sube el Excel del padrón para sincronizar nombres, listas y turnos.'
            : 'Descarga los relojes ZKTeco o sube el archivo de checadas para calcular la nómina.',
          cta: !hasEmployees ? 'Ir a Padrón →' : 'Ir a Dispersión →',
          tab: !hasEmployees ? 'empleados' : 'nomina',
        });
      }
      if (pendingReleasesCount > 0 && userHasModuleAccess(currentUser, 'semaforo')) {
        rows.push({
          id: 'rh-releases',
          level: 'warn',
          title: `${pendingReleasesCount} lista(s) de supervisor aún sin liberar`,
          desc: `Monitorea el avance de Semana ${currentWeekNumber} y envía recordatorios si vence el plazo.`,
          cta: 'Abrir Semáforo →',
          tab: 'semaforo',
        });
      }
      if (pendingIncidentsCount > 0 && userHasModuleAccess(currentUser, 'incidencias')) {
        rows.push({
          id: 'rh-incidents',
          level: 'danger',
          title: `${pendingIncidentsCount} solicitud(es) de incidencia esperando dictamen`,
          desc: 'Aprueba o rechaza antes de exportar el layout final a CONTPAQi.',
          cta: 'Dictaminar →',
          tab: 'incidencias',
        });
      }
      if (rows.length === 0) {
        rows.push({
          id: 'rh-all-good',
          level: 'ok',
          title: `Semana ${currentWeekNumber} al corriente (${reportesCount} colaboradores)`,
          desc: 'Padrón, checadas e incidencias en orden. Listo para auditoría o exportación CONTPAQi.',
          cta: 'Exportar CONTPAQi →',
          tab: userHasModuleAccess(currentUser, 'contpaqi') ? 'contpaqi' : 'nomina',
        });
      }
    }

    return rows;
  }, [
    isSupervisorOnly,
    supervisorBlockingNoFormatCount,
    supervisorPendingOvertimeCount,
    supervisorPendingMissingPunchCount,
    isPayrollReleased,
    currentWeekNumber,
    hasEmployees,
    hasEvents,
    pendingReleasesCount,
    pendingIncidentsCount,
    reportesCount,
    currentUser,
  ]);

  // Accesos frecuentes compactos (reemplaza el muro de 10 tarjetas gigantes)
  const quickShortcuts = [
    {
      id: 'nomina',
      label: 'Dispersión de Nómina',
      icon: Send,
      show: userHasModuleAccess(currentUser, 'nomina'),
    },
    {
      id: 'trabajar_listas',
      label: 'Trabajar Listas',
      icon: FileCheck,
      show: userHasModuleAccess(currentUser, 'trabajar_listas'),
    },
    {
      id: 'consulta_asistencias',
      label: 'Consulta Asistencias',
      icon: Calendar,
      show:
        userHasModuleAccess(currentUser, 'consulta_asistencias') ||
        userHasModuleAccess(currentUser, 'nomina'),
    },
    {
      id: 'checadores',
      label: 'Relojes Checadores',
      icon: Cpu,
      show:
        userHasModuleAccess(currentUser, 'checadores') ||
        userHasModuleAccess(currentUser, 'nomina'),
    },
    {
      id: 'checador_whatsapp',
      label: 'Checador WhatsApp',
      icon: MessageCircle,
      show: currentUser.role === 'admin' || currentUser.role === 'rh',
    },
    {
      id: 'empleados',
      label: 'Empleados y Listas',
      icon: Users,
      show:
        userHasModuleAccess(currentUser, 'empleados') ||
        userHasModuleAccess(currentUser, 'nomina'),
    },
    {
      id: 'contpaqi',
      label: 'Exportar CONTPAQi',
      icon: FileSpreadsheet,
      show: userHasModuleAccess(currentUser, 'contpaqi'),
    },
    {
      id: 'evaluaciones',
      label: 'Evaluaciones Anuales',
      icon: Award,
      show:
        userHasModuleAccess(currentUser, 'evaluaciones') ||
        userHasModuleAccess(currentUser, 'evaluaciones_admin') ||
        userHasModuleAccess(currentUser, 'calibracion'),
    },
    {
      id: 'departamentos',
      label: 'Departamentos',
      icon: Building2,
      show: userHasModuleAccess(currentUser, 'departamentos'),
    },
  ].filter(s => s.show);

  const step1Done = hasEmployees;
  const step2Done = hasEvents && reportesCount > 0;
  const step3Done = isSupervisorOnly
    ? isPayrollReleased
    : pendingReleasesCount === 0 && reportesCount > 0;
  const completedSteps = (step1Done ? 1 : 0) + (step2Done ? 1 : 0) + (step3Done ? 1 : 0);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className="max-w-[1220px] mx-auto space-y-5"
    >
      {/* 1. CABECERA LIMPIA (sin caja pesada ni blobs) */}
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-1">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Hola, {firstName}
            </h1>
            <span className="px-2.5 py-0.5 rounded-full bg-[#21222D] border border-white/[0.08] text-[11px] text-[#87888C] font-mono font-semibold">
              Semana {currentWeekNumber} · {selectedWeek.replace('|', ' al ')}
            </span>
            {activeDispersal && (
              <DispersalCountdownTimer
                limiteLiberacion={effectiveLimiteLiberacion}
                isReleased={isSupervisorOnly ? isPayrollReleased : false}
                isCancelled={isCancelledForUser}
              />
            )}
          </div>
          <p className="text-xs sm:text-sm text-[#87888C]">
            {isSupervisorOnly
              ? supervisorTotalPendingTasks > 0
                ? `Tu lista ${assignedSupervisorList || ''} tiene ${supervisorTotalPendingTasks} pendiente(s) antes de liberar.`
                : isPayrollReleased
                  ? `Tu lista de Semana ${currentWeekNumber} ya fue liberada a Recursos Humanos.`
                  : `Tu lista ${assignedSupervisorList || ''} está lista para revisión semanal.`
              : pendingReleasesCount > 0 || pendingIncidentsCount > 0
                ? `Tienes ${pendingReleasesCount} lista(s) por liberar y ${pendingIncidentsCount} incidencia(s) abiertas.`
                : `Operación semanal al corriente · ${reportesCount} colaboradores en cálculo.`}
          </p>
        </div>

        {/* 1 Acción Primaria + 1 Secundaria */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isSupervisorOnly ? (
            <>
              {userHasModuleAccess(currentUser, 'incidencias') && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('incidencias')}
                  className="px-3.5 py-2 rounded-lg bg-[#21222D] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-slate-200 cursor-pointer"
                >
                  Mis Solicitudes
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigateTab('trabajar_listas')}
                className={`btn-lift px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                  supervisorTotalPendingTasks > 0
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821]'
                }`}
              >
                {supervisorTotalPendingTasks > 0 ? (
                  <AlertTriangle className="w-3.5 h-3.5" />
                ) : (
                  <FileCheck className="w-3.5 h-3.5" />
                )}
                <span>
                  {isPayrollReleased ? 'Ver Mi Lista' : 'Trabajar Mi Lista'}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          ) : (
            <>
              {userHasModuleAccess(currentUser, 'semaforo') && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('semaforo')}
                  className="px-3.5 py-2 rounded-lg bg-[#21222D] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5 text-[#A9DFD8]" />
                  <span>Ver Semáforo</span>
                </button>
              )}
              {userHasModuleAccess(currentUser, 'nomina') && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('nomina')}
                  className="btn-lift px-4 py-2 rounded-lg bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Dispersar Nómina</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {/* 2. TIRA DE 4 MÉTRICAS TIPOGRÁFICAS LIMPIAS (sin barritas decorativas falsas) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigateTab(isSupervisorOnly ? 'trabajar_listas' : 'empleados')}
          className="text-left rounded-xl bg-[#21222D] border border-white/[0.08] hover:border-[#A9DFD8]/50 p-4 transition-all card-lift cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#87888C]">
            <span>Colaboradores</span>
            <span className="font-mono text-[10px]">SEM {currentWeekNumber}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <AnimatedNumber
              value={reportesCount}
              className="text-2xl font-bold text-white font-mono tabular-nums"
            />
          </div>
          <div
            className={`mt-1 text-[11px] font-medium ${
              hasEmployees && hasEvents ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {hasEmployees && hasEvents
              ? 'Padrón y checadas listos'
              : !hasEmployees
                ? 'Falta cargar padrón'
                : 'Falta cargar checadas'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab(isSupervisorOnly ? 'trabajar_listas' : 'semaforo')}
          className="text-left rounded-xl bg-[#21222D] border border-white/[0.08] hover:border-[#A9DFD8]/50 p-4 transition-all card-lift cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#87888C]">
            <span>{isSupervisorOnly ? 'Pendientes en Lista' : 'Listas por Liberar'}</span>
            <Activity className="w-3.5 h-3.5 text-[#87888C]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <AnimatedNumber
              value={isSupervisorOnly ? supervisorTotalPendingTasks : pendingReleasesCount}
              className={`text-2xl font-bold font-mono tabular-nums ${
                (isSupervisorOnly ? supervisorTotalPendingTasks : pendingReleasesCount) > 0
                  ? 'text-amber-300'
                  : 'text-emerald-400'
              }`}
            />
          </div>
          <div className="mt-1 text-[11px] text-[#87888C]">
            {(isSupervisorOnly ? supervisorTotalPendingTasks : pendingReleasesCount) === 0
              ? 'Todo al corriente'
              : 'Requiere seguimiento'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('incidencias')}
          className="text-left rounded-xl bg-[#21222D] border border-white/[0.08] hover:border-[#A9DFD8]/50 p-4 transition-all card-lift cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#87888C]">
            <span>Incidencias Abiertas</span>
            <FileText className="w-3.5 h-3.5 text-[#87888C]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <AnimatedNumber
              value={pendingIncidentsCount}
              className={`text-2xl font-bold font-mono tabular-nums ${
                pendingIncidentsCount > 0 ? 'text-sky-300' : 'text-emerald-400'
              }`}
            />
          </div>
          <div className="mt-1 text-[11px] text-[#87888C]">
            {pendingIncidentsCount === 0 ? 'Bandeja limpia' : 'Solicitudes por dictaminar'}
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigateTab(
              userHasModuleAccess(currentUser, 'checadores')
                ? 'checadores'
                : 'consulta_asistencias'
            )
          }
          className="text-left rounded-xl bg-[#21222D] border border-white/[0.08] hover:border-[#A9DFD8]/50 p-4 transition-all card-lift cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#87888C]">
            <span>Cierre Semanal</span>
            <Clock className="w-3.5 h-3.5 text-[#87888C]" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-bold text-white font-mono tabular-nums">
              {completedSteps}/3
            </span>
            <span className="text-xs text-[#87888C]">pasos</span>
          </div>
          <div
            className={`mt-1 text-[11px] font-medium ${
              completedSteps === 3 ? 'text-emerald-400' : 'text-[#87888C]'
            }`}
          >
            {completedSteps === 3 ? 'Semana lista para cierre' : 'En proceso semanal'}
          </div>
        </button>
      </section>

      {/* 3. WORKSPACE ASIMÉTRICO 68% / 32% */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Columna Izquierda: Pendientes Prioritarios + Accesos Frecuentes */}
        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-xl bg-[#21222D] border border-white/[0.08] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white">Pendientes prioritarios</h2>
                <p className="text-[11px] text-[#87888C]">
                  Solo las acciones que requieren atención en Semana {currentWeekNumber}
                </p>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-[#171821] border border-white/[0.08] text-[10px] font-mono font-semibold text-[#87888C]">
                {priorityTasks.length} {priorityTasks.length === 1 ? 'elemento' : 'elementos'}
              </span>
            </div>

            <div className="divide-y divide-white/[0.06]">
              {priorityTasks.map(task => (
                <div
                  key={task.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#171821]/60 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                        task.level === 'danger'
                          ? 'bg-rose-500'
                          : task.level === 'warn'
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs sm:text-[13px] font-semibold text-white">
                        {task.title}
                      </div>
                      <div className="text-[11.5px] text-[#87888C] mt-0.5">{task.desc}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateTab(task.tab)}
                    className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-white whitespace-nowrap self-start sm:self-center shrink-0 cursor-pointer"
                  >
                    {task.cta}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Accesos frecuentes compactos */}
          {quickShortcuts.length > 0 && (
            <div className="rounded-xl bg-[#21222D] border border-white/[0.08] overflow-hidden">
              <div className="px-5 py-3 border-b border-white/[0.06] flex items-center justify-between">
                <h2 className="text-xs font-bold text-white">Accesos frecuentes</h2>
                <span className="text-[11px] text-[#87888C]">Atajos rápidos de tu perfil</span>
              </div>
              <div className="p-4 flex flex-wrap gap-2">
                {quickShortcuts.map(item => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onNavigateTab(item.id)}
                      className="px-3 py-2 rounded-lg bg-[#171821] hover:bg-[#A9DFD8]/15 border border-white/[0.08] hover:border-[#A9DFD8]/40 text-xs font-semibold text-slate-200 hover:text-[#A9DFD8] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Icon className="w-3.5 h-3.5 text-[#A9DFD8]" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Columna Derecha: Checklist de Cierre Semanal */}
        <div className="lg:col-span-4 rounded-xl bg-[#21222D] border border-white/[0.08] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-white">Cierre Semana {currentWeekNumber}</h2>
              <p className="text-[11px] text-[#87888C]">Flujo operativo</p>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-[#171821] border border-white/[0.08] text-[10px] font-mono font-semibold text-[#87888C]">
              {completedSteps} / 3
            </span>
          </div>

          <div className="p-5 space-y-4">
            <div className="flex items-start gap-3">
              <span
                className={`w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 border ${
                  step1Done
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                }`}
              >
                {step1Done ? <CheckCircle2 className="w-3.5 h-3.5" /> : '1'}
              </span>
              <div>
                <div className="text-xs font-semibold text-white">Padrón y horarios</div>
                <div className="text-[11px] text-[#87888C] mt-0.5">
                  {step1Done
                    ? 'Colaboradores y turnos sincronizados.'
                    : 'Pendiente cargar catálogo de empleados.'}
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span
                className={`w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 border ${
                  step2Done
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : step1Done
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-[#171821] text-[#87888C] border-white/[0.08]'
                }`}
              >
                {step2Done ? <CheckCircle2 className="w-3.5 h-3.5" /> : '2'}
              </span>
              <div>
                <div className="text-xs font-semibold text-white">Checadas y dispersión</div>
                <div className="text-[11px] text-[#87888C] mt-0.5">
                  {step2Done
                    ? `${reportesCount} colaboradores en cálculo semanal.`
                    : 'Descarga checadores o carga archivo de checadas.'}
                </div>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span
                className={`w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center shrink-0 border ${
                  step3Done
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : step2Done
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-[#171821] text-[#87888C] border-white/[0.08]'
                }`}
              >
                {step3Done ? <CheckCircle2 className="w-3.5 h-3.5" /> : '3'}
              </span>
              <div>
                <div className="text-xs font-semibold text-white">
                  {isSupervisorOnly ? 'Liberación de tu lista' : 'Liberación y CONTPAQi'}
                </div>
                <div className="text-[11px] text-[#87888C] mt-0.5">
                  {step3Done
                    ? 'Listo para exportación final de nómina.'
                    : isSupervisorOnly
                      ? `${supervisorTotalPendingTasks} pendiente(s) por validar.`
                      : `${pendingReleasesCount} lista(s) aún pendientes de liberar.`}
                </div>
              </div>
            </div>
          </div>

          <div className="mx-5 mb-5 px-3 py-2.5 rounded-lg bg-[#171821] border border-white/[0.08] flex items-center justify-between text-[11px]">
            <span className="text-[#87888C]">Sincronización</span>
            <span className="font-mono font-bold text-emerald-400">● En vivo · SSE</span>
          </div>
        </div>
      </section>
    </motion.div>
  );
};
