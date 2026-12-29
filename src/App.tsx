/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import { SidebarNav } from './components/SidebarNav';
import { CommandPalette } from './components/portal/CommandPalette';
import { StatsPanel } from './components/StatsPanel';
import { ExecutiveSummary } from './components/ExecutiveSummary';
import { FileDropzoneSection } from './components/FileDropzoneSection';
import { ControlsBar } from './components/ControlsBar';
import { AttendanceTable } from './components/AttendanceTable';
import { ScheduleModal } from './components/ScheduleModal';
import { AssignScheduleModal } from './components/AssignScheduleModal';
import { RawPunchAuditModal } from './components/RawPunchAuditModal';
import { ConfigModal } from './components/ConfigModal';
import { OvertimeConfigModal } from './components/OvertimeConfigModal';

import { 
  AppConfig, 
  DEFAULT_OVERTIME_RULES,
  Employee, 
  EmployeeReport, 
  EventsDB, 
  isEmployeeActive,
  OvertimeRulesConfig,
  PayrollSummary, 
  ProcessedDay,
  ReadingMode, 
  ScheduleConfig 
} from './types/attendance';
import { 
  generatePayrollWeeks, 
  PayrollWeekOption,
  detectPayrollWeekFromDates,
  getDateRangeISO,
  normalizeEmployeeId,
  normalizeSupervisorName
} from './utils/calendarUtils';
import {
  mergeAsignacionesToEmployees,
  recomputeSummaryFromReports as recomputePayrollSummary,
  employeeReportHasActivityInWeek,
} from './utils/reportSummaryUtils';

import { 
  HORARIOS_POR_DEFECTO,
  StorageService 
} from './services/storageService';
import { 
  calcularMetricasDia,
  consolidarEventosConHorarios, 
  generarReporteAsistencia,
  getScheduleForDay,
  resolveScheduleCodeInCatalog,
  sincronizarReportesConHorarios
} from './core/attendanceEngine';
import saveAs from 'file-saver';

// Importaciones del Portal RH y Supervisores (Code-Splitting con React.lazy para carga rápida)
import { UserSessionBar } from './components/portal/UserSessionBar';
import { NewIncidentModal } from './components/portal/NewIncidentModal';
import { SupervisorReleaseModal } from './components/portal/SupervisorReleaseModal';
import { SendPayrollEmailModal } from './components/portal/SendPayrollEmailModal';
import { LoginView } from './components/portal/LoginView';
import { ForcePasswordChangeModal } from './components/portal/ForcePasswordChangeModal';
import { ForceTwoFactorSetupModal } from './components/portal/ForceTwoFactorSetupModal';
import { RolePickerModal } from './components/portal/RolePickerModal';
import {
  NewEmployeeAssignmentDraft,
  NewEmployeesDetectedModal,
} from './components/portal/NewEmployeesDetectedModal';
import { DisperseByListModal } from './components/portal/DisperseByListModal';
import {
  DayResolutionPayload,
  MissingPunchFormatModal,
  ResolutionMode,
} from './components/portal/MissingPunchFormatModal';
import { WelcomeDashboard } from './components/portal/WelcomeDashboard';
import {
  DispersionModeSelector,
  DispersionWorkspaceMode,
} from './components/portal/DispersionModeSelector';

const RHPayrollMonitorView = React.lazy(() =>
  import('./components/portal/RHPayrollMonitorView').then(m => ({ default: m.RHPayrollMonitorView }))
);
const SupervisorWorkspaceView = React.lazy(() =>
  import('./components/portal/SupervisorWorkspaceView').then(m => ({ default: m.SupervisorWorkspaceView }))
);
const IncidentsManagementView = React.lazy(() =>
  import('./components/portal/IncidentsManagementView').then(m => ({ default: m.IncidentsManagementView }))
);
const AdminUsersView = React.lazy(() =>
  import('./components/portal/AdminUsersView').then(m => ({ default: m.AdminUsersView }))
);
const EmployeesDirectoryView = React.lazy(() =>
  import('./components/portal/EmployeesDirectoryView').then(m => ({ default: m.EmployeesDirectoryView }))
);
const DepartmentsCatalogView = React.lazy(() =>
  import('./components/portal/DepartmentsCatalogView').then(m => ({ default: m.DepartmentsCatalogView }))
);
const BiometricDevicesView = React.lazy(() =>
  import('./components/portal/BiometricDevicesView').then(m => ({ default: m.BiometricDevicesView }))
);
const AttendanceLookupView = React.lazy(() =>
  import('./components/portal/AttendanceLookupView').then(m => ({ default: m.AttendanceLookupView }))
);
const ContpaqiExportView = React.lazy(() =>
  import('./components/portal/ContpaqiExportView').then(m => ({ default: m.ContpaqiExportView }))
);
const PixelOfficeMonitorView = React.lazy(() =>
  import('./components/portal/PixelOfficeMonitorView').then(m => ({ default: m.PixelOfficeMonitorView }))
);
const EvaluationsModuleView = React.lazy(() =>
  import('./components/portal/evaluations/EvaluationsModuleView').then(m => ({ default: m.EvaluationsModuleView }))
);
const WhatsAppCheckinPilotView = React.lazy(() =>
  import('./components/portal/field/WhatsAppCheckinPilotView').then(m => ({ default: m.WhatsAppCheckinPilotView }))
);
const MobileFieldCheckinPage = React.lazy(() =>
  import('./components/portal/field/MobileFieldCheckinPage').then(m => ({ default: m.MobileFieldCheckinPage }))
);
import type { FieldCheckinRecord } from './types/fieldCheckin';
import { PortalService } from './services/portalService';
import { PushNotificationService } from './services/pushNotificationService';
import {
  DepartmentRecord,
  PortalUser,
  UserRole,
  IncidentRequest,
  PayrollRelease,
  PayrollDispersal,
  PortalNotification,
  PayrollModificationLog,
  IncidentType,
  EmailServerConfig,
  UserLivePresence,
  LiveActivityLogEntry,
  getUserAllowedLists,
  getUserRoles,
  userHasModuleAccess,
  userHasAnyAdminPanelAccess,
  doesIncidentSkipRHValidation,
} from './types/portal';
import {
  EvaluationCampaign,
  EmployeeEvaluationRecord,
} from './types/evaluations';
import { ListChecks, Send, Mail, CheckCircle2 } from 'lucide-react';
import { ToastContainer, ToastItem, ToastType } from './components/Toast';


export default function App() {
  // Configuración y persistencia
  const [config, setConfig] = useState<AppConfig>(StorageService.loadConfig);
  const [horarios, setHorarios] = useState<Record<string, ScheduleConfig>>(StorageService.loadHorarios);
  const [asignaciones, setAsignaciones] = useState<Record<string, string>>(StorageService.loadAsignaciones);
  const [savedEmployeesInfo, setSavedEmployeesInfo] = useState<{ count: number; savedAt: string } | null>(() => {
    const saved = StorageService.loadSavedEmployees();
    return saved && saved.empleados && Object.keys(saved.empleados).length > 0
      ? { count: Object.keys(saved.empleados).length, savedAt: saved.savedAt }
      : null;
  });

  // Bases de datos en memoria (empleadosDB se inicializa directamente desde el padrón permanente guardado)
  const [empleadosDB, setEmpleadosDB] = useState<Record<string, Employee>>(
    () => StorageService.loadSavedEmployees()?.empleados || {}
  );
  const [eventosDB, setEventosDB] = useState<EventsDB>({});
  const [vacacionesDB, setVacacionesDB] = useState<Record<string, Record<string, string>>>({});

  // Carga y estado
  const [isLoadingEmployees, setIsLoadingEmployees] = useState<boolean>(false);
  const [isLoadingEvents, setIsLoadingEvents] = useState<boolean>(false);
  const [isLoadingVacations, setIsLoadingVacations] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isExportingAll, setIsExportingAll] = useState<boolean>(false);
  const [isSendEmailModalOpen, setIsSendEmailModalOpen] = useState<boolean>(false);
  const [pendingRoleSelection, setPendingRoleSelection] = useState<boolean>(false);
  const [pendingNewEmployees, setPendingNewEmployees] = useState<{
    employees: Employee[];
    fileName: string;
    skippedCount: number;
  } | null>(null);
  const [pendingRedispersePrompt, setPendingRedispersePrompt] = useState<{
    reason: string;
    semanaNumero: number;
    semanaPeriodo: string;
    affectedSupervisors: string[];
  } | null>(null);
  const [pendingRedisperseReminder, setPendingRedisperseReminder] = useState<{
    semanaNumero: number;
    semanaPeriodo: string;
    affectedSupervisors: string[];
    changesCount: number;
  } | null>(null);
  const [isExplicitSaving, setIsExplicitSaving] = useState<boolean>(false);

  // Semanas de nómina (soporte multi-año 2025-2028+)
  const [selectedYear, setSelectedYear] = useState<number>(() => {
    const savedWeek = StorageService.loadReportesState()?.selectedWeek || '';
    const endPart = savedWeek.split('|')[1] || savedWeek.split('|')[0] || '';
    const yr = parseInt(endPart.slice(0, 4), 10);
    return !isNaN(yr) && yr >= 2020 && yr <= 2035 ? yr : 2026;
  });
  const payrollWeeks = useMemo<PayrollWeekOption[]>(
    () => generatePayrollWeeks(selectedYear),
    [selectedYear]
  );
  const [selectedWeek, setSelectedWeek] = useState<string>(
    () => StorageService.loadReportesState()?.selectedWeek || generatePayrollWeeks(2026)[0]?.value || ''
  );
  const handleSelectYear = useCallback(
    (newYear: number) => {
      setSelectedYear(newYear);
      const newWeeks = generatePayrollWeeks(newYear);
      if (newWeeks.length > 0 && !newWeeks.some((w) => w.value === selectedWeek)) {
        const currentIdx = payrollWeeks.findIndex((w) => w.value === selectedWeek);
        const nextWeek = newWeeks[currentIdx >= 0 && currentIdx < newWeeks.length ? currentIdx : 0];
        if (nextWeek) setSelectedWeek(nextWeek.value);
      }
    },
    [payrollWeeks, selectedWeek]
  );
  const [selectedSupervisor, setSelectedSupervisor] = useState<string>('');
  const [selectedCompany, setSelectedCompany] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [emailDestino, setEmailDestino] = useState<string>(config.emailDestino || '');

  // Mensaje de estado
  const [statusMessage, setStatusMessage] = useState<string>('Esperando archivos de nómina...');
  const [statusType, setStatusType] = useState<'info' | 'success' | 'warning' | 'error'>('info');

  // Sistema de notificaciones Toast flotantes para feedback de acciones masivas y cambios críticos
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback((message: string, type: ToastType = 'success', title?: string, duration = 4500) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const newToast: ToastItem = { id, type, message, title, duration };
    setToasts(prev => [newToast, ...prev.slice(0, 3)]);
  }, []);

  const handleDismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  // Avisar al usuario si falla un guardado hacia el servidor (/api/portal/sync)
  useEffect(() => {
    let lastErrorToastAt = 0;
    const onSyncError = (ev: Event) => {
      const now = Date.now();
      if (now - lastErrorToastAt < 15000) return;
      lastErrorToastAt = now;
      const detail = (ev as CustomEvent<{ message?: string }>).detail;
      showToast(
        detail?.message || 'No se pudieron guardar los últimos cambios en el servidor.',
        'error',
        'Error de guardado',
        7000
      );
    };
    window.addEventListener('cemenqtime:sync-error', onSyncError);
    return () => window.removeEventListener('cemenqtime:sync-error', onSyncError);
  }, [showToast]);

  // Reporte calculado (hidratado inicialmente desde localStorage y sincronizado con los horarios vigentes)
  const [reportes, setReportes] = useState<EmployeeReport[]>(() => {
    const savedRep = StorageService.loadReportesState()?.reportes || [];
    if (savedRep.length === 0) return [];
    const initHorarios = StorageService.loadHorarios();
    const initAsignaciones = StorageService.loadAsignaciones();
    const initEmpleados = StorageService.loadSavedEmployees()?.empleados || {};
    const initConfig = StorageService.loadConfig();
    return sincronizarReportesConHorarios(savedRep, initHorarios, initAsignaciones, initEmpleados, {}, {
      jornadaBase: initConfig.jornadaBase,
      modoLectura: initConfig.modoLectura,
      minutosRebote: initConfig.minutosRebote,
      overtimeRules: initConfig.overtimeRules,
      toleranciaAntes: initConfig.toleranciaAntes,
      toleranciaDespues: initConfig.toleranciaDespues,
      comidaDefault: initConfig.comidaDefault,
    });
  });
  const [resumen, setResumen] = useState<PayrollSummary | null>(
    () => StorageService.loadReportesState()?.resumen || null
  );

  // Modales
  const [isSchedulesOpen, setIsSchedulesOpen] = useState<boolean>(false);
  const [isAssignOpen, setIsAssignOpen] = useState<boolean>(false);
  const [isRawPunchesOpen, setIsRawPunchesOpen] = useState<boolean>(false);
  const [isConfigOpen, setIsConfigOpen] = useState<boolean>(false);
  const [isOvertimeConfigOpen, setIsOvertimeConfigOpen] = useState<boolean>(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Estado del Portal Multirrol (Admin, RH, Supervisores)
  const [portalUsers, setPortalUsers] = useState<PortalUser[]>(() => PortalService.loadUsers());
  const [activeUserId, setActiveUserId] = useState<string>(() => PortalService.loadActiveUserId());
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => PortalService.isSessionAuthenticated());
  const [hydrationNonce, setHydrationNonce] = useState<number>(0);
  const [portalTab, setPortalTab] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('cemenqtime_active_tab_v1');
      const allowed = new Set([
        'inicio',
        'oficina_live',
        'checador_whatsapp',
        'checadores',
        'nomina',
        'trabajar_listas',
        'semaforo',
        'incidencias',
        'consulta_asistencias',
        'contpaqi',
        'empleados',
        'departamentos',
        'evaluaciones',
        'usuarios',
      ]);
      if (saved && allowed.has(saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return 'inicio';
  });

  useEffect(() => {
    try {
      if (portalTab) {
        localStorage.setItem('cemenqtime_active_tab_v1', portalTab);
      }
    } catch {
      // ignore storage errors
    }
  }, [portalTab]);
  const [dispersionMode, setDispersionMode] = useState<DispersionWorkspaceMode>('prompt');
  const [incidents, setIncidents] = useState<IncidentRequest[]>(() => PortalService.loadIncidents());
  const [releases, setReleases] = useState<Record<string, PayrollRelease>>(() => PortalService.loadReleases());
  const [dispersals, setDispersals] = useState<PayrollDispersal[]>(() => PortalService.loadDispersals());
  const [notifications, setNotifications] = useState<PortalNotification[]>(() => PortalService.loadNotifications());
  const [evaluationCampaigns, setEvaluationCampaigns] = useState<EvaluationCampaign[]>(() =>
    PortalService.getEvaluationCampaigns()
  );
  const [evaluationRecords, setEvaluationRecords] = useState<EmployeeEvaluationRecord[]>(() =>
    PortalService.getEvaluationRecords()
  );
  const [departmentsCatalog, setDepartmentsCatalog] = useState<DepartmentRecord[]>(() =>
    PortalService.getDepartmentsCatalog()
  );
  const handleSaveDepartmentsCatalog = useCallback((next: DepartmentRecord[]) => {
    setDepartmentsCatalog(next);
    PortalService.saveDepartmentsCatalog(next);
  }, []);
  const [fieldCheckins, setFieldCheckins] = useState<FieldCheckinRecord[]>([]);
  const mobileCheckinToken = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('checkin')?.trim() || '';
  }, []);

  const fetchFieldCheckins = useCallback(async () => {
    try {
      const res = await fetch('/api/field-checkin/records');
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && Array.isArray(data.records)) {
        setFieldCheckins(data.records as FieldCheckinRecord[]);
      }
    } catch {
      // ignore offline
    }
  }, []);

  const handleInjectFieldCheckinToEvents = useCallback(
    (rec: FieldCheckinRecord) => {
      const normId = normalizeEmployeeId(rec.employeeId) || rec.employeeId;
      const code = rec.tipo === 'salida' ? 'SAL' : 'ENT';
      const desc = `WhatsApp Campo — ${rec.puntoVenta}`;

      setEventosDB(prev => {
        const empEvents = { ...(prev[normId] || {}) };
        const dayStore = empEvents[rec.isoDate]
          ? {
              ...empEvents[rec.isoDate],
              entradas: { ...empEvents[rec.isoDate].entradas },
              salidas: { ...empEvents[rec.isoDate].salidas },
              registrosCrudos: [...(empEvents[rec.isoDate].registrosCrudos || [])],
              todas: [...(empEvents[rec.isoDate].todas || [])],
            }
          : {
              entradas: {},
              salidas: {},
              rstHoras: [],
              registrosCrudos: [],
              isRST: false,
              ret: false,
              todas: [],
            };

        if (code === 'ENT') {
          dayStore.entradas[code] = [...(dayStore.entradas[code] || []), rec.hora];
        } else {
          dayStore.salidas[code] = [...(dayStore.salidas[code] || []), rec.hora];
        }
        dayStore.registrosCrudos.push({ hora: rec.hora, codigo: code, descripcion: desc });
        dayStore.registrosCrudos.sort((a, b) => a.hora.localeCompare(b.hora));
        if (!dayStore.todas.includes(rec.hora)) {
          dayStore.todas = [...dayStore.todas, rec.hora].sort();
        }
        // Recalcular entradaFinal/salidaFinal para que attendanceEngine tome la checada de campo inyectada
        dayStore.entradaFinal = dayStore.todas[0] || null;
        dayStore.salidaFinal = dayStore.todas.length > 1 ? dayStore.todas[dayStore.todas.length - 1] : null;
        empEvents[rec.isoDate] = dayStore;
        return { ...prev, [normId]: empEvents };
      });

      showToast(
        `Checada de ${rec.employeeName} (${rec.hora} ${code}) inyectada a Checadas Crudas (eventosDB) para demostración.`,
        'success'
      );
    },
    []
  );
  const [emailConfig, setEmailConfig] = useState<EmailServerConfig>(() => PortalService.loadEmailConfig());
  const [isNewIncidentModalOpen, setIsNewIncidentModalOpen] = useState<boolean>(false);
  const [initialIncidentEmployeeId, setInitialIncidentEmployeeId] = useState<string | undefined>(undefined);
  const [isReleaseModalOpen, setIsReleaseModalOpen] = useState<boolean>(false);
  const [globalFormatModalTarget, setGlobalFormatModalTarget] = useState<{
    employee: Employee;
    day: ProcessedDay;
    mode: ResolutionMode;
  } | null>(null);
  const lastLocalReportEditAtRef = useRef<number>(0);
  const [isDisperseByListModalOpen, setIsDisperseByListModalOpen] = useState<boolean>(false);
  const [disperseByListMsg, setDisperseByListMsg] = useState<string>('');
  const [disperseSendEmail, setDisperseSendEmail] = useState<boolean>(true);

  const [isServerHydrated, setIsServerHydrated] = useState<boolean>(false);
  const [sessionIdleTimeoutSec, setSessionIdleTimeoutSec] = useState<number>(360);
  const [idleWarningSec, setIdleWarningSec] = useState<number | null>(null);
  const [isSessionLocked, setIsSessionLocked] = useState<boolean>(false);
  const [unlockPassword, setUnlockPassword] = useState<string>('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isUnlockingSession, setIsUnlockingSession] = useState<boolean>(false);
  const [sessionClosedNotice, setSessionClosedNotice] = useState<string | null>(null);
  const lastIdleActivityRef = useRef<number>(Date.now());
  const hasLocalEmailEditRef = useRef<boolean>(false);

  // Verificar cookie HttpOnly de sesión en el servidor al cargar la aplicación.
  // Si cerraste la pestaña y vuelves antes de 6 minutos, la sesión sigue vigente;
  // si pasaron más de 6 minutos sin actividad, el servidor ya la expiró automáticamente.
  useEffect(() => {
    PortalService.checkServerSession().then(session => {
      if (!session) return;
      if (session.idleTimeoutSec) {
        setSessionIdleTimeoutSec(session.idleTimeoutSec);
      }
      if (!session.authenticated) {
        PortalService.setSessionAuthenticated(false);
        setIsAuthenticated(false);
        setIsSessionLocked(false);
        return;
      }
      if (session.user) {
        const srvUser = session.user;
        setPortalUsers(prev => {
          const exists = prev.some(u => u.id === srvUser.id);
          return exists
            ? prev.map(u => (u.id === srvUser.id ? { ...u, ...srvUser } : u))
            : [...prev, srvUser];
        });
        setActiveUserId(srvUser.id);
        PortalService.setSessionAuthenticated(true, srvUser.id);
        setIsAuthenticated(true);
      }
    });
  }, []);

  // Bloqueo preventivo de pantalla tras 6 min de inactividad (sin cerrar la vista ni perder trabajo)
  useEffect(() => {
    if (!isAuthenticated || isSessionLocked) {
      setIdleWarningSec(null);
      return;
    }
    const timeoutMs = Math.max(30, sessionIdleTimeoutSec) * 1000;
    lastIdleActivityRef.current = Date.now();
    let lastServerKeepalive = Date.now();
    setIdleWarningSec(null);

    const markActivity = () => {
      const now = Date.now();
      if (now - lastIdleActivityRef.current > 500) {
        lastIdleActivityRef.current = now;
        setIdleWarningSec(null);
        // Renovar actividad en servidor periódicamente mientras el usuario esté activo
        if (now - lastServerKeepalive >= Math.min(120_000, Math.max(20_000, timeoutMs - 30_000))) {
          lastServerKeepalive = now;
          fetch('/api/auth/me', { cache: 'no-store' }).catch(() => {});
        }
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'click',
    ];
    events.forEach(ev => window.addEventListener(ev, markActivity, { passive: true }));

    const timer = window.setInterval(() => {
      const elapsed = Date.now() - lastIdleActivityRef.current;
      const remainingSec = Math.ceil((timeoutMs - elapsed) / 1000);
      if (remainingSec <= 0) {
        window.clearInterval(timer);
        setIdleWarningSec(null);
        setUnlockPassword('');
        setUnlockError(null);
        setIsSessionLocked(true);
      } else if (remainingSec <= 15) {
        setIdleWarningSec(remainingSec);
      } else {
        setIdleWarningSec(null);
      }
    }, 1000);

    return () => {
      events.forEach(ev => window.removeEventListener(ev, markActivity));
      window.clearInterval(timer);
    };
  }, [isAuthenticated, isSessionLocked, sessionIdleTimeoutSec]);

  const handleUnlockSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockPassword.trim()) {
      setUnlockError('Ingresa tu contraseña para continuar.');
      return;
    }
    setIsUnlockingSession(true);
    setUnlockError(null);
    try {
      const res = await fetch('/api/auth/unlock-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: unlockPassword,
          userId: currentUser?.id || activeUserId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setUnlockError(data.error || 'Contraseña incorrecta.');
        return;
      }
      lastIdleActivityRef.current = Date.now();
      setUnlockPassword('');
      setUnlockError(null);
      setIsSessionLocked(false);
    } catch {
      setUnlockError('Error de conexión al verificar tu contraseña. Intenta de nuevo.');
    } finally {
      setIsUnlockingSession(false);
    }
  };

  // Hidratar estado completo desde el servidor Express (/api/portal/state) solo cuando hay sesión autenticada
  useEffect(() => {
    if (!isAuthenticated) return;
    PortalService.fetchServerState()
      .then(serverData => {
        if (serverData) {
          if (serverData.users && serverData.users.length > 0) {
            setPortalUsers(serverData.users.map(u => PortalService.normalizeUserRecord(u)));
          } else {
            const initialUsers = PortalService.loadUsers();
            PortalService.saveUsers(initialUsers);
          }
          if ((serverData as any).livePresence && typeof (serverData as any).livePresence === 'object') {
            setLivePresence((serverData as any).livePresence);
          }
          if (Array.isArray((serverData as any).liveActivityFeed)) {
            setLiveActivityFeed((serverData as any).liveActivityFeed);
          }
          if (serverData.incidents) {
            setIncidents(serverData.incidents);
          }
          if (serverData.releases) {
            setReleases(serverData.releases);
          }
          if (serverData.dispersals) {
            setDispersals(serverData.dispersals);
          }
          if (serverData.notifications) {
            setNotifications(serverData.notifications);
          }
          if (Array.isArray(serverData.evaluationCampaigns)) {
            setEvaluationCampaigns(serverData.evaluationCampaigns);
          }
          if (Array.isArray(serverData.evaluationRecords)) {
            setEvaluationRecords(serverData.evaluationRecords);
          }
          if (Array.isArray(serverData.departmentsCatalog)) {
            setDepartmentsCatalog(serverData.departmentsCatalog);
          }
          const localHorarios = StorageService.loadHorarios();
          const hydratedHorarios: Record<string, ScheduleConfig> = {
            ...HORARIOS_POR_DEFECTO,
            ...(serverData.horarios && typeof serverData.horarios === 'object' ? serverData.horarios : {}),
            ...localHorarios,
          };
          setHorarios(hydratedHorarios);
          StorageService.saveHorarios(hydratedHorarios);

          const localAsignaciones = StorageService.loadAsignaciones();
          const hydratedAsignaciones: Record<string, string> = {};
          const rawMergedAsig = {
            ...(serverData.asignaciones && typeof serverData.asignaciones === 'object' ? serverData.asignaciones : {}),
            ...localAsignaciones,
          };
          Object.entries(rawMergedAsig).forEach(([k, v]) => {
            const normK = normalizeEmployeeId(k);
            if (normK && v) {
              hydratedAsignaciones[normK] = v;
            }
          });

          const serverEmailCfg =
            (serverData as any).emailConfig ||
            (serverData.config && typeof serverData.config === 'object'
              ? serverData.config.emailServer
              : undefined);

          const localEmailCfg = PortalService.loadEmailConfig();
          const localTime = localEmailCfg.updatedAt
            ? new Date(localEmailCfg.updatedAt).getTime()
            : 0;
          const serverTime =
            serverEmailCfg && serverEmailCfg.updatedAt
              ? new Date(serverEmailCfg.updatedAt).getTime()
              : 0;

          const shouldUseLocalEmail =
            hasLocalEmailEditRef.current || (localTime > 0 && localTime > serverTime);

          const resolvedEmailCfg: EmailServerConfig =
            serverEmailCfg && typeof serverEmailCfg === 'object'
              ? shouldUseLocalEmail
                ? { ...serverEmailCfg, ...localEmailCfg }
                : { ...localEmailCfg, ...serverEmailCfg }
              : localEmailCfg;

          if (!hasLocalEmailEditRef.current) {
            setEmailConfig(resolvedEmailCfg);
          }

          if (serverData.config && Object.keys(serverData.config).length > 0) {
            setConfig(prev => ({
              ...prev,
              ...serverData.config,
              emailServer: hasLocalEmailEditRef.current ? prev.emailServer || localEmailCfg : resolvedEmailCfg,
            }));
          }

          const localSaved = StorageService.loadSavedEmployees();

          // Rescatar también cualquier horario previamente guardado en localSaved.empleados
          if (localSaved?.empleados) {
            Object.values(localSaved.empleados).forEach(emp => {
              const normId = normalizeEmployeeId(emp.id);
              if (normId && emp.horario && !hydratedAsignaciones[normId]) {
                hydratedAsignaciones[normId] = emp.horario;
              }
            });
          }

          const hydratedConfig =
            serverData.config && Object.keys(serverData.config).length > 0
              ? { ...config, ...serverData.config }
              : config;
          const hydratedWeek = serverData.selectedWeek || selectedWeek;
          const hydratedVacaciones =
            serverData.vacacionesDB && Object.keys(serverData.vacacionesDB).length > 0
              ? serverData.vacacionesDB
              : vacacionesDB;

          // Combinar reportes guardados en servidor y en localStorage para preservar cualquier modificación de incidencias y asignaciones de horario
          const localRepState = StorageService.loadReportesState();
          const localReports =
            localRepState &&
            (!localRepState.selectedWeek || localRepState.selectedWeek === hydratedWeek)
              ? localRepState.reportes
              : [];
          const serverReports: EmployeeReport[] = Array.isArray(serverData.reportes)
            ? serverData.reportes
            : [];

          // Si algún reporte guardado tenía horario asignado en el empleado, asegurarlo en hydratedAsignaciones
          [...serverReports, ...localReports].forEach(r => {
            const normId = normalizeEmployeeId(r?.empleado?.id);
            if (normId && r?.empleado?.horario && !hydratedAsignaciones[normId]) {
              hydratedAsignaciones[normId] = r.empleado.horario;
            }
          });

          setAsignaciones(hydratedAsignaciones);
          StorageService.saveAsignaciones(hydratedAsignaciones);

          // Construir hydratedEmpleados fusionando TODAS las fuentes (localStorage, estado en memoria, servidor y reportes)
          const hydratedEmpleados: Record<string, Employee> = {};
          const mergeEmployeeRecord = (emp: Employee | undefined) => {
            if (!emp || !emp.id) return;
            const normId = normalizeEmployeeId(emp.id) || emp.id;
            const existing = hydratedEmpleados[normId];
            const assignedHorario =
              hydratedAsignaciones[normId] ??
              hydratedAsignaciones[emp.id] ??
              emp.horario ??
              existing?.horario ??
              '';
            const keepCustomList = Boolean(existing?.listaPersonalizada && !emp.listaPersonalizada);
            hydratedEmpleados[normId] = {
              ...(existing || {}),
              ...emp,
              id: normId,
              nombre: emp.nombre || existing?.nombre || '',
              jefe: keepCustomList
                ? existing.jefe
                : emp.jefe && emp.jefe !== 'GENERAL' && emp.jefe !== 'General'
                ? normalizeSupervisorName(emp.jefe)
                : existing?.jefe || normalizeSupervisorName(emp.jefe || 'GENERAL'),
              listaPersonalizada: keepCustomList ? true : Boolean(emp.listaPersonalizada || existing?.listaPersonalizada),
              empresa: emp.empresa || existing?.empresa || undefined,
              origenArchivo: emp.origenArchivo || existing?.origenArchivo || undefined,
              horario: assignedHorario,
            };
          };

          // 1. Empleados de reportes históricos / activos (rescate base)
          [...localReports, ...serverReports].forEach(r => {
            if (r?.empleado) mergeEmployeeRecord(r.empleado);
          });
          // 2. Empleados guardados localmente
          if (localSaved?.empleados) {
            Object.values(localSaved.empleados).forEach(emp => mergeEmployeeRecord(emp));
          }
          // 3. Empleados en memoria actual
          Object.values(empleadosDB).forEach(emp => mergeEmployeeRecord(emp));
          // 4. Empleados en servidor (priorizando listas personalizadas)
          if (serverData.empleadosDB && typeof serverData.empleadosDB === 'object') {
            Object.values(serverData.empleadosDB as Record<string, Employee>).forEach(emp =>
              mergeEmployeeRecord(emp)
            );
          }

          if (Object.keys(hydratedEmpleados).length > 0) {
            setEmpleadosDB(hydratedEmpleados);
            StorageService.saveEmployees(hydratedEmpleados);
            setSavedEmployeesInfo({
              count: Object.keys(hydratedEmpleados).length,
              savedAt: new Date().toISOString(),
            });
          }

          if (serverData.vacacionesDB && Object.keys(serverData.vacacionesDB).length > 0) {
            setVacacionesDB(serverData.vacacionesDB);
          }
          if (serverData.selectedWeek) {
            setSelectedWeek(serverData.selectedWeek);
          }

          const engineOpts = {
            jornadaBase: hydratedConfig.jornadaBase,
            modoLectura: hydratedConfig.modoLectura,
            minutosRebote: hydratedConfig.minutosRebote,
            overtimeRules: hydratedConfig.overtimeRules || DEFAULT_OVERTIME_RULES,
          };

          // Si hay dispersiones con snapshot, sincronizar sus horarios con el catálogo vigente
          let syncedDispersals: PayrollDispersal[] = Array.isArray(serverData.dispersals)
            ? serverData.dispersals
            : [];
          if (syncedDispersals.length > 0) {
            syncedDispersals = syncedDispersals.map(d => {
              if (Array.isArray(d.reportesSnapshot) && d.reportesSnapshot.length > 0) {
                const syncedSnap = sincronizarReportesConHorarios(
                  d.reportesSnapshot as EmployeeReport[],
                  hydratedHorarios,
                  hydratedAsignaciones,
                  hydratedEmpleados,
                  hydratedVacaciones,
                  engineOpts
                );
                return { ...d, reportesSnapshot: syncedSnap };
              }
              return d;
            });
            setDispersals(syncedDispersals);
            PortalService.cacheDispersals(syncedDispersals);
          }

          const findSavedDay = (empId: string, isoDate: string) => {
            const normTarget = normalizeEmployeeId(empId);
            const localEmp = localReports.find(r => normalizeEmployeeId(r.empleado.id) === normTarget);
            const localDay = localEmp?.dias.find(d => d.isoDate === isoDate);
            const srvEmp = serverReports.find(r => normalizeEmployeeId(r.empleado.id) === normTarget);
            const srvDay = srvEmp?.dias.find((d: any) => d.isoDate === isoDate);
            if (localDay && localDay.modificadoPorSupervisor) return localDay;
            if (srvDay && srvDay.modificadoPorSupervisor) return srvDay;
            return localDay || srvDay;
          };

          let hydratedFinalReportes: EmployeeReport[] = [];
          let hydratedFinalResumen: PayrollSummary | null = serverData.resumen || null;
          let hydratedFinalWeek = hydratedWeek;

          if (serverData.eventosDB && Object.keys(serverData.eventosDB).length > 0) {
            const reconsolidado = consolidarEventosConHorarios(
              serverData.eventosDB,
              hydratedEmpleados,
              hydratedHorarios,
              {
                modoLectura: hydratedConfig.modoLectura,
                minutosRebote: hydratedConfig.minutosRebote,
              }
            );
            lastSyncedEventosRef.current = reconsolidado;
            setEventosDB(reconsolidado);

            const [startISO, endISO] = (hydratedWeek || '').split('|');
            const eventosCoverSelectedWeek =
              Boolean(startISO && endISO) &&
              Object.values(reconsolidado).some(empDates =>
                Object.keys(empDates || {}).some(iso => iso >= startISO && iso <= endISO)
              );

            if (
              eventosCoverSelectedWeek &&
              (serverReports.length > 0 || localReports.length > 0) &&
              Object.keys(hydratedEmpleados).length > 0
            ) {
              const { reportes: recalculados } = generarReporteAsistencia(
                Object.values(hydratedEmpleados),
                reconsolidado,
                hydratedVacaciones,
                hydratedHorarios,
                startISO,
                endISO,
                engineOpts
              );

              const merged = recalculados.map(newRep => {
                const diasMerged = newRep.dias.map(nd => {
                  const pd = findSavedDay(newRep.empleado.id, nd.isoDate);
                  const wasEdited =
                    pd &&
                    (Boolean(pd.modificadoPorSupervisor) ||
                      Boolean(pd.notaSupervisorDia) ||
                      pd.horasExtrasAutorizadas !== undefined ||
                      Boolean(pd.formatoSubidoNombre));

                  return wasEdited
                    ? {
                        ...pd,
                        horarioProgramado: nd.horarioProgramado,
                      }
                    : nd;
                });

                return {
                  ...newRep,
                  dias: diasMerged,
                };
              });

              const syncedMerged = sincronizarReportesConHorarios(
                merged,
                hydratedHorarios,
                hydratedAsignaciones,
                hydratedEmpleados,
                hydratedVacaciones,
                engineOpts
              );

              hydratedFinalReportes = syncedMerged;
              setReportes(syncedMerged);
              if (serverData.resumen) {
                setResumen(serverData.resumen);
              }
            } else {
              const baseReports = serverReports.length > 0 ? serverReports : localReports;
              if (baseReports.length > 0) {
                const syncedBase = sincronizarReportesConHorarios(
                  baseReports,
                  hydratedHorarios,
                  hydratedAsignaciones,
                  hydratedEmpleados,
                  hydratedVacaciones,
                  engineOpts
                );
                hydratedFinalReportes = syncedBase;
                setReportes(syncedBase);
              }
              if (serverData.resumen) {
                setResumen(serverData.resumen);
              }
            }
          } else {
            const baseReports = serverReports.length > 0 ? serverReports : localReports;
            if (baseReports.length > 0) {
              const syncedBase = sincronizarReportesConHorarios(
                baseReports,
                hydratedHorarios,
                hydratedAsignaciones,
                hydratedEmpleados,
                hydratedVacaciones,
                engineOpts
              );
              hydratedFinalReportes = syncedBase;
              setReportes(syncedBase);
            }
            if (serverData.resumen) {
              setResumen(serverData.resumen);
            }
          }

          // Rescate automático desde el snapshot de la dispersión activa si reportes estaba vacío
          if (hydratedFinalReportes.length === 0 && syncedDispersals.length > 0) {
            const activeDispWithSnap = syncedDispersals.find(
              d => !d.cancelada && Array.isArray(d.reportesSnapshot) && d.reportesSnapshot.length > 0
            );
            if (activeDispWithSnap && Array.isArray(activeDispWithSnap.reportesSnapshot)) {
              hydratedFinalReportes = activeDispWithSnap.reportesSnapshot as EmployeeReport[];
              setReportes(hydratedFinalReportes);
              hydratedFinalResumen = recomputeSummaryFromReports(hydratedFinalReportes);
              setResumen(hydratedFinalResumen);
              if (activeDispWithSnap.semanaPeriodo) {
                hydratedFinalWeek = activeDispWithSnap.semanaPeriodo;
                setSelectedWeek(activeDispWithSnap.semanaPeriodo);
              }
            }
          }

          // Si el servidor recién se redesplegó (ej. tras un git push) y el navegador local tiene catálogos,
          // horarios, empleados o reportes que aún no están en el servidor, restaurarlos automáticamente
          const serverEmpCount =
            serverData.empleadosDB && typeof serverData.empleadosDB === 'object'
              ? Object.keys(serverData.empleadosDB).length
              : 0;
          const serverHorCount =
            serverData.horarios && typeof serverData.horarios === 'object'
              ? Object.keys(serverData.horarios).length
              : 0;
          const serverAsigCount =
            serverData.asignaciones && typeof serverData.asignaciones === 'object'
              ? Object.keys(serverData.asignaciones).length
              : 0;

          const rescuePayload: Record<string, unknown> = {};
          if (Object.keys(hydratedEmpleados).length > serverEmpCount) {
            rescuePayload.empleadosDB = hydratedEmpleados;
          }
          if (Object.keys(hydratedHorarios).length > serverHorCount) {
            rescuePayload.horarios = hydratedHorarios;
          }
          if (Object.keys(hydratedAsignaciones).length > serverAsigCount) {
            rescuePayload.asignaciones = hydratedAsignaciones;
          }
          if (hydratedFinalReportes.length > 0 && serverReports.length === 0) {
            rescuePayload.reportes = hydratedFinalReportes;
            if (hydratedFinalResumen) rescuePayload.resumen = hydratedFinalResumen;
            if (hydratedFinalWeek) rescuePayload.selectedWeek = hydratedFinalWeek;
          }
          if (!serverEmailCfg && resolvedEmailCfg?.smtpUser) {
            rescuePayload.emailConfig = resolvedEmailCfg;
            rescuePayload.config = { ...hydratedConfig, emailServer: resolvedEmailCfg };
          }
          if (Object.keys(rescuePayload).length > 0) {
            PortalService.pushToServer(rescuePayload);
          }

          // Inicializar lastSyncedRefs con el estado hidratado para evitar que pestañas nuevas o de supervisores
          // sobrescriban el servidor con estados vacíos o desactualizados al terminar de cargar
          lastSyncedRefs.current = {
            empleadosDB: Object.keys(hydratedEmpleados).length > 0 ? hydratedEmpleados : empleadosDB,
            vacacionesDB: hydratedVacaciones,
            reportes: hydratedFinalReportes,
            resumen: hydratedFinalResumen,
            selectedWeek: hydratedFinalWeek,
            horarios: hydratedHorarios,
            asignaciones: hydratedAsignaciones,
            config: hydratedConfig,
            emailConfig: resolvedEmailCfg,
          };
        }
      })
      .finally(() => {
        setIsServerHydrated(true);
      });
  }, [isAuthenticated, activeUserId, hydrationNonce]);

  // Guardar inmediatamente en localStorage cada vez que cambian reportes, resumen o semana seleccionada
  useEffect(() => {
    if (reportes.length > 0) {
      StorageService.saveReportesState({
        reportes,
        resumen,
        selectedWeek,
      });
    }
  }, [reportes, resumen, selectedWeek]);

  // Referencias para sincronización incremental (Delta Sync) hacia el servidor
  const lastSyncedRefs = useRef<{
    empleadosDB?: Record<string, Employee>;
    vacacionesDB?: Record<string, Record<string, string>>;
    reportes?: EmployeeReport[];
    resumen?: PayrollSummary | null;
    selectedWeek?: string;
    horarios?: Record<string, ScheduleConfig>;
    asignaciones?: Record<string, string>;
    config?: AppConfig;
    emailConfig?: EmailServerConfig;
  }>({});

  // Usuario actual en sesión
  const currentUser = useMemo<PortalUser>(() => {
    return portalUsers.find(u => u.id === activeUserId) || portalUsers[0];
  }, [portalUsers, activeUserId]);

  // Guardar automáticamente en el servidor únicamente las llaves que cambiaron (Delta Sync)
  useEffect(() => {
    if (!isServerHydrated) return;
    const canManageGlobalPayroll =
      currentUser?.role === 'admin' ||
      currentUser?.role === 'rh' ||
      userHasModuleAccess(currentUser, 'nomina');

    const timer = setTimeout(() => {
      const prev = lastSyncedRefs.current;
      const deltaPayload: Record<string, unknown> = {};

      if (canManageGlobalPayroll) {
        if (prev.empleadosDB !== empleadosDB && Object.keys(empleadosDB).length > 0) {
          deltaPayload.empleadosDB = empleadosDB;
          prev.empleadosDB = empleadosDB;
        }
        if (prev.vacacionesDB !== vacacionesDB && Object.keys(vacacionesDB).length > 0) {
          deltaPayload.vacacionesDB = vacacionesDB;
          prev.vacacionesDB = vacacionesDB;
        }
        if (prev.selectedWeek !== selectedWeek && selectedWeek) {
          deltaPayload.selectedWeek = selectedWeek;
          prev.selectedWeek = selectedWeek;
        }
        if (prev.horarios !== horarios && Object.keys(horarios).length > 0) {
          deltaPayload.horarios = horarios;
          prev.horarios = horarios;
        }
        if (prev.asignaciones !== asignaciones && Object.keys(asignaciones).length > 0) {
          deltaPayload.asignaciones = asignaciones;
          prev.asignaciones = asignaciones;
        }
        if (prev.config !== config || prev.emailConfig !== emailConfig) {
          deltaPayload.config = {
            ...config,
            emailServer: emailConfig,
          };
          deltaPayload.emailConfig = emailConfig;
          prev.config = config;
          prev.emailConfig = emailConfig;
        }
      }

      // Nunca enviar reportes vacíos desde el Delta Sync automático (el borrado explícito usa clearReportes: true)
      if (prev.reportes !== reportes) {
        prev.reportes = reportes;
        if (reportes.length > 0) {
          deltaPayload.reportes = reportes;
        }
      }
      if (prev.resumen !== resumen) {
        prev.resumen = resumen;
        if (resumen !== null && reportes.length > 0) {
          deltaPayload.resumen = resumen;
        }
      }

      if (Object.keys(deltaPayload).length > 0) {
        PortalService.pushToServer(deltaPayload);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [
    isServerHydrated,
    currentUser,
    empleadosDB,
    vacacionesDB,
    reportes,
    resumen,
    selectedWeek,
    horarios,
    asignaciones,
    config,
    emailConfig,
  ]);

  const lastSyncedEventosRef = useRef<EventsDB | null>(null);

  // Sincronizar eventosDB al servidor únicamente cuando cambie realmente por acción del usuario (evita re-subir al hidratar)
  useEffect(() => {
    if (!isServerHydrated || Object.keys(eventosDB).length === 0) return;
    if (lastSyncedEventosRef.current === eventosDB) return;
    lastSyncedEventosRef.current = eventosDB;
    const timer = setTimeout(() => {
      PortalService.pushToServer({ eventosDB });
    }, 500);
    return () => clearTimeout(timer);
  }, [isServerHydrated, eventosDB]);

  const hasActiveDispersalWithDeadline = useMemo(
    () => dispersals.some(d => !d.cancelada && !d.cerrada && Boolean(d.limiteLiberacion)),
    [dispersals]
  );

  // Revisión periódica (cada 3 min, solo Admin/RH y pausada si la pestaña está oculta) de alertas por vencimiento
  useEffect(() => {
    const canCheckExpiring = currentUser?.role === 'admin' || currentUser?.role === 'rh';
    if (!isAuthenticated || isSessionLocked || !isServerHydrated || !canCheckExpiring || !hasActiveDispersalWithDeadline) {
      return;
    }

    const checkExpiring = () => {
      if (typeof window === 'undefined' || window.location.protocol === 'file:') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      fetch('/api/notifications/check-expiring', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data && data.ok && data.remindersSent > 0) {
            if (Array.isArray(data.dispersals)) {
              setDispersals(data.dispersals);
              PortalService.cacheDispersals(data.dispersals);
            }
            if (Array.isArray(data.notifications)) {
              setNotifications(data.notifications);
              PortalService.cacheNotifications(data.notifications);
            }
            showToast(
              `Se envió alerta automática por vencimiento próximo a ${data.remindersSent} supervisor(es) con nómina pendiente.`,
              'warning',
              'Alerta Automática por Vencimiento'
            );
          }
        })
        .catch(() => {});
    };

    checkExpiring();
    const interval = setInterval(checkExpiring, 180000);
    return () => clearInterval(interval);
  }, [isAuthenticated, isSessionLocked, isServerHydrated, currentUser?.role, hasActiveDispersalWithDeadline, showToast]);

  // Sincronización automática de incidencias y vacaciones aprobadas con el motor de cálculo (solo si hay cambios reales)
  useEffect(() => {
    const approvedVacations = PortalService.extractApprovedIncidentsAsVacationsDB(incidents);
    setVacacionesDB(prev => {
      let hasChanges = false;
      const merged = { ...prev };
      Object.keys(approvedVacations).forEach(empId => {
        const nextEmpVac = { ...(merged[empId] || {}), ...approvedVacations[empId] };
        const prevEmpVac = merged[empId] || {};
        if (JSON.stringify(nextEmpVac) !== JSON.stringify(prevEmpVac)) {
          hasChanges = true;
          merged[empId] = nextEmpVac;
        }
      });
      return hasChanges ? merged : prev;
    });
  }, [incidents]);

  // ---------------------------------------------------------------------------
  // ESTADO Y BUFFER DE CERO RE-RENDERS PARA "THE OFFICE" (WATCHER DE PIXEL HQ)
  // ---------------------------------------------------------------------------
  const [livePresence, setLivePresence] = useState<Record<string, UserLivePresence>>({});
  const [liveActivityFeed, setLiveActivityFeed] = useState<LiveActivityLogEntry[]>([]);
  const [onlineUsersCount, setOnlineUsersCount] = useState<number>(1);
  const latestPresenceRef = useRef<Record<string, UserLivePresence>>({});
  const latestActivityFeedRef = useRef<LiveActivityLogEntry[]>([]);
  const portalTabRef = useRef<string>(portalTab);
  const isAdminUserRef = useRef<boolean>(false);

  useEffect(() => {
    portalTabRef.current = portalTab;
    const isAdmin = currentUser?.role === 'admin' || currentUser?.id === 'user_admin';
    isAdminUserRef.current = isAdmin;
    // Al entrar al módulo The Office, volcar inmediatamente el buffer en memoria a la vista
    if (isAdmin && portalTab === 'oficina_live') {
      if (Object.keys(latestPresenceRef.current).length > 0) {
        setLivePresence(latestPresenceRef.current);
      }
      if (latestActivityFeedRef.current.length > 0) {
        setLiveActivityFeed(latestActivityFeedRef.current);
      }
    }
  }, [portalTab, currentUser]);

  const applyIncomingPresence = useCallback(
    (
      nextPresence?: Record<string, UserLivePresence>,
      nextFeed?: LiveActivityLogEntry[]
    ) => {
      // Si el usuario no es Administrador, ignorar por completo para 0% impacto en rendimiento
      if (!isAdminUserRef.current) return;

      if (nextPresence && typeof nextPresence === 'object') {
        latestPresenceRef.current = nextPresence;
        const count = Object.values(nextPresence).filter(
          p => p && (p.status === 'working' || p.status === 'idle')
        ).length;
        setOnlineUsersCount(prev => (prev !== count ? count : prev));
        if (portalTabRef.current === 'oficina_live') {
          setLivePresence(nextPresence);
        }
      }
      if (Array.isArray(nextFeed)) {
        latestActivityFeedRef.current = nextFeed;
        if (portalTabRef.current === 'oficina_live') {
          setLiveActivityFeed(nextFeed);
        }
      }
    },
    []
  );

  // Referencias para detectar nuevos eventos en tiempo real sin duplicar alertas Push
  const knownNotifIdsRef = useRef<Set<string>>(new Set(notifications.map(n => n.id)));
  const knownIncidentStatusRef = useRef<Map<string, string>>(
    new Map(incidents.map(inc => [inc.id, inc.status]))
  );
  const knownReleasesRef = useRef<Map<string, string>>(
    new Map(Object.entries(releases).map(([k, v]) => [k, v.status]))
  );

  useEffect(() => {
    notifications.forEach(n => knownNotifIdsRef.current.add(n.id));
  }, [notifications]);

  useEffect(() => {
    incidents.forEach(inc => knownIncidentStatusRef.current.set(inc.id, inc.status));
  }, [incidents]);

  useEffect(() => {
    Object.entries(releases).forEach(([k, v]) => knownReleasesRef.current.set(k, v.status));
  }, [releases]);

  // Suscripción a eventos en tiempo real (Server-Sent Events + BroadcastChannel + Web Push API) sin recargar la página
  useEffect(() => {
    if (!isAuthenticated || isSessionLocked) {
      PushNotificationService.disconnectRealtimeStream();
      return;
    }
    PushNotificationService.initServiceWorker();

    const unsubNav = PushNotificationService.onNotificationNavigate(data => {
      if (data.supervisor) {
        setSelectedSupervisor(data.supervisor);
      }
      if (data.targetTab) {
        setPortalTab(data.targetTab);
      }
    });

    const unsubStream = PushNotificationService.subscribe(payload => {
      // Eventos de Monitoreo en Vivo (The Office Pixel Art — solo actualizar estado para Admin para evitar re-renders a RH/supervisores)
      if (payload.type === 'presence_update') {
        if (currentUser && (currentUser.role === 'admin' || currentUser.id === 'user_admin')) {
          applyIncomingPresence(payload.presence, payload.activityFeed);
        }
        return;
      }

      // Eventos en tiempo real del Piloto Checador WhatsApp (Campo)
      if (payload.type === 'field_checkin_update') {
        if (Array.isArray(payload.records)) {
          setFieldCheckins(payload.records as FieldCheckinRecord[]);
        }
        if (
          payload.latestRecord &&
          isAuthenticated &&
          currentUser &&
          (currentUser.role === 'admin' || currentUser.id === 'user_admin')
        ) {
          const rec = payload.latestRecord as FieldCheckinRecord;
          showToast(
            `${rec.employeeName} registró ${rec.tipo.toUpperCase()} (${rec.hora}) en ${rec.puntoVenta}`,
            'success',
            '📱 Nueva Checada de Campo (WhatsApp)',
            6500
          );
        }
        return;
      }

      if (payload.type === 'admin_ping' && payload.ping) {
        if (Array.isArray(payload.activityFeed)) {
          applyIncomingPresence(undefined, payload.activityFeed);
        }
        if (isAuthenticated && currentUser && payload.ping.targetUserId === currentUser.id) {
          const isUrgent = payload.ping.kind === 'urgente' || payload.ping.kind === 'recordatorio';
          const pingTitle = `📢 Mensaje de ${payload.ping.fromAdminName}`;
          showToast(
            payload.ping.message,
            isUrgent ? 'warning' : 'info',
            pingTitle,
            8500
          );
          PushNotificationService.showNativeNotification({
            title: pingTitle,
            body: payload.ping.message,
            tag: payload.ping.id,
            requireInteraction: isUrgent,
            targetTab: currentUser.role === 'supervisor' ? 'trabajar_listas' : 'inicio',
            soundKind: isUrgent ? 'warning' : 'info',
          });
        }
        return;
      }

      if (payload.type === 'portal_sync_refresh') {
        setHydrationNonce(n => n + 1);
        return;
      }

      const incomingState = payload.state;
      if (!incomingState) return;

      // 1. Actualizar usuarios si cambiaron (fusionando acumulativamente con localStorage)
      if (Array.isArray(incomingState.users) && incomingState.users.length > 0) {
        const { mergedUsers } = PortalService.mergeUsersCatalog(
          PortalService.loadUsers(),
          incomingState.users
        );
        setPortalUsers(mergedUsers);
      }

      // 2. Detectar nuevas notificaciones dirigidas al supervisor o RH en tiempo real
      if (Array.isArray(incomingState.notifications)) {
        const freshNotifs = incomingState.notifications.filter(
          n => !knownNotifIdsRef.current.has(n.id)
        );
        freshNotifs.forEach(n => knownNotifIdsRef.current.add(n.id));
        PortalService.cacheNotifications(incomingState.notifications);
        setNotifications(incomingState.notifications);

        if (isAuthenticated && currentUser && freshNotifs.length > 0) {
          const relevantNotifs = freshNotifs.filter(n =>
            PushNotificationService.isSupervisorTargetMatch(
              currentUser,
              n.targetSupervisor,
              n.targetUserId
            )
          );
          relevantNotifs.forEach(n => {
            const isCancel = n.titulo.toLowerCase().includes('cancelada');
            const isUrgent = n.titulo.toLowerCase().includes('vencer') || n.titulo.toLowerCase().includes('urgente');
            const isScheduleOrIncident =
              n.titulo.toLowerCase().includes('horario') ||
              n.titulo.toLowerCase().includes('incidencia');
            const targetTab = isScheduleOrIncident
              ? 'incidencias'
              : currentUser.role === 'supervisor'
              ? 'trabajar_listas'
              : 'semaforo';

            showToast(
              n.mensaje,
              isCancel || isUrgent ? 'warning' : 'info',
              n.titulo,
              6500
            );
            PushNotificationService.showNativeNotification({
              title: n.titulo,
              body: n.mensaje,
              tag: n.id,
              requireInteraction: isUrgent || isCancel,
              targetTab,
              supervisor: n.targetSupervisor !== 'ALL' ? n.targetSupervisor : undefined,
              semana: n.semanaNumero,
              soundKind: isCancel || isUrgent ? 'warning' : 'info',
            });
          });
        }
      }

      // 3. Detectar nuevas incidencias o cambios de estatus en incidencias en tiempo real
      if (Array.isArray(incomingState.incidents)) {
        const prevMap = knownIncidentStatusRef.current;
        const allowedSupLists = getUserAllowedLists(currentUser).map(s => s.toUpperCase());

        incomingState.incidents.forEach(inc => {
          const prevStatus = prevMap.get(inc.id);
          const incSup = (inc.supervisorNombre || '').toUpperCase();
          const belongsToSupervisor =
            inc.solicitanteId === currentUser?.id || allowedSupLists.includes(incSup);

          if (!prevStatus) {
            // Nueva incidencia creada en otra sesión
            prevMap.set(inc.id, inc.status);
            if (isAuthenticated && currentUser) {
              if (
                currentUser.role === 'admin' ||
                currentUser.role === 'rh' ||
                belongsToSupervisor
              ) {
                const title = `📋 Nueva Incidencia: ${inc.tipo}`;
                const body = `${inc.empleadoNombre} (#${inc.empleadoId}) · Lista ${inc.supervisorNombre} (${
                  inc.autoAprobadaPorSupervisor ? 'Aprobada por Supervisor' : 'Pendiente de revisión'
                })`;
                showToast(body, 'info', title, 5500);
                PushNotificationService.showNativeNotification({
                  title,
                  body,
                  tag: `inc_new_${inc.id}`,
                  targetTab: 'incidencias',
                  supervisor: inc.supervisorNombre,
                  soundKind: 'info',
                });
              }
            }
          } else if (prevStatus !== inc.status) {
            // Cambio de estatus (Aprobada / Rechazada por RH)
            prevMap.set(inc.id, inc.status);
            if (isAuthenticated && currentUser && belongsToSupervisor) {
              const isApproved = inc.status === 'aprobada';
              const title = isApproved
                ? `✅ Incidencia Aprobada: ${inc.tipo}`
                : `⚠️ Incidencia Rechazada: ${inc.tipo}`;
              const body = `Solicitud de ${inc.empleadoNombre} (#${inc.empleadoId}) fue ${inc.status} por ${
                inc.revisadoPor || 'RH'
              }.${inc.notasResolucion ? ` Nota: ${inc.notasResolucion}` : ''}`;
              showToast(body, isApproved ? 'success' : 'warning', title, 6000);
              PushNotificationService.showNativeNotification({
                title,
                body,
                tag: `inc_status_${inc.id}_${inc.status}`,
                targetTab: 'incidencias',
                supervisor: inc.supervisorNombre,
                soundKind: isApproved ? 'success' : 'warning',
              });
            }
          }
        });

        setIncidents(incomingState.incidents);
      }

      // 4. Actualizar dispersiones en tiempo real sin recargar la página
      if (Array.isArray(incomingState.dispersals)) {
        PortalService.cacheDispersals(incomingState.dispersals);
        const cachedDispersals = PortalService.loadDispersals();
        setDispersals(cachedDispersals);

        // Si hay una dispersión abierta vigente y no vienen reportes en este paquete, actualizar semana y snapshot al instante
        const activeDisp = cachedDispersals.find(d => !d.cancelada && !d.cerrada);
        if (activeDisp) {
          if (activeDisp.semanaPeriodo && !incomingState.selectedWeek) {
            lastSyncedRefs.current.selectedWeek = activeDisp.semanaPeriodo;
            setSelectedWeek(activeDisp.semanaPeriodo);
          }
          if (
            !Array.isArray(incomingState.reportes) &&
            Array.isArray(activeDisp.reportesSnapshot) &&
            activeDisp.reportesSnapshot.length > 0
          ) {
            const snap = activeDisp.reportesSnapshot as EmployeeReport[];
            lastSyncedRefs.current.reportes = snap;
            setReportes(snap);
          }
        }
      }

      if (typeof incomingState.selectedWeek === 'string' && incomingState.selectedWeek) {
        lastSyncedRefs.current.selectedWeek = incomingState.selectedWeek;
        setSelectedWeek(incomingState.selectedWeek);
      }

      // 5. Detectar liberaciones de nómina en tiempo real
      if (incomingState.releases && typeof incomingState.releases === 'object') {
        const prevRelMap = knownReleasesRef.current;
        Object.entries(incomingState.releases).forEach(([relKey, relObj]) => {
          if (!relObj) return;
          const prevRelStatus = prevRelMap.get(relKey);
          if (prevRelStatus !== relObj.status) {
            prevRelMap.set(relKey, relObj.status);
            if (
              isAuthenticated &&
              currentUser &&
              relObj.status === 'liberado' &&
              (currentUser.role === 'admin' || currentUser.role === 'rh')
            ) {
              const title = `🟢 Nómina Liberada — ${relObj.supervisorNombre}`;
              const body = `${relObj.liberadoPor || relObj.supervisorNombre} liberó la lista ${
                relObj.supervisorNombre
              } (Semana ${relObj.semanaNumero}) con ${relObj.empleadosCount} colaboradores.`;
              showToast(body, 'success', title, 6000);
              PushNotificationService.showNativeNotification({
                title,
                body,
                tag: `rel_${relKey}`,
                targetTab: 'semaforo',
                supervisor: relObj.supervisorNombre,
                semana: relObj.semanaNumero,
                soundKind: 'success',
              });
            }
          }
        });
        PortalService.cacheReleases(incomingState.releases);
        setReleases(incomingState.releases);
      }

      // 6. Actualizar reportes en vivo si el supervisor o RH está visualizando la semana activa,
      // protegiendo siempre cualquier edición local reciente o días modificados por el supervisor
      if (Array.isArray(incomingState.reportes)) {
        if (incomingState.reportes.length === 0) {
          if (Boolean((incomingState as any).clearReportes)) {
            const emptyList: EmployeeReport[] = [];
            lastSyncedRefs.current.reportes = emptyList;
            lastSyncedRefs.current.resumen = null;
            setReportes(emptyList);
            setResumen(null);
            StorageService.clearReportesState();
          }
        } else if (Date.now() - lastLocalReportEditAtRef.current >= 4000) {
          const currentHorarios = StorageService.loadHorarios();
          const currentAsignaciones = StorageService.loadAsignaciones();
          const currentSavedEmps = StorageService.loadSavedEmployees()?.empleados || {};
          const currentConfig = StorageService.loadConfig();
          setReportes(prevReportes => {
            const mergedIncoming = (incomingState.reportes as EmployeeReport[]).map(incRep => {
              const normId = normalizeEmployeeId(incRep?.empleado?.id);
              const localRep = prevReportes.find(r => normalizeEmployeeId(r.empleado.id) === normId);
              if (!localRep) return incRep;

              const mergedDias = incRep.dias.map(incDay => {
                const localDay = localRep.dias.find(d => d.isoDate === incDay.isoDate);
                if (!localDay) return incDay;
                const localEdited =
                  Boolean(localDay.modificadoPorSupervisor) ||
                  localDay.horasExtrasAutorizadas !== undefined ||
                  Boolean(localDay.notaSupervisorDia) ||
                  Boolean(localDay.formatoSubidoNombre);
                const incEdited =
                  Boolean(incDay.modificadoPorSupervisor) ||
                  incDay.horasExtrasAutorizadas !== undefined ||
                  Boolean(incDay.notaSupervisorDia) ||
                  Boolean(incDay.formatoSubidoNombre);
                if (localEdited && !incEdited) {
                  return localDay;
                }
                return incDay;
              });

              return {
                ...incRep,
                dias: mergedDias,
              };
            });

            const synced = sincronizarReportesConHorarios(
              mergedIncoming,
              currentHorarios,
              currentAsignaciones,
              currentSavedEmps,
              vacacionesDB,
              {
                jornadaBase: currentConfig.jornadaBase,
                modoLectura: currentConfig.modoLectura,
                minutosRebote: currentConfig.minutosRebote,
                overtimeRules: currentConfig.overtimeRules,
                toleranciaAntes: currentConfig.toleranciaAntes,
                toleranciaDespues: currentConfig.toleranciaDespues,
                comidaDefault: currentConfig.comidaDefault,
              }
            );
            // Actualizar referencia de Delta Sync para evitar rebote infinito entre clientes conectados
            lastSyncedRefs.current.reportes = synced;
            return synced;
          });
          if (incomingState.resumen) {
            lastSyncedRefs.current.resumen = incomingState.resumen;
            setResumen(incomingState.resumen);
          }
        }
      }

      // 7. Sincronizar padrón de empleados si cambió en otra sesión (altas, bajas o cambios de lista)
      if (incomingState.empleadosDB && typeof incomingState.empleadosDB === 'object') {
        const incEmps = incomingState.empleadosDB as Record<string, Employee>;
        if (Object.keys(incEmps).length > 0) {
          lastSyncedRefs.current.empleadosDB = incEmps;
          setEmpleadosDB(incEmps);
          StorageService.saveEmployees(incEmps);
          setSavedEmployeesInfo({
            count: Object.keys(incEmps).length,
            savedAt: new Date().toISOString(),
          });
        }
      }

      // 8. Sincronizar campañas y registros de Evaluaciones Anuales en tiempo real
      if (Array.isArray(incomingState.evaluationCampaigns)) {
        PortalService.saveEvaluationCampaigns(incomingState.evaluationCampaigns, { skipSync: true });
        setEvaluationCampaigns(incomingState.evaluationCampaigns);
      }
      if (Array.isArray(incomingState.evaluationRecords)) {
        PortalService.saveEvaluationRecords(incomingState.evaluationRecords, { skipSync: true });
        setEvaluationRecords(incomingState.evaluationRecords);
      }
      if (Array.isArray(incomingState.departmentsCatalog)) {
        PortalService.saveDepartmentsCatalog(incomingState.departmentsCatalog, { skipSync: true });
        setDepartmentsCatalog(incomingState.departmentsCatalog);
      }
    });

    return () => {
      unsubNav();
      unsubStream();
    };
  }, [isAuthenticated, isSessionLocked, currentUser, showToast, applyIncomingPresence]);

  // ---------------------------------------------------------------------------
  // REPORTERO LIGERO EN VIVO PARA "THE OFFICE" (WATCHER DE PIXEL HQ — 0% CPU)
  // ---------------------------------------------------------------------------
  const lastUserInteractionAtRef = useRef<number>(Date.now());
  const currentPresenceActionRef = useRef<string>('Trabajando en el portal');

  const fetchLivePresence = useCallback(() => {
    if (typeof window === 'undefined' || window.location.protocol === 'file:') return;
    fetch('/api/portal/presence', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data && data.ok) {
          applyIncomingPresence(data.presence, data.activityFeed);
        }
      })
      .catch(() => {});
  }, [applyIncomingPresence]);

  const reportUserPresence = useCallback(
    (
      statusOverride?: 'working' | 'idle' | 'offline',
      customAction?: string,
      recordAction = false,
      supervisorListOverride?: string
    ) => {
      if (
        !isAuthenticated ||
        !currentUser ||
        typeof window === 'undefined' ||
        window.location.protocol === 'file:'
      ) {
        return;
      }
      if (customAction) {
        currentPresenceActionRef.current = customAction;
      }
      const idleSec = (Date.now() - lastUserInteractionAtRef.current) / 1000;
      const effectiveStatus =
        statusOverride || (idleSec > 90 ? 'idle' : 'working');
      const supList =
        supervisorListOverride ||
        selectedSupervisor ||
        currentUser.supervisorName ||
        currentUser.assignedLists?.[0] ||
        undefined;

      fetch('/api/portal/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.role,
          email: currentUser.email,
          employeeId: currentUser.employeeId,
          supervisorList: supList,
          status: effectiveStatus,
          activeTab: portalTab,
          currentAction:
            effectiveStatus === 'idle'
              ? 'En la cafetería / Sin actividad reciente'
              : currentPresenceActionRef.current,
          recordAction,
        }),
      })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (data && data.ok) {
            applyIncomingPresence(data.presence, data.activityFeed);
            if (data.changed) {
              // Sincronización instantánea (0ms) entre pestañas del mismo navegador solo cuando hubo cambio real
              PushNotificationService.broadcastLocalEvent({
                type: 'presence_update',
                actorId: currentUser.id,
                actorName: currentUser.name,
                presence: data.presence,
                activityFeed: data.activityFeed,
                timestamp: new Date().toISOString(),
              });
            }
          }
        })
        .catch(() => {});
    },
    [isAuthenticated, currentUser, selectedSupervisor, portalTab, applyIncomingPresence]
  );

  // Detectar actividad ligera (solo clics/teclado con throttle de 5s, sin mousemove) y pulso cada 30s
  useEffect(() => {
    if (!isAuthenticated || !currentUser) return;
    if (currentUser.role === 'admin' || currentUser.id === 'user_admin') {
      fetchLivePresence();
    }

    const tabLabelMap: Record<string, string> = {
      inicio: 'En el Panel de Bienvenida',
      oficina_live: 'Supervisando cámaras de The Office en vivo',
      nomina: 'En Dispersión y Cálculo de Nómina',
      trabajar_listas: `Trabajando lista ${selectedSupervisor || currentUser.supervisorName || 'asignada'}`,
      empleados: 'Consultando Padrón Multi-Empresa y Listas',
      departamentos: 'Gestionando Catálogo de Departamentos y Gerencias',
      checadores: 'Administrando Relojes Checadores ZKTeco',
      consulta_asistencias: 'Consultando Asistencias y Checadas por Empleado',
      semaforo: 'Auditando Semáforo de Liberación RH',
      incidencias: 'Revisando Bandeja de Incidencias',
      evaluaciones: 'Gestionando Evaluaciones Anuales',
      contpaqi: 'Preparando exportación CONTPAQi',
      usuarios: 'En Configuración de Usuarios y Accesos',
    };
    const actionLabel = tabLabelMap[portalTab] || `En módulo ${portalTab}`;
    reportUserPresence('working', actionLabel, true);

    const onUserInteract = () => {
      const now = Date.now();
      if (now - lastUserInteractionAtRef.current < 5000) return;
      const wasIdle = now - lastUserInteractionAtRef.current > 90000;
      lastUserInteractionAtRef.current = now;
      if (wasIdle) {
        reportUserPresence('working', actionLabel, true);
      }
    };

    window.addEventListener('pointerdown', onUserInteract, { passive: true });
    window.addEventListener('keydown', onUserInteract, { passive: true });

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      reportUserPresence();
    }, 60000);

    return () => {
      window.removeEventListener('pointerdown', onUserInteract);
      window.removeEventListener('keydown', onUserInteract);
      clearInterval(interval);
    };
  }, [isAuthenticated, currentUser, portalTab, selectedSupervisor, fetchLivePresence, reportUserPresence]);

  const handleSendAdminPing = useCallback(
    async (
      targetUserId: string,
      targetUserName: string,
      message: string,
      kind: 'saludo' | 'recordatorio' | 'urgente' | 'felicitacion'
    ): Promise<boolean> => {
      try {
        const res = await fetch('/api/portal/presence/ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetUserId,
            targetUserName,
            fromAdminName: currentUser?.name || 'Administrador General',
            message,
            kind,
          }),
        });
        const data = await res.json();
        if (data && data.ok) {
          if (data.ping) {
            PushNotificationService.broadcastLocalEvent({
              type: 'admin_ping',
              ping: data.ping,
              timestamp: new Date().toISOString(),
            });
          }
          showToast(
            `Toque enviado en tiempo real a la pantalla de ${targetUserName}.`,
            'success',
            '📢 Ping Enviado desde The Office'
          );
          return true;
        }
      } catch (err) {
        console.error(err);
      }
      return false;
    },
    [currentUser?.name, showToast]
  );

  // Cargar estado inicial de empleados guardados
  useEffect(() => {
    const saved = StorageService.loadSavedEmployees();
    if (saved && saved.empleados && Object.keys(saved.empleados).length > 0) {
      setSavedEmployeesInfo({
        count: Object.keys(saved.empleados).length,
        savedAt: saved.savedAt
      });
    }
  }, []);

  // Resolver ID del usuario supervisor dueño de una lista en CemenQtime
  const resolveSupervisorUserId = useCallback(
    (listName?: string): string | undefined => {
      const target = String(listName || '')
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .toUpperCase();
      if (!target) return undefined;
      const norm = (v?: string) =>
        String(v || '')
          .trim()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .toUpperCase();
      const matched = portalUsers.find(u => {
        if (!u || u.active === false) return false;
        if (norm(u.supervisorName) === target || norm(u.name) === target) return true;
        return Array.isArray(u.assignedLists) && u.assignedLists.some(l => norm(l) === target);
      });
      return matched?.id;
    },
    [portalUsers]
  );

  // Lista oficial de supervisores construida desde los usuarios de CemenQtime + padrón
  const supervisorsList = useMemo(() => {
    const set = new Set<string>();
    portalUsers.forEach(u => {
      if (!u || u.active === false) return;
      if (u.supervisorName && u.supervisorName.trim()) {
        set.add(normalizeSupervisorName(u.supervisorName).toUpperCase());
      }
      (u.assignedLists || []).forEach(l => {
        if (l && l.trim()) set.add(normalizeSupervisorName(l).toUpperCase());
      });
      const roles = Array.isArray(u.roles) && u.roles.length > 0 ? u.roles : [u.role];
      if (roles.includes('supervisor') && !u.supervisorName && !(u.assignedLists && u.assignedLists.length > 0) && u.name?.trim()) {
        set.add(normalizeSupervisorName(u.name).toUpperCase());
      }
    });
    Object.values(empleadosDB).forEach(e => {
      if (e.jefe && e.jefe.trim()) set.add(e.jefe.trim());
    });
    return Array.from(set).sort();
  }, [empleadosDB, portalUsers]);

  // Lista de empresas registradas en el padrón permanente o en los reportes activos
  const companiesList = useMemo(() => {
    const set = new Set<string>();
    Object.values(empleadosDB).forEach(e => {
      if (e.empresa && e.empresa.trim()) set.add(e.empresa.trim());
    });
    reportes.forEach(r => {
      if (r.empleado.empresa && r.empleado.empresa.trim()) set.add(r.empleado.empresa.trim());
    });
    return Array.from(set).sort();
  }, [empleadosDB, reportes]);

  // Conteo de colaboradores que tienen al menos una checada biométrica o ajuste en la semana seleccionada
  const employeesWithEventsInWeekCount = useMemo(() => {
    if (reportes.length === 0) return 0;
    return reportes.filter(r => employeeReportHasActivityInWeek(r, eventosDB)).length;
  }, [reportes, eventosDB]);

  // Supervisores / Listas permitidas para el Módulo "Trabajar Listas" según las listas asignadas al usuario
  const workListSupervisors = useMemo(() => {
    const set = new Set<string>(getUserAllowedLists(currentUser));
    // Incluir listas donde algún empleado activo esté ligado directamente por supervisorUserId
    if (currentUser.id) {
      Object.values(empleadosDB).forEach(emp => {
        if (!emp || !isEmployeeActive(emp)) return;
        if (emp.supervisorUserId && emp.supervisorUserId === currentUser.id) {
          const j = (emp.jefe || '').trim().toUpperCase();
          if (j) set.add(j);
        }
      });
    }
    if (set.size > 0) {
      return Array.from(set);
    }
    if (currentUser.role === 'admin' || userHasModuleAccess(currentUser, 'nomina')) {
      return supervisorsList;
    }
    if (currentUser.name && currentUser.name.trim()) {
      return [currentUser.name.trim().toUpperCase()];
    }
    return [];
  }, [currentUser, supervisorsList, empleadosDB]);

  // Supervisores disponibles en el filtro global de Dispersión de Nómina
  const allowedSupervisors = useMemo(() => {
    if (
      currentUser.role === 'admin' ||
      currentUser.role === 'rh' ||
      userHasModuleAccess(currentUser, 'nomina')
    ) {
      return supervisorsList;
    }
    return workListSupervisors;
  }, [currentUser, supervisorsList, workListSupervisors]);

  // Sincronizar pestaña activa si el usuario cambia y no tiene permiso para la pestaña actual
  useEffect(() => {
    if (portalTab === 'nomina' && !userHasModuleAccess(currentUser, 'nomina')) {
      if (userHasModuleAccess(currentUser, 'trabajar_listas')) {
        setPortalTab('trabajar_listas');
      } else {
        setPortalTab('inicio');
      }
    } else if (
      portalTab === 'trabajar_listas' &&
      !userHasModuleAccess(currentUser, 'trabajar_listas')
    ) {
      if (userHasModuleAccess(currentUser, 'nomina')) {
        setPortalTab('nomina');
      } else {
        setPortalTab('inicio');
      }
    }
  }, [currentUser, portalTab]);

  // Si el usuario en sesión no tiene acceso a Dispersión global, restringir su filtro a sus listas asignadas
  useEffect(() => {
    if (!userHasModuleAccess(currentUser, 'nomina')) {
      if (!selectedSupervisor || !workListSupervisors.includes(selectedSupervisor)) {
        if (workListSupervisors.length > 0) {
          setSelectedSupervisor(workListSupervisors[0]);
        }
      }
    }
  }, [currentUser, workListSupervisors, selectedSupervisor]);

  // Cantidad de asignados por horario
  const assignedCountBySchedule = useMemo(() => {
    const counts: Record<string, number> = {};
    Object.values(asignaciones).forEach(code => {
      if (code) counts[code] = (counts[code] || 0) + 1;
    });
    return counts;
  }, [asignaciones]);

  // Aplicar horarios asignados a empleados (delegado a reportSummaryUtils)
  const mergeAsignaciones = useCallback(
    (base: Record<string, Employee>, asig: Record<string, string>) =>
      mergeAsignacionesToEmployees(base, asig),
    []
  );

  // Recalcular resumen ejecutivo a partir de la lista actual de reportes (delegado a reportSummaryUtils)
  const recomputeSummaryFromReports = useCallback(
    (listaReportes: EmployeeReport[]): PayrollSummary => recomputePayrollSummary(listaReportes),
    []
  );

  // Sincronizar tema dual (Modo Claro Técnico predeterminado / Modo Oscuro Carbon Ledger)
  useEffect(() => {
    const isDark = config.theme === 'dark';
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.body.classList.remove('light-mode');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.add('light-mode');
    }
  }, [config.theme]);

  // Manejar cambio de tema con feedback Toast
  const handleToggleTheme = () => {
    const newTheme: 'dark' | 'light' = config.theme === 'dark' ? 'light' : 'dark';
    const updated: AppConfig = { ...config, theme: newTheme };
    setConfig(updated);
    StorageService.saveConfig(updated);
    showToast(
      newTheme === 'dark'
        ? 'Modo Oscuro Carbon Ledger activado'
        : 'Modo Claro Técnico activado',
      'info',
      'Tema Actualizado'
    );
  };

  // Manejar cambio de Modo de Lectura (Checadas Reales vs Jerarquía con rescate RST)
  const handleReadingModeChange = (newMode: ReadingMode) => {
    const updatedConfig: AppConfig = { ...config, modoLectura: newMode };
    setConfig(updatedConfig);
    StorageService.saveConfig(updatedConfig);

    if (Object.keys(eventosDB).length > 0) {
      const reconsolidado = consolidarEventosConHorarios(eventosDB, empleadosDB, horarios, {
        modoLectura: newMode,
        minutosRebote: updatedConfig.minutosRebote
      });
      setEventosDB(reconsolidado);

      if (reportes.length > 0 && selectedWeek) {
        const [startISO, endISO] = selectedWeek.split('|');
        const { reportes: calculados, resumen: sum } = generarReporteAsistencia(
          Object.values(empleadosDB),
          reconsolidado,
          vacacionesDB,
          horarios,
          startISO,
          endISO,
          {
            jornadaBase: updatedConfig.jornadaBase,
            modoLectura: newMode,
            minutosRebote: updatedConfig.minutosRebote,
            overtimeRules: updatedConfig.overtimeRules
          }
        );
        setReportes(calculados);
        setResumen(sum);
      }

      setStatusMessage(
        newMode === 'checadas_reales'
          ? '✓ Modo activo: Por Checadas Reales (une RST y eventos cronológicamente)'
          : '✓ Modo activo: Por Jerarquía de Eventos con rescate de RST'
      );
      setStatusType('success');
    }
  };

  // 1. Cargar Base de Empleados (Fusión Acumulativa Multi-Empresa + sincronización de Status Activo/Inactivo)
  const handleLoadEmployees = async (file: File, empresaOverride?: string) => {
    setIsLoadingEmployees(true);
    setStatusMessage('Validando IDs de empleados contra el padrón actual (sin sobrescribir registros existentes)...');
    setStatusType('info');

    try {
      const { parseEmployeesFile } = await import('./parsers/employeeParser');
      const result = await parseEmployeesFile(file, empresaOverride);
      const savedLocal = StorageService.loadSavedEmployees()?.empleados || {};
      const baseCatalog: Record<string, Employee> = {
        ...savedLocal,
        ...empleadosDB,
      };

      const existingIds = new Set<string>();
      Object.keys(baseCatalog).forEach(k => {
        const nid = normalizeEmployeeId(k) || k;
        if (nid) existingIds.add(nid);
      });

      const nowISO = new Date().toISOString();
      const detectedNew: Employee[] = [];
      let skippedExistingCount = 0;

      Object.values(result.empleados).forEach(incEmp => {
        const normId = normalizeEmployeeId(incEmp.id) || incEmp.id;
        if (!normId) return;
        if (existingIds.has(normId)) {
          skippedExistingCount++;
          return;
        }
        // Solo agregar a la lista de nuevos empleados detectados (sin tocar existentes)
        existingIds.add(normId);
        detectedNew.push({
          ...incEmp,
          id: normId,
          nombre: incEmp.nombre || '',
          jefe: normalizeSupervisorName(incEmp.jefe || 'GENERAL'),
          empresa: incEmp.empresa || result.empresaDetectada,
          origenArchivo: file.name,
          actualizadoEn: nowISO,
          status: incEmp.status || 'activo',
        });
      });

      if (detectedNew.length === 0) {
        const msg = `✓ Validación completada (${file.name}): 0 empleados nuevos detectados. ${skippedExistingCount} empleado(s) existente(s) protegidos sin sobrescribir.`;
        setStatusMessage(msg);
        setStatusType('info');
        showToast(msg, 'info', 'Sin Empleados Nuevos');
        return;
      }

      setPendingNewEmployees({
        employees: detectedNew,
        fileName: file.name,
        skippedCount: skippedExistingCount,
      });
      const msg = `Se detectaron ${detectedNew.length} empleado(s) nuevo(s) en ${file.name}. Asigna su supervisor y horario en la ventana emergente.`;
      setStatusMessage(msg);
      setStatusType('info');
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error al validar empleados: ${err.message || 'Formato no soportado'}`);
      setStatusType('error');
    } finally {
      setIsLoadingEmployees(false);
    }
  };

  // Confirmar alta de empleados nuevos detectados con Supervisor y Horario asignados (sin tocar existentes)
  const handleConfirmNewEmployees = useCallback(
    (assignments: NewEmployeeAssignmentDraft[]) => {
      if (!assignments || assignments.length === 0) {
        setPendingNewEmployees(null);
        return;
      }
      const nowISO = new Date().toISOString();
      const nextCatalog: Record<string, Employee> = { ...empleadosDB };
      const nextAsignaciones: Record<string, string> = { ...asignaciones };
      let addedCount = 0;

      for (const draft of assignments) {
        const normId = normalizeEmployeeId(draft.employee.id) || draft.employee.id;
        if (!normId || nextCatalog[normId]) continue; // Doble protección: jamás sobrescribir existentes
        const sup = normalizeSupervisorName(draft.supervisor || draft.employee.jefe || 'GENERAL');
        const hor = (draft.horario || '').trim();
        nextCatalog[normId] = {
          ...draft.employee,
          id: normId,
          jefe: sup,
          listaPersonalizada: true,
          horario: hor,
          status: draft.employee.status || 'activo',
          actualizadoEn: nowISO,
        };
        if (hor) {
          nextAsignaciones[normId] = hor;
        }
        addedCount++;
      }

      const withAssignments = mergeAsignaciones(nextCatalog, nextAsignaciones);
      const totalActivos = Object.values(withAssignments).filter(isEmployeeActive).length;

      setAsignaciones(nextAsignaciones);
      StorageService.saveAsignaciones(nextAsignaciones);
      setEmpleadosDB(withAssignments);
      StorageService.saveEmployees(withAssignments);
      setSavedEmployeesInfo({
        count: totalActivos,
        savedAt: nowISO,
      });

      PortalService.pushToServer({
        empleadosDB: withAssignments,
        asignaciones: nextAsignaciones,
      });

      setPendingNewEmployees(null);
      const msg = `✓ ${addedCount} empleado(s) nuevo(s) dados de alta con su supervisor y horario asignados. Ningún registro previo fue sobrescrito.`;
      setStatusMessage(msg);
      setStatusType('success');
      showToast(msg, 'success', 'Nuevos Empleados Registrados');
    },
    [empleadosDB, asignaciones, mergeAsignaciones, showToast]
  );

  // Importar lote de Kardex mapeado desde Excel/CSV conservando horarios y listas fijadas
  const handleImportKardexEmployees = useCallback(
    (importedList: Employee[], fileName: string) => {
      if (!Array.isArray(importedList) || importedList.length === 0) return;
      const nowISO = new Date().toISOString();
      const nextMap: Record<string, Employee> = { ...empleadosDB };
      for (const emp of importedList) {
        const normId = normalizeEmployeeId(emp.id) || emp.id;
        if (!normId) continue;
        const prev = nextMap[normId];
        nextMap[normId] = {
          ...(prev || {}),
          ...emp,
          id: normId,
          horario: emp.horario || prev?.horario || asignaciones[normId] || '',
          jefe: prev?.listaPersonalizada ? prev.jefe : normalizeSupervisorName(emp.jefe || prev?.jefe || 'GENERAL'),
          listaPersonalizada: Boolean(prev?.listaPersonalizada || emp.listaPersonalizada),
          origenArchivo: fileName || emp.origenArchivo || prev?.origenArchivo,
          actualizadoEn: nowISO,
        };
      }
      const merged = mergeAsignaciones(nextMap, asignaciones);
      setEmpleadosDB(merged);
      StorageService.saveEmployees(merged);
      setSavedEmployeesInfo({
        count: Object.values(merged).filter(isEmployeeActive).length,
        savedAt: nowISO,
      });
      PortalService.pushToServer({ empleadosDB: merged });
      showToast(
        `Kardex importado: ${importedList.length} colaboradores actualizados desde "${fileName}".`,
        'success',
        'Kardex Importado'
      );
    },
    [empleadosDB, asignaciones, showToast]
  );

  // Crear o actualizar un empleado individualmente desde el módulo "Empleados y Listas"
  const handleUpsertEmployee = useCallback(
    (emp: Employee) => {
      const normId = normalizeEmployeeId(emp.id) || emp.id;
      const cleanJefe = normalizeSupervisorName(emp.jefe || 'GENERAL');
      const cleanSchedule = (emp.horario || asignaciones[normId] || 'ADMO').trim().toUpperCase();
      const nowISO = new Date().toISOString();
      const nextStatus: 'activo' | 'inactivo' = emp.status || empleadosDB[normId]?.status || 'activo';

      const nextAsignaciones = {
        ...asignaciones,
        [normId]: cleanSchedule,
      };
      const updatedEmpRecord: Employee = {
        ...(empleadosDB[normId] || {}),
        ...emp,
        id: normId,
        jefe: cleanJefe,
        supervisorUserId: emp.supervisorUserId || resolveSupervisorUserId(cleanJefe),
        horario: cleanSchedule,
        status: nextStatus,
        fechaBaja: nextStatus === 'inactivo' ? emp.fechaBaja || empleadosDB[normId]?.fechaBaja || nowISO : undefined,
        actualizadoEn: nowISO,
      };

      const nextEmpleadosDB = mergeAsignaciones(
        {
          ...empleadosDB,
          [normId]: updatedEmpRecord,
        },
        nextAsignaciones
      );

      setAsignaciones(nextAsignaciones);
      StorageService.saveAsignaciones(nextAsignaciones);
      setEmpleadosDB(nextEmpleadosDB);
      StorageService.saveEmployees(nextEmpleadosDB);
      setSavedEmployeesInfo({
        count: Object.values(nextEmpleadosDB).filter(isEmployeeActive).length,
        savedAt: nowISO,
      });

      // Actualizar o retirar al empleado de los reportes activos y dispersiones abiertas según su estatus
      let nextReportesPayload: EmployeeReport[] | undefined;
      let nextResumenPayload: PayrollSummary | null | undefined;
      if (reportes.length > 0) {
        const nextRep =
          nextStatus === 'inactivo'
            ? reportes.filter(r => normalizeEmployeeId(r.empleado.id) !== normId)
            : reportes.map(r => {
                if (normalizeEmployeeId(r.empleado.id) !== normId) return r;
                return {
                  ...r,
                  empleado: {
                    ...r.empleado,
                    ...updatedEmpRecord,
                  },
                };
              });
        const nextRes = nextStatus === 'inactivo' ? recomputeSummaryFromReports(nextRep) : resumen;
        nextReportesPayload = nextRep;
        nextResumenPayload = nextRes;
        setReportes(nextRep);
        if (nextStatus === 'inactivo') setResumen(nextRes);
        StorageService.saveReportesState({
          reportes: nextRep,
          resumen: nextRes,
          selectedWeek,
        });
      }

      let nextDispersalsPayload: PayrollDispersal[] | undefined;
      if (nextStatus === 'inactivo' && dispersals.length > 0) {
        let changed = false;
        const cleaned = dispersals.map(disp => {
          if (disp.cerrada || disp.cancelada || !Array.isArray(disp.reportesSnapshot)) return disp;
          const nextSnap = (disp.reportesSnapshot as EmployeeReport[]).filter(
            r => normalizeEmployeeId(r.empleado?.id || '') !== normId
          );
          if (nextSnap.length !== disp.reportesSnapshot.length) {
            changed = true;
            return {
              ...disp,
              reportesSnapshot: nextSnap,
              resumenSnapshot: recomputeSummaryFromReports(nextSnap),
            };
          }
          return disp;
        });
        if (changed) {
          nextDispersalsPayload = cleaned;
          setDispersals(cleaned);
          PortalService.saveDispersals(cleaned);
        }
      }

      PortalService.pushToServer({
        empleadosDB: nextEmpleadosDB,
        asignaciones: nextAsignaciones,
        ...(nextReportesPayload ? { reportes: nextReportesPayload, resumen: nextResumenPayload } : {}),
        ...(nextDispersalsPayload ? { dispersals: nextDispersalsPayload } : {}),
      });

      showToast(
        nextStatus === 'inactivo'
          ? `Colaborador #${normId} (${updatedEmpRecord.nombre}) dado de BAJA y retirado de las listas semanales.`
          : `Colaborador #${normId} (${updatedEmpRecord.nombre}) guardado en Lista "${cleanJefe}".`,
        nextStatus === 'inactivo' ? 'info' : 'success',
        nextStatus === 'inactivo' ? 'Baja Aplicada' : 'Padrón Actualizado'
      );
    },
    [asignaciones, dispersals, empleadosDB, mergeAsignaciones, recomputeSummaryFromReports, reportes, resumen, selectedWeek, showToast]
  );

  // Actualización masiva de Lista, Empresa o Turno desde el módulo "Empleados y Listas"
  const handleBulkUpdateEmployees = useCallback(
    (
      empIds: string[],
      patch: {
        jefe?: string;
        empresa?: string;
        horario?: string;
        departamento?: string;
        gerencia?: string;
        listaPersonalizada?: boolean;
      }
    ) => {
      if (empIds.length === 0) return;
      const nowISO = new Date().toISOString();
      const nextAsignaciones = { ...asignaciones };
      const nextEmpleados = { ...empleadosDB };
      const idSet = new Set(empIds.map(id => normalizeEmployeeId(id) || id));

      idSet.forEach(normId => {
        const current = nextEmpleados[normId];
        if (!current) return;
        const nextHor = patch.horario ? patch.horario.trim().toUpperCase() : current.horario;
        if (nextHor) {
          nextAsignaciones[normId] = nextHor;
        }
        nextEmpleados[normId] = {
          ...current,
          ...(patch.jefe
            ? {
                jefe: normalizeSupervisorName(patch.jefe),
                supervisorUserId: resolveSupervisorUserId(patch.jefe),
              }
            : {}),
          ...(patch.empresa !== undefined ? { empresa: patch.empresa } : {}),
          ...(patch.departamento !== undefined
            ? { departamento: patch.departamento.trim() || undefined }
            : {}),
          ...(patch.gerencia !== undefined
            ? { gerencia: patch.gerencia.trim() || undefined }
            : {}),
          ...(nextHor ? { horario: nextHor } : {}),
          ...(patch.listaPersonalizada !== undefined
            ? { listaPersonalizada: patch.listaPersonalizada }
            : {}),
          actualizadoEn: nowISO,
        };
      });

      const finalEmpleados = mergeAsignaciones(nextEmpleados, nextAsignaciones);
      setAsignaciones(nextAsignaciones);
      StorageService.saveAsignaciones(nextAsignaciones);
      setEmpleadosDB(finalEmpleados);
      StorageService.saveEmployees(finalEmpleados);
      setSavedEmployeesInfo({
        count: Object.keys(finalEmpleados).length,
        savedAt: nowISO,
      });

      if (reportes.length > 0) {
        setReportes(prev =>
          prev.map(r => {
            const normId = normalizeEmployeeId(r.empleado.id) || r.empleado.id;
            if (!idSet.has(normId) || !finalEmpleados[normId]) return r;
            return {
              ...r,
              empleado: {
                ...r.empleado,
                ...finalEmpleados[normId],
              },
            };
          })
        );
      }

      PortalService.pushToServer({
        empleadosDB: finalEmpleados,
        asignaciones: nextAsignaciones,
      });

      showToast(
        `Se actualizaron ${idSet.size} colaboradores en el padrón permanente.`,
        'success',
        'Actualización Masiva Aplicada'
      );
    },
    [asignaciones, empleadosDB, mergeAsignaciones, reportes.length, showToast]
  );

  // Eliminar un empleado individualmente del padrón permanente
  const handleDeleteEmployee = useCallback(
    (empId: string) => {
      const normId = normalizeEmployeeId(empId) || empId;
      const nextEmpleados = { ...empleadosDB };
      const targetName = nextEmpleados[normId]?.nombre || normId;
      delete nextEmpleados[normId];
      delete nextEmpleados[empId];

      setEmpleadosDB(nextEmpleados);
      StorageService.saveEmployees(nextEmpleados);
      setSavedEmployeesInfo({
        count: Object.keys(nextEmpleados).length,
        savedAt: new Date().toISOString(),
      });

      // También eliminar de los reportes activos si ya estaban calculados
      if (reportes.length > 0) {
        setReportes(prev => {
          const nextRep = prev.filter(
            r => normalizeEmployeeId(r.empleado.id) !== normId && r.empleado.id !== empId
          );
          const nextRes = recomputeSummaryFromReports(nextRep);
          setResumen(nextRes);
          StorageService.saveReportesState({
            reportes: nextRep,
            resumen: nextRes,
            selectedWeek,
          });
          return nextRep;
        });
      }

      PortalService.pushToServer({
        empleadosDB: nextEmpleados,
        deletedEmployeeIds: [normId],
      });

      showToast(
        `Colaborador #${normId} (${targetName}) eliminado del padrón permanente.`,
        'info',
        'Colaborador Eliminado'
      );
    },
    [empleadosDB, recomputeSummaryFromReports, reportes.length, selectedWeek, showToast]
  );

  // Renombrar o unificar una lista completa de supervisor
  const handleRenameSupervisorList = useCallback(
    (oldListName: string, newListName: string) => {
      const cleanOld = oldListName.trim().toUpperCase();
      const cleanNew = normalizeSupervisorName(newListName);
      if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;

      const matchingIds = Object.values(empleadosDB)
        .filter(e => (e.jefe || '').trim().toUpperCase() === cleanOld)
        .map(e => e.id);

      handleBulkUpdateEmployees(matchingIds, {
        jefe: cleanNew,
        listaPersonalizada: true,
      });
    },
    [empleadosDB, handleBulkUpdateEmployees]
  );

  // Eliminar una o varias listas de supervisor (reasignando colaboradores o eliminándolos si eran duplicados)
  const handleDeleteSupervisorLists = useCallback(
    (listNames: string[], mode: 'unassign' | 'delete_employees', targetList = 'SIN ASIGNAR') => {
      const cleanSet = new Set(
        listNames.map(n => n.trim().toUpperCase()).filter(Boolean)
      );
      if (cleanSet.size === 0) return;

      const matchingIds = Object.values(empleadosDB)
        .filter(e => cleanSet.has((e.jefe || 'SIN ASIGNAR').trim().toUpperCase()))
        .map(e => e.id);

      // Limpiar referencias a esas listas en usuarios del portal
      const nextUsers = portalUsers.map(u => {
        const prevAssigned = Array.isArray(u.assignedLists) ? u.assignedLists : [];
        const filteredAssigned = prevAssigned.filter(l => !cleanSet.has(l.trim().toUpperCase()));
        const supChanged = u.supervisorName && cleanSet.has(u.supervisorName.trim().toUpperCase());
        if (filteredAssigned.length !== prevAssigned.length || supChanged) {
          return {
            ...u,
            assignedLists: filteredAssigned,
            ...(supChanged ? { supervisorName: filteredAssigned[0] || '' } : {}),
          };
        }
        return u;
      });
      const usersChanged = nextUsers.some((u, idx) => u !== portalUsers[idx]);
      if (usersChanged) {
        setPortalUsers(nextUsers);
        PortalService.saveUsers(nextUsers);
      }

      if (mode === 'unassign') {
        const dest = normalizeSupervisorName(targetList) || 'SIN ASIGNAR';
        if (matchingIds.length > 0) {
          handleBulkUpdateEmployees(matchingIds, {
            jefe: dest,
            listaPersonalizada: true,
          });
        }
        if (usersChanged) {
          PortalService.pushToServer({ users: nextUsers });
        }
        showToast(
          `${cleanSet.size} lista(s) eliminada(s). ${matchingIds.length} colaborador(es) reasignado(s) a "${dest}".`,
          'success',
          'Listas Actualizadas'
        );
        return;
      }

      // mode === 'delete_employees': borrar permanentemente los colaboradores de esas listas
      const nextEmpleados = { ...empleadosDB };
      const deletedIds: string[] = [];
      for (const empId of matchingIds) {
        const normId = normalizeEmployeeId(empId) || empId;
        delete nextEmpleados[normId];
        delete nextEmpleados[empId];
        deletedIds.push(normId);
      }

      setEmpleadosDB(nextEmpleados);
      StorageService.saveEmployees(nextEmpleados);
      setSavedEmployeesInfo({
        count: Object.keys(nextEmpleados).length,
        savedAt: new Date().toISOString(),
      });

      if (reportes.length > 0 && deletedIds.length > 0) {
        const deletedSet = new Set(deletedIds);
        setReportes(prev => {
          const nextRep = prev.filter(
            r => !deletedSet.has(normalizeEmployeeId(r.empleado.id) || r.empleado.id)
          );
          const nextRes = recomputeSummaryFromReports(nextRep);
          setResumen(nextRes);
          StorageService.saveReportesState({
            reportes: nextRep,
            resumen: nextRes,
            selectedWeek,
          });
          return nextRep;
        });
      }

      PortalService.pushToServer({
        empleadosDB: nextEmpleados,
        deletedEmployeeIds: deletedIds,
        ...(usersChanged ? { users: nextUsers } : {}),
      });

      showToast(
        `${cleanSet.size} lista(s) y ${deletedIds.length} colaborador(es) eliminados permanentemente.`,
        'info',
        'Listas Eliminadas'
      );
    },
    [
      empleadosDB,
      portalUsers,
      handleBulkUpdateEmployees,
      recomputeSummaryFromReports,
      reportes.length,
      selectedWeek,
      showToast,
    ]
  );

  // Asignar o retirar suplencia temporal (paquete completo de una lista) a otro usuario (ej. por vacaciones)
  const handleAssignListDelegation = useCallback(
    (listName: string, delegateUserId: string) => {
      const cleanList = normalizeSupervisorName(listName).toUpperCase();
      if (!cleanList) return;
      let targetUserName = '';
      const nextUsers = portalUsers.map(u => {
        if (!u) return u;
        const hadThisList = (u.delegatedSupervisor || '').trim().toUpperCase() === cleanList;
        if (delegateUserId && u.id === delegateUserId) {
          targetUserName = u.name;
          return { ...u, delegatedSupervisor: cleanList };
        }
        if (hadThisList) {
          return { ...u, delegatedSupervisor: undefined };
        }
        return u;
      });
      setPortalUsers(nextUsers);
      PortalService.saveUsers(nextUsers);
      if (delegateUserId && targetUserName) {
        showToast(
          `Suplencia activa: "${targetUserName}" ahora puede trabajar temporalmente la prenómina de ${cleanList}.`,
          'success',
          'Suplencia Temporal Asignada'
        );
      } else {
        showToast(
          `Se retiró la suplencia temporal de la lista ${cleanList}.`,
          'info',
          'Suplencia Retirada'
        );
      }
    },
    [portalUsers, showToast]
  );

  // Usar base guardada
  const handleUseSavedEmployees = () => {
    const saved = StorageService.loadSavedEmployees();
    if (!saved || !saved.empleados) return;

    const withAssignments = mergeAsignaciones(
      { ...saved.empleados, ...empleadosDB },
      asignaciones
    );
    setEmpleadosDB(withAssignments);
    const count = Object.keys(withAssignments).length;
    setStatusMessage(`✓ ${count} empleados activos desde el padrón permanente`);
    setStatusType('success');
  };

  const handleClearSavedEmployees = () => {
    if (confirm('¿Eliminar la base de empleados guardada del almacenamiento local?')) {
      StorageService.clearSavedEmployees();
      setSavedEmployeesInfo(null);
      setStatusMessage('Base guardada eliminada');
      setStatusType('info');
    }
  };

  // 2. Cargar Eventos Biométricos (Fusión acumulativa multi-empresa + auto-detección de empresa activa)
  const handleLoadEvents = async (file: File) => {
    setIsLoadingEvents(true);
    setStatusMessage('Procesando y fusionando checadas del reloj biométrico...');
    setStatusType('info');

    try {
      const { parseBiometricEventsFile, mergeEventsDB } = await import('./parsers/biometricParser');
      const result = await parseBiometricEventsFile(file, empleadosDB);
      const combinedRawEvents = mergeEventsDB(eventosDB, result.eventosDB);
      const consolidado = consolidarEventosConHorarios(combinedRawEvents, empleadosDB, horarios, {
        modoLectura: config.modoLectura,
        minutosRebote: config.minutosRebote
      });

      setEventosDB(consolidado);

      // Si existen múltiples empresas en el padrón y las checadas corresponden a una empresa específica,
      // activar el filtro de esa empresa o "Solo con checadas en semana" para evitar falsas faltas en la otra empresa
      if (companiesList.length > 1) {
        const matchedCompanies = new Set<string>();
        Object.keys(consolidado).forEach(empId => {
          const normId = normalizeEmployeeId(empId) || empId;
          const empComp = empleadosDB[normId]?.empresa || empleadosDB[empId]?.empresa;
          if (empComp) matchedCompanies.add(empComp);
        });
        if (matchedCompanies.size === 1) {
          const singleComp = Array.from(matchedCompanies)[0];
          setSelectedCompany(singleComp);
          showToast(
            `Se detectaron checadas de "${singleComp}". El filtro de empresa se ajustó automáticamente para no mostrar falsas faltas de otras empresas.`,
            'info',
            `Empresa Activa: ${singleComp}`
          );
        } else if (
          Object.keys(consolidado).length > 0 &&
          Object.keys(consolidado).length < Object.keys(empleadosDB).length
        ) {
          setSelectedCompany('__CON_CHECADAS__');
        }
      }

      // Detección automática de la semana de nómina a partir de las fechas de las checadas recién subidas
      const allDates: string[] = [];
      Object.values(result.eventosDB).forEach(empDates => {
        Object.keys(empDates).forEach(d => allDates.push(d));
      });

      const autoDetectedWeek = detectPayrollWeekFromDates(allDates, payrollWeeks);
      if (autoDetectedWeek) {
        if (autoDetectedWeek.year && autoDetectedWeek.year !== selectedYear) {
          setSelectedYear(autoDetectedWeek.year);
        }
        setSelectedWeek(autoDetectedWeek.value);
        setStatusMessage(
          `✓ ${result.totalEventos} checadas sumadas (${Object.keys(consolidado).length} empleados con eventos). Semana detectada: Semana ${autoDetectedWeek.weekNumber} (${autoDetectedWeek.startISO} al ${autoDetectedWeek.endISO})`
        );
      } else {
        setStatusMessage(
          `✓ ${result.totalEventos} checadas biométricas sumadas (${Object.keys(consolidado).length} empleados con eventos en memoria)`
        );
      }
      setStatusType('success');

      // Fase 4: detectar empleados nuevos que vienen en el Excel de Eventos pero aún no existen en el Padrón CemenQtime
      const detectedMap = result.detectedEmployees || {};
      const missingFromCatalog: Employee[] = [];
      Object.keys(result.eventosDB).forEach(rawId => {
        const normId = normalizeEmployeeId(rawId) || rawId;
        if (!normId || empleadosDB[normId] || empleadosDB[rawId]) return;
        const meta = detectedMap[rawId] || detectedMap[normId];
        missingFromCatalog.push({
          id: normId,
          nombre: meta?.nombre || `Colaborador #${normId}`,
          jefe: meta?.area ? normalizeSupervisorName(meta.area) : 'SIN ASIGNAR',
          horario: 'ADMO',
          status: 'activo',
          origenArchivo: file.name,
        });
      });
      if (missingFromCatalog.length > 0) {
        setPendingNewEmployees({
          employees: missingFromCatalog,
          fileName: file.name,
          skippedCount: Object.keys(result.eventosDB).length - missingFromCatalog.length,
        });
        showToast(
          `Se detectaron ${missingFromCatalog.length} colaborador(es) nuevos en el archivo de eventos. Asígnales supervisor y horario para darlos de alta.`,
          'info',
          'Nuevos Colaboradores Detectados'
        );
      }
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error al cargar eventos: ${err.message || 'Verifica el archivo Excel'}`);
      setStatusType('error');
    } finally {
      setIsLoadingEvents(false);
    }
  };

  // 3. Cargar Vacaciones / Incidencias
  const handleLoadVacations = async (file: File) => {
    setIsLoadingVacations(true);
    setStatusMessage('Procesando vacaciones e incidencias...');
    setStatusType('info');

    try {
      const { parseVacationsFile } = await import('./parsers/vacationParser');
      const result = await parseVacationsFile(file);
      setVacacionesDB(prev => ({ ...prev, ...result.vacacionesDB }));
      setStatusMessage(`✓ ${result.totalRegistros} incidencias de vacaciones registradas`);
      setStatusType('success');
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error al cargar vacaciones: ${err.message || 'Formato no válido'}`);
      setStatusType('error');
    } finally {
      setIsLoadingVacations(false);
    }
  };

  // Generar Reporte de Asistencia (consulta automáticamente checadas biométricas del servidor,
  // complementa con Excel/WhatsApp en eventosDB y registra el borrador "Pendiente de dispersar" en historial)
  const handleGenerateReport = async () => {
    if (Object.keys(empleadosDB).length === 0) {
      alert('Debes cargar primero la base de empleados.');
      return;
    }
    if (!selectedWeek) {
      alert('Selecciona un periodo de nómina.');
      return;
    }

    setIsGenerating(true);
    setStatusMessage('Consultando checadas biométricas del servidor y calculando jornadas...');
    setStatusType('info');

    try {
      const [startISO, endISO] = selectedWeek.split('|');

      // 1. Consultar automáticamente checadas en nuestras BDs (Relojes Biométricos + WhatsApp GPS)
      //    PRIORIDAD ABSOLUTA A LA BD: si el empleado tiene checadas en BD en la semana,
      //    el archivo Excel/CSV subido NO reemplaza ni mezcla sus registros.
      let combinedEvents = eventosDB;
      let biometricMatchedCount = 0;
      let dbPriorityEmpCount = 0;
      let excelFallbackEmpCount = 0;
      let ignoredExcelEmpCount = 0;
      try {
        const bioRes = await fetch(
          `/api/biometric/events?startDate=${encodeURIComponent(startISO)}&endDate=${encodeURIComponent(endISO)}`
        );
        if (bioRes.ok) {
          const bioData = await bioRes.json();
          if (bioData?.ok && bioData.eventsDB && Object.keys(bioData.eventsDB).length > 0) {
            const { mergeEventsDBWithDbPriority } = await import('./parsers/biometricParser');
            const priorityResult = mergeEventsDBWithDbPriority(
              bioData.eventsDB,
              eventosDB,
              startISO,
              endISO
            );
            combinedEvents = priorityResult.merged;
            biometricMatchedCount = Number(bioData.matchedCount || 0);
            dbPriorityEmpCount = priorityResult.dbEmployeeIds.length;
            excelFallbackEmpCount = priorityResult.excelFallbackEmployeeIds.length;
            ignoredExcelEmpCount = priorityResult.ignoredExcelEmployeeIds.length;
          }
        }
      } catch (bioErr) {
        console.warn('[Nomina] No se pudo consultar /api/biometric/events:', bioErr);
      }

      if (Object.keys(combinedEvents).length === 0) {
        setIsGenerating(false);
        setStatusMessage('No se encontraron checadas en las BDs (Relojes/WhatsApp) ni en Excel para esta semana.');
        setStatusType('warning');
        alert('No se encontraron checadas en las BDs para este periodo. Sube un archivo Excel o descarga las checadas desde Relojes Checadores.');
        return;
      }

      const empleadosConHorario = mergeAsignaciones(empleadosDB, asignaciones);
      setEmpleadosDB(empleadosConHorario);
      const todosLosEmpleados = Object.values(empleadosConHorario);

      const reconsolidado = consolidarEventosConHorarios(combinedEvents, empleadosConHorario, horarios, {
        modoLectura: config.modoLectura,
        minutosRebote: config.minutosRebote,
      });
      setEventosDB(reconsolidado);

      const { reportes: calculados, resumen: sum } = generarReporteAsistencia(
        todosLosEmpleados,
        reconsolidado,
        vacacionesDB,
        horarios,
        startISO,
        endISO,
        {
          jornadaBase: config.jornadaBase,
          modoLectura: config.modoLectura,
          minutosRebote: config.minutosRebote,
          overtimeRules: config.overtimeRules,
          toleranciaAntes: config.toleranciaAntes,
          toleranciaDespues: config.toleranciaDespues,
          comidaDefault: config.comidaDefault,
        }
      );

      // Si ya había días trabajados por supervisores en esta semana, preservarlos al regenerar
      const preservedCalculados = calculados.map(newRep => {
        const normId = normalizeEmployeeId(newRep.empleado.id);
        const prevRep = reportes.find(r => normalizeEmployeeId(r.empleado.id) === normId);
        if (!prevRep) return newRep;
        const diasMerged = newRep.dias.map(nd => {
          const pd = prevRep.dias.find(d => d.isoDate === nd.isoDate);
          const wasEdited =
            pd &&
            (Boolean(pd.modificadoPorSupervisor) ||
              Boolean(pd.notaSupervisorDia) ||
              pd.horasExtrasAutorizadas !== undefined ||
              Boolean(pd.formatoSubidoNombre));
          return wasEdited ? { ...pd, horarioProgramado: nd.horarioProgramado } : nd;
        });
        return { ...newRep, dias: diasMerged };
      });

      const syncedCalculados = sincronizarReportesConHorarios(
        preservedCalculados,
        horarios,
        asignaciones,
        empleadosConHorario,
        vacacionesDB,
        {
          jornadaBase: config.jornadaBase,
          modoLectura: config.modoLectura,
          minutosRebote: config.minutosRebote,
          overtimeRules: config.overtimeRules,
          toleranciaAntes: config.toleranciaAntes,
          toleranciaDespues: config.toleranciaDespues,
          comidaDefault: config.comidaDefault,
        }
      );

      const nextSum = recomputeSummaryFromReports(syncedCalculados) || sum;
      setReportes(syncedCalculados);
      setResumen(nextSum);

      // Registrar o actualizar la semana en el historial (si no se ha dispersado, queda como "Pendiente de dispersar")
      const targetWeekObj = payrollWeeks.find(w => w.value === selectedWeek);
      const targetWeekNum = targetWeekObj?.weekNumber || 1;
      const totalNorm = syncedCalculados.reduce((s, r) => s + r.totalNormal, 0);
      const totalExt = syncedCalculados.reduce((s, r) => s + r.totalExtra, 0);

      setDispersals(prev => {
        const existingIdx = prev.findIndex(d => d.semanaNumero === targetWeekNum && !d.cancelada);
        let next: PayrollDispersal[];
        if (existingIdx >= 0) {
          next = [...prev];
          next[existingIdx] = {
            ...next[existingIdx],
            semanaPeriodo: selectedWeek,
            empleadosCount: syncedCalculados.length,
            totalHorasNormales: totalNorm,
            totalHorasExtras: totalExt,
            reportesSnapshot: syncedCalculados,
          };
        } else {
          const draftDispersal: PayrollDispersal = {
            id: `disp_semana_${targetWeekNum}_${Date.now()}`,
            semanaNumero: targetWeekNum,
            semanaPeriodo: selectedWeek,
            dispersadoPor: currentUser.name,
            fechaDispersion: new Date().toISOString(),
            supervisoresNotificados: [],
            cancelada: false,
            cerrada: false,
            pendienteDispersar: true,
            empleadosCount: syncedCalculados.length,
            totalHorasNormales: totalNorm,
            totalHorasExtras: totalExt,
            reportesSnapshot: syncedCalculados,
          };
          next = [draftDispersal, ...prev];
        }
        PortalService.saveDispersals(next);
        PortalService.pushToServer({ dispersals: next, eventosDB: reconsolidado });
        return next;
      });

      const priorityParts: string[] = [];
      if (dbPriorityEmpCount > 0) {
        priorityParts.push(`${dbPriorityEmpCount} desde BD (Relojes/WhatsApp · ${biometricMatchedCount} checadas)`);
      }
      if (excelFallbackEmpCount > 0) {
        priorityParts.push(`${excelFallbackEmpCount} complementados con Excel`);
      }
      if (ignoredExcelEmpCount > 0) {
        priorityParts.push(`${ignoredExcelEmpCount} protegidos contra sobrescritura del Excel`);
      }
      const bioHint = priorityParts.length > 0 ? ` [${priorityParts.join(' · ')}]` : '';
      const genMsg = `✓ Reporte Semana ${targetWeekNum} generado (${syncedCalculados.length} colaboradores)${bioHint}. Prioridad absoluta a BD.`;
      setStatusMessage(genMsg);
      setStatusType('success');
      showToast(genMsg, 'success', 'Listas Generadas (Prioridad BD)');
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error en cálculo: ${err.message}`);
      setStatusType('error');
    } finally {
      setIsGenerating(false);
    }
  };

  // Sincronizar snapshot de la dispersión activa y persistir inmediatamente reportes en el servidor cada vez que se modifica algún día
  const syncActiveDispersalSnapshot = useCallback(
    (updatedReportes: EmployeeReport[], weekStr: string, nextResumen?: PayrollSummary | null) => {
      if (updatedReportes.length === 0) return;
      lastLocalReportEditAtRef.current = Date.now();
      const weekObj = payrollWeeks.find(w => w.value === weekStr);
      const weekNum = weekObj?.weekNumber;

      const serverReportPayload: Record<string, unknown> = {
        reportes: updatedReportes,
        ...(nextResumen !== undefined ? { resumen: nextResumen } : {}),
        ...(weekStr ? { selectedWeek: weekStr } : {}),
      };

      if (!weekNum) {
        PortalService.pushToServer(serverReportPayload);
        return;
      }

      setDispersals(prev => {
        const idx = prev.findIndex(d => d.semanaNumero === weekNum);
        if (idx < 0) {
          PortalService.pushToServer(serverReportPayload);
          return prev;
        }
        const totalNorm = updatedReportes.reduce((s, r) => s + r.totalNormal, 0);
        const totalExt = updatedReportes.reduce((s, r) => s + r.totalExtra, 0);
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          totalHorasNormales: totalNorm,
          totalHorasExtras: totalExt,
          reportesSnapshot: updatedReportes,
        };
        PortalService.saveDispersals(next, serverReportPayload);
        return next;
      });
    },
    [payrollWeeks]
  );

  // Actualización en tiempo real y almacenamiento permanente de una incidencia editada por el usuario
  const handleUpdateDayIncidence = (employeeId: string, isoDate: string, newIncidence: string) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(employeeId) || employeeId;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== employeeId) return rep;

        const rawScheduleCode =
          asignaciones[normRepId] ??
          asignaciones[rep.empleado.id] ??
          empleadosDB[normRepId]?.horario ??
          rep.empleado.horario ??
          '';
        const activeScheduleCode =
          resolveScheduleCodeInCatalog(horarios, rawScheduleCode) || 'ADMO';

        let sumN = 0;
        let sumE = 0;
        let empAsist = 0;
        let empFaltas = 0;
        let empRet = 0;

        const updatedDias = rep.dias.map(d => {
          if (d.isoDate !== isoDate) {
            sumN += d.hNormal;
            if (d.horasExtrasAutorizadas === true) sumE += d.hExtra;
            if (d.incidencia === 'Asistencia') empAsist++;
            else if (d.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
            else if (d.incidencia.toUpperCase().includes('RETARDO')) empRet++;
            return d;
          }

          const effectiveHorario =
            getScheduleForDay(horarios, activeScheduleCode, d.dayOfWeek) ?? d.horarioProgramado;
          const origEnt = d.entradaOriginal ?? d.entrada;
          const origSal = d.salidaOriginal ?? d.salida;

          const incUpper = newIncidence.toUpperCase();
          const isFalta = incUpper.includes('FALTA');
          const isSinGoce = incUpper.includes('SIN GOCE');
          const isChecadaSinGafete = incUpper.includes('CHECAD');
          const isVacationOrDisability =
            incUpper.includes('VACACIONES') || incUpper.includes('INCAPACIDAD');
          const isTiempoExtra = incUpper.includes('TIEMPO EXTRA');
          const isPaidOrJustified =
            newIncidence === 'Asistencia' ||
            isVacationOrDisability ||
            incUpper.includes('CON GOCE') ||
            incUpper.includes('PASE') ||
            isChecadaSinGafete ||
            isTiempoExtra ||
            incUpper.includes('RETARDO') ||
            incUpper.includes('FESTIVO') ||
            incUpper.includes('HOME OFFICE') ||
            incUpper.includes('VIAJE') ||
            incUpper.startsWith('OTRA:');

          let nextEntrada = d.entrada;
          let nextSalida = d.salida;
          let nextHNormal = d.hNormal;
          let nextHExtra = d.hExtra;
          let nextHorasExtrasAut = d.horasExtrasAutorizadas;

          if (isFalta || newIncidence === 'Descanso') {
            nextEntrada = '--:--';
            nextSalida = '--:--';
            nextHNormal = 0;
            nextHExtra = 0;
            nextHorasExtrasAut = false;
          } else if (isSinGoce) {
            nextHNormal = 0;
            nextHExtra = 0;
            nextHorasExtrasAut = false;
          } else if (isVacationOrDisability) {
            // Vacaciones o Incapacidad cuando el colaborador no asistió: no computar 8h físicas trabajadas
            const tieneEntOrig = Boolean(origEnt && origEnt !== '--:--');
            const tieneSalOrig = Boolean(origSal && origSal !== '--:--');
            if (!tieneEntOrig || !tieneSalOrig) {
              nextEntrada = '--:--';
              nextSalida = '--:--';
            }
            nextHNormal = 0;
            nextHExtra = 0;
            nextHorasExtrasAut = false;
          } else if (isTiempoExtra) {
            if (nextEntrada && nextEntrada !== '--:--' && nextSalida && nextSalida !== '--:--') {
              const isRST = Boolean(
                eventosDB[normRepId]?.[isoDate]?.isRST || eventosDB[employeeId]?.[isoDate]?.isRST
              );
              const metricas = calcularMetricasDia(
                nextEntrada,
                nextSalida,
                effectiveHorario,
                config.jornadaBase,
                isRST,
                undefined,
                isoDate,
                Boolean(rawScheduleCode),
                config.overtimeRules
              );
              nextHNormal = metricas.hNormal;
              nextHExtra = metricas.hExtra;
            }
          } else if (isChecadaSinGafete || newIncidence === 'Asistencia') {
            // Si elige Checada sin Gafete o Asistencia y faltaba alguna checada en un día con horario programado,
            // completar con el horario programado del colaborador y calcular métricas
            if ((!nextEntrada || nextEntrada === '--:--') && effectiveHorario?.entrada) {
              nextEntrada = effectiveHorario.entrada;
            }
            if ((!nextSalida || nextSalida === '--:--') && effectiveHorario?.salida) {
              nextSalida = effectiveHorario.salida;
            }
            if (nextEntrada && nextEntrada !== '--:--' && nextSalida && nextSalida !== '--:--') {
              const isRST = Boolean(
                eventosDB[normRepId]?.[isoDate]?.isRST || eventosDB[employeeId]?.[isoDate]?.isRST
              );
              const metricas = calcularMetricasDia(
                nextEntrada,
                nextSalida,
                effectiveHorario,
                config.jornadaBase,
                isRST,
                undefined,
                isoDate,
                Boolean(rawScheduleCode),
                config.overtimeRules
              );
              nextHNormal = metricas.hNormal > 0 ? metricas.hNormal : config.jornadaBase || 8;
              nextHExtra = metricas.hExtra;
            } else if (nextHNormal === 0 && effectiveHorario) {
              nextHNormal = config.jornadaBase || 8;
            }
          } else if (isPaidOrJustified && nextHNormal === 0 && effectiveHorario) {
            nextHNormal = config.jornadaBase || 8;
          }

          sumN += nextHNormal;
          if (nextHorasExtrasAut === true) sumE += nextHExtra;

          if (newIncidence === 'Asistencia' || (isPaidOrJustified && !incUpper.includes('RETARDO'))) {
            empAsist++;
          } else if (isFalta) {
            empFaltas++;
          } else if (incUpper.includes('RETARDO')) {
            empRet++;
          }

          let rowClass = d.rowClass;
          if (isFalta) rowClass = 'row-danger';
          else if (isSinGoce) rowClass = 'row-warning';
          else if (nextHNormal > 0 || isPaidOrJustified) rowClass = 'row-success';
          else rowClass = 'row-default';

          const origMissingAny =
            !origEnt || origEnt === '--:--' || !origSal || origSal === '--:--';
          const tipoMod = isFalta
            ? ('falta_confirmada' as const)
            : isChecadaSinGafete || (newIncidence === 'Asistencia' && origMissingAny)
            ? ('formato_checada_sin_gafete' as const)
            : ('formato_permiso' as const);

          return {
            ...d,
            horarioProgramado: effectiveHorario,
            entradaOriginal: origEnt,
            salidaOriginal: origSal,
            entrada: nextEntrada,
            salida: nextSalida,
            incidencia: newIncidence,
            hNormal: nextHNormal,
            hExtra: nextHExtra,
            horasExtrasAutorizadas: nextHorasExtrasAut,
            huerfana: false,
            rowClass,
            modificadoPorSupervisor: true,
            tipoModificacionSupervisor: tipoMod,
            advertencia: isFalta
              ? '🚫 FALTA CONFIRMADA POR SUPERVISOR (El trabajador no se presentó)'
              : isChecadaSinGafete
              ? '🟣 CHECADA SIN GAFETE VALIDADA POR SUPERVISOR'
              : incUpper.includes('VACACIONES')
              ? '🏖️ VACACIONES REGISTRADAS POR SUPERVISOR (Adjunta el formato de vacaciones)'
              : incUpper.includes('INCAPACIDAD')
              ? '🏥 INCAPACIDAD REGISTRADA POR SUPERVISOR (Formato opcional)'
              : isTiempoExtra
              ? `⏰ TIEMPO EXTRA EN DÍA DE DESCANSO${nextHExtra > 0 ? ` (+${nextHExtra.toFixed(2)} HRS)` : ''}`
              : newIncidence
              ? `📋 ${newIncidence.toUpperCase()} REGISTRADO POR SUPERVISOR`
              : '',
          };
        });

        const esPerfecta = empFaltas === 0 && empRet === 0 && empAsist > 0;

        return {
          ...rep,
          dias: updatedDias,
          totalNormal: sumN,
          totalExtra: sumE,
          asistencias: empAsist,
          faltas: empFaltas,
          retardos: empRet,
          asistenciaPerfecta: esPerfecta
        };
      });

      const nextResumen = recomputeSummaryFromReports(updated);
      setResumen(nextResumen);
      StorageService.saveReportesState({
        reportes: updated,
        resumen: nextResumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
      return updated;
    });

    setStatusMessage(
      `✓ Incidencia "${newIncidence || 'Sin incidencia'}" guardada y almacenada para colaborador #${normTargetId} (${isoDate})`
    );
    setStatusType('success');
    reportUserPresence(
      'working',
      `Registró "${newIncidence || 'Asistencia'}" en #${normTargetId} (${isoDate})`,
      true
    );
    checkAndPromptRedisperse(
      `Modificaste la incidencia del colaborador #${normTargetId} (${isoDate})`,
      [normTargetId]
    );
  };

  // Actualización en tiempo real cuando el usuario corrige o intercambia Entrada / Salida manualmente en la tabla
  const handleUpdateDayTimes = (employeeId: string, isoDate: string, newEntrada: string, newSalida: string) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(employeeId) || employeeId;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== employeeId) return rep;

        const rawScheduleCode =
          asignaciones[normRepId] ??
          asignaciones[rep.empleado.id] ??
          empleadosDB[normRepId]?.horario ??
          rep.empleado.horario ??
          '';
        const activeScheduleCode =
          resolveScheduleCodeInCatalog(horarios, rawScheduleCode) || 'ADMO';

        let sumN = 0;
        let sumE = 0;
        let empAsist = 0;
        let empFaltas = 0;
        let empRet = 0;

        const updatedDias = rep.dias.map(d => {
          if (d.isoDate !== isoDate) {
            sumN += d.hNormal;
            if (d.horasExtrasAutorizadas === true) sumE += d.hExtra;
            if (d.incidencia === 'Asistencia') empAsist++;
            else if (d.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
            else if (d.incidencia.toUpperCase().includes('RETARDO')) empRet++;
            return d;
          }

          const effectiveHorario =
            getScheduleForDay(horarios, activeScheduleCode, d.dayOfWeek) ?? d.horarioProgramado;
          const vca = vacacionesDB[normRepId]?.[isoDate] ?? vacacionesDB[employeeId]?.[isoDate];
          const isRST = Boolean(
            eventosDB[normRepId]?.[isoDate]?.isRST || eventosDB[employeeId]?.[isoDate]?.isRST
          );
          const metricas = calcularMetricasDia(
            newEntrada,
            newSalida,
            effectiveHorario,
            config.jornadaBase,
            isRST,
            vca,
            isoDate,
            Boolean(rawScheduleCode),
            config.overtimeRules
          );

          const origEnt = d.entradaOriginal ?? d.entrada;
          const origSal = d.salidaOriginal ?? d.salida;
          const wasModified = newEntrada !== origEnt || newSalida !== origSal;
          const origBothMissing =
            (!origEnt || origEnt === '--:--') && (!origSal || origSal === '--:--');
          const tieneAmbasNuevas =
            Boolean(newEntrada && newEntrada !== '--:--') &&
            Boolean(newSalida && newSalida !== '--:--');
          const esDescansoTiempoExtra = effectiveHorario === null;

          sumN += metricas.hNormal;
          if (d.horasExtrasAutorizadas === true) sumE += metricas.hExtra;
          if (metricas.incidencia === 'Asistencia') empAsist++;
          else if (metricas.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
          else if (metricas.incidencia.toUpperCase().includes('RETARDO')) empRet++;

          return {
            ...d,
            horarioProgramado: effectiveHorario,
            entradaOriginal: origEnt,
            salidaOriginal: origSal,
            entrada: newEntrada,
            salida: newSalida,
            hNormal: metricas.hNormal,
            hExtra: metricas.hExtra,
            incidencia:
              esDescansoTiempoExtra && (metricas.hExtra > 0 || !tieneAmbasNuevas)
                ? 'Tiempo Extra'
                : metricas.incidencia === 'Falta' && wasModified
                ? 'Checada sin Gafete'
                : metricas.incidencia,
            advertencia: !tieneAmbasNuevas
              ? metricas.advertencia
              : esDescansoTiempoExtra && metricas.hExtra > 0
              ? `⏰ Día de descanso laborado: se está generando Tiempo Extra (+${metricas.hExtra.toFixed(2)} hrs)`
              : wasModified
              ? d.formatoSubidoNombre
                ? `🟣 CHECADA AGREGADA POR SUPERVISOR (Formato: ${d.formatoSubidoNombre})`
                : origBothMissing
                ? '🚫 OBLIGATORIO SUBIR RESPALDO (No tenía Entrada ni Salida)'
                : '🟣 CHECADA COMPLETADA POR SUPERVISOR (Faltaba 1 checada - Formato opcional)'
              : metricas.advertencia,
            huerfana: metricas.huerfana,
            rowClass: metricas.rowClass,
            modificadoPorSupervisor: wasModified && tieneAmbasNuevas,
            tipoModificacionSupervisor:
              wasModified && tieneAmbasNuevas ? ('checada_agregada' as const) : undefined,
          };
        });

        const esPerfecta = empFaltas === 0 && empRet === 0 && empAsist > 0;

        return {
          ...rep,
          dias: updatedDias,
          totalNormal: sumN,
          totalExtra: sumE,
          asistencias: empAsist,
          faltas: empFaltas,
          retardos: empRet,
          asistenciaPerfecta: esPerfecta
        };
      });

      const nextResumen = recomputeSummaryFromReports(updated);
      setResumen(nextResumen);
      StorageService.saveReportesState({
        reportes: updated,
        resumen: nextResumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
      return updated;
    });

    setStatusMessage('🟣 Checada modificada en la lista. Si el trabajador no tenía ni Entrada ni Salida, recuerda subir el archivo de respaldo obligatorio.');
    setStatusType('info');
    reportUserPresence(
      'working',
      `Editó checada de #${normTargetId} (${newEntrada} - ${newSalida})`,
      true
    );
    checkAndPromptRedisperse(
      `Modificaste las checadas de #${normTargetId} (${isoDate}: ${newEntrada || '—'} / ${newSalida || '—'})`,
      [normTargetId]
    );
  };

  // Actualizar nota o comentario del supervisor en un día específico y preservarlo
  const handleUpdateDayNote = (employeeId: string, isoDate: string, note: string) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(employeeId) || employeeId;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== employeeId) return rep;
        return {
          ...rep,
          dias: rep.dias.map(d =>
            d.isoDate === isoDate
              ? {
                  ...d,
                  notaSupervisorDia: note,
                }
              : d
          ),
        };
      });
      StorageService.saveReportesState({
        reportes: updated,
        resumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, resumen);
      return updated;
    });
  };

  // Autorizar o desautorizar tiempo extra detectado por el supervisor y recalcular el total de horas extras en tiempo real
  const handleToggleOvertimeApproval = (employeeId: string, isoDate: string, autorizada: boolean) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(employeeId) || employeeId;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== employeeId) return rep;
        const updatedDias = rep.dias.map(d => {
          if (d.isoDate !== isoDate) return d;
          return {
            ...d,
            horasExtrasAutorizadas: autorizada,
            notaSupervisorDia: d.notaSupervisorDia || (autorizada ? 'Tiempo extra autorizado por supervisor' : 'Tiempo extra NO autorizado')
          };
        });
        const newTotalExtra = updatedDias.reduce(
          (acc, d) => acc + (d.horasExtrasAutorizadas === true ? d.hExtra : 0),
          0
        );
        return {
          ...rep,
          dias: updatedDias,
          totalExtra: newTotalExtra
        };
      });
      const nextResumen = recomputeSummaryFromReports(updated);
      setResumen(nextResumen);
      StorageService.saveReportesState({
        reportes: updated,
        resumen: nextResumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
      return updated;
    });
    setStatusMessage(
      autorizada
        ? `✓ Tiempo extra AUTORIZADO para #${normTargetId}. Se sumó al total de Horas Extras y generará clave en CONTPAQi.`
        : `✕ Tiempo extra marcado como NO AUTORIZADO para #${normTargetId}. No se computa en el total ni en CONTPAQi.`
    );
    setStatusType(autorizada ? 'success' : 'info');
    reportUserPresence(
      'working',
      `${autorizada ? 'Autorizó' : 'Rechazó'} tiempo extra de #${normTargetId} (${isoDate})`,
      true
    );
  };

  // Confirmar rápidamente que el trabajador NO vino ese día laboral ("Es Falta")
  const handleQuickConfirmFalta = (employeeId: string, isoDate: string) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(employeeId) || employeeId;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== employeeId) return rep;

        let sumN = 0;
        let sumE = 0;
        let empAsist = 0;
        let empFaltas = 0;
        let empRet = 0;

        const updatedDias = rep.dias.map(d => {
          if (d.isoDate !== isoDate) {
            sumN += d.hNormal;
            if (d.horasExtrasAutorizadas === true) sumE += d.hExtra;
            if (d.incidencia === 'Asistencia') empAsist++;
            else if (d.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
            else if (d.incidencia.toUpperCase().includes('RETARDO')) empRet++;
            return d;
          }

          empFaltas++;
          return {
            ...d,
            entradaOriginal: d.entradaOriginal ?? d.entrada,
            salidaOriginal: d.salidaOriginal ?? d.salida,
            entrada: '--:--',
            salida: '--:--',
            hNormal: 0,
            hExtra: 0,
            horasExtrasAutorizadas: false,
            incidencia: 'Falta Confirmada',
            advertencia: '🚫 FALTA CONFIRMADA POR SUPERVISOR (El trabajador no se presentó)',
            huerfana: false,
            rowClass: 'row-danger' as const,
            modificadoPorSupervisor: true,
            tipoModificacionSupervisor: 'falta_confirmada' as const,
            notaSupervisorDia: d.notaSupervisorDia || 'Confirmado por supervisor: El trabajador no se presentó a laborar ese día.'
          };
        });

        const esPerfecta = empFaltas === 0 && empRet === 0 && empAsist > 0;

        return {
          ...rep,
          dias: updatedDias,
          totalNormal: sumN,
          totalExtra: sumE,
          asistencias: empAsist,
          faltas: empFaltas,
          retardos: empRet,
          asistenciaPerfecta: esPerfecta
        };
      });

      const nextResumen = recomputeSummaryFromReports(updated);
      setResumen(nextResumen);
      StorageService.saveReportesState({
        reportes: updated,
        resumen: nextResumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
      return updated;
    });

    setStatusMessage('🚫 Día marcado como FALTA CONFIRMADA (el trabajador no se presentó ese día laboral).');
    setStatusType('info');
    reportUserPresence('working', `Confirmó falta de #${normTargetId} (${isoDate})`, true);
  };

  // Resolver un día laboral sin las 2 checadas desde el asistente "¿Quieres hacer un formato?"
  const handleResolveMissingPunchDay = (payload: DayResolutionPayload) => {
    lastLocalReportEditAtRef.current = Date.now();
    const normTargetId = normalizeEmployeeId(payload.employeeId) || payload.employeeId;
    const empObj =
      empleadosDB[normTargetId] ||
      empleadosDB[payload.employeeId] ||
      reportes.find(
        r =>
          normalizeEmployeeId(r.empleado.id) === normTargetId ||
          r.empleado.id === payload.employeeId
      )?.empleado;
    const empName = empObj?.nombre || `Colaborador #${normTargetId}`;
    const supName = empObj?.jefe || currentSupervisorForRelease;

    setReportes(prevReportes => {
      const updated = prevReportes.map(rep => {
        const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
        if (normRepId !== normTargetId && rep.empleado.id !== payload.employeeId) return rep;

        const rawScheduleCode =
          asignaciones[normRepId] ??
          asignaciones[rep.empleado.id] ??
          empleadosDB[normRepId]?.horario ??
          rep.empleado.horario ??
          '';
        const activeScheduleCode =
          resolveScheduleCodeInCatalog(horarios, rawScheduleCode) || 'ADMO';

        let sumN = 0;
        let sumE = 0;
        let empAsist = 0;
        let empFaltas = 0;
        let empRet = 0;

        const updatedDias = rep.dias.map(d => {
          if (d.isoDate !== payload.isoDate) {
            sumN += d.hNormal;
            if (d.horasExtrasAutorizadas === true) sumE += d.hExtra;
            if (d.incidencia === 'Asistencia') empAsist++;
            else if (d.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
            else if (d.incidencia.toUpperCase().includes('RETARDO')) empRet++;
            return d;
          }

          const effectiveHorario =
            getScheduleForDay(horarios, activeScheduleCode, d.dayOfWeek) ?? d.horarioProgramado;
          const origEnt = d.entradaOriginal ?? d.entrada;
          const origSal = d.salidaOriginal ?? d.salida;

          if (payload.mode === 'falta') {
            empFaltas++;
            return {
              ...d,
              horarioProgramado: effectiveHorario,
              entradaOriginal: origEnt,
              salidaOriginal: origSal,
              entrada: '--:--',
              salida: '--:--',
              hNormal: 0,
              hExtra: 0,
              horasExtrasAutorizadas: false,
              incidencia: 'Falta Confirmada',
              advertencia: '🚫 FALTA CONFIRMADA POR SUPERVISOR (El trabajador no se presentó)',
              huerfana: false,
              rowClass: 'row-danger' as const,
              modificadoPorSupervisor: true,
              tipoModificacionSupervisor: 'falta_confirmada' as const,
              notaSupervisorDia: payload.motivo
            };
          }

          if (payload.mode === 'permiso') {
            const vcaLabel =
              payload.tipoIncidencia === 'Otro' && payload.especificacionOtro
                ? `Otra: ${payload.especificacionOtro}`
                : payload.tipoIncidencia !== 'Falta Confirmada'
                ? payload.tipoIncidencia
                : 'Permiso con goce';

            const hasValidTimes =
              payload.entrada !== '--:--' &&
              payload.salida !== '--:--' &&
              payload.entrada !== '' &&
              payload.salida !== '';

            const isRST = Boolean(
              eventosDB[normRepId]?.[payload.isoDate]?.isRST ||
                eventosDB[payload.employeeId]?.[payload.isoDate]?.isRST
            );
            const isNoPhysicalHoursPermiso =
              payload.tipoIncidencia === 'Permiso sin goce' ||
              payload.tipoIncidencia === 'Vacaciones' ||
              payload.tipoIncidencia === 'Incapacidad';

            const metricas = hasValidTimes
              ? calcularMetricasDia(
                  payload.entrada,
                  payload.salida,
                  effectiveHorario,
                  config.jornadaBase,
                  isRST,
                  vcaLabel,
                  payload.isoDate,
                  Boolean(rawScheduleCode),
                  config.overtimeRules
                )
              : {
                  hNormal: isNoPhysicalHoursPermiso ? 0 : config.jornadaBase,
                  hExtra: 0,
                  incidencia: vcaLabel,
                  advertencia: `📋 ${vcaLabel.toUpperCase()} REGISTRADO POR SUPERVISOR`,
                  huerfana: false,
                  rowClass: 'row-success' as const
                };

            sumN += metricas.hNormal;
            if (d.horasExtrasAutorizadas === true) sumE += metricas.hExtra;
            if (metricas.hNormal > 0 || payload.tipoIncidencia === 'Vacaciones' || payload.tipoIncidencia === 'Incapacidad') {
              empAsist++;
            }

            return {
              ...d,
              horarioProgramado: effectiveHorario,
              entradaOriginal: origEnt,
              salidaOriginal: origSal,
              entrada: hasValidTimes ? payload.entrada : isNoPhysicalHoursPermiso ? '--:--' : d.entrada,
              salida: hasValidTimes ? payload.salida : isNoPhysicalHoursPermiso ? '--:--' : d.salida,
              hNormal: metricas.hNormal,
              hExtra: metricas.hExtra,
              incidencia: vcaLabel,
              advertencia: `📋 ${vcaLabel.toUpperCase()} REGISTRADO POR SUPERVISOR`,
              huerfana: false,
              rowClass: payload.tipoIncidencia === 'Permiso sin goce' ? ('row-warning' as const) : ('row-success' as const),
              modificadoPorSupervisor: true,
              tipoModificacionSupervisor: 'formato_permiso' as const,
              notaSupervisorDia: payload.motivo,
              formatoSubidoNombre: payload.archivoNombre,
              formatoSubidoBase64: payload.archivoBase64
            };
          }

          // Modo 'checada_sin_gafete'
          const isRST = Boolean(
            eventosDB[normRepId]?.[payload.isoDate]?.isRST ||
              eventosDB[payload.employeeId]?.[payload.isoDate]?.isRST
          );
          const metricas = calcularMetricasDia(
            payload.entrada,
            payload.salida,
            effectiveHorario,
            config.jornadaBase,
            isRST,
            undefined,
            payload.isoDate,
            Boolean(rawScheduleCode),
            config.overtimeRules
          );

          const resolvedHNormal =
            metricas.hNormal > 0 ? metricas.hNormal : effectiveHorario ? config.jornadaBase : 0;

          sumN += resolvedHNormal;
          if (d.horasExtrasAutorizadas === true) sumE += metricas.hExtra;
          if (metricas.incidencia === 'Asistencia' || resolvedHNormal > 0) empAsist++;
          else if (metricas.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
          else if (metricas.incidencia.toUpperCase().includes('RETARDO')) empRet++;

          return {
            ...d,
            horarioProgramado: effectiveHorario,
            entradaOriginal: origEnt,
            salidaOriginal: origSal,
            entrada: payload.entrada,
            salida: payload.salida,
            hNormal: resolvedHNormal,
            hExtra: metricas.hExtra,
            incidencia:
              metricas.incidencia === 'Falta' || metricas.incidencia === 'Asistencia'
                ? 'Checada sin Gafete'
                : metricas.incidencia,
            advertencia: payload.archivoNombre
              ? `🟣 CHECADA AGREGADA POR SUPERVISOR (Respaldo: ${payload.archivoNombre})`
              : '🟣 CHECADA COMPLETADA POR SUPERVISOR (Faltaba 1 checada - Formato opcional)',
            huerfana: false,
            rowClass: 'row-success' as const,
            modificadoPorSupervisor: true,
            tipoModificacionSupervisor: 'formato_checada_sin_gafete' as const,
            notaSupervisorDia: payload.motivo,
            formatoSubidoNombre: payload.archivoNombre,
            formatoSubidoBase64: payload.archivoBase64
          };
        });

        const esPerfecta = empFaltas === 0 && empRet === 0 && empAsist > 0;

        return {
          ...rep,
          dias: updatedDias,
          totalNormal: sumN,
          totalExtra: sumE,
          asistencias: empAsist,
          faltas: empFaltas,
          retardos: empRet,
          asistenciaPerfecta: esPerfecta
        };
      });

      const nextResumen = recomputeSummaryFromReports(updated);
      setResumen(nextResumen);
      StorageService.saveReportesState({
        reportes: updated,
        resumen: nextResumen,
        selectedWeek,
      });
      syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
      return updated;
    });

    // Si es Checada sin Gafete o Permiso, registrar también la solicitud en el módulo de Incidencias para RH
    if (payload.mode === 'checada_sin_gafete' || payload.mode === 'permiso') {
      const tipoInc: IncidentType =
        payload.mode === 'checada_sin_gafete'
          ? 'Checado sin Gafete'
          : payload.tipoIncidencia !== 'Falta Confirmada'
          ? payload.tipoIncidencia
          : 'Permiso con goce';

      // Revisar si originalmente faltaban ambas checadas o solo 1 asistencia
      const existingEmpRep = reportes.find(r => r.empleado.id === payload.employeeId);
      const existingDay = existingEmpRep?.dias.find(d => d.isoDate === payload.isoDate);
      const origEnt = existingDay ? existingDay.entradaOriginal ?? existingDay.entrada : '--:--';
      const origSal = existingDay ? existingDay.salidaOriginal ?? existingDay.salida : '--:--';
      const hasExistingEnt = Boolean(origEnt && origEnt !== '--:--');
      const hasExistingSal = Boolean(origSal && origSal !== '--:--');
      const missingBothPunches = !hasExistingEnt && !hasExistingSal;

      const skipRH = doesIncidentSkipRHValidation(tipoInc, missingBothPunches);

      const newInc: IncidentRequest = {
        id: `inc_fmt_${Date.now()}`,
        empleadoId: payload.employeeId,
        empleadoNombre: empName,
        supervisorNombre: supName,
        solicitanteId: currentUser.id,
        solicitanteNombre: currentUser.name,
        solicitanteRol: currentUser.role,
        esParaMi: currentUser.employeeId === payload.employeeId,
        tipo: tipoInc,
        especificacionOtro: payload.especificacionOtro,
        fechaInicio: payload.isoDate,
        fechaFin: payload.isoDate,
        motivo: payload.motivo,
        status: skipRH ? 'aprobada' : 'pendiente',
        autoAprobadaPorSupervisor: skipRH,
        revisadoPor: skipRH ? `${currentUser.name} (Aprobación directa de Supervisor)` : undefined,
        fechaRevision: skipRH ? new Date().toISOString() : undefined,
        notasResolucion: skipRH
          ? tipoInc === 'Permiso sin goce'
            ? 'Aprobada directamente por el supervisor — Permiso sin goce no requiere validación de RH.'
            : 'Aprobada directamente por el supervisor — Checada sin gafete con 1 asistencia registrada no requiere validación de RH.'
          : undefined,
        fechaCreacion: new Date().toISOString(),
        entradaPropuesta: payload.mode === 'checada_sin_gafete' ? payload.entrada : undefined,
        salidaPropuesta: payload.mode === 'checada_sin_gafete' ? payload.salida : undefined,
        archivoFormatoNombre: payload.archivoNombre,
        archivoFormatoBase64: payload.archivoBase64
      };

      setIncidents(prev => {
        const updatedInc = [newInc, ...prev];
        PortalService.saveIncidents(updatedInc);
        return updatedInc;
      });
    }

    setStatusMessage(
      payload.mode === 'falta'
        ? `🚫 Falta confirmada para ${empName} (${payload.isoDate})`
        : payload.mode === 'permiso'
        ? `✓ Permiso y justificación aplicados para ${empName} (${payload.isoDate})`
        : `🟣 Checada agregada por supervisor y formato registrado para ${empName} (${payload.isoDate})`
    );
    setStatusType('success');
    reportUserPresence(
      'working',
      payload.mode === 'falta'
        ? `Confirmó falta de ${empName} (${payload.isoDate})`
        : payload.mode === 'permiso'
        ? `Subió formato de ${payload.tipoIncidencia} para ${empName}`
        : `Registró checada sin gafete de ${empName} (${payload.entrada}-${payload.salida})`,
      true,
      supName
    );
  };

  // Filtrado reactivo en memoria para la tabla (empresa, búsqueda y supervisor con aislamiento de rol)
  const filteredReports = useMemo(() => {
    let result = reportes;
    if (selectedCompany === '__CON_CHECADAS__') {
      result = result.filter(r => employeeReportHasActivityInWeek(r, eventosDB));
    } else if (selectedCompany) {
      result = result.filter(r => {
        const normId = normalizeEmployeeId(r.empleado.id) || r.empleado.id;
        const comp = r.empleado.empresa || empleadosDB[normId]?.empresa || '';
        return comp === selectedCompany;
      });
    }
    if (currentUser.role === 'supervisor') {
      const allowed = allowedSupervisors;
      if (selectedSupervisor && allowed.includes(selectedSupervisor)) {
        result = result.filter(r => r.empleado.jefe === selectedSupervisor);
      } else {
        result = result.filter(r => allowed.includes(r.empleado.jefe));
      }
    } else if (selectedSupervisor) {
      result = result.filter(r => r.empleado.jefe === selectedSupervisor);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const qNum = parseInt(q, 10);
      const qNumStr = !isNaN(qNum) ? qNum.toString() : '';
      result = result.filter(r => 
        r.empleado.nombre.toLowerCase().includes(q) ||
        r.empleado.id.includes(q) ||
        (qNumStr && r.empleado.id.includes(qNumStr)) ||
        r.empleado.jefe.toLowerCase().includes(q)
      );
    }
    return result;
  }, [reportes, selectedCompany, eventosDB, empleadosDB, currentUser.role, allowedSupervisors, selectedSupervisor, searchQuery]);

  // Resumen reactivo para los empleados actualmente filtrados (por supervisor o búsqueda)
  const activeSummary = useMemo(() => {
    if (reportes.length === 0) return resumen;
    return recomputeSummaryFromReports(filteredReports);
  }, [reportes.length, filteredReports, resumen, recomputeSummaryFromReports]);

  // Exportar 1 archivo Excel correspondiente al supervisor / lista filtrada
  const handleExportExcel = async () => {
    if (filteredReports.length === 0) return;
    setIsExporting(true);
    setStatusMessage('Generando archivo Excel...');
    setStatusType('info');

    try {
      const currentWeekObj = payrollWeeks.find(w => w.value === selectedWeek);
      const weekNumber = currentWeekObj?.weekNumber || 1;

      const { exportPayrollExcelBySupervisor } = await import('./services/excelExportService');
      const nombreArchivo = await exportPayrollExcelBySupervisor(
        filteredReports,
        weekNumber,
        selectedSupervisor
      );

      setStatusMessage(`✓ Archivo descargado: ${nombreArchivo}`);
      setStatusType('success');
      showToast(`Archivo "${nombreArchivo}" generado y descargado exitosamente.`, 'success', 'Excel Generado');
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error al exportar Excel: ${err.message}`);
      setStatusType('error');
    } finally {
      setIsExporting(false);
    }
  };

  // Descargar todas las listas de supervisores generadas de golpe
  const handleExportAllExcel = async () => {
    if (reportes.length === 0) {
      showToast('Primero debes generar las listas de asistencia para poder descargar todas de golpe.', 'warning', 'Genera las Listas Primero');
      return;
    }
    setIsExportingAll(true);
    setStatusMessage('Generando y descargando todas las listas de Excel por supervisor...');
    setStatusType('info');

    try {
      const currentWeekObj = payrollWeeks.find(w => w.value === selectedWeek);
      const weekNumber = currentWeekObj?.weekNumber || 1;

      const { exportAllSupervisorPayrollsExcel } = await import('./services/excelExportService');
      const downloadedFiles = await exportAllSupervisorPayrollsExcel(
        reportes,
        weekNumber,
        allowedSupervisors.length > 0 ? allowedSupervisors : supervisorsList
      );

      setStatusMessage(`✓ Descargadas ${downloadedFiles.length} lista(s) Excel de la Semana ${weekNumber}`);
      setStatusType('success');
      showToast(
        `Se descargaron ${downloadedFiles.length} archivo(s) Excel correspondientes a todas las listas de la Semana ${weekNumber}.`,
        'success',
        'Descarga Masiva Completada'
      );
    } catch (err: any) {
      console.error(err);
      setStatusMessage(`✗ Error en descarga masiva de Excel: ${err.message}`);
      setStatusType('error');
      showToast(`Error al descargar todas las listas: ${err.message}`, 'error', 'Error de Exportación');
    } finally {
      setIsExportingAll(false);
    }
  };

  // Abrir ventana emergente para configurar y enviar correo (a correo manual o al de los supervisores)
  const handleSendEmail = () => {
    setIsSendEmailModalOpen(true);
  };

  // Imprimir
  const handlePrint = () => {
    window.print();
  };

  // Recalcular reportes en vivo cuando cambia un horario programado (incluso si eventosDB está vacío o es de otra semana)
  const recalculateReportsWithUpdatedSchedules = useCallback(
    (
      updatedEmployees: Record<string, Employee>,
      updatedHorarios: Record<string, ScheduleConfig>,
      currentEventos: EventsDB,
      updatedAsignaciones: Record<string, string> = asignaciones
    ) => {
      const mergedEmployees = mergeAsignaciones(updatedEmployees, updatedAsignaciones);
      const engineOpts = {
        jornadaBase: config.jornadaBase,
        modoLectura: config.modoLectura,
        minutosRebote: config.minutosRebote,
        overtimeRules: config.overtimeRules,
      };

      let reconsolidado = currentEventos;
      if (Object.keys(currentEventos).length > 0) {
        reconsolidado = consolidarEventosConHorarios(currentEventos, mergedEmployees, updatedHorarios, {
          modoLectura: config.modoLectura,
          minutosRebote: config.minutosRebote,
        });
        setEventosDB(reconsolidado);
      }

      if (reportes.length > 0 && selectedWeek) {
        const [startISO, endISO] = selectedWeek.split('|');
        const hasEventsInSelectedWeek =
          Boolean(startISO && endISO) &&
          Object.values(reconsolidado).some(empDates =>
            Object.keys(empDates || {}).some(iso => iso >= startISO && iso <= endISO)
          );

        let finalReportes: EmployeeReport[];

        if (hasEventsInSelectedWeek && Object.keys(mergedEmployees).length > 0) {
          const { reportes: nuevosReportes } = generarReporteAsistencia(
            Object.values(mergedEmployees),
            reconsolidado,
            vacacionesDB,
            updatedHorarios,
            startISO,
            endISO,
            engineOpts
          );

          // Preservar las ediciones o formatos hechos por el supervisor en días específicos
          const mergedReportes = nuevosReportes.map(newRep => {
            const normTarget = normalizeEmployeeId(newRep.empleado.id);
            const prevRep = reportes.find(r => normalizeEmployeeId(r.empleado.id) === normTarget);
            if (!prevRep) return newRep;
            const diasMerged = newRep.dias.map(nd => {
              const pd = prevRep.dias.find(d => d.isoDate === nd.isoDate);
              if (
                pd &&
                (pd.modificadoPorSupervisor ||
                  Boolean(pd.notaSupervisorDia) ||
                  pd.horasExtrasAutorizadas !== undefined ||
                  Boolean(pd.formatoSubidoNombre))
              ) {
                return { ...pd, horarioProgramado: nd.horarioProgramado };
              }
              return nd;
            });
            return { ...newRep, dias: diasMerged };
          });

          finalReportes = sincronizarReportesConHorarios(
            mergedReportes,
            updatedHorarios,
            updatedAsignaciones,
            mergedEmployees,
            vacacionesDB,
            engineOpts
          );
        } else {
          // Si no están cargados los eventos crudos de esta semana (ej. nómina dispersada o sesión recargada),
          // recalcular directamente sobre los reportes activos con las checadas ya registradas
          finalReportes = sincronizarReportesConHorarios(
            reportes,
            updatedHorarios,
            updatedAsignaciones,
            mergedEmployees,
            vacacionesDB,
            engineOpts
          );
        }

        setReportes(finalReportes);
        setResumen(recomputeSummaryFromReports(finalReportes));
        syncActiveDispersalSnapshot(finalReportes, selectedWeek);
      }

      // Actualizar también los snapshots de todas las dispersiones guardadas para que nunca regresen horarios viejos
      setDispersals(prev => {
        if (prev.length === 0) return prev;
        const next = prev.map(d => {
          if (Array.isArray(d.reportesSnapshot) && d.reportesSnapshot.length > 0) {
            const syncedSnap = sincronizarReportesConHorarios(
              d.reportesSnapshot as EmployeeReport[],
              updatedHorarios,
              updatedAsignaciones,
              mergedEmployees,
              vacacionesDB,
              engineOpts
            );
            const totalNorm = syncedSnap.reduce((s, r) => s + r.totalNormal, 0);
            const totalExt = syncedSnap.reduce((s, r) => s + r.totalExtra, 0);
            return {
              ...d,
              totalHorasNormales: totalNorm,
              totalHorasExtras: totalExt,
              reportesSnapshot: syncedSnap,
            };
          }
          return d;
        });
        PortalService.saveDispersals(next);
        return next;
      });
    },
    [
      asignaciones,
      config.jornadaBase,
      config.minutosRebote,
      config.modoLectura,
      config.overtimeRules,
      mergeAsignaciones,
      recomputeSummaryFromReports,
      reportes,
      selectedWeek,
      syncActiveDispersalSnapshot,
      vacacionesDB,
    ]
  );

  // Detectar si un cambio de horario o checada afecta listas ya dispersadas y pedir re-dispersión al usuario
  const checkAndPromptRedisperse = useCallback(
    (reason: string, affectedEmployeeIds?: string[]) => {
      if (currentUser.role !== 'admin' && currentUser.role !== 'rh') return;
      const openDispersed =
        dispersals.find(
          d =>
            !d.cancelada &&
            !d.cerrada &&
            !d.pendienteDispersar &&
            d.semanaPeriodo === selectedWeek
        ) ||
        dispersals.find(d => !d.cancelada && !d.cerrada && !d.pendienteDispersar);
      if (!openDispersed) return;

      const notifiedList = Array.isArray(openDispersed.supervisoresNotificados)
        ? openDispersed.supervisoresNotificados
        : [];
      let affectedSupervisors: string[] = [];

      if (Array.isArray(affectedEmployeeIds) && affectedEmployeeIds.length > 0) {
        const supSet = new Set<string>();
        affectedEmployeeIds.forEach(rawId => {
          const normId = normalizeEmployeeId(rawId) || rawId;
          const emp = empleadosDB[normId] || empleadosDB[rawId];
          if (emp?.jefe) {
            const sup = normalizeSupervisorName(emp.jefe);
            if (notifiedList.length === 0 || notifiedList.includes(sup)) {
              supSet.add(sup);
            }
          }
        });
        affectedSupervisors = Array.from(supSet);
      } else {
        affectedSupervisors = notifiedList;
      }

      if (affectedSupervisors.length === 0) return;

      setPendingRedispersePrompt({
        reason,
        semanaNumero: openDispersed.semanaNumero,
        semanaPeriodo: openDispersed.semanaPeriodo,
        affectedSupervisors,
      });
    },
    [currentUser.role, dispersals, empleadosDB, selectedWeek]
  );

  // Guardado explícito bajo demanda para dar certeza al usuario de que sus cambios quedaron persistidos en MySQL
  const handleExplicitSaveAll = useCallback(async () => {
    setIsExplicitSaving(true);
    try {
      await PortalService.pushToServer({
        horarios,
        asignaciones,
        empleadosDB,
        reportes,
        resumen,
        dispersals,
      });
      setStatusMessage('✓ Todos los cambios fueron guardados y confirmados en el servidor (MySQL).');
      setStatusType('success');
      showToast('Todos los horarios, asignaciones y checadas quedaron guardados en MySQL.', 'success', 'Cambios Guardados');
    } catch {
      showToast('No se pudo confirmar el guardado con el servidor. Intenta de nuevo.', 'error', 'Error al Guardar');
    } finally {
      setIsExplicitSaving(false);
    }
  }, [horarios, asignaciones, empleadosDB, reportes, resumen, dispersals, showToast]);

  // Guardar Horario
  const handleSaveHorario = (code: string, newConfig: ScheduleConfig) => {
    const cleanCode = code.trim().toUpperCase();
    const updated = { ...horarios, [cleanCode]: newConfig };
    setHorarios(updated);
    StorageService.saveHorarios(updated);

    const mergedEmp = mergeAsignaciones(empleadosDB, asignaciones);
    setEmpleadosDB(mergedEmp);
    StorageService.saveEmployees(mergedEmp);

    recalculateReportsWithUpdatedSchedules(mergedEmp, updated, eventosDB, asignaciones);
    void PortalService.pushToServer({ horarios: updated, empleadosDB: mergedEmp });

    const affectedIds = Object.entries(asignaciones)
      .filter(([, hor]) => (hor || '').trim().toUpperCase() === cleanCode)
      .map(([id]) => id);
    checkAndPromptRedisperse(
      `Modificaste el horario "${cleanCode}"`,
      affectedIds.length > 0 ? affectedIds : undefined
    );

    setStatusMessage(`✓ Horario "${cleanCode}" guardado en MySQL y sincronizado con la lista`);
    setStatusType('success');
    showToast(`Horario "${cleanCode}" guardado en MySQL y recalculado en todos los colaboradores asignados.`, 'success', 'Turno Guardado');
  };

  // Eliminar Horario
  const handleDeleteHorario = (code: string) => {
    const updated = { ...horarios };
    delete updated[code];
    lastSyncedRefs.current.horarios = updated;
    setHorarios(updated);
    StorageService.saveHorarios(updated);

    const updatedAsig = { ...asignaciones };
    Object.keys(updatedAsig).forEach(id => {
      if (updatedAsig[id] === code) delete updatedAsig[id];
    });
    lastSyncedRefs.current.asignaciones = updatedAsig;
    setAsignaciones(updatedAsig);
    StorageService.saveAsignaciones(updatedAsig);

    const mergedEmp = mergeAsignaciones(empleadosDB, updatedAsig);
    lastSyncedRefs.current.empleadosDB = mergedEmp;
    setEmpleadosDB(mergedEmp);
    StorageService.saveEmployees(mergedEmp);

    PortalService.pushToServer({
      horarios: updated,
      deletedHorarioCodes: [code],
      asignaciones: updatedAsig,
      empleadosDB: mergedEmp,
    });

    recalculateReportsWithUpdatedSchedules(mergedEmp, updated, eventosDB, updatedAsig);

    setStatusMessage(`Horario "${code}" eliminado`);
    setStatusType('info');
    showToast(`Horario "${code}" eliminado del catálogo.`, 'info', 'Turno Eliminado');
  };

  // Asignar Horario Individual
  const handleAssignIndividual = (empId: string, scheduleCode: string) => {
    const normId = normalizeEmployeeId(empId) || empId;
    const cleanCode = (scheduleCode || '').trim().toUpperCase();
    const updatedAsig = { ...asignaciones, [normId]: cleanCode };
    if (empId !== normId) {
      updatedAsig[empId] = cleanCode;
    }
    setAsignaciones(updatedAsig);
    StorageService.saveAsignaciones(updatedAsig);

    const baseEmp = empleadosDB[normId] || empleadosDB[empId] || {
      id: normId,
      nombre: '',
      jefe: '',
      horario: cleanCode,
    };
    const updatedEmp = mergeAsignaciones(
      {
        ...empleadosDB,
        [normId]: { ...baseEmp, id: normId, horario: cleanCode },
      },
      updatedAsig
    );
    setEmpleadosDB(updatedEmp);
    StorageService.saveEmployees(updatedEmp);

    recalculateReportsWithUpdatedSchedules(updatedEmp, horarios, eventosDB, updatedAsig);
    void PortalService.pushToServer({ asignaciones: updatedAsig, empleadosDB: updatedEmp });
    checkAndPromptRedisperse(
      `Cambiaste el horario de ${baseEmp.nombre || `#${normId}`} a ${cleanCode || 'ADMO'}`,
      [normId]
    );

    setStatusMessage(`✓ Horario ${cleanCode || 'ADMO'} guardado y recalculado para colaborador #${normId}`);
    setStatusType('success');
    showToast(`Horario ${cleanCode || 'ADMO'} guardado en MySQL y recalculado en la nómina del colaborador #${normId}.`, 'success', 'Horario Asignado');
  };

  // Asignar Horario Masivo
  const handleAssignBulk = (empIds: string[], scheduleCode: string) => {
    const cleanCode = (scheduleCode || '').trim().toUpperCase();
    const updatedAsig = { ...asignaciones };
    const updatedEmp = { ...empleadosDB };

    empIds.forEach(rawId => {
      const normId = normalizeEmployeeId(rawId) || rawId;
      if (cleanCode) {
        updatedAsig[normId] = cleanCode;
      } else {
        delete updatedAsig[normId];
        delete updatedAsig[rawId];
      }

      if (updatedEmp[normId]) {
        updatedEmp[normId] = { ...updatedEmp[normId], horario: cleanCode };
      } else if (updatedEmp[rawId]) {
        updatedEmp[normId] = { ...updatedEmp[rawId], id: normId, horario: cleanCode };
      }
    });

    const finalEmp = mergeAsignaciones(updatedEmp, updatedAsig);

    setAsignaciones(updatedAsig);
    StorageService.saveAsignaciones(updatedAsig);
    setEmpleadosDB(finalEmp);
    StorageService.saveEmployees(finalEmp);

    recalculateReportsWithUpdatedSchedules(finalEmp, horarios, eventosDB, updatedAsig);
    void PortalService.pushToServer({ asignaciones: updatedAsig, empleadosDB: finalEmp });
    checkAndPromptRedisperse(
      `Asignaste el horario ${cleanCode || 'ADMO'} a ${empIds.length} colaborador(es)`,
      empIds
    );

    setStatusMessage(`✓ Horario ${cleanCode || 'ADMO'} guardado y recalculado en ${empIds.length} colaboradores`);
    setStatusType('success');
    showToast(`Horario ${cleanCode || 'ADMO'} guardado en MySQL y recalculado en ${empIds.length} colaboradores.`, 'success', 'Asignación Masiva');
  };

  // Exportar respaldo JSON
  const handleExportBackup = () => {
    const blob = StorageService.exportBackup(empleadosDB);
    const dateStr = new Date().toISOString().split('T')[0];
    saveAs(blob, `CemenQtime_Respaldo_${dateStr}.json`);
    setStatusMessage('✓ Respaldo exportado correctamente');
    setStatusType('success');
    showToast('Archivo de respaldo descargado correctamente.', 'success', 'Respaldo Generado');
  };

  // Importar respaldo JSON
  const handleImportBackup = async (file: File) => {
    try {
      const data = await StorageService.importBackup(file);
      if (data.horarios) setHorarios(data.horarios);
      if (data.asignaciones) setAsignaciones(data.asignaciones);
      if (data.empleados) {
        setEmpleadosDB(data.empleados);
        setSavedEmployeesInfo({
          count: Object.keys(data.empleados).length,
          savedAt: new Date().toISOString()
        });
      }
      if (data.config) setConfig(data.config);

      setStatusMessage('✓ Respaldo importado y restaurado correctamente');
      setStatusType('success');
      showToast('Respaldo importado y base de datos restaurada con éxito.', 'success', 'Respaldo Restaurado');
    } catch (err: any) {
      alert(`Error al importar: ${err.message}`);
    }
  };

  const handleSaveConfig = (newConfig: Partial<AppConfig>) => {
    const updated = { ...config, ...newConfig };
    setConfig(updated);
    StorageService.saveConfig(updated);
    if (newConfig.emailDestino) setEmailDestino(newConfig.emailDestino);

    if (Object.keys(eventosDB).length > 0) {
      const reconsolidado = consolidarEventosConHorarios(eventosDB, empleadosDB, horarios, {
        modoLectura: updated.modoLectura,
        minutosRebote: updated.minutosRebote
      });
      setEventosDB(reconsolidado);
    }

    setStatusMessage('✓ Configuración actualizada');
    setStatusType('success');
    showToast('Configuración general y parámetros del sistema guardados con éxito.', 'success', 'Configuración Guardada');
  };

  // Guardar configuración de Reglas de Tiempo Extra y recalcular inmediatamente todos los reportes activos
  const handleSaveOvertimeRules = (newRules: OvertimeRulesConfig) => {
    const updatedConfig: AppConfig = {
      ...config,
      overtimeRules: newRules,
    };
    setConfig(updatedConfig);
    StorageService.saveConfig(updatedConfig);

    if (reportes.length > 0) {
      const recalculatedReportes = reportes.map(rep => {
        let sumN = 0;
        let sumE = 0;
        const updatedDias = rep.dias.map(d => {
          if (d.tipoModificacionSupervisor === 'falta_confirmada' || d.incidencia === 'Falta Confirmada') {
            return d;
          }
          const tieneEnt = d.entrada !== '--:--' && Boolean(d.entrada);
          const tieneSal = d.salida !== '--:--' && Boolean(d.salida);
          if (!tieneEnt || !tieneSal) {
            sumN += d.hNormal;
            return d;
          }

          const vca = vacacionesDB[rep.empleado.id]?.[d.isoDate];
          const isRST = Boolean(eventosDB[rep.empleado.id]?.[d.isoDate]?.isRST);
          const metricas = calcularMetricasDia(
            d.entrada,
            d.salida,
            d.horarioProgramado,
            updatedConfig.jornadaBase,
            isRST,
            vca,
            d.isoDate,
            Boolean(rep.empleado.horario),
            newRules
          );

          const effectiveAutorizada = metricas.hExtra > 0 ? d.horasExtrasAutorizadas : undefined;
          sumN += metricas.hNormal;
          if (effectiveAutorizada === true) {
            sumE += metricas.hExtra;
          }

          return {
            ...d,
            hNormal: metricas.hNormal,
            hExtra: metricas.hExtra,
            horasExtrasAutorizadas: effectiveAutorizada,
            advertencia: d.modificadoPorSupervisor ? d.advertencia : metricas.advertencia,
          };
        });

        return {
          ...rep,
          dias: updatedDias,
          totalNormal: sumN,
          totalExtra: sumE,
        };
      });

      setReportes(recalculatedReportes);
      setResumen(recomputeSummaryFromReports(recalculatedReportes));
    }

    setStatusMessage(
      `✓ Reglas de Tiempo Extra actualizadas: A partir de ${newRules.minutosMinimosParaExtra} min (${
        newRules.ignorarEntradaAnticipada ? 'Sin contar llegadas anticipadas' : 'Incluyendo llegadas anticipadas'
      }).`
    );
    setStatusType('success');
    showToast(
      `Tiempo extra configurado a partir de ${newRules.minutosMinimosParaExtra} min (${
        newRules.ignorarEntradaAnticipada ? 'descartando llegadas antes de la entrada' : 'con entrada exacta'
      }). Nómina recalculada.`,
      'success',
      'Reglas de Tiempo Extra Aplicadas'
    );
  };

  // Descargar versión portable .HTML bajo demanda sin inflar el bundle inicial
  const handleDownloadPortable = useCallback(async () => {
    try {
      const res = await fetch('/AttendancePRO_v10_Portable.html');
      if (!res.ok) throw new Error('No disponible');
      const blob = await res.blob();
      saveAs(blob, 'CemenQtime_Portable.html');
      setStatusMessage('✓ Archivo CemenQtime_Portable.html descargado');
      setStatusType('success');
    } catch (e: any) {
      console.error(e);
    }
  }, []);

  // --- Handlers y cómputos del Portal Multirrol ---
  const currentWeekObj = useMemo(() => {
    return payrollWeeks.find(w => w.value === selectedWeek);
  }, [payrollWeeks, selectedWeek]);
  const currentWeekNumber = currentWeekObj?.weekNumber || 1;

  const currentSupervisorForRelease = useMemo(() => {
    if (selectedSupervisor) return selectedSupervisor;
    if (currentUser.supervisorName) return currentUser.supervisorName;
    return supervisorsList[0] || '';
  }, [selectedSupervisor, currentUser, supervisorsList]);

  const currentReleaseKey = `${currentWeekNumber}_${currentSupervisorForRelease}`;
  const currentRelease = releases[currentReleaseKey];
  const isPayrollReleased = currentRelease?.status === 'liberado';

  // Métricas del equipo del supervisor activo para modal de liberación
  const supervisorTeamReports = useMemo(() => {
    return reportes.filter(r => r.empleado.jefe === currentSupervisorForRelease);
  }, [reportes, currentSupervisorForRelease]);

  const supervisorTeamStats = useMemo(() => {
    let sumN = 0;
    let sumE = 0;
    let sumAlerts = 0;
    let pendingOT = 0;
    let pendingMissing = 0;
    supervisorTeamReports.forEach(r => {
      sumN += r.totalNormal;
      r.dias.forEach(d => {
        if (d.hExtra > 0) {
          if (d.horasExtrasAutorizadas === true) {
            sumE += d.hExtra;
          } else if (d.horasExtrasAutorizadas === undefined) {
            pendingOT++;
          }
        }
        const tieneEnt = d.entrada !== '--:--' && Boolean(d.entrada);
        const tieneSal = d.salida !== '--:--' && Boolean(d.salida);
        if (d.horarioProgramado && (!tieneEnt || !tieneSal) && !d.modificadoPorSupervisor && d.incidencia !== 'Vacaciones') {
          pendingMissing++;
        }
        if (d.advertencia || d.huerfana) {
          sumAlerts++;
        }
      });
    });
    return {
      empleadosCount: supervisorTeamReports.length,
      horasNormales: sumN,
      horasExtras: sumE,
      alertasCount: sumAlerts,
      pendingOvertimeCount: pendingOT,
      pendingMissingPunchCount: pendingMissing,
    };
  }, [supervisorTeamReports]);

  // Estado para redirección directa desde el botón del correo (?action=liberar_nomina&semana=X&supervisor=Y)
  const [pendingEmailAction, setPendingEmailAction] = useState<{
    action: string;
    semana?: number;
    supervisor?: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    if (action === 'liberar_nomina' || action === 'revisar_nomina') {
      const semanaRaw = params.get('semana');
      const supervisorRaw = params.get('supervisor');
      return {
        action,
        semana: semanaRaw ? Number(semanaRaw) : undefined,
        supervisor: supervisorRaw ? supervisorRaw.trim().toUpperCase() : undefined,
      };
    }
    return null;
  });

  const applyEmailRedirectAction = useCallback(
    (user: PortalUser, redirect: { action: string; semana?: number; supervisor?: string }) => {
      const allowedLists = getUserAllowedLists(user);
      if (redirect.supervisor) {
        if (
          user.role === 'admin' ||
          user.role === 'rh' ||
          allowedLists.includes(redirect.supervisor)
        ) {
          setSelectedSupervisor(redirect.supervisor);
        } else if (allowedLists.length > 0) {
          setSelectedSupervisor(allowedLists[0]);
        }
      } else if (allowedLists.length > 0) {
        setSelectedSupervisor(allowedLists[0]);
      }

      if (redirect.semana) {
        const matchedDispersal = dispersals.find(d => d.semanaNumero === redirect.semana);
        if (matchedDispersal) {
          if (matchedDispersal.semanaPeriodo) {
            setSelectedWeek(matchedDispersal.semanaPeriodo);
          }
          if (
            reportes.length === 0 &&
            Array.isArray(matchedDispersal.reportesSnapshot) &&
            matchedDispersal.reportesSnapshot.length > 0
          ) {
            const snap = sincronizarReportesConHorarios(
              matchedDispersal.reportesSnapshot as EmployeeReport[],
              horarios,
              asignaciones,
              empleadosDB,
              vacacionesDB,
              {
                jornadaBase: config.jornadaBase,
                modoLectura: config.modoLectura,
                minutosRebote: config.minutosRebote,
                overtimeRules: config.overtimeRules,
              }
            );
            setReportes(snap);
            setResumen(recomputeSummaryFromReports(snap));
          }
        }
      }

      if (userHasModuleAccess(user, 'trabajar_listas')) {
        setPortalTab('trabajar_listas');
      } else if (userHasModuleAccess(user, 'semaforo')) {
        setPortalTab('semaforo');
      } else if (userHasModuleAccess(user, 'nomina')) {
        setPortalTab('nomina');
        setDispersionMode('existing');
      } else {
        setPortalTab('inicio');
      }

      if (typeof window !== 'undefined' && window.history?.replaceState) {
        const cleanUrl = window.location.pathname + window.location.hash;
        window.history.replaceState({}, document.title, cleanUrl);
      }

      setPendingEmailAction(null);
      showToast(
        `Acceso directo desde correo: Lista ${redirect.supervisor || ''} ${
          redirect.semana ? `(Semana ${redirect.semana})` : ''
        } abierta para revisión y liberación.`,
        'info',
        'Revisión y Liberación de Nómina'
      );
    },
    [dispersals, recomputeSummaryFromReports, reportes.length, showToast]
  );

  // Si el usuario ya tiene sesión iniciada y abrió el link del correo, redirigir en cuanto cargue el estado del servidor
  useEffect(() => {
    if (isAuthenticated && isServerHydrated && pendingEmailAction && currentUser) {
      applyEmailRedirectAction(currentUser, pendingEmailAction);
    }
  }, [isAuthenticated, isServerHydrated, pendingEmailAction, currentUser, applyEmailRedirectAction]);

  // Cambio de usuario deshabilitado: ningún administrador ni usuario puede suplantar otra cuenta
  const handleSwitchUser = (_userId: string) => {
    showToast(
      'Por seguridad, el cambio entre cuentas de usuario está deshabilitado. Cada usuario solo accede a su propia cuenta.',
      'warning',
      'Acción Restringida'
    );
  };

  const handleLoginSuccess = (user: PortalUser) => {
    setPortalUsers(prev => {
      const exists = prev.some(u => u.id === user.id);
      return exists ? prev.map(u => (u.id === user.id ? { ...u, ...user } : u)) : [...prev, user];
    });
    setActiveUserId(user.id);
    PortalService.setSessionAuthenticated(true, user.id);
    setIsAuthenticated(true);

    const allowedRoles = getUserRoles(user);
    setPendingRoleSelection(allowedRoles.length > 1);

    const lists = getUserAllowedLists(user);
    if (lists.length > 0) {
      setSelectedSupervisor(lists[0]);
    }
    setStatusMessage(`Sesión activa: ${user.name || user.username}`);
    setStatusType('info');

    if (pendingEmailAction) {
      applyEmailRedirectAction(user, pendingEmailAction);
    } else if (allowedRoles.length <= 1 && user.role === 'supervisor') {
      setPortalTab('trabajar_listas');
    } else {
      setPortalTab('inicio');
    }
  };

  // Selección de rol activo en sesión para usuarios multi-rol
  const handleSelectSessionRole = async (chosenRole: UserRole) => {
    const res = await fetch('/api/auth/select-role', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ role: chosenRole }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'No se pudo activar el rol seleccionado.');
    }
    const updatedUser: PortalUser | undefined = data.user;
    if (updatedUser) {
      setPortalUsers(prev =>
        prev.map(u =>
          u.id === updatedUser.id
            ? { ...u, role: chosenRole, roles: updatedUser.roles || u.roles }
            : u
        )
      );
      const lists = getUserAllowedLists({ ...updatedUser, role: chosenRole });
      if (lists.length > 0) {
        setSelectedSupervisor(lists[0]);
      }
    }
    setPendingRoleSelection(false);
    setHydrationNonce(n => n + 1);
    setPortalTab(chosenRole === 'supervisor' ? 'trabajar_listas' : 'inicio');
    const roleLabel =
      chosenRole === 'admin'
        ? 'Administrador'
        : chosenRole === 'rh'
        ? 'RH / Nóminas'
        : 'Supervisor';
    showToast(`Ingresaste con el rol activo: ${roleLabel}.`, 'success', 'Rol Seleccionado');
  };

  const handleLogout = () => {
    reportUserPresence('offline', 'Cerró sesión en el portal', true);
    void PortalService.logoutFromServer();
    PortalService.setSessionAuthenticated(false);
    setIsAuthenticated(false);
    setIsServerHydrated(false);
    setPendingRoleSelection(false);
    setStatusMessage('Sesión cerrada correctamente');
    setStatusType('info');
  };

  // Guardar y eliminar usuarios (Admin)
  const handleSavePortalUser = (user: PortalUser) => {
    setPortalUsers(prev => {
      const idx = prev.findIndex(u => u.id === user.id);
      let updated: PortalUser[];
      if (idx >= 0) {
        updated = [...prev];
        updated[idx] = user;
      } else {
        updated = [...prev, user];
      }
      PortalService.saveUsers(updated);
      return updated;
    });
    setStatusMessage(`✓ Usuario "${user.name}" guardado correctamente`);
    setStatusType('success');
    showToast(`El usuario "${user.name}" y sus accesos fueron guardados en el sistema.`, 'success', 'Usuario Guardado');
  };

  const handleDeletePortalUser = (userId: string) => {
    if (userId === 'user_admin' || userId === currentUser.id) {
      showToast('No es posible eliminar al Administrador General ni tu propia cuenta activa.', 'warning', 'Acción Protegida');
      return;
    }
    setPortalUsers(prev => {
      const target = prev.find(u => u.id === userId);
      const activeAdmins = prev.filter(u => u.role === 'admin' && u.active !== false);
      if (target?.role === 'admin' && activeAdmins.length <= 1) {
        showToast('Debe permanecer al menos un Administrador activo en el sistema.', 'warning', 'Acción Protegida');
        return prev;
      }
      const updated = prev.filter(u => u.id !== userId);
      PortalService.saveUsers(updated, [userId]);
      return updated;
    });
    setStatusMessage('Usuario eliminado del sistema');
    setStatusType('info');
    showToast('El usuario fue removido del sistema.', 'info', 'Usuario Eliminado');
  };

  // Aplicar una solicitud de incidencia (creada o aprobada) directamente sobre los días de la nómina activa
  const applyIncidentToActiveReports = useCallback(
    (inc: IncidentRequest) => {
      if (inc.tipo === 'Cambio de horario') return;
      const normEmpId = normalizeEmployeeId(inc.empleadoId) || inc.empleadoId;
      const endIso =
        !inc.fechaFin || inc.fechaFin === 'INDEFINIDO' ? inc.fechaInicio : inc.fechaFin;
      const targetDates = new Set(getDateRangeISO(inc.fechaInicio, endIso));
      if (targetDates.size === 0) return;

      lastLocalReportEditAtRef.current = Date.now();

      setReportes(prevReportes => {
        if (prevReportes.length === 0) return prevReportes;
        let anyModified = false;

        const updated = prevReportes.map(rep => {
          const normRepId = normalizeEmployeeId(rep.empleado.id) || rep.empleado.id;
          if (normRepId !== normEmpId && rep.empleado.id !== inc.empleadoId) return rep;

          const rawScheduleCode =
            asignaciones[normRepId] ??
            asignaciones[rep.empleado.id] ??
            empleadosDB[normRepId]?.horario ??
            rep.empleado.horario ??
            '';
          const activeScheduleCode =
            resolveScheduleCodeInCatalog(horarios, rawScheduleCode) || 'ADMO';

          let sumN = 0;
          let sumE = 0;
          let empAsist = 0;
          let empFaltas = 0;
          let empRet = 0;

          const updatedDias = rep.dias.map(d => {
            if (!targetDates.has(d.isoDate)) {
              sumN += d.hNormal;
              if (d.horasExtrasAutorizadas === true) sumE += d.hExtra;
              if (d.incidencia === 'Asistencia') empAsist++;
              else if (d.incidencia.toUpperCase().includes('FALTA')) empFaltas++;
              else if (d.incidencia.toUpperCase().includes('RETARDO')) empRet++;
              return d;
            }

            anyModified = true;
            const effectiveHorario =
              getScheduleForDay(horarios, activeScheduleCode, d.dayOfWeek) ?? d.horarioProgramado;
            const origEnt = d.entradaOriginal ?? d.entrada;
            const origSal = d.salidaOriginal ?? d.salida;

            if (inc.tipo === 'Checado sin Gafete') {
              const ent =
                inc.entradaPropuesta && inc.entradaPropuesta !== '--:--'
                  ? inc.entradaPropuesta
                  : d.entrada && d.entrada !== '--:--'
                  ? d.entrada
                  : effectiveHorario?.entrada || '08:00';
              const sal =
                inc.salidaPropuesta && inc.salidaPropuesta !== '--:--'
                  ? inc.salidaPropuesta
                  : d.salida && d.salida !== '--:--'
                  ? d.salida
                  : effectiveHorario?.salida || '17:00';
              const isRST = Boolean(eventosDB[normRepId]?.[d.isoDate]?.isRST);
              const metricas = calcularMetricasDia(
                ent,
                sal,
                effectiveHorario,
                config.jornadaBase,
                isRST,
                undefined,
                d.isoDate,
                Boolean(rawScheduleCode),
                config.overtimeRules
              );
              const resolvedHNormal =
                metricas.hNormal > 0 ? metricas.hNormal : effectiveHorario ? config.jornadaBase : 0;

              sumN += resolvedHNormal;
              if (d.horasExtrasAutorizadas === true) sumE += metricas.hExtra;
              empAsist++;

              return {
                ...d,
                horarioProgramado: effectiveHorario,
                entradaOriginal: origEnt,
                salidaOriginal: origSal,
                entrada: ent,
                salida: sal,
                hNormal: resolvedHNormal,
                hExtra: metricas.hExtra,
                incidencia: 'Checada sin Gafete',
                advertencia: inc.archivoFormatoNombre
                  ? `🟣 CHECADA AGREGADA POR SUPERVISOR (Respaldo: ${inc.archivoFormatoNombre})`
                  : '🟣 CHECADA SIN GAFETE REGISTRADA POR SUPERVISOR',
                huerfana: false,
                rowClass: 'row-success' as const,
                modificadoPorSupervisor: true,
                tipoModificacionSupervisor: 'formato_checada_sin_gafete' as const,
                notaSupervisorDia: inc.motivo || d.notaSupervisorDia,
                formatoSubidoNombre: inc.archivoFormatoNombre || d.formatoSubidoNombre,
                formatoSubidoBase64: inc.archivoFormatoBase64 || d.formatoSubidoBase64,
              };
            }

            const vcaLabel =
              inc.tipo === 'Otro' && inc.especificacionOtro
                ? `Otra: ${inc.especificacionOtro}`
                : inc.tipo;
            const vcaUp = vcaLabel.toUpperCase();
            const isSinGoce = vcaUp.includes('SIN GOCE');
            const isNoPhysicalHours =
              isSinGoce || vcaUp.includes('VACACIONES') || vcaUp.includes('INCAPACIDAD');
            const nextHNormal = isNoPhysicalHours ? 0 : effectiveHorario ? config.jornadaBase : d.hNormal;

            sumN += nextHNormal;
            if (!isNoPhysicalHours && d.horasExtrasAutorizadas === true) sumE += d.hExtra;
            if (!isSinGoce && (nextHNormal > 0 || vcaUp.includes('VACACIONES') || vcaUp.includes('INCAPACIDAD'))) {
              empAsist++;
            }

            return {
              ...d,
              horarioProgramado: effectiveHorario,
              entradaOriginal: origEnt,
              salidaOriginal: origSal,
              hNormal: nextHNormal,
              hExtra: isNoPhysicalHours ? 0 : d.hExtra,
              incidencia: vcaLabel,
              advertencia: `📋 ${vcaLabel.toUpperCase()} REGISTRADO (${inc.status === 'aprobada' ? 'APROBADO' : 'EN REVISIÓN RH'})`,
              huerfana: false,
              rowClass: isSinGoce ? ('row-warning' as const) : ('row-success' as const),
              modificadoPorSupervisor: true,
              tipoModificacionSupervisor: 'formato_permiso' as const,
              notaSupervisorDia: inc.motivo || d.notaSupervisorDia,
              formatoSubidoNombre: inc.archivoFormatoNombre || d.formatoSubidoNombre,
              formatoSubidoBase64: inc.archivoFormatoBase64 || d.formatoSubidoBase64,
            };
          });

          return {
            ...rep,
            dias: updatedDias,
            totalNormal: sumN,
            totalExtra: sumE,
            asistencias: empAsist,
            faltas: empFaltas,
            retardos: empRet,
            asistenciaPerfecta: empFaltas === 0 && empRet === 0 && empAsist > 0,
          };
        });

        if (!anyModified) return prevReportes;

        const nextResumen = recomputeSummaryFromReports(updated);
        setResumen(nextResumen);
        StorageService.saveReportesState({
          reportes: updated,
          resumen: nextResumen,
          selectedWeek,
        });
        syncActiveDispersalSnapshot(updated, selectedWeek, nextResumen);
        return updated;
      });
    },
    [
      asignaciones,
      config.jornadaBase,
      config.overtimeRules,
      empleadosDB,
      eventosDB,
      horarios,
      recomputeSummaryFromReports,
      selectedWeek,
      syncActiveDispersalSnapshot,
    ]
  );

  // Incidencias (Aprobar, Rechazar, Crear)
  const handleApproveIncident = (incidentId: string, notes?: string) => {
    const targetInc = incidents.find(i => i.id === incidentId);
    setIncidents(prev => {
      const updated = prev.map(inc => {
        if (inc.id === incidentId) {
          return {
            ...inc,
            status: 'aprobada' as const,
            revisadoPor: currentUser.name,
            fechaRevision: new Date().toISOString(),
            notasResolucion: notes || 'Aprobado por RH'
          };
        }
        return inc;
      });
      PortalService.saveIncidents(updated);
      return updated;
    });
    if (targetInc) {
      applyIncidentToActiveReports({ ...targetInc, status: 'aprobada' });
      const supNotif: PortalNotification = {
        id: `notif_inc_ok_${incidentId}_${Date.now()}`,
        targetSupervisor: (targetInc.supervisorNombre || 'ALL').toUpperCase(),
        targetUserId: targetInc.solicitanteId,
        semanaNumero: currentWeekNumber,
        semanaPeriodo: selectedWeek,
        titulo: `✅ Incidencia Aprobada — ${targetInc.tipo} (${targetInc.empleadoNombre})`,
        mensaje: `RH (${currentUser.name}) aprobó la solicitud de ${targetInc.tipo} para ${targetInc.empleadoNombre} (#${targetInc.empleadoId}). ${
          notes ? `Nota: ${notes}` : 'Ya fue integrada a los cálculos de nómina.'
        }`,
        enviadoPor: currentUser.name,
        fechaEnvio: new Date().toISOString(),
        leida: false,
        emailEnviado: false,
      };
      setNotifications(prev => {
        const updatedNotifs = [supNotif, ...prev].slice(0, 100);
        PortalService.saveNotifications(updatedNotifs);
        return updatedNotifs;
      });
    }
    setStatusMessage('✓ Incidencia aprobada e integrada a los cálculos de nómina');
    setStatusType('success');
    showToast('La incidencia fue aprobada e integrada a los cálculos de nómina.', 'success', 'Incidencia Aprobada');
    reportUserPresence(
      'working',
      `Aprobó incidencia (${targetInc?.tipo || 'Solicitud'}) de ${targetInc?.empleadoNombre || incidentId}`,
      true
    );
  };

  const handleRejectIncident = (incidentId: string, notes?: string) => {
    const targetInc = incidents.find(i => i.id === incidentId);
    setIncidents(prev => {
      const updated = prev.map(inc => {
        if (inc.id === incidentId) {
          return {
            ...inc,
            status: 'rechazada' as const,
            revisadoPor: currentUser.name,
            fechaRevision: new Date().toISOString(),
            notasResolucion: notes || 'Rechazada por RH'
          };
        }
        return inc;
      });
      PortalService.saveIncidents(updated);
      return updated;
    });
    if (targetInc) {
      const supNotif: PortalNotification = {
        id: `notif_inc_rej_${incidentId}_${Date.now()}`,
        targetSupervisor: (targetInc.supervisorNombre || 'ALL').toUpperCase(),
        targetUserId: targetInc.solicitanteId,
        semanaNumero: currentWeekNumber,
        semanaPeriodo: selectedWeek,
        titulo: `⚠️ Incidencia Rechazada — ${targetInc.tipo} (${targetInc.empleadoNombre})`,
        mensaje: `RH (${currentUser.name}) rechazó la solicitud de ${targetInc.tipo} para ${targetInc.empleadoNombre} (#${targetInc.empleadoId}). ${
          notes ? `Motivo: ${notes}` : ''
        }`,
        enviadoPor: currentUser.name,
        fechaEnvio: new Date().toISOString(),
        leida: false,
        emailEnviado: false,
      };
      setNotifications(prev => {
        const updatedNotifs = [supNotif, ...prev].slice(0, 100);
        PortalService.saveNotifications(updatedNotifs);
        return updatedNotifs;
      });
    }
    setStatusMessage('Incidencia marcada como rechazada');
    setStatusType('info');
    showToast('La solicitud de incidencia fue rechazada.', 'info', 'Incidencia Rechazada');
    reportUserPresence(
      'working',
      `Rechazó incidencia (${targetInc?.tipo || 'Solicitud'}) de ${targetInc?.empleadoNombre || incidentId}`,
      true
    );
  };

  const handleResetUserPassword = (userId: string, newPassword: string) => {
    setPortalUsers(prev => {
      const updated = prev.map(u => (u.id === userId ? { ...u, password: newPassword } : u));
      PortalService.saveUsers(updated);
      return updated;
    });
    setStatusMessage('✓ Contraseña restablecida exitosamente');
    setStatusType('success');
    showToast('Tu contraseña ha sido actualizada correctamente. Ya puedes iniciar sesión.', 'success', 'Contraseña Restablecida');
  };

  const handleSubmitNewIncident = (newIncident: IncidentRequest) => {
    setIncidents(prev => {
      const updated = [newIncident, ...prev];
      PortalService.saveIncidents(updated);
      return updated;
    });

    // Si es Cambio de horario, enviar alerta inmediata a RH / Nóminas
    if (newIncident.tipo === 'Cambio de horario') {
      const vigenciaText = newIncident.esIndefinido
        ? `Indefinido / Permanente (desde ${newIncident.fechaInicio})`
        : `Del ${newIncident.fechaInicio} al ${newIncident.fechaFin}`;
      const rhAlertNotif: PortalNotification = {
        id: `notif_horario_${Date.now()}`,
        targetSupervisor: 'ALL',
        semanaNumero: currentWeekNumber,
        semanaPeriodo: selectedWeek,
        titulo: `🔔 Alerta RH: El supervisor solicitó un cambio de horario — Hay que aplicarlo en el sistema`,
        mensaje: `El supervisor ${newIncident.solicitanteNombre} solicitó un cambio de horario para ${newIncident.empleadoNombre} (#${newIncident.empleadoId}). Vigencia: ${vigenciaText}.${
          newIncident.horarioSolicitado ? ` Horario solicitado: ${newIncident.horarioSolicitado}.` : ''
        } Motivo: ${newIncident.motivo}. Hay que aplicarlo en el sistema.`,
        enviadoPor: newIncident.solicitanteNombre,
        fechaEnvio: new Date().toISOString(),
        leida: false,
        emailEnviado: false,
      };
      setNotifications(prev => {
        const updatedNotifs = [rhAlertNotif, ...prev].slice(0, 100);
        PortalService.saveNotifications(updatedNotifs);
        return updatedNotifs;
      });
    } else {
      // Reflejar inmediatamente la incidencia (Checado sin Gafete, Permiso, Vacaciones, etc.) en la lista activa
      applyIncidentToActiveReports(newIncident);
    }

    setIsNewIncidentModalOpen(false);
    if (newIncident.autoAprobadaPorSupervisor) {
      setStatusMessage(`✓ ${newIncident.tipo} aprobada directamente por el supervisor (No requiere validación de RH)`);
      setStatusType('success');
      showToast(
        `${newIncident.tipo} aprobada automáticamente por el supervisor sin requerir validación de RH.`,
        'success',
        'Aprobación Directa Aplicada'
      );
    } else if (newIncident.tipo === 'Cambio de horario') {
      setStatusMessage('✓ Solicitud de Cambio de Horario enviada con alerta a RH para aplicarlo en sistema');
      setStatusType('success');
      showToast(
        'Se envió alerta al módulo de RH: "El supervisor solicitó un cambio de horario — Hay que aplicarlo en el sistema".',
        'info',
        'Cambio de Horario Solicitado'
      );
    } else {
      setStatusMessage('✓ Solicitud de incidencia aplicada en la lista y enviada a RH para revisión');
      setStatusType('success');
      showToast('Solicitud de incidencia registrada en la lista y enviada a Recursos Humanos / Nóminas.', 'success', 'Incidencia Registrada');
    }
    reportUserPresence(
      'working',
      `Registró ${newIncident.tipo} para ${newIncident.empleadoNombre} (#${newIncident.empleadoId})`,
      true,
      newIncident.supervisorNombre
    );
  };

  // Liberar nómina formalmente a RH (Supervisor)
  const handleConfirmRelease = (comments: string) => {
    const newRelease: PayrollRelease = {
      id: currentReleaseKey,
      semanaPeriodo: selectedWeek,
      semanaNumero: currentWeekNumber,
      supervisorNombre: currentSupervisorForRelease,
      status: 'liberado',
      liberadoPor: currentUser.name,
      fechaLiberacion: new Date().toISOString(),
      comentariosSupervisor: comments,
      empleadosCount: supervisorTeamStats.empleadosCount,
      horasNormales: supervisorTeamStats.horasNormales,
      horasExtras: supervisorTeamStats.horasExtras,
      alertasCount: supervisorTeamStats.alertasCount
    };

    setReleases(prev => {
      const updated = { ...prev, [currentReleaseKey]: newRelease };
      PortalService.saveReleases(updated);
      return updated;
    });
    if (reportes.length > 0 && selectedWeek) {
      syncActiveDispersalSnapshot(reportes, selectedWeek);
    }

    setIsReleaseModalOpen(false);
    setStatusMessage(`✓ Nómina de ${currentSupervisorForRelease} liberada formalmente a RH`);
    setStatusType('success');
    showToast(`La nómina de ${currentSupervisorForRelease} (Semana ${currentWeekNumber}) fue liberada a RH.`, 'success', 'Nómina Liberada');
    reportUserPresence(
      'working',
      `🟢 Liberó nómina Semana ${currentWeekNumber} de lista ${currentSupervisorForRelease}`,
      true,
      currentSupervisorForRelease
    );
  };

  // Verificar si la semana actual ya fue dispersada (total o parcialmente) por Nóminas/RH
  const currentWeekDispersalObj = useMemo(() => {
    const isPayrollAdmin = userHasModuleAccess(currentUser, 'nomina');
    const normSup = (v: unknown) =>
      String(v || '')
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const tokSup = (v: unknown) => {
      const t = normSup(v).split(' ').filter(Boolean);
      return t.length >= 2 ? t.sort().join(' ') : '';
    };
    const allowedNorm = new Set(workListSupervisors.map(normSup).filter(Boolean));
    const allowedTok = new Set(workListSupervisors.map(tokSup).filter(Boolean));
    const matchesList = (candidate: unknown) => {
      const k = normSup(candidate);
      if (!k) return false;
      if (allowedNorm.has(k)) return true;
      const tk = tokSup(candidate);
      return Boolean(tk) && allowedTok.has(tk);
    };
    const matchesDispersalForUser = (d: PayrollDispersal) => {
      if (isPayrollAdmin) return true;
      if (d.supervisoresNotificados.some(s => matchesList(s))) return true;
      if (Array.isArray(d.reportesSnapshot) && d.reportesSnapshot.length > 0) {
        return d.reportesSnapshot.some((r: any) => {
          const emp = r?.empleado;
          if (!emp) return false;
          if (currentUser.id && emp.supervisorUserId === currentUser.id) return true;
          return matchesList(emp.jefe) || matchesList(emp.supervisor);
        });
      }
      return false;
    };

    const exactMatch = dispersals.find(d => d.semanaNumero === currentWeekNumber);
    if (
      exactMatch &&
      (isPayrollAdmin ||
        (!exactMatch.cancelada && !exactMatch.cerrada && !exactMatch.pendienteDispersar && matchesDispersalForUser(exactMatch)))
    ) {
      return exactMatch;
    }
    // Para supervisores (o si la semana en pantalla no coincide aún con la última dispersión abierta),
    // resolver la dispersión abierta vigente que incluya alguna de sus listas o empleados
    const openMatch = dispersals.find(
      d => !d.cancelada && !d.cerrada && !d.pendienteDispersar && matchesDispersalForUser(d)
    );
    if (openMatch) return openMatch;
    // Fallback de seguridad: para supervisores el servidor ya filtró dispersals a solo las suyas
    if (!isPayrollAdmin) {
      return dispersals.find(d => !d.cancelada && !d.cerrada && !d.pendienteDispersar);
    }
    return undefined;
  }, [dispersals, currentWeekNumber, currentUser, workListSupervisors]);

  const activeReportesOrSnapshot = useMemo<EmployeeReport[]>(() => {
    if (reportes.length > 0) return reportes;
    if (
      currentWeekDispersalObj &&
      !currentWeekDispersalObj.cancelada &&
      (userHasModuleAccess(currentUser, 'nomina') ||
        (!currentWeekDispersalObj.cerrada && !currentWeekDispersalObj.pendienteDispersar)) &&
      Array.isArray(currentWeekDispersalObj.reportesSnapshot) &&
      currentWeekDispersalObj.reportesSnapshot.length > 0
    ) {
      return currentWeekDispersalObj.reportesSnapshot as EmployeeReport[];
    }
    return [];
  }, [reportes, currentWeekDispersalObj, currentUser]);

  // Si reportes está vacío pero existe un snapshot activo en la dispersión, hidratarlo en memoria local
  // (excepto cuando RH inició explícitamente una nueva dispersión en blanco)
  useEffect(() => {
    if (
      dispersionMode !== 'new' &&
      reportes.length === 0 &&
      currentWeekDispersalObj &&
      !currentWeekDispersalObj.cancelada &&
      !currentWeekDispersalObj.cerrada &&
      !currentWeekDispersalObj.pendienteDispersar &&
      Array.isArray(currentWeekDispersalObj.reportesSnapshot) &&
      currentWeekDispersalObj.reportesSnapshot.length > 0
    ) {
      const snap = currentWeekDispersalObj.reportesSnapshot as EmployeeReport[];
      lastSyncedRefs.current.reportes = snap;
      setReportes(snap);
      if (currentWeekDispersalObj.semanaPeriodo && selectedWeek !== currentWeekDispersalObj.semanaPeriodo) {
        lastSyncedRefs.current.selectedWeek = currentWeekDispersalObj.semanaPeriodo;
        setSelectedWeek(currentWeekDispersalObj.semanaPeriodo);
      }
    }
  }, [dispersionMode, reportes.length, currentWeekDispersalObj, selectedWeek]);

  const isCurrentWeekDispersed = useMemo(() => {
    return (
      activeReportesOrSnapshot.length > 0 &&
      Boolean(
        currentWeekDispersalObj &&
          !currentWeekDispersalObj.cancelada &&
          !currentWeekDispersalObj.cerrada &&
          !currentWeekDispersalObj.pendienteDispersar
      )
    );
  }, [activeReportesOrSnapshot.length, currentWeekDispersalObj]);

  // Cerrar o reabrir una nómina dispersada (al cerrarla desaparece para los supervisores pero se mantiene en historial de RH)
  const handleToggleClosePayroll = useCallback(
    (dispersal: PayrollDispersal, shouldClose: boolean) => {
      const now = new Date().toISOString();
      setDispersals(prev => {
        const updated = prev.map(d =>
          d.id === dispersal.id
            ? {
                ...d,
                cerrada: shouldClose,
                fechaCierre: shouldClose ? now : undefined,
                cerradaPor: shouldClose ? currentUser.name : undefined,
              }
            : d
        );
        PortalService.saveDispersals(updated);
        return updated;
      });

      showToast(
        shouldClose
          ? `🔒 Nómina Semana ${dispersal.semanaNumero} cerrada. Desapareció de la vista de supervisores y se conserva en tu historial.`
          : `🔓 Nómina Semana ${dispersal.semanaNumero} reabierta y visible nuevamente para los supervisores.`,
        shouldClose ? 'info' : 'success'
      );
    },
    [currentUser.name]
  );

  const dispersedSupervisorsCount = useMemo(() => {
    if (!currentWeekDispersalObj) return 0;
    const set = new Set(currentWeekDispersalObj.supervisoresNotificados.map(s => s.trim().toUpperCase()));
    return supervisorsList.filter(s => set.has(s.trim().toUpperCase())).length;
  }, [currentWeekDispersalObj, supervisorsList]);

  // Marcar notificación como leída
  const handleMarkNotificationRead = (notifId: string) => {
    setNotifications(prev => {
      const updated = prev.map(n => (n.id === notifId ? { ...n, leida: true } : n));
      PortalService.saveNotifications(updated);
      return updated;
    });
  };

  const handleMarkAllNotificationsRead = () => {
    setNotifications(prev => {
      const updated = prev.map(n => ({ ...n, leida: true }));
      PortalService.saveNotifications(updated);
      return updated;
    });
  };

  // Descarga de Excel individual por supervisor desde el semáforo de RH o portal de supervisor
  const handleDownloadSupervisorExcel = async (supName: string) => {
    if (currentUser.role === 'supervisor' && !isCurrentWeekDispersed) {
      setStatusMessage('La nómina de esta semana aún no ha sido dispersada por Nóminas / RH.');
      setStatusType('warning');
      return;
    }
    const supReports = reportes.filter(r => r.empleado.jefe === supName);
    if (supReports.length === 0) {
      setStatusMessage(`No hay registros procesados para el supervisor "${supName}". Primero genera el reporte con el botón "Generar Reporte".`);
      setStatusType('warning');
      return;
    }
    setIsExporting(true);
    setStatusMessage(`Generando Excel para ${supName}...`);
    setStatusType('info');
    try {
      const { exportPayrollExcelBySupervisor } = await import('./services/excelExportService');
      const fileName = await exportPayrollExcelBySupervisor(supReports, currentWeekNumber, supName);
      setStatusMessage(`✓ Archivo descargado: ${fileName}`);
      setStatusType('success');
      showToast(`Archivo "${fileName}" descargado para ${supName}.`, 'success', 'Excel Generado');
    } catch (e: any) {
      setStatusMessage(`Error al exportar: ${e.message}`);
      setStatusType('error');
    } finally {
      setIsExporting(false);
    }
  };

  // Guardar límite de horas de liberación configurado por el Administrador y opcionalmente actualizar semana activa
  const handleSaveHorasLimiteLiberacion = (
    horas: number,
    applyToCurrentWeek = true,
    resetFromNow = false
  ) => {
    const safeHoras = Math.max(1, Math.min(336, Number(horas) || 24));
    const updatedConfig: AppConfig = { ...config, horasLimiteLiberacion: safeHoras };
    setConfig(updatedConfig);
    StorageService.saveConfig(updatedConfig);

    if (applyToCurrentWeek && currentWeekDispersalObj) {
      const updatedDisp = PortalService.updateDispersalDeadlineHours(
        currentWeekNumber,
        safeHoras,
        resetFromNow
      );
      setDispersals(PortalService.loadDispersals());
      if (updatedDisp?.limiteLiberacion) {
        const formatted = new Date(updatedDisp.limiteLiberacion).toLocaleString([], {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
        setStatusMessage(
          `✓ Límite de liberación actualizado a ${safeHoras}h (Semana ${currentWeekNumber} vence: ${formatted})`
        );
        setStatusType('success');
        showToast(
          `Plazo límite de liberación configurado en ${safeHoras} horas. La cuenta regresiva de la Semana ${currentWeekNumber} vence el ${formatted}.`,
          'success',
          'Límite de Liberación Actualizado'
        );
        return;
      }
    }

    setStatusMessage(`✓ Plazo límite de liberación por defecto actualizado a ${safeHoras} horas`);
    setStatusType('success');
    showToast(
      `El límite permitido para liberar nóminas después de dispersar se estableció en ${safeHoras} horas.`,
      'success',
      'Plazo por Horas Guardado'
    );
  };

  // Guardar credenciales y plantillas del servidor de correo de manera segura y sincronizar con el backend
  const handleSaveEmailConfig = (
    newEmailCfg: EmailServerConfig,
    options?: { silent?: boolean }
  ) => {
    const storedCfg = PortalService.loadEmailConfig();
    const mergedCfg: EmailServerConfig = {
      ...storedCfg,
      ...emailConfig,
      ...newEmailCfg,
      updatedAt: new Date().toISOString(),
    };

    console.log('[handleSaveEmailConfig] Incoming emailConfig update:', newEmailCfg);
    console.log(
      '[handleSaveEmailConfig] Verified emailConfig payload before hitting server:',
      mergedCfg
    );

    hasLocalEmailEditRef.current = true;
    setEmailConfig(mergedCfg);
    setConfig(prev => {
      const next = { ...prev, emailServer: mergedCfg };
      StorageService.saveConfig(next);
      return next;
    });
    PortalService.saveEmailConfig(mergedCfg);

    if (!options?.silent) {
      setStatusMessage(
        `✓ Configuración y plantillas de correo guardadas (${mergedCfg.smtpHost}:${mergedCfg.smtpPort})`
      );
      setStatusType('success');
      showToast(
        `La plantilla y configuración de correo (${mergedCfg.smtpHost}:${mergedCfg.smtpPort}) se guardaron de manera permanente.`,
        'success',
        'Plantilla y Correo Guardados'
      );
    }
  };

  // Dispersar semana de nómina a los supervisores (soporta Dispersar Lista por Lista o Dispersar Todas con plazo y SMTP)
  const handleDisperseWeek = (
    semanaNum: number,
    semanaPer: string,
    mensaje?: string,
    targetSupervisors?: string[],
    sendCorporateEmail = true,
    horasLimite?: number,
    limiteLiberacion?: string
  ) => {
    if (reportes.length === 0) {
      setStatusMessage('Primero debes hacer clic en "Generar Reporte" antes de dispersar las nóminas a los supervisores.');
      setStatusType('warning');
      return;
    }
    const effectiveHorasLimite =
      horasLimite !== undefined ? horasLimite : config.horasLimiteLiberacion ?? 24;
    const targets = targetSupervisors && targetSupervisors.length > 0 ? targetSupervisors : supervisorsList;
    const totalNorm = reportes.reduce((s, r) => s + r.totalNormal, 0);
    const totalExt = reportes.reduce((s, r) => s + r.totalExtra, 0);
    const { dispersal, emailDispatches } = PortalService.recordDispersal(
      semanaNum,
      semanaPer,
      currentUser.name,
      targets,
      mensaje,
      portalUsers,
      sendCorporateEmail,
      effectiveHorasLimite,
      limiteLiberacion,
      {
        empleadosCount: reportes.length,
        totalHorasNormales: totalNorm,
        totalHorasExtras: totalExt,
        reportesSnapshot: reportes,
      }
    );
    setDispersals(PortalService.loadDispersals());
    setNotifications(PortalService.loadNotifications());

    const emailsList = emailDispatches.map(e => e.recipientEmail).join(', ');
    const finalDeadline = dispersal.limiteLiberacion || limiteLiberacion;
    const limiteInfo = finalDeadline
      ? ` · Plazo (${effectiveHorasLimite}h): ${new Date(finalDeadline).toLocaleString([], {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })}`
      : '';
    if (targets.length === 1) {
      setStatusMessage(
        `✓ Lista de ${targets[0]} (Semana ${semanaNum}) dispersada${limiteInfo}. Notificación enviada en Sistema${sendCorporateEmail ? ` y al correo empresarial (${emailsList})` : ''}.`
      );
    } else {
      setStatusMessage(
        `✓ Todas las listas (${targets.length}) de Semana ${semanaNum} dispersadas${limiteInfo}. Notificaciones enviadas en Sistema${sendCorporateEmail ? ` y por correo empresarial (${emailsList})` : ''}.`
      );
    }
    setStatusType('success');
    showToast(
      targets.length === 1
        ? `Nómina dispersada para ${targets[0]} (Semana ${semanaNum})${limiteInfo}.`
        : `Dispersión completada: ${targets.length} listas enviadas a supervisores${limiteInfo}.`,
      'success',
      'Nómina Dispersada'
    );
    reportUserPresence(
      'working',
      targets.length === 1
        ? `Dispersó nómina Semana ${semanaNum} a lista ${targets[0]}`
        : `Dispersó nómina Semana ${semanaNum} (${targets.length} listas)`,
      true
    );
  };

  // Cancelar nóminas dispersadas o en proceso (por supervisor o global con borrado de información obtenida)
  const handleCancelDispersal = (
    semanaNum: number,
    targetSupervisors?: string[],
    motivo?: string,
    explicitSemanaPeriodo?: string
  ) => {
    const isFullPayrollCancel = !targetSupervisors || targetSupervisors.length === 0;
    const existingDisp = dispersals.find(d => d.semanaNumero === semanaNum);
    const matchingWeekOption = payrollWeeks.find(w => w.weekNumber === semanaNum);
    const targetPeriodo =
      explicitSemanaPeriodo ||
      existingDisp?.semanaPeriodo ||
      (semanaNum === currentWeekNumber ? selectedWeek : matchingWeekOption?.value) ||
      '';

    PortalService.cancelDispersal(
      semanaNum,
      currentUser.name,
      targetSupervisors,
      motivo,
      isFullPayrollCancel
    );
    setDispersals(PortalService.loadDispersals());
    setNotifications(PortalService.loadNotifications());
    setReleases(PortalService.loadReleases());

    if (isFullPayrollCancel) {
      // Determinar si la nómina cancelada corresponde a la que está cargada en pantalla
      const isCurrentActivePayroll =
        semanaNum === currentWeekNumber ||
        !targetPeriodo ||
        targetPeriodo === selectedWeek;

      // Filtrar eventosDB para borrar los registros obtenidos de esa semana cancelada
      let cleanedEventos: EventsDB = { ...eventosDB };
      if (targetPeriodo && targetPeriodo.includes('|')) {
        const [startISO, endISO] = targetPeriodo.split('|');
        if (startISO && endISO) {
          const nextEventos: EventsDB = {};
          for (const [empId, datesMap] of Object.entries(eventosDB)) {
            if (!datesMap || typeof datesMap !== 'object') continue;
            const remainingDates: typeof datesMap = {};
            for (const [fechaStr, punches] of Object.entries(datesMap)) {
              if (fechaStr < startISO || fechaStr > endISO) {
                remainingDates[fechaStr] = punches;
              }
            }
            if (Object.keys(remainingDates).length > 0) {
              nextEventos[empId] = remainingDates;
            }
          }
          cleanedEventos = nextEventos;
        }
      } else if (isCurrentActivePayroll) {
        cleanedEventos = {};
      }

      setEventosDB(cleanedEventos);

      if (isCurrentActivePayroll) {
        const emptyReports: EmployeeReport[] = [];
        setReportes(emptyReports);
        setResumen(null);
        setSelectedSupervisor('');
        setDispersionMode('prompt');
        StorageService.clearReportesState();
        lastSyncedRefs.current.reportes = emptyReports;
        lastSyncedRefs.current.resumen = null;
      }

      PortalService.pushToServer({
        ...(isCurrentActivePayroll ? { reportes: [], resumen: null, clearReportes: true } : {}),
        eventosDB: cleanedEventos,
        replaceEventosDB: true,
        deleteDispersal: true,
      } as any);

      setStatusMessage(
        `🗑️ Nómina de la Semana ${semanaNum} cancelada, cerrada y su información obtenida fue eliminada.${
          motivo ? ` Motivo: ${motivo}` : ''
        }`
      );
      setStatusType('warning');
      showToast(
        `La nómina de la Semana ${semanaNum} fue cerrada y toda su información obtenida se eliminó del sistema.`,
        'warning',
        'Nómina Cancelada y Eliminada'
      );
      reportUserPresence(
        'working',
        `Canceló y eliminó nómina Semana ${semanaNum}`,
        true
      );
      return;
    }

    const affected = targetSupervisors.join(', ');

    setStatusMessage(`⚠️ Dispersión de la Semana ${semanaNum} cancelada para: ${affected}. ${motivo ? `Motivo: ${motivo}` : ''}`);
    setStatusType('warning');
    showToast(
      `Dispersión cancelada para ${affected} (Semana ${semanaNum}). Notificación enviada a supervisores.`,
      'warning',
      'Dispersión Cancelada'
    );
  };

  // Descargar el archivo Excel devuelto por el supervisor con sus modificaciones
  const handleDownloadSupervisorReturnedExcel = (fileName: string, base64: string) => {
    try {
      const commaIndex = base64.indexOf(',');
      const rawBase64 = commaIndex >= 0 ? base64.slice(commaIndex + 1) : base64;
      const byteCharacters = atob(rawBase64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveAs(blob, fileName);
      setStatusMessage(`✓ Archivo devuelto por el supervisor descargado: ${fileName}`);
      setStatusType('success');
    } catch (e: any) {
      console.error('Error al descargar archivo del supervisor', e);
      setStatusMessage(`Error al descargar archivo devuelto: ${e.message}`);
      setStatusType('error');
    }
  };

  // Liberación y devolución de nómina trabajada desde el portal de supervisión
  const handleSupervisorLiberarNomina = (
    supervisorName: string,
    semanaNum: number,
    semanaPer: string,
    comentarios: string,
    archivoTrabajado?: { nombre: string; base64: string }
  ) => {
    const key = `${semanaNum}_${supervisorName}`;
    const supReports = reportes.filter(r => r.empleado.jefe === supervisorName);
    const empCount = supReports.length > 0
      ? supReports.length
      : Object.values(empleadosDB).filter(e => e.jefe === supervisorName).length;
    const totalNormal = supReports.reduce((s, r) => s + r.totalNormal, 0);
    const totalExtra = supReports.reduce((s, r) => s + r.totalExtra, 0);
    const totalAlertas = supReports.reduce((s, r) => s + r.dias.filter(d => d.advertencia).length, 0);

    const checadasAgregadasSupervisorCount = supReports.reduce(
      (s, r) =>
        s +
        r.dias.filter(
          d =>
            d.modificadoPorSupervisor &&
            (d.tipoModificacionSupervisor === 'checada_agregada' ||
              d.tipoModificacionSupervisor === 'formato_checada_sin_gafete')
        ).length,
      0
    );
    const formatosAdjuntosCount = supReports.reduce(
      (s, r) => s + r.dias.filter(d => Boolean(d.formatoSubidoNombre)).length,
      0
    );
    const faltasConfirmadasCount = supReports.reduce(
      (s, r) => s + r.dias.filter(d => d.tipoModificacionSupervisor === 'falta_confirmada').length,
      0
    );

    const newRelease: PayrollRelease = {
      id: key,
      semanaPeriodo: semanaPer,
      semanaNumero: semanaNum,
      supervisorNombre: supervisorName,
      status: 'liberado',
      liberadoPor: currentUser.name,
      fechaLiberacion: new Date().toISOString(),
      comentariosSupervisor: comentarios,
      empleadosCount: empCount,
      horasNormales: totalNormal,
      horasExtras: totalExtra,
      alertasCount: totalAlertas,
      excelTrabajadoNombre: archivoTrabajado?.nombre,
      excelTrabajadoBase64: archivoTrabajado?.base64,
      fechaSubidaExcelTrabajado: archivoTrabajado ? new Date().toISOString() : undefined,
      checadasAgregadasSupervisorCount,
      formatosAdjuntosCount,
      faltasConfirmadasCount,
    };

    setReleases(prev => {
      const updated = { ...prev, [key]: newRelease };
      PortalService.saveReleases(updated);
      return updated;
    });

    setStatusMessage(`✓ Nómina de ${supervisorName} liberada y enviada a Recursos Humanos`);
    setStatusType('success');
    reportUserPresence(
      'working',
      `🟢 Liberó nómina Semana ${semanaNum} de lista ${supervisorName}`,
      true,
      supervisorName
    );
  };

  // Abrir modal de incidencias con colaborador preseleccionado
  const handleOpenIncidentModalForEmp = (empId?: string) => {
    setInitialIncidentEmployeeId(empId);
    setIsNewIncidentModalOpen(true);
  };


  // Contadores para el menú y badges
  const pendingIncidentsCount = useMemo(() => {
    if (currentUser.role === 'supervisor') {
      // Para supervisores: mostrar únicamente el conteo de las solicitudes que ellos mismos ingresaron
      return incidents.filter(i => i.solicitanteId === currentUser.id && i.status === 'pendiente').length;
    }
    // Para RH y Administrador: conteo global de todas las solicitudes pendientes por autorizar
    return incidents.filter(i => i.status === 'pendiente').length;
  }, [incidents, currentUser]);


  const pendingReleasesCount = useMemo(() => {
    return supervisorsList.filter(sup => {
      const key = `${currentWeekNumber}_${sup}`;
      return releases[key]?.status !== 'liberado';
    }).length;
  }, [supervisorsList, currentWeekNumber, releases]);

  const pendingEvaluationsCount = useMemo(() => {
    const activeCampaignIds = new Set(
      evaluationCampaigns.filter(c => c.status === 'activa').map(c => c.id)
    );
    if (activeCampaignIds.size === 0) return 0;

    const isEvalManager = currentUser
      ? userHasModuleAccess(currentUser, 'evaluaciones_admin')
      : false;

    const allowedSupSet =
      currentUser && !isEvalManager
        ? new Set(getUserAllowedLists(currentUser).map(normalizeSupervisorName))
        : null;

    return evaluationRecords.filter(rec => {
      if (!activeCampaignIds.has(rec.campaignId)) return false;
      if (rec.status === 'completada') return false;
      if (allowedSupSet) {
        return allowedSupSet.has(normalizeSupervisorName(rec.supervisor));
      }
      return true;
    }).length;
  }, [evaluationCampaigns, evaluationRecords, currentUser]);

  const availableGerencias = useMemo(() => {
    const set = new Set<string>();
    Object.values(empleadosDB || {}).forEach(emp => {
      if (emp?.gerencia?.trim()) set.add(emp.gerencia.trim());
    });
    evaluationRecords.forEach(rec => {
      if (rec?.gerencia?.trim()) set.add(rec.gerencia.trim());
    });
    evaluationCampaigns.forEach(camp => {
      const map = camp.calibrationConfig?.departamentoGerenciaMap;
      if (map) {
        Object.values(map).forEach(g => {
          if (g?.trim()) set.add(g.trim());
        });
      }
    });
    portalUsers.forEach(u => {
      if (u.isGerente && u.gerenciaNombre?.trim()) set.add(u.gerenciaNombre.trim());
      (u.assignedGerencias || []).forEach(g => {
        if (g?.trim()) set.add(g.trim());
      });
    });
    departmentsCatalog.forEach(d => {
      if (d?.gerenciaNombre?.trim()) set.add(d.gerenciaNombre.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [empleadosDB, evaluationRecords, evaluationCampaigns, portalUsers, departmentsCatalog]);

  // Supervisores presentes en la lista activa en pantalla para dispersión directa en 1 clic (sin pop-up)
  const activeListSupervisors = useMemo(() => {
    if (selectedSupervisor) return [selectedSupervisor];
    const fromFiltered = [...new Set(filteredReports.map(r => r.empleado.jefe).filter(Boolean))];
    return fromFiltered.length > 0 ? fromFiltered : supervisorsList;
  }, [selectedSupervisor, filteredReports, supervisorsList]);

  const activeListSupervisorLabel = useMemo(() => {
    if (selectedSupervisor) return selectedSupervisor;
    if (activeListSupervisors.length === 1) return activeListSupervisors[0];
    return `${activeListSupervisors.length} listas`;
  }, [selectedSupervisor, activeListSupervisors]);

  const isActiveListDispersed = useMemo(() => {
    if (!currentWeekDispersalObj || activeListSupervisors.length === 0) return false;
    const notifiedSet = new Set(
      currentWeekDispersalObj.supervisoresNotificados.map(s => s.trim().toUpperCase())
    );
    return activeListSupervisors.every(s => notifiedSet.has(s.trim().toUpperCase()));
  }, [currentWeekDispersalObj, activeListSupervisors]);

  // Bitácora / Logs automáticos de todas las modificaciones realizadas sobre las listas trabajadas
  const modificationLogs = useMemo<PayrollModificationLog[]>(() => {
    const logs: PayrollModificationLog[] = [];
    reportes.forEach(rep => {
      const supName = rep.empleado.jefe || 'GENERAL';
      rep.dias.forEach(d => {
        const hasSupMod = Boolean(d.modificadoPorSupervisor);
        const hasOvertimeDecision = d.horasExtrasAutorizadas !== undefined && d.hExtra > 0;
        const hasNote = Boolean(d.notaSupervisorDia && d.notaSupervisorDia.trim());

        if (!hasSupMod && !hasOvertimeDecision && !hasNote) return;

        let actionType: PayrollModificationLog['actionType'] = 'checada_agregada';
        let summary = `Entrada: ${d.entrada} | Salida: ${d.salida} (Orig: ${d.entradaOriginal || '--:--'} a ${d.salidaOriginal || '--:--'})`;

        if (d.tipoModificacionSupervisor === 'falta_confirmada') {
          actionType = 'falta_confirmada';
          summary = 'Falta confirmada por supervisor (0.00 hrs trabajadas)';
        } else if (d.tipoModificacionSupervisor === 'formato_permiso') {
          actionType = 'formato_permiso';
          summary = `Solicitud / Permiso registrado: ${d.incidencia} (${d.hNormal.toFixed(2)}h normales)`;
        } else if (
          d.tipoModificacionSupervisor === 'checada_agregada' ||
          d.tipoModificacionSupervisor === 'formato_checada_sin_gafete'
        ) {
          actionType = 'checada_agregada';
          summary = `Checada validada: ${d.entrada} a ${d.salida} (Orig: ${d.entradaOriginal || '--:--'} a ${d.salidaOriginal || '--:--'})`;
        } else if (hasOvertimeDecision) {
          actionType = d.horasExtrasAutorizadas ? 'tiempo_extra_autorizado' : 'tiempo_extra_rechazado';
          summary = d.horasExtrasAutorizadas
            ? `Tiempo extra AUTORIZADO: +${d.hExtra.toFixed(2)} hrs (Se envía a CONTPAQi)`
            : `Tiempo extra NO autorizado: ${d.hExtra.toFixed(2)} hrs (Sin pago extra)`;
        } else if (hasNote) {
          actionType = 'nota_supervisor';
          summary = `Incidencia: ${d.incidencia || 'Asistencia'} (${d.entrada} - ${d.salida})`;
        }

        if (
          hasOvertimeDecision &&
          actionType !== 'tiempo_extra_autorizado' &&
          actionType !== 'tiempo_extra_rechazado'
        ) {
          summary += d.horasExtrasAutorizadas
            ? ` • Extra Autorizado (+${d.hExtra.toFixed(2)}h)`
            : ` • Extra NO Autorizado (${d.hExtra.toFixed(2)}h)`;
        }

        logs.push({
          id: `log_${rep.empleado.id}_${d.isoDate}`,
          timestamp: d.isoDate,
          employeeId: rep.empleado.id,
          employeeName: rep.empleado.nombre,
          supervisorName: supName,
          isoDate: d.isoDate,
          dayName: d.dayName,
          actionType,
          summary,
          details: d.notaSupervisorDia || undefined,
          modifiedBy: supName,
          hasAttachment: Boolean(d.formatoSubidoNombre),
          attachmentName: d.formatoSubidoNombre,
        });
      });
    });
    return logs;
  }, [reportes]);

  // Cambiar de pestaña y mostrar siempre el selector al entrar a Dispersión de Nómina
  const handleNavigatePortalTab = useCallback((nextTab: string) => {
    if (nextTab === 'nomina') {
      setDispersionMode('prompt');
    }
    setPortalTab(nextTab);
  }, []);

  // Abrir una nómina ya dispersada para consultarla o trabajarla
  const handleOpenDispersedPayroll = useCallback(
    (disp: PayrollDispersal) => {
      if (disp.semanaPeriodo) {
        setSelectedWeek(disp.semanaPeriodo);
      }
      setSelectedSupervisor('');

      if (Array.isArray(disp.reportesSnapshot) && disp.reportesSnapshot.length > 0) {
        // Si ya tenemos reportes en memoria de esta misma semana con días modificados, preservar las ediciones
        const mergedSnap = (disp.reportesSnapshot as EmployeeReport[]).map(snapRep => {
          const normTarget = normalizeEmployeeId(snapRep.empleado.id);
          const currentRep =
            selectedWeek === disp.semanaPeriodo
              ? reportes.find(r => normalizeEmployeeId(r.empleado.id) === normTarget)
              : undefined;
          if (!currentRep) return snapRep;

          const diasMerged = snapRep.dias.map(sd => {
            const cd = currentRep.dias.find(d => d.isoDate === sd.isoDate);
            const useCurrent =
              cd &&
              (cd.modificadoPorSupervisor ||
                Boolean(cd.notaSupervisorDia) ||
                cd.horasExtrasAutorizadas !== undefined ||
                Boolean(cd.formatoSubidoNombre));
            return useCurrent ? cd : sd;
          });

          return {
            ...snapRep,
            dias: diasMerged,
          };
        });

        const syncedSnap = sincronizarReportesConHorarios(
          mergedSnap,
          horarios,
          asignaciones,
          empleadosDB,
          vacacionesDB,
          {
            jornadaBase: config.jornadaBase,
            modoLectura: config.modoLectura,
            minutosRebote: config.minutosRebote,
            overtimeRules: config.overtimeRules,
          }
        );

        setReportes(syncedSnap);
        setResumen(recomputeSummaryFromReports(syncedSnap));
      } else if (
        Object.keys(empleadosDB).length > 0 &&
        Object.keys(eventosDB).length > 0 &&
        disp.semanaPeriodo &&
        disp.semanaPeriodo.includes('|')
      ) {
        const [startISO, endISO] = disp.semanaPeriodo.split('|');
        const { reportes: calculados, resumen: sum } = generarReporteAsistencia(
          Object.values(empleadosDB),
          eventosDB,
          vacacionesDB,
          horarios,
          startISO,
          endISO,
          {
            jornadaBase: config.jornadaBase,
            modoLectura: config.modoLectura,
            minutosRebote: config.minutosRebote,
            overtimeRules: config.overtimeRules,
          }
        );
        setReportes(calculados);
        setResumen(sum);
      }

      setDispersionMode(disp.pendienteDispersar ? 'new' : 'existing');
      setPortalTab('nomina');
      setStatusMessage(
        `✓ ${disp.pendienteDispersar ? 'Auditando borrador pendiente de dispersar' : 'Consultando nómina dispersada'}: Semana ${disp.semanaNumero} (${disp.semanaPeriodo.replace(
          '|',
          ' al '
        )})`
      );
      setStatusType('info');
    },
    [empleadosDB, eventosDB, vacacionesDB, horarios, config, recomputeSummaryFromReports]
  );

  // Iniciar o continuar una nueva dispersión de nómina
  const handleStartNewPayroll = useCallback((clearCurrentReport = false) => {
    if (clearCurrentReport) {
      setReportes([]);
      setResumen(null);
      setSelectedSupervisor('');
      StorageService.clearReportesState();
      setStatusMessage('Listo para cargar archivos o seleccionar periodo para una nueva dispersión.');
      setStatusType('info');
    }
    setDispersionMode('new');
  }, []);

  // Ruta pública móvil de 1 toque para Check-in de Promotores en Campo (desde enlace WhatsApp)
  if (mobileCheckinToken) {
    return (
      <React.Suspense
        fallback={
          <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center text-sm font-bold">
            Cargando checador móvil CemenQtime...
          </div>
        }
      >
        <MobileFieldCheckinPage token={mobileCheckinToken} />
      </React.Suspense>
    );
  }

  // Si el usuario no ha iniciado sesión, mostrar el Módulo de Login
  if (!isAuthenticated) {
    return (
      <>
        {sessionClosedNotice && (
          <div className="ground-inverse fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-md w-[92vw] px-4 py-3 rounded-xl bg-[#141722]/95 border border-amber-400/50 backdrop-blur-xl text-amber-100 text-xs font-semibold flex items-center justify-between gap-3 shadow-2xl">
            <span>⏱ {sessionClosedNotice}</span>
            <button
              type="button"
              onClick={() => setSessionClosedNotice(null)}
              className="text-amber-200 hover:text-white font-bold cursor-pointer"
            >
              ×
            </button>
          </div>
        )}
        <LoginView
          users={portalUsers}
          onLoginSuccess={(u) => {
            setSessionClosedNotice(null);
            handleLoginSuccess(u);
          }}
          onResetUserPassword={handleResetUserPassword}
          theme={config.theme}
          onToggleTheme={handleToggleTheme}
        />
      </>
    );
  }

  // Si el usuario ingresó por primera vez con contraseña temporal de invitación, exigir cambio de clave
  if (currentUser?.mustChangePassword) {
    return (
      <ForcePasswordChangeModal
        user={currentUser}
        onPasswordChanged={(updated) => {
          setPortalUsers(prev => prev.map(u => (u.id === updated.id ? { ...u, ...updated } : u)));
          showToast('Contraseña personal guardada. Ahora configura tu código OTP para continuar.', 'success');
        }}
        onLogout={handleLogout}
      />
    );
  }

  // OTP (2FA) obligatorio para TODOS los usuarios del sistema
  if (currentUser && !currentUser.twoFactorEnabled) {
    return (
      <ForceTwoFactorSetupModal
        user={currentUser}
        onCompleted={(updated) => {
          setPortalUsers(prev => prev.map(u => (u.id === updated.id ? { ...u, ...updated, twoFactorEnabled: true } : u)));
          showToast('Verificación en dos pasos (OTP) activada correctamente.', 'success', 'Cuenta Protegida');
        }}
        onLogout={handleLogout}
      />
    );
  }

  // Selector de rol al iniciar sesión para usuarios con múltiples roles asignados
  const currentUserRoles = currentUser ? getUserRoles(currentUser) : [];
  if (currentUser && pendingRoleSelection && currentUserRoles.length > 1) {
    return (
      <RolePickerModal
        user={currentUser}
        availableRoles={currentUserRoles}
        onSelectRole={handleSelectSessionRole}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-screen bg-[#171821] text-slate-100 flex font-sans transition-colors">
      {idleWarningSec !== null && !isSessionLocked && (
        <div className="ground-inverse fixed bottom-4 right-4 z-[95] px-4 py-2.5 rounded-xl bg-[#141722]/95 border border-amber-400/50 backdrop-blur-xl text-amber-100 text-xs font-bold shadow-2xl flex items-center gap-2">
          <span>⏱ Pausa por inactividad en {idleWarningSec}s — mueve el mouse para continuar</span>
        </div>
      )}

      {isSessionLocked && (
        <div
          className="ground-inverse fixed inset-0 z-[200] bg-black/65 backdrop-blur-md flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-lock-title"
        >
          <form
            onSubmit={handleUnlockSession}
            className="w-full max-w-md rounded-2xl bg-[#181B26] border border-white/[0.12] shadow-2xl p-6 space-y-5 text-slate-100"
          >
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[11px] font-bold uppercase tracking-wider">
                <span>Sesión pausada por inactividad</span>
              </div>
              <h2 id="session-lock-title" className="text-lg font-bold text-white">
                ¿Quieres seguir dentro de la página?
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Tu trabajo sigue intacto en pantalla. Confirma la contraseña de{' '}
                <strong className="text-slate-200">{currentUser?.name || currentUser?.username}</strong>{' '}
                para continuar donde te quedaste.
              </p>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="session-unlock-password"
                className="block text-[11px] font-bold uppercase tracking-wider text-slate-400"
              >
                Contraseña de confirmación
              </label>
              <input
                id="session-unlock-password"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={unlockPassword}
                onChange={(e) => {
                  setUnlockPassword(e.target.value);
                  if (unlockError) setUnlockError(null);
                }}
                placeholder="Ingresa tu contraseña"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0F111A] border border-white/[0.12] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-teal-400"
              />
              {unlockError && (
                <p className="text-xs font-semibold text-rose-400">{unlockError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={isUnlockingSession}
                onClick={() => {
                  setIsSessionLocked(false);
                  setUnlockPassword('');
                  setUnlockError(null);
                  handleLogout();
                }}
                className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cerrar sesión
              </button>
              <button
                type="submit"
                disabled={isUnlockingSession}
                className="px-4 py-2.5 rounded-xl bg-teal-400 hover:bg-teal-300 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isUnlockingSession ? 'Verificando...' : 'Continuar en la sesión'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Barra Lateral de Navegación Inspirada en el Dashboard */}
      <SidebarNav
        userRole={currentUser.role}
        currentUser={currentUser}
        activeTab={portalTab}
        onTabChange={handleNavigatePortalTab}
        pendingIncidentsCount={pendingIncidentsCount}
        pendingReleasesCount={pendingReleasesCount}
        pendingEvaluationsCount={pendingEvaluationsCount}
        onlineUsersCount={onlineUsersCount}
        onOpenSchedules={() => setIsSchedulesOpen(true)}
        onOpenAssign={() => setIsAssignOpen(true)}
        onOpenRawPunches={() => setIsRawPunchesOpen(true)}
        onOpenOvertimeConfig={() => setIsOvertimeConfigOpen(true)}
        onOpenSettings={() => setIsConfigOpen(true)}
        onDownloadPortable={handleDownloadPortable}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
        onLogout={handleLogout}
        hasEmployees={Object.keys(empleadosDB).length > 0}
        hasEvents={Object.keys(eventosDB).length > 0}
        mobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Encabezado Superior Unificado (Sin barras duplicadas de pestañas u opciones) */}
        <UserSessionBar
          currentUser={currentUser}
          allUsers={portalUsers}
          onSwitchUser={handleSwitchUser}
          onLogout={handleLogout}
          activeTab={portalTab}
          onTabChange={handleNavigatePortalTab}
          pendingIncidentsCount={pendingIncidentsCount}
          pendingReleasesCount={pendingReleasesCount}
          notifications={notifications}
          modificationLogs={modificationLogs}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          statusMessage={statusMessage}
          statusType={statusType}
          theme={config.theme}
          onToggleTheme={handleToggleTheme}
          onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
        />

        {/* Contenido principal con transición animada entre módulos del portal + Suspense Code-Splitting */}
        <main className="flex-1 max-w-[1600px] mx-auto w-full px-3 sm:px-5 lg:px-6 py-5 sm:py-6 overflow-x-hidden">
          <React.Suspense
            fallback={
              <div className="space-y-5 py-2" aria-label="Cargando módulo">
                <div className="h-16 rounded-2xl border border-white/[0.06] bg-[#21222D] p-4 flex items-center justify-between">
                  <div className="space-y-2 w-1/3">
                    <div className="h-4 w-48 rounded-lg skeleton-shimmer" />
                    <div className="h-2.5 w-32 rounded-lg skeleton-shimmer" />
                  </div>
                  <div className="h-8 w-28 rounded-xl skeleton-shimmer" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {[0, 1, 2, 3].map(i => (
                    <div key={i} className="h-24 rounded-2xl border border-white/[0.06] bg-[#21222D] p-4 space-y-3">
                      <div className="h-3 w-24 rounded skeleton-shimmer" />
                      <div className="h-7 w-20 rounded-lg skeleton-shimmer" />
                    </div>
                  ))}
                </div>
                <div className="rounded-2xl border border-white/[0.06] bg-[#21222D] p-5 space-y-3">
                  {[0, 1, 2, 3, 4].map(i => (
                    <div key={i} className="h-10 w-full rounded-xl skeleton-shimmer" />
                  ))}
                </div>
              </div>
            }
          >
          <AnimatePresence mode="wait">
            <motion.div
              key={portalTab}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            >
              {/* VISTA 0: PANEL DE INICIO Y BIENVENIDA */}
              {portalTab === 'inicio' && (
                <WelcomeDashboard
                  currentUser={currentUser}
                  selectedWeek={selectedWeek}
                  currentWeekNumber={currentWeekNumber}
                  reportesCount={reportes.length}
                  hasEmployees={Object.keys(empleadosDB).length > 0}
                  hasEvents={Object.keys(eventosDB).length > 0}
                  onNavigateTab={handleNavigatePortalTab}
                  pendingIncidentsCount={pendingIncidentsCount}
                  pendingReleasesCount={pendingReleasesCount}
                  isPayrollReleased={isPayrollReleased}
                  supervisorPendingOvertimeCount={supervisorTeamStats.pendingOvertimeCount}
                  supervisorPendingMissingPunchCount={supervisorTeamStats.pendingMissingPunchCount}
                  supervisorTotalPendingTasks={
                    (supervisorTeamStats.pendingOvertimeCount || 0) +
                    (supervisorTeamStats.pendingMissingPunchCount || 0) +
                    (supervisorTeamStats.alertasCount || 0)
                  }
                  assignedSupervisorList={allowedSupervisors[0] || currentUser.supervisorName}
                  onOpenSchedules={() => setIsSchedulesOpen(true)}
                  onOpenAssign={() => setIsAssignOpen(true)}
                  activeDispersal={currentWeekDispersalObj}
                  horasLimiteLiberacion={config.horasLimiteLiberacion}
                />
              )}

              {/* MÓDULO THE OFFICE — MONITOREO PIXEL ART EN VIVO (EXCLUSIVO ADMINISTRADOR GENERAL) */}
              {portalTab === 'oficina_live' &&
                (currentUser.role === 'admin' || currentUser.id === 'user_admin') && (
                  <PixelOfficeMonitorView
                    currentUser={currentUser}
                    users={portalUsers}
                    livePresence={livePresence}
                    activityFeed={liveActivityFeed}
                    onRefreshPresence={fetchLivePresence}
                    onSendAdminPing={handleSendAdminPing}
                  />
                )}

              {/* MÓDULO OFICIAL: CHECADOR WHATSAPP EN CAMPO (ADMIN / RH) */}
              {portalTab === 'checador_whatsapp' &&
                (currentUser.role === 'admin' || currentUser.role === 'rh' || currentUser.id === 'user_admin') && (
                  <WhatsAppCheckinPilotView
                    empleadosDB={empleadosDB}
                    records={fieldCheckins}
                    onRefreshRecords={fetchFieldCheckins}
                    onInjectRecordToEvents={handleInjectFieldCheckinToEvents}
                    onShowToast={(msg, type = 'info') => showToast(msg, type)}
                  />
                )}

              {/* MÓDULO PARA TRABAJAR LISTAS (Cualquier usuario con el acceso 'trabajar_listas' habilitado) */}
              {portalTab === 'trabajar_listas' &&
                userHasModuleAccess(currentUser, 'trabajar_listas') && (
                  <SupervisorWorkspaceView
                    currentUser={currentUser}
                    availableSupervisorLists={workListSupervisors}
                    dispersals={dispersals}
                    releases={releases}
                    notifications={notifications}
                    onMarkNotificationRead={handleMarkNotificationRead}
                    assignedEmployees={(() => {
                      const normSup = (v: unknown) =>
                        String(v || '')
                          .trim()
                          .normalize('NFD')
                          .replace(/[\u0300-\u036f]/g, '')
                          .replace(/[^a-zA-Z0-9\s]/g, ' ')
                          .replace(/\s+/g, ' ')
                          .trim()
                          .toUpperCase();
                      const tokSup = (v: unknown) => {
                        const t = normSup(v).split(' ').filter(Boolean);
                        return t.length >= 2 ? t.sort().join(' ') : '';
                      };
                      const allowedNorm = new Set(workListSupervisors.map(normSup).filter(Boolean));
                      const allowedTok = new Set(workListSupervisors.map(tokSup).filter(Boolean));
                      const matchesSupName = (val: unknown) => {
                        const k = normSup(val);
                        if (!k) return false;
                        if (allowedNorm.has(k)) return true;
                        const tk = tokSup(val);
                        return Boolean(tk) && allowedTok.has(tk);
                      };
                      const activeAll = Object.values(empleadosDB).filter(e => isEmployeeActive(e));
                      const matched = activeAll.filter(e => {
                        if (currentUser.id && e.supervisorUserId === currentUser.id) return true;
                        return matchesSupName(e.jefe) || matchesSupName((e as any).supervisor);
                      });
                      // Para supervisores no-admin, el servidor ya aisló empleadosDB a solo su equipo
                      if (
                        matched.length === 0 &&
                        currentUser.role !== 'admin' &&
                        currentUser.role !== 'rh' &&
                        activeAll.length > 0
                      ) {
                        return activeAll;
                      }
                      return matched;
                    })()}
                    weeklyReports={
                      isCurrentWeekDispersed || userHasModuleAccess(currentUser, 'nomina')
                        ? (() => {
                            const normSup = (v: unknown) =>
                              String(v || '')
                                .trim()
                                .normalize('NFD')
                                .replace(/[\u0300-\u036f]/g, '')
                                .replace(/[^a-zA-Z0-9\s]/g, ' ')
                                .replace(/\s+/g, ' ')
                                .trim()
                                .toUpperCase();
                            const tokSup = (v: unknown) => {
                              const t = normSup(v).split(' ').filter(Boolean);
                              return t.length >= 2 ? t.sort().join(' ') : '';
                            };
                            const allowedNorm = new Set(workListSupervisors.map(normSup).filter(Boolean));
                            const allowedTok = new Set(workListSupervisors.map(tokSup).filter(Boolean));
                            const matchesSupName = (val: unknown) => {
                              const k = normSup(val);
                              if (!k) return false;
                              if (allowedNorm.has(k)) return true;
                              const tk = tokSup(val);
                              return Boolean(tk) && allowedTok.has(tk);
                            };
                            const activeReportsAll = activeReportesOrSnapshot.filter(r => {
                              const normId = normalizeEmployeeId(r.empleado.id) || r.empleado.id;
                              const dbEmp = empleadosDB[normId] || empleadosDB[r.empleado.id];
                              if (dbEmp && !isEmployeeActive(dbEmp)) return false;
                              return isEmployeeActive(r.empleado);
                            });
                            const matched = activeReportsAll.filter(r => {
                              const normId = normalizeEmployeeId(r.empleado.id) || r.empleado.id;
                              const dbEmp = empleadosDB[normId] || empleadosDB[r.empleado.id];
                              if (
                                currentUser.id &&
                                (r.empleado.supervisorUserId === currentUser.id ||
                                  dbEmp?.supervisorUserId === currentUser.id)
                              ) {
                                return true;
                              }
                              return (
                                matchesSupName(r.empleado.jefe) ||
                                matchesSupName(dbEmp?.jefe) ||
                                matchesSupName((r.empleado as any).supervisor)
                              );
                            });
                            if (
                              matched.length === 0 &&
                              currentUser.role !== 'admin' &&
                              currentUser.role !== 'rh' &&
                              activeReportsAll.length > 0
                            ) {
                              return activeReportsAll;
                            }
                            return matched;
                          })()
                        : []
                    }
                    incidents={incidents}
                    horarios={horarios}
                    currentWeekNumber={currentWeekDispersalObj?.semanaNumero ?? currentWeekNumber}
                    currentWeekPeriod={currentWeekDispersalObj?.semanaPeriodo || selectedWeek}
                    horasLimiteLiberacion={config.horasLimiteLiberacion}
                    onDownloadProcessedExcel={handleDownloadSupervisorExcel}
                    onLiberarNomina={handleSupervisorLiberarNomina}
                    onOpenNewIncidentModal={handleOpenIncidentModalForEmp}
                    onUpdateDayIncidence={handleUpdateDayIncidence}
                    onUpdateDayTimes={handleUpdateDayTimes}
                    onUpdateDayNote={handleUpdateDayNote}
                    onResolveMissingPunchDay={handleResolveMissingPunchDay}
                    onQuickConfirmFalta={handleQuickConfirmFalta}
                    onToggleOvertimeApproval={handleToggleOvertimeApproval}
                    onReportLiveAction={(action, supList) =>
                      reportUserPresence('working', action, true, supList)
                    }
                  />
                )}

              {/* MÓDULO DE PADRÓN PERMANENTE DE EMPLEADOS Y LISTAS (Soporte Multi-Empresa) */}
              {portalTab === 'empleados' &&
                (userHasModuleAccess(currentUser, 'empleados') ||
                  userHasModuleAccess(currentUser, 'nomina')) && (
                  <EmployeesDirectoryView
                    empleadosDB={empleadosDB}
                    horarios={horarios}
                    portalUsers={portalUsers}
                    departmentsCatalog={departmentsCatalog}
                    isLoadingEmployees={isLoadingEmployees}
                    onLoadEmployeesFile={handleLoadEmployees}
                    onImportKardexEmployees={handleImportKardexEmployees}
                    onUpsertEmployee={handleUpsertEmployee}
                    onBulkUpdateEmployees={handleBulkUpdateEmployees}
                    onDeleteEmployee={handleDeleteEmployee}
                    onRenameSupervisorList={handleRenameSupervisorList}
                    onDeleteSupervisorLists={handleDeleteSupervisorLists}
                    onAssignListDelegation={handleAssignListDelegation}
                  />
                )}

              {/* MÓDULO DE CATÁLOGO DE DEPARTAMENTOS Y GERENCIAS */}
              {portalTab === 'departamentos' &&
                (userHasModuleAccess(currentUser, 'departamentos') ||
                  userHasModuleAccess(currentUser, 'empleados')) && (
                  <DepartmentsCatalogView
                    departments={departmentsCatalog}
                    portalUsers={portalUsers}
                    empleadosDB={empleadosDB}
                    onSaveDepartments={handleSaveDepartmentsCatalog}
                    onNavigateToUsers={
                      userHasAnyAdminPanelAccess(currentUser)
                        ? () => setPortalTab('usuarios')
                        : undefined
                    }
                    onShowToast={(msg, type = 'info') => showToast(msg, type)}
                  />
                )}

              {/* MÓDULO DE CENTRO DE RELOJES CHECADORES ZKTECO */}
              {portalTab === 'checadores' &&
                (userHasModuleAccess(currentUser, 'checadores') ||
                  userHasModuleAccess(currentUser, 'nomina')) && (
                  <BiometricDevicesView
                    selectedWeek={selectedWeek}
                    currentWeekNumber={currentWeekNumber}
                    onImportBiometricEvents={(incomingEventsDB, meta) => {
                      const merged: EventsDB = { ...eventosDB };
                      Object.entries(incomingEventsDB).forEach(([empId, datesMap]) => {
                        const prevEmp = merged[empId] ? { ...merged[empId] } : {};
                        Object.entries(datesMap).forEach(([isoDate, dayStore]) => {
                          const existingDay = prevEmp[isoDate];
                          if (!existingDay) {
                            prevEmp[isoDate] = dayStore;
                          } else {
                            const existingHours = new Set(
                              (existingDay.registrosCrudos || []).map(r => r.hora)
                            );
                            const newCrudos = (dayStore.registrosCrudos || []).filter(
                              r => !existingHours.has(r.hora)
                            );
                            const mergedCrudos = [
                              ...(existingDay.registrosCrudos || []),
                              ...newCrudos,
                            ].sort((a, b) => a.hora.localeCompare(b.hora));
                            const mergedEntradas = { ...(existingDay.entradas || {}) };
                            const mergedSalidas = { ...(existingDay.salidas || {}) };
                            newCrudos.forEach(item => {
                              if (item.codigo === 'SNT') {
                                mergedSalidas.SNT = [...(mergedSalidas.SNT || []), item.hora];
                              } else {
                                mergedEntradas.ENT = [...(mergedEntradas.ENT || []), item.hora];
                              }
                            });
                            prevEmp[isoDate] = {
                              ...existingDay,
                              entradas: mergedEntradas,
                              salidas: mergedSalidas,
                              registrosCrudos: mergedCrudos,
                              todas: Array.from(
                                new Set([...(existingDay.todas || []), ...(dayStore.todas || [])])
                              ).sort((a, b) => a.localeCompare(b)),
                            };
                          }
                        });
                        merged[empId] = prevEmp;
                      });

                      const reconsolidado = consolidarEventosConHorarios(
                        merged,
                        empleadosDB,
                        horarios,
                        {
                          modoLectura: config.modoLectura,
                          minutosRebote: config.minutosRebote,
                        }
                      );
                      setEventosDB(reconsolidado);
                      PortalService.pushToServer({ eventosDB: reconsolidado });
                      showToast(
                        `${meta.matchedCount} checadas de ${meta.employeesCount} colaborador(es) cargadas directo desde ZKTeco (${meta.rangeLabel}).`,
                        'success'
                      );
                      if (userHasModuleAccess(currentUser, 'nomina')) {
                        setDispersionMode('new');
                        setPortalTab('nomina');
                      }
                    }}
                    onShowToast={(msg, type = 'info') => showToast(msg, type)}
                  />
                )}

              {/* MÓDULO DE CONSULTA DE ASISTENCIAS (ZKTeco + WhatsApp + Horario Programado) */}
              {portalTab === 'consulta_asistencias' &&
                (userHasModuleAccess(currentUser, 'consulta_asistencias') ||
                  userHasModuleAccess(currentUser, 'nomina') ||
                  userHasModuleAccess(currentUser, 'empleados')) && (
                  <AttendanceLookupView
                    empleadosDB={empleadosDB}
                    eventosDB={eventosDB}
                    horarios={horarios}
                    asignaciones={asignaciones}
                    fieldCheckins={fieldCheckins}
                    selectedWeek={selectedWeek}
                    currentWeekNumber={currentWeekNumber}
                    toleranciaMin={10}
                    canAddManualPunch={
                      currentUser.role === 'admin' || currentUser.role === 'rh'
                    }
                    onManualPunchAdded={({ employeeId, date, time, tipo, motivo, addedBy }) => {
                      const normId = normalizeEmployeeId(employeeId) || employeeId;
                      const codigo = tipo === 'salida' ? 'SNT' : 'ENT';
                      const descripcion = `Checada Manual · ${addedBy || currentUser.name}${motivo ? ` (${motivo})` : ''}`;

                      // 1. Inyectar de inmediato en eventosDB para que quede disponible en cálculo de nómina
                      setEventosDB(prev => {
                        const empDates = { ...(prev[normId] || {}) };
                        const existingDay = empDates[date] || {
                          entradas: {},
                          salidas: {},
                          rstHoras: [],
                          registrosCrudos: [],
                          isRST: false,
                          ret: false,
                          todas: [],
                        };
                        const nextCrudos = [
                          ...(existingDay.registrosCrudos || []).filter(r => r.hora.slice(0, 5) !== time),
                          { hora: time, codigo, descripcion },
                        ].sort((a, b) => a.hora.localeCompare(b.hora));
                        const nextTodas = Array.from(
                          new Set([...(existingDay.todas || []), time])
                        ).sort();
                        empDates[date] = {
                          ...existingDay,
                          entradas:
                            tipo === 'entrada'
                              ? {
                                  ...existingDay.entradas,
                                  ENT: Array.from(new Set([...(existingDay.entradas?.ENT || []), time])).sort(),
                                }
                              : existingDay.entradas,
                          salidas:
                            tipo === 'salida'
                              ? {
                                  ...existingDay.salidas,
                                  SNT: Array.from(new Set([...(existingDay.salidas?.SNT || []), time])).sort(),
                                }
                              : existingDay.salidas,
                          registrosCrudos: nextCrudos,
                          todas: nextTodas,
                        };
                        return { ...prev, [normId]: empDates };
                      });

                      // 2. Reflejar automáticamente en la nómina activa si el empleado y fecha están en reportes
                      const activeRep = reportes.find(
                        r => (normalizeEmployeeId(r.empleado.id) || r.empleado.id) === normId
                      );
                      const activeDay = activeRep?.dias.find(d => d.isoDate === date);
                      if (activeRep && activeDay) {
                        const curEnt = activeDay.entrada && activeDay.entrada !== '--:--' ? activeDay.entrada : '';
                        const curSal = activeDay.salida && activeDay.salida !== '--:--' ? activeDay.salida : '';
                        const nextEnt = tipo === 'entrada' ? time : curEnt;
                        const nextSal = tipo === 'salida' ? time : curSal;
                        handleUpdateDayTimes(normId, date, nextEnt, nextSal);
                      }
                    }}
                    onRefreshFieldCheckins={fetchFieldCheckins}
                    onUploadHistoricalEvents={handleLoadEvents}
                    isUploadingEvents={isLoadingEvents}
                    onShowToast={(msg, type = 'info') => showToast(msg, type)}
                  />
                )}

              {/* MÓDULO DE DISPERSIÓN Y CÁLCULO DE NÓMINA (Cualquier usuario con el acceso 'nomina' habilitado) */}
              {portalTab === 'nomina' && userHasModuleAccess(currentUser, 'nomina') && (
                <>
                  {/* Selector de Entrada (Nueva Dispersión vs Trabajar Dispersada) + Barra Superior de Regreso */}
                  <DispersionModeSelector
                    mode={dispersionMode}
                    onSelectMode={setDispersionMode}
                    dispersals={dispersals}
                    releases={releases}
                    currentWeekNumber={currentWeekNumber}
                    currentWeekPeriod={selectedWeek}
                    reportesCount={reportes.length}
                    hasEmployees={Object.keys(empleadosDB).length > 0}
                    hasEvents={Object.keys(eventosDB).length > 0}
                    onOpenDispersedPayroll={handleOpenDispersedPayroll}
                    onStartNewPayroll={handleStartNewPayroll}
                    onNavigateToSemaforo={(disp) => {
                      if (disp?.semanaPeriodo) {
                        setSelectedWeek(disp.semanaPeriodo);
                      }
                      setPortalTab('semaforo');
                    }}
                    onToggleClosePayroll={handleToggleClosePayroll}
                    onCancelAndDeletePayroll={(opts = {}) =>
                      handleCancelDispersal(
                        opts.semanaNumero ?? currentWeekNumber,
                        undefined,
                        opts.motivo,
                        opts.semanaPeriodo
                      )
                    }
                  />

                  <AnimatePresence mode="wait">
                    {dispersionMode !== 'prompt' && (
                      <motion.div
                        key={`disp-workspace-${dispersionMode}`}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                      >
                        {/* Panel de Estadísticas superiores */}
                        {activeSummary && (
                          <StatsPanel summary={activeSummary} reports={filteredReports} />
                        )}

                        {/* Resumen Ejecutivo (Listas y Estado de Dispersión + Pendientes y Límite de Tiempo + Incidencias) */}
                        {activeSummary && (
                          <ExecutiveSummary
                            summary={activeSummary}
                            reports={reportes}
                            selectedSupervisor={selectedSupervisor}
                            onSelectSupervisor={setSelectedSupervisor}
                            dispersals={dispersals}
                            releases={releases}
                            supervisors={supervisorsList}
                            semanaNumero={currentWeekNumber}
                            semanaPeriodo={selectedWeek}
                            onNavigateToMonitor={() => setPortalTab('semaforo')}
                          />
                        )}

                        {/* Panel de Carga de Archivos (Exclusivo RH / Nóminas) */}
                        <FileDropzoneSection
                          onLoadEmployees={handleLoadEmployees}
                          onLoadEvents={handleLoadEvents}
                          onLoadVacations={handleLoadVacations}
                          isLoadingEmployees={isLoadingEmployees}
                          isLoadingEvents={isLoadingEvents}
                          isLoadingVacations={isLoadingVacations}
                          employeesCount={Object.keys(empleadosDB).length}
                          eventsCount={Object.keys(eventosDB).length}
                          vacationsCount={Object.keys(vacacionesDB).length}
                          savedEmployeesInfo={savedEmployeesInfo}
                          onUseSavedEmployees={handleUseSavedEmployees}
                          onClearSavedEmployees={handleClearSavedEmployees}
                          onOpenEmployeesModule={() => setPortalTab('empleados')}
                        />

                        {/* Barra de Controles, Búsqueda y Filtros */}
                        <ControlsBar
                          payrollWeeks={payrollWeeks}
                          selectedWeek={selectedWeek}
                          onSelectWeek={setSelectedWeek}
                          selectedYear={selectedYear}
                          onSelectYear={handleSelectYear}
                          supervisors={allowedSupervisors}
                          selectedSupervisor={selectedSupervisor}
                          onSelectSupervisor={setSelectedSupervisor}
                          companies={companiesList}
                          selectedCompany={selectedCompany}
                          onSelectCompany={setSelectedCompany}
                          employeesWithEventsCount={employeesWithEventsInWeekCount}
                          readingMode={config.modoLectura}
                          onReadingModeChange={handleReadingModeChange}
                          searchQuery={searchQuery}
                          onSearchChange={setSearchQuery}
                          emailDestino={emailDestino}
                          onEmailChange={setEmailDestino}
                          onGenerateReport={handleGenerateReport}
                          onDisperseAllPayroll={() => handleDisperseWeek(currentWeekNumber, selectedWeek, undefined, supervisorsList, true)}
                          onDisperseActiveList={() => handleDisperseWeek(currentWeekNumber, selectedWeek, undefined, activeListSupervisors, true)}
                          activeListSupervisorLabel={activeListSupervisorLabel}
                          isActiveListDispersed={isActiveListDispersed}
                          dispersedSupervisorsCount={dispersedSupervisorsCount}
                          onExportExcel={handleExportExcel}
                          onExportAllExcel={handleExportAllExcel}
                          onSendEmail={handleSendEmail}
                          onPrint={handlePrint}
                          canGenerate={Object.keys(empleadosDB).length > 0 && Boolean(selectedWeek)}
                          canDisperse={reportes.length > 0}
                          isWeekDispersed={isCurrentWeekDispersed}
                          canExport={filteredReports.length > 0}
                          canExportAll={reportes.length > 0}
                          isGenerating={isGenerating}
                          isExporting={isExporting}
                          isExportingAll={isExportingAll}
                          isSupervisor={false}
                          onReleasePayroll={() => setIsReleaseModalOpen(true)}
                          isPayrollReleased={isPayrollReleased}
                          releaseTooltip="Módulo exclusivo de revisión global de nóminas"
                          overtimeRules={config.overtimeRules}
                          onOpenOvertimeConfig={() => setIsOvertimeConfigOpen(true)}
                        />

                        {/* Tabla de Asistencia y Empleados */}
                        <AttendanceTable
                          reports={filteredReports}
                          onUpdateDayIncidence={handleUpdateDayIncidence}
                          onUpdateDayTimes={handleUpdateDayTimes}
                          onUpdateDayNote={handleUpdateDayNote}
                          onOpenFormatAssistant={(employee, day, mode) =>
                            setGlobalFormatModalTarget({ employee, day, mode })
                          }
                          onQuickConfirmFalta={handleQuickConfirmFalta}
                          horarios={horarios}
                          onAssignSchedule={handleAssignIndividual}
                          filteredCount={reportes.length}
                          onToggleOvertimeApproval={handleToggleOvertimeApproval}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              )}

              {portalTab === 'semaforo' && (
                <RHPayrollMonitorView
                  supervisors={supervisorsList}
                  users={portalUsers}
                  releases={releases}
                  dispersals={dispersals}
                  empleados={reportes.map(r => {
                    const normId = normalizeEmployeeId(r.empleado.id) || r.empleado.id;
                    return {
                      id: r.empleado.id,
                      nombre: r.empleado.nombre,
                      supervisor: r.empleado.jefe,
                      empresa: r.empleado.empresa || empleadosDB[normId]?.empresa,
                      totalHorasNormales: r.totalNormal,
                      totalHorasExtras: r.totalExtra,
                      asistencias: r.asistencias,
                      faltas: r.faltas,
                      retardos: r.retardos,
                      checadasHuerfanas: r.dias.filter(d => d.huerfana).length,
                      alertas: r.dias.filter(d => d.advertencia).map(d => d.advertencia || ''),
                      dias: r.dias
                    };
                  })}
                  semanaPeriodo={selectedWeek}
                  semanaNumero={currentWeekNumber}
                  currentUser={currentUser}
                  defaultHorasLimite={config.horasLimiteLiberacion}
                  onDownloadExcel={handleDownloadSupervisorExcel}
                  onInspectSupervisor={(sup) => {
                    setSelectedSupervisor(sup);
                    setDispersionMode('existing');
                    setPortalTab('nomina');
                  }}
                  onDisperseWeek={handleDisperseWeek}
                  onCancelDispersal={handleCancelDispersal}
                  onDownloadSupervisorReturnedExcel={handleDownloadSupervisorReturnedExcel}
                  onOpenContpaqiModule={() => setPortalTab('contpaqi')}
                  onSelectWeekPeriod={(periodo) => setSelectedWeek(periodo)}
                  onNavigateToNomina={() => {
                    setDispersionMode('prompt');
                    setPortalTab('nomina');
                  }}
                />
              )}

              {portalTab === 'contpaqi' && userHasModuleAccess(currentUser, 'contpaqi') && (
                <ContpaqiExportView
                  reports={reportes}
                  releases={releases}
                  supervisors={supervisorsList}
                  weekNumber={currentWeekNumber}
                  weekPeriod={selectedWeek}
                  companies={companiesList}
                  selectedCompany={selectedCompany}
                  onSelectCompany={setSelectedCompany}
                />
              )}

              {portalTab === 'incidencias' && userHasModuleAccess(currentUser, 'incidencias') && (
                <IncidentsManagementView
                  currentUser={currentUser}
                  incidents={incidents}
                  onOpenNewModal={() => handleOpenIncidentModalForEmp(undefined)}
                  onApproveIncident={handleApproveIncident}
                  onRejectIncident={handleRejectIncident}
                  onOpenAssignSchedules={() => setIsAssignOpen(true)}
                />
              )}

              {portalTab === 'evaluaciones' &&
                (userHasModuleAccess(currentUser, 'evaluaciones') ||
                  userHasModuleAccess(currentUser, 'evaluaciones_admin') ||
                  userHasModuleAccess(currentUser, 'calibracion')) && (
                <EvaluationsModuleView
                  currentUser={currentUser}
                  empleadosDB={empleadosDB}
                  campaigns={evaluationCampaigns}
                  records={evaluationRecords}
                  departmentsCatalog={departmentsCatalog}
                  portalUsers={portalUsers}
                  onSaveBundle={(nextCampaigns, nextRecords) => {
                    setEvaluationCampaigns(nextCampaigns);
                    setEvaluationRecords(nextRecords);
                    PortalService.saveEvaluationsBundle(nextCampaigns, nextRecords);
                  }}
                  onShowToast={(msg, type = 'info') => showToast(msg, type)}
                />
              )}

              {portalTab === 'usuarios' && userHasAnyAdminPanelAccess(currentUser) && (
                <AdminUsersView
                  users={portalUsers}
                  empleadosDB={empleadosDB}
                  supervisorsInCatalog={supervisorsList}
                  availableGerencias={availableGerencias}
                  departmentsCatalog={departmentsCatalog}
                  onSaveDepartments={handleSaveDepartmentsCatalog}
                  onSaveUser={handleSavePortalUser}
                  onDeleteUser={handleDeletePortalUser}
                  horasLimiteLiberacion={config.horasLimiteLiberacion}
                  onSaveHorasLimiteLiberacion={handleSaveHorasLimiteLiberacion}
                  activeDispersal={currentWeekDispersalObj}
                  currentWeekNumber={currentWeekNumber}
                  currentUser={currentUser}
                  emailConfig={emailConfig}
                  onSaveEmailConfig={handleSaveEmailConfig}
                  overtimeRules={config.overtimeRules}
                  jornadaBase={config.jornadaBase}
                  onSaveOvertimeRules={handleSaveOvertimeRules}
                  onUserPatched={(updated) => {
                    setPortalUsers(prev => prev.map(u => (u.id === updated.id ? { ...u, ...updated } : u)));
                  }}
                  onShowToast={(msg, type = 'info') => showToast(msg, type)}
                />
              )}
            </motion.div>
          </AnimatePresence>
          </React.Suspense>
        </main>
      </div>

      {/* Modales Existentes */}
      <OvertimeConfigModal
        isOpen={isOvertimeConfigOpen}
        onClose={() => setIsOvertimeConfigOpen(false)}
        rules={config.overtimeRules}
        jornadaBase={config.jornadaBase}
        onSaveRules={handleSaveOvertimeRules}
      />
      <ScheduleModal
        isOpen={isSchedulesOpen}
        onClose={() => setIsSchedulesOpen(false)}
        horarios={horarios}
        onSaveHorario={handleSaveHorario}
        onDeleteHorario={handleDeleteHorario}
        assignedCountBySchedule={assignedCountBySchedule}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
        onSwitchToAssign={() => setIsAssignOpen(true)}
      />

      <AssignScheduleModal
        isOpen={isAssignOpen}
        onClose={() => setIsAssignOpen(false)}
        employees={Object.values(empleadosDB)}
        horarios={horarios}
        onAssignIndividual={handleAssignIndividual}
        onAssignBulk={handleAssignBulk}
        onSwitchToCreate={() => setIsSchedulesOpen(true)}
      />

      <RawPunchAuditModal
        isOpen={isRawPunchesOpen}
        onClose={() => setIsRawPunchesOpen(false)}
        employees={Object.values(empleadosDB)}
        eventosDB={eventosDB}
      />

      <ConfigModal
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
        config={config}
        onSaveConfig={handleSaveConfig}
        currentUser={currentUser}
        emailConfig={emailConfig}
        onSaveEmailConfig={handleSaveEmailConfig}
      />

      {/* Modales del Portal Multirrol */}
      {isNewIncidentModalOpen && (
        <NewIncidentModal
          currentUser={currentUser}
          initialEmployeeId={initialIncidentEmployeeId}
          availableEmployees={(() => {
            const normKey = (val: unknown) =>
              String(val || '')
                .trim()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[^a-zA-Z0-9\s]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .toUpperCase();

            const tokenKey = (val: unknown) => {
              const tokens = normKey(val).split(' ').filter(Boolean);
              return tokens.length >= 2 ? tokens.sort().join(' ') : '';
            };

            const byId = new Map<string, any>();

            // 1. Incluir todos los empleados activos del padrón (empleadosDB)
            Object.values(empleadosDB).forEach(emp => {
              if (!emp || !isEmployeeActive(emp)) return;
              byId.set(emp.id, {
                id: emp.id,
                nombre: emp.nombre,
                supervisor: emp.jefe || (emp as any).supervisor || '',
                empresa: emp.empresa,
                totalHorasNormales: 0,
                totalHorasExtras: 0,
                asistencias: 0,
                faltas: 0,
                retardos: 0,
                checadasHuerfanas: 0,
                alertas: [],
                dias: [],
              });
            });

            // 2. Rescatar empleados desde snapshots de dispersiones activas si aún no están en empleadosDB
            dispersals.forEach(d => {
              if (d.cancelada || !Array.isArray(d.reportesSnapshot)) return;
              d.reportesSnapshot.forEach((r: any) => {
                if (!r?.empleado || !isEmployeeActive(r.empleado)) return;
                if (byId.has(r.empleado.id)) return;
                byId.set(r.empleado.id, {
                  id: r.empleado.id,
                  nombre: r.empleado.nombre,
                  supervisor: r.empleado.jefe || '',
                  empresa: r.empleado.empresa,
                  totalHorasNormales: r.totalNormal || 0,
                  totalHorasExtras: r.totalExtra || 0,
                  asistencias: r.asistencias || 0,
                  faltas: r.faltas || 0,
                  retardos: r.retardos || 0,
                  checadasHuerfanas: Array.isArray(r.dias) ? r.dias.filter((x: any) => x.huerfana).length : 0,
                  alertas: Array.isArray(r.dias) ? r.dias.filter((x: any) => x.advertencia).map((x: any) => x.advertencia || '') : [],
                  dias: Array.isArray(r.dias) ? r.dias : [],
                });
              });
            });

            // 3. Complementar con métricas/días de reportes activos (si existen)
            reportes.forEach(r => {
              if (!r?.empleado || !isEmployeeActive(r.empleado)) return;
              byId.set(r.empleado.id, {
                id: r.empleado.id,
                nombre: r.empleado.nombre,
                supervisor: r.empleado.jefe || byId.get(r.empleado.id)?.supervisor || '',
                empresa: r.empleado.empresa || byId.get(r.empleado.id)?.empresa,
                totalHorasNormales: r.totalNormal,
                totalHorasExtras: r.totalExtra,
                asistencias: r.asistencias,
                faltas: r.faltas,
                retardos: r.retardos,
                checadasHuerfanas: r.dias.filter(d => d.huerfana).length,
                alertas: r.dias.filter(d => d.advertencia).map(d => d.advertencia || ''),
                dias: r.dias,
              });
            });

            const allMerged = Array.from(byId.values());
            if (currentUser.role !== 'supervisor') {
              return allMerged.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
            }

            const rawAllowed = [
              ...allowedSupervisors,
              ...(currentUser.assignedLists || []),
              currentUser.supervisorName || '',
              currentUser.delegatedSupervisor || '',
              currentUser.name || '',
            ];
            const allowedSet = new Set<string>(rawAllowed.map(normKey).filter(Boolean));
            const allowedTokenSet = new Set<string>(rawAllowed.map(tokenKey).filter(Boolean));

            const rawManagedDepts = Array.isArray((currentUser as any).managedDepartments)
              ? ((currentUser as any).managedDepartments as string[])
              : [];
            const managedDeptsSet = new Set<string>(rawManagedDepts.map(normKey).filter(Boolean));
            const allowedGerenciasSet = new Set<string>(
              [
                ...(Array.isArray(currentUser.assignedGerencias) ? currentUser.assignedGerencias : []),
                ...(currentUser.isGerente ? [currentUser.gerenciaNombre || '', currentUser.name || ''] : []),
              ]
                .map(normKey)
                .filter(Boolean)
            );
            departmentsCatalog.forEach(dept => {
              const gName = normKey(dept.gerenteNombre);
              if (
                (currentUser.id && String(dept.gerenteUserId || '') === String(currentUser.id)) ||
                (gName && (allowedGerenciasSet.has(gName) || allowedSet.has(gName)))
              ) {
                const dn = normKey(dept.nombre);
                if (dn) managedDeptsSet.add(dn);
              }
            });

            const scoped = allMerged.filter(e => {
              const supNorm = normKey(e.supervisor);
              if (supNorm && allowedSet.has(supNorm)) return true;
              const supTok = tokenKey(e.supervisor);
              if (supTok && allowedTokenSet.has(supTok)) return true;
              const rawEmp = empleadosDB[e.id];
              if (rawEmp) {
                if (managedDeptsSet.size > 0 && managedDeptsSet.has(normKey(rawEmp.departamento))) {
                  return true;
                }
                if (allowedGerenciasSet.size > 0 && allowedGerenciasSet.has(normKey(rawEmp.gerencia))) {
                  return true;
                }
              }
              return false;
            });

            // El servidor ya aísla empleadosDB/reportes al alcance del supervisor (LFPDPPP);
            // si el filtro local no encontró coincidencia pero hay colaboradores recibidos del servidor, mostrarlos.
            const finalList = scoped.length > 0 ? scoped : allMerged;
            return finalList.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
          })()}
          onClose={() => {
            setIsNewIncidentModalOpen(false);
            setInitialIncidentEmployeeId(undefined);
          }}
          onSubmit={handleSubmitNewIncident}
        />
      )}

      {isReleaseModalOpen && (
        <SupervisorReleaseModal
          currentUser={currentUser}
          targetSupervisor={currentSupervisorForRelease}
          semanaNumero={currentWeekNumber}
          semanaPeriodo={selectedWeek}
          empleadosCount={supervisorTeamStats.empleadosCount}
          horasNormales={supervisorTeamStats.horasNormales}
          horasExtras={supervisorTeamStats.horasExtras}
          alertasCount={supervisorTeamStats.alertasCount}
          pendingOvertimeCount={supervisorTeamStats.pendingOvertimeCount}
          pendingMissingPunchCount={supervisorTeamStats.pendingMissingPunchCount}
          onClose={() => setIsReleaseModalOpen(false)}
          onConfirmRelease={handleConfirmRelease}
        />
      )}

      {isSendEmailModalOpen && (
        <SendPayrollEmailModal
          isOpen={isSendEmailModalOpen}
          onClose={() => setIsSendEmailModalOpen(false)}
          reportes={reportes}
          supervisorsList={allowedSupervisors.length > 0 ? allowedSupervisors : supervisorsList}
          selectedSupervisor={selectedSupervisor}
          portalUsers={portalUsers}
          currentUser={currentUser}
          semanaNumero={currentWeekNumber}
          semanaPeriodo={selectedWeek}
          emailConfig={emailConfig}
          defaultCustomEmail={emailDestino || config.emailDestino}
          onSaveEmailConfig={handleSaveEmailConfig}
          onDisperseAndNotify={(targetSupervisors, customMessage) =>
            handleDisperseWeek(currentWeekNumber, selectedWeek, customMessage, targetSupervisors, false)
          }
          onAppendNotifications={(newNotifs) => {
            setNotifications((prev) => {
              const updated = [...newNotifs, ...prev];
              PortalService.saveNotifications(updated);
              return updated;
            });
          }}
          onSuccessToast={(msg, title) => showToast(msg, 'success', title)}
        />
      )}

      <DisperseByListModal
        isOpen={isDisperseByListModalOpen}
        onClose={() => setIsDisperseByListModalOpen(false)}
        currentWeekNumber={currentWeekNumber}
        selectedWeek={selectedWeek}
        disperseSendEmail={disperseSendEmail}
        onChangeDisperseSendEmail={setDisperseSendEmail}
        disperseByListMsg={disperseByListMsg}
        onChangeDisperseByListMsg={setDisperseByListMsg}
        supervisorsList={supervisorsList}
        currentWeekDispersalObj={currentWeekDispersalObj}
        portalUsers={portalUsers}
        getUserAllowedLists={getUserAllowedLists}
        empleadosDB={empleadosDB}
        onDisperseWeek={handleDisperseWeek}
      />

      {/* Modal Asistente Global de Formato de Checada / Permiso / Falta para el módulo de Nómina */}
      {globalFormatModalTarget && (
        <MissingPunchFormatModal
          employee={globalFormatModalTarget.employee}
          day={globalFormatModalTarget.day}
          initialMode={globalFormatModalTarget.mode}
          supervisorName={globalFormatModalTarget.employee.jefe || currentSupervisorForRelease || 'SUPERVISOR'}
          onClose={() => setGlobalFormatModalTarget(null)}
          onConfirmResolution={(payload) => {
            handleResolveMissingPunchDay(payload);
            setGlobalFormatModalTarget(null);
          }}
        />
      )}

      {/* Pop-up de empleados nuevos detectados al validar base de datos (sin sobrescribir existentes) */}
      <NewEmployeesDetectedModal
        isOpen={Boolean(pendingNewEmployees && pendingNewEmployees.employees.length > 0)}
        newEmployees={pendingNewEmployees?.employees || []}
        existingSupervisors={supervisorsList}
        schedules={horarios}
        sourceFileName={pendingNewEmployees?.fileName || ''}
        skippedExistingCount={pendingNewEmployees?.skippedCount || 0}
        onConfirm={handleConfirmNewEmployees}
        onClose={() => setPendingNewEmployees(null)}
      />

      {/* Modal de confirmación para Re-dispersar listas cuando RH/Admin modifica un horario o checada */}
      {pendingRedispersePrompt && (
        <div
          className="fixed inset-0 z-[190] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl bg-[#1C1F2B] border border-white/[0.12] shadow-2xl p-6 space-y-4 text-slate-100">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-bold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Cambio guardado en MySQL
                </span>
                <h3 className="text-base font-extrabold text-white mt-2">
                  ¿Re-dispersar listas actualizadas?
                </h3>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              <strong className="text-white">{pendingRedispersePrompt.reason}.</strong> Esto afecta a{' '}
              <strong className="text-[#A9DFD8]">
                {pendingRedispersePrompt.affectedSupervisors.length} lista(s)
              </strong>{' '}
              que ya estaban dispersadas en la{' '}
              <strong className="text-white">Semana {pendingRedispersePrompt.semanaNumero}</strong>:
            </p>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2.5 rounded-xl bg-black/25 border border-white/[0.06]">
              {pendingRedispersePrompt.affectedSupervisors.map(sup => (
                <span
                  key={sup}
                  className="px-2 py-0.5 rounded-md bg-[#A9DFD8]/15 text-[#A9DFD8] border border-[#A9DFD8]/25 text-[11px] font-bold"
                >
                  {sup}
                </span>
              ))}
            </div>
            <p className="text-[11px] text-slate-400">
              Si re-dispersas ahora, el supervisor recibirá inmediatamente la lista recalculada con tu cambio. Si vas a hacer más ajustes, puedes guardar y re-dispersar todo junto al terminar.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  setPendingRedisperseReminder(prev => {
                    const mergedSups = Array.from(
                      new Set([
                        ...(prev?.semanaNumero === pendingRedispersePrompt.semanaNumero
                          ? prev.affectedSupervisors
                          : []),
                        ...pendingRedispersePrompt.affectedSupervisors,
                      ])
                    );
                    return {
                      semanaNumero: pendingRedispersePrompt.semanaNumero,
                      semanaPeriodo: pendingRedispersePrompt.semanaPeriodo,
                      affectedSupervisors: mergedSups,
                      changesCount:
                        (prev?.semanaNumero === pendingRedispersePrompt.semanaNumero
                          ? prev.changesCount
                          : 0) + 1,
                    };
                  });
                  setPendingRedispersePrompt(null);
                }}
                className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-slate-200 text-xs font-bold cursor-pointer"
              >
                Solo guardar (re-dispersar después)
              </button>
              <button
                type="button"
                onClick={async () => {
                  const p = pendingRedispersePrompt;
                  setPendingRedispersePrompt(null);
                  setPendingRedisperseReminder(null);
                  await handleExplicitSaveAll();
                  handleDisperseWeek(
                    p.semanaNumero,
                    p.semanaPeriodo,
                    `Actualización de horario/checadas: ${p.reason}`,
                    p.affectedSupervisors,
                    true
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d6ce] text-[#171821] text-xs font-extrabold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Guardar y Re-dispersar ahora
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barra flotante discreta para Admin/RH: Guardar cambios explícitamente en MySQL y/o Re-dispersar listas pendientes */}
      {(currentUser.role === 'admin' || currentUser.role === 'rh') &&
        (portalTab === 'nomina' || portalTab === 'empleados' || portalTab === 'consultas') && (
          <div className="fixed bottom-4 left-4 lg:left-[272px] z-[80] flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isExplicitSaving}
              onClick={() => void handleExplicitSaveAll()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1C1F2B]/95 hover:bg-[#25293A] border border-[#A9DFD8]/35 text-[#A9DFD8] text-xs font-bold shadow-xl backdrop-blur-md cursor-pointer disabled:opacity-60"
              title="Guarda y confirma explícitamente tus cambios de horarios, asignaciones y checadas en MySQL"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isExplicitSaving ? 'Guardando en MySQL...' : 'Guardar cambios'}
            </button>
            {pendingRedisperseReminder && (
              <button
                type="button"
                onClick={async () => {
                  const rem = pendingRedisperseReminder;
                  setPendingRedisperseReminder(null);
                  await handleExplicitSaveAll();
                  handleDisperseWeek(
                    rem.semanaNumero,
                    rem.semanaPeriodo,
                    `Actualización acumulada (${rem.changesCount} cambio(s) de horario/checadas)`,
                    rem.affectedSupervisors,
                    true
                  );
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/45 text-amber-200 text-xs font-bold shadow-xl backdrop-blur-md cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Re-dispersar Semana {pendingRedisperseReminder.semanaNumero} ({pendingRedisperseReminder.affectedSupervisors.length} lista(s))
              </button>
            )}
          </div>
        )}

      {/* Paleta de comandos global (Ctrl+K / ⌘K) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        currentUser={currentUser}
        empleadosDB={empleadosDB}
        theme={config.theme}
        onNavigateTab={handleNavigatePortalTab}
        onOpenSchedules={() => setIsSchedulesOpen(true)}
        onOpenAssign={() => setIsAssignOpen(true)}
        onOpenRawPunches={() => setIsRawPunchesOpen(true)}
        onOpenSettings={() => setIsConfigOpen(true)}
        onToggleTheme={handleToggleTheme}
      />

      {/* Notificaciones flotantes Toast para acciones masivas y feedback visual */}
      <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
    </div>
    </MotionConfig>
  );
}

