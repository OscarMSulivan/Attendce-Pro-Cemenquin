import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  FileSpreadsheet,
  Filter,
  MapPin,
  MessageCircle,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Upload,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { Employee, EventsDB, ScheduleConfig } from '../../types/attendance';
import type { BiometricPunchRecord } from '../../types/biometric';
import type { FieldCheckinRecord } from '../../types/fieldCheckin';
import { getScheduleForDay } from '../../core/attendanceEngine';
import { normalizeEmployeeId } from '../../utils/calendarUtils';

interface AttendanceLookupViewProps {
  empleadosDB: Record<string, Employee>;
  eventosDB: EventsDB;
  horarios: Record<string, ScheduleConfig>;
  asignaciones: Record<string, string>;
  fieldCheckins: FieldCheckinRecord[];
  selectedWeek: string;
  currentWeekNumber: number;
  toleranciaMin?: number;
  canAddManualPunch?: boolean;
  onManualPunchAdded?: (punch: {
    employeeId: string;
    date: string;
    time: string;
    tipo: 'entrada' | 'salida';
    motivo?: string;
    addedBy?: string;
  }) => void;
  onRefreshFieldCheckins?: () => void;
  onUploadHistoricalEvents?: (file: File) => void | Promise<void>;
  isUploadingEvents?: boolean;
  onShowToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type PunchSource = 'zkteco' | 'whatsapp' | 'manual' | 'archivo';
type ComplianceStatus =
  | 'cumple'
  | 'retardo'
  | 'salida_anticipada'
  | 'tiempo_extra'
  | 'incompleta'
  | 'sin_checada'
  | 'descanso'
  | 'descanso_laborado';

interface UnifiedPunch {
  id: string;
  hora: string; // HH:MM
  source: PunchSource;
  label: string; // ej. "ZKTeco · MB360ID", "WhatsApp Campo", "Checada Manual", "Archivo Nómina"
  tipo?: 'entrada' | 'salida';
  photoBase64?: string;
  storeName?: string;
  coords?: { lat: number; lng: number; accuracy?: number };
}

interface DayAuditRow {
  isoDate: string;
  dayName: string;
  dayOfWeek: number;
  scheduledEntry: string | null;
  scheduledExit: string | null;
  isRestDay: boolean;
  punches: UnifiedPunch[];
  firstPunch: string | null;
  lastPunch: string | null;
  status: ComplianceStatus;
  statusText: string;
  lateMinutes: number;
  earlyExitMinutes: number;
  extraMinutes: number;
}

const DAY_NAMES_ES = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
];

function timeToMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function buildDateList(startIso: string, endIso: string): string[] {
  if (!startIso || !endIso || startIso > endIso) return [];
  const list: string[] = [];
  const start = new Date(`${startIso}T12:00:00`);
  const end = new Date(`${endIso}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
  let cursor = new Date(start);
  let guard = 0;
  while (cursor <= end && guard < 62) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    list.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return list;
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const AttendanceLookupView: React.FC<AttendanceLookupViewProps> = ({
  empleadosDB,
  eventosDB,
  horarios,
  asignaciones,
  fieldCheckins,
  selectedWeek,
  currentWeekNumber,
  toleranciaMin = 10,
  canAddManualPunch = false,
  onManualPunchAdded,
  onRefreshFieldCheckins,
  onUploadHistoricalEvents,
  isUploadingEvents = false,
  onShowToast,
}) => {
  const historicalFileInputRef = useRef<HTMLInputElement | null>(null);
  const [isExportingTeam, setIsExportingTeam] = useState<boolean>(false);
  const [weekStart, weekEnd] = useMemo(() => {
    const parts = (selectedWeek || '').split('|');
    if (parts[0] && parts[1]) return [parts[0], parts[1]];
    const today = new Date();
    const prev = new Date(today);
    prev.setDate(today.getDate() - 6);
    return [toIsoDate(prev), toIsoDate(today)];
  }, [selectedWeek]);

  const [startDate, setStartDate] = useState<string>(weekStart);
  const [endDate, setEndDate] = useState<string>(weekEnd);
  const [searchDraft, setSearchDraft] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchField, setSearchField] = useState<'todos' | 'id' | 'nombre' | 'jefe' | 'departamento'>('todos');
  const [sourceFilter, setSourceFilter] = useState<'todas' | PunchSource>('todas');
  const [supervisorFilter, setSupervisorFilter] = useState<string>('');
  const [deptFilter, setDeptFilter] = useState<string>('');
  const [complianceFilter, setComplianceFilter] = useState<
    'todos' | 'cumple' | 'con_incidencia' | 'incompleta' | 'sin_checada'
  >('todos');
  const [selectedEmpId, setSelectedEmpId] = useState<string>('');
  const [biometricPunches, setBiometricPunches] = useState<BiometricPunchRecord[]>([]);
  const [isLoadingBio, setIsLoadingBio] = useState<boolean>(false);
  const [previewWhatsappPunch, setPreviewWhatsappPunch] = useState<UnifiedPunch | null>(null);

  // Modal de Checada Manual
  const [manualModalOpen, setManualModalOpen] = useState<boolean>(false);
  const [manualDate, setManualDate] = useState<string>('');
  const [manualTime, setManualTime] = useState<string>('08:00');
  const [manualTipo, setManualTipo] = useState<'entrada' | 'salida'>('entrada');
  const [manualMotivo, setManualMotivo] = useState<string>('');
  const [isSavingManual, setIsSavingManual] = useState<boolean>(false);

  const fetchBiometricPunches = useCallback(async () => {
    setIsLoadingBio(true);
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      const res = await fetch(`/api/biometric/punches?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.ok && Array.isArray(data.punches)) {
        setBiometricPunches(data.punches);
      }
    } catch {
      // fallback silencioso si el servidor está offline
    } finally {
      setIsLoadingBio(false);
    }
  }, [startDate, endDate]);

  useEffect(() => {
    fetchBiometricPunches();
  }, [fetchBiometricPunches]);

  const openManualModal = (presetDate?: string, presetTipo?: 'entrada' | 'salida', presetTime?: string) => {
    setManualDate(presetDate || endDate || toIsoDate(new Date()));
    setManualTipo(presetTipo || 'entrada');
    setManualTime(presetTime || (presetTipo === 'salida' ? '17:00' : '08:00'));
    setManualMotivo('');
    setManualModalOpen(true);
  };

  const handleSaveManualPunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmpId || !manualDate || !manualTime) return;
    setIsSavingManual(true);
    try {
      const res = await fetch('/api/biometric/punches/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId: selectedEmpId,
          date: manualDate,
          time: manualTime,
          tipo: manualTipo,
          motivo: manualMotivo.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        onShowToast?.(data.error || 'No se pudo guardar la checada manual.', 'error');
        return;
      }
      const saved: BiometricPunchRecord = data.punch;
      setBiometricPunches(prev => {
        const filtered = prev.filter(p => p.id !== saved.id);
        return [saved, ...filtered];
      });
      onManualPunchAdded?.({
        employeeId: saved.employeeId,
        date: saved.date,
        time: saved.time,
        tipo: manualTipo,
        motivo: saved.manualReason,
        addedBy: saved.addedBy,
      });
      setManualModalOpen(false);
      onShowToast?.(
        `Checada manual (${manualTipo === 'salida' ? 'Salida' : 'Entrada'} ${saved.time}) guardada y reflejada en nómina.`,
        'success'
      );
    } catch {
      onShowToast?.('Error de red al guardar la checada manual.', 'error');
    } finally {
      setIsSavingManual(false);
    }
  };

  const dateList = useMemo(() => buildDateList(startDate, endDate), [startDate, endDate]);

  // Índice unificado de checadas por empId -> isoDate -> UnifiedPunch[]
  const unifiedIndex = useMemo(() => {
    const map = new Map<string, Map<string, UnifiedPunch[]>>();

    const addPunch = (rawEmpId: string, isoDate: string, punch: UnifiedPunch) => {
      const normId = normalizeEmployeeId(rawEmpId);
      if (!normId || !isoDate) return;
      if (startDate && isoDate < startDate) return;
      if (endDate && isoDate > endDate) return;

      let empMap = map.get(normId);
      if (!empMap) {
        empMap = new Map<string, UnifiedPunch[]>();
        map.set(normId, empMap);
      }
      let list = empMap.get(isoDate);
      if (!list) {
        list = [];
        empMap.set(isoDate, list);
      }
      // Deduplicar misma hora y misma fuente
      if (list.some(p => p.hora === punch.hora && p.source === punch.source)) return;
      list.push(punch);
    };

    // 1. Checadas desde WhatsApp / Campo (con foto + GPS)
    (fieldCheckins || []).forEach(rec => {
      if (!rec.employeeId || !rec.isoDate || !rec.hora) return;
      addPunch(rec.employeeId, rec.isoDate, {
        id: `wa_${rec.id}`,
        hora: rec.hora.slice(0, 5),
        source: 'whatsapp',
        label: rec.puntoVenta ? `WhatsApp · ${rec.puntoVenta}` : 'WhatsApp Bot',
        tipo: rec.tipo,
        photoBase64: rec.photoBase64,
        storeName: rec.puntoVenta,
        coords:
          typeof rec.latitude === 'number' && typeof rec.longitude === 'number'
            ? {
                lat: rec.latitude,
                lng: rec.longitude,
                accuracy: rec.accuracyMeters ?? undefined,
              }
            : undefined,
      });
    });

    // 2. Checadas desde Relojes ZKTeco (ADMS / TCP / Agente LAN) y Checadas Manuales (BD MySQL)
    biometricPunches.forEach(p => {
      const isManual = p.source === 'manual';
      addPunch(p.employeeId, p.date, {
        id: `${isManual ? 'man' : 'zk'}_${p.id}`,
        hora: p.time.slice(0, 5),
        source: isManual ? 'manual' : 'zkteco',
        label: isManual
          ? `Checada Manual · ${p.addedBy || 'RH'}${p.manualReason ? ` (${p.manualReason})` : ''}`
          : p.deviceName
            ? `ZKTeco · ${p.deviceName}`
            : 'Reloj ZKTeco',
        tipo: p.punchState === '1' || p.punchState === '5' ? 'salida' : 'entrada',
      });
    });

    // 3. Checadas en eventosDB (Nómina / Archivo cargado)
    Object.entries(eventosDB || {}).forEach(([empId, datesMap]) => {
      Object.entries(datesMap || {}).forEach(([isoDate, dayStore]) => {
        const crudos = dayStore?.registrosCrudos || [];
        if (crudos.length > 0) {
          crudos.forEach((r, idx) => {
            const desc = (r.descripcion || '').toLowerCase();
            // Evitar duplicar en la vista si ya fue inyectado desde WhatsApp, ZKTeco o Manual con la misma hora
            const normId = normalizeEmployeeId(empId);
            const existing = map.get(normId)?.get(isoDate) || [];
            const cleanHora = r.hora.slice(0, 5);
            if (existing.some(p => p.hora === cleanHora)) return;

            const inferredSource: PunchSource = desc.includes('manual')
              ? 'manual'
              : desc.includes('whatsapp')
                ? 'whatsapp'
                : desc.includes('zkteco')
                  ? 'zkteco'
                  : 'archivo';

            addPunch(empId, isoDate, {
              id: `ev_${empId}_${isoDate}_${cleanHora}_${idx}`,
              hora: cleanHora,
              source: inferredSource,
              label: r.descripcion || 'Archivo / Nómina',
              tipo: r.codigo === 'SNT' || r.codigo === 'RST' ? 'salida' : 'entrada',
            });
          });
        } else {
          (dayStore?.todas || []).forEach((h, idx) => {
            const cleanHora = h.slice(0, 5);
            const normId = normalizeEmployeeId(empId);
            const existing = map.get(normId)?.get(isoDate) || [];
            if (existing.some(p => p.hora === cleanHora)) return;
            addPunch(empId, isoDate, {
              id: `ev_t_${empId}_${isoDate}_${cleanHora}_${idx}`,
              hora: cleanHora,
              source: 'archivo',
              label: 'Archivo / Nómina',
            });
          });
        }
      });
    });

    // Ordenar checadas por hora en cada día
    map.forEach(empMap => {
      empMap.forEach(list => {
        list.sort((a, b) => a.hora.localeCompare(b.hora));
      });
    });

    return map;
  }, [fieldCheckins, biometricPunches, eventosDB, startDate, endDate]);

  // Lista completa de colaboradores (padrón + cualquier ID con checadas en el rango)
  const allEmployees = useMemo(() => {
    const byId = new Map<string, Employee>();
    Object.values(empleadosDB || {}).forEach(emp => {
      if (!emp || (emp.status || 'activo') === 'inactivo') return;
      const norm = normalizeEmployeeId(emp.id);
      if (norm) byId.set(norm, { ...emp, id: norm });
    });
    // Si algún ID tiene checadas aunque no esté en el padrón, también mostrarlo para auditoría
    unifiedIndex.forEach((_dates, empId) => {
      if (!byId.has(empId)) {
        const waMatch = fieldCheckins.find(f => normalizeEmployeeId(f.employeeId) === empId);
        byId.set(empId, {
          id: empId,
          nombre: waMatch?.employeeName || `Colaborador #${empId}`,
          jefe: waMatch?.supervisor || 'SIN PADRÓN',
          horario: 'ADMO',
        });
      }
    });
    return Array.from(byId.values()).sort(
      (a, b) => a.id.localeCompare(b.id) || a.nombre.localeCompare(b.nombre, 'es')
    );
  }, [empleadosDB, unifiedIndex, fieldCheckins]);

  const allSupervisors = useMemo(() => {
    const set = new Set<string>();
    allEmployees.forEach(e => {
      if (e.jefe?.trim()) set.add(e.jefe.trim().toUpperCase());
    });
    return Array.from(set).sort();
  }, [allEmployees]);

  const allDepartments = useMemo(() => {
    const set = new Set<string>();
    allEmployees.forEach(e => {
      if (e.departamento?.trim()) set.add(e.departamento.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [allEmployees]);

  // Evaluar cada día de un colaborador contra su horario programado
  const buildEmployeeAuditRows = useCallback(
    (emp: Employee): DayAuditRow[] => {
      const scheduleCode = asignaciones[emp.id] || emp.horario || 'ADMO';
      const empDatesMap = unifiedIndex.get(emp.id);

      return dateList.map(isoDate => {
        const dObj = new Date(`${isoDate}T12:00:00`);
        const dow = dObj.getDay();
        const daySched = getScheduleForDay(horarios, scheduleCode, dow);
        const isRestDay = !daySched;
        const scheduledEntry = daySched?.entrada || null;
        const scheduledExit = daySched?.salida || null;

        const rawDayPunches = empDatesMap?.get(isoDate) || [];
        const dayPunches =
          sourceFilter === 'todas'
            ? rawDayPunches
            : rawDayPunches.filter(p => p.source === sourceFilter);

        const firstPunch = dayPunches.length > 0 ? dayPunches[0].hora : null;
        const lastPunch = dayPunches.length >= 2 ? dayPunches[dayPunches.length - 1].hora : null;

        let status: ComplianceStatus = 'cumple';
        let statusText = 'Coincide con horario';
        let lateMinutes = 0;
        let earlyExitMinutes = 0;
        let extraMinutes = 0;

        if (isRestDay) {
          if (dayPunches.length === 0) {
            status = 'descanso';
            statusText = 'Descanso programado';
          } else {
            status = 'descanso_laborado';
            statusText =
              dayPunches.length === 1
                ? 'Descanso laborado (1 checada)'
                : 'Descanso laborado (Tiempo Extra)';
          }
        } else {
          if (dayPunches.length === 0) {
            status = 'sin_checada';
            statusText = 'Sin checadas registradas';
          } else if (dayPunches.length === 1) {
            status = 'incompleta';
            statusText = 'Checada incompleta (falta entrada o salida)';
          } else {
            const schedInMin = timeToMinutes(scheduledEntry);
            const schedOutMin = timeToMinutes(scheduledExit);
            const actualInMin = timeToMinutes(firstPunch);
            const actualOutMin = timeToMinutes(lastPunch);

            if (schedInMin !== null && actualInMin !== null) {
              const diffIn = actualInMin - schedInMin;
              if (diffIn > toleranciaMin) {
                lateMinutes = diffIn;
              }
            }

            if (schedOutMin !== null && actualOutMin !== null) {
              const diffOut = actualOutMin - schedOutMin;
              if (diffOut < -5) {
                earlyExitMinutes = Math.abs(diffOut);
              } else if (diffOut >= 30) {
                extraMinutes = diffOut;
              }
            }

            if (lateMinutes > 0 && earlyExitMinutes > 0) {
              status = 'retardo';
              statusText = `Retardo (+${lateMinutes}m) y salida anticipada (-${earlyExitMinutes}m)`;
            } else if (lateMinutes > 0) {
              status = 'retardo';
              statusText = `Retardo (+${lateMinutes} min)`;
            } else if (earlyExitMinutes > 0) {
              status = 'salida_anticipada';
              statusText = `Salida anticipada (-${earlyExitMinutes} min)`;
            } else if (extraMinutes > 0) {
              status = 'tiempo_extra';
              statusText = `Cumple horario + Extra (+${extraMinutes} min)`;
            } else {
              status = 'cumple';
              statusText = 'Coincide con horario';
            }
          }
        }

        return {
          isoDate,
          dayName: DAY_NAMES_ES[dow] || '',
          dayOfWeek: dow,
          scheduledEntry,
          scheduledExit,
          isRestDay,
          punches: dayPunches,
          firstPunch,
          lastPunch,
          status,
          statusText,
          lateMinutes,
          earlyExitMinutes,
          extraMinutes,
        };
      });
    },
    [asignaciones, horarios, unifiedIndex, dateList, sourceFilter, toleranciaMin]
  );

  // Lista filtrada de empleados con conteo rápido de checadas por fuente
  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEmployees
      .map(emp => {
        const empDates = unifiedIndex.get(emp.id);
        let zkCount = 0;
        let waCount = 0;
        let manualCount = 0;
        let fileCount = 0;
        empDates?.forEach(list => {
          list.forEach(p => {
            if (p.source === 'zkteco') zkCount += 1;
            else if (p.source === 'whatsapp') waCount += 1;
            else if (p.source === 'manual') manualCount += 1;
            else fileCount += 1;
          });
        });
        const totalForSource =
          sourceFilter === 'todas'
            ? zkCount + waCount + manualCount + fileCount
            : sourceFilter === 'zkteco'
              ? zkCount
              : sourceFilter === 'whatsapp'
                ? waCount
                : sourceFilter === 'manual'
                  ? manualCount
                  : fileCount;

        return { emp, zkCount, waCount, manualCount, fileCount, totalForSource };
      })
      .filter(({ emp, totalForSource }) => {
        if (supervisorFilter && (emp.jefe || '').trim().toUpperCase() !== supervisorFilter) {
          return false;
        }
        if (deptFilter && (emp.departamento || '').trim() !== deptFilter) {
          return false;
        }
        if (sourceFilter !== 'todas' && totalForSource === 0) {
          return false;
        }
        if (!q) return true;
        const idMatch =
          emp.id.toLowerCase().includes(q) ||
          (q.replace(/^0+/, '') !== '' && emp.id.replace(/^0+/, '').includes(q.replace(/^0+/, '')));
        if (searchField === 'id') return idMatch;
        if (searchField === 'nombre') return emp.nombre.toLowerCase().includes(q);
        if (searchField === 'jefe') return (emp.jefe || '').toLowerCase().includes(q);
        if (searchField === 'departamento') return (emp.departamento || '').toLowerCase().includes(q);
        return (
          idMatch ||
          emp.nombre.toLowerCase().includes(q) ||
          (emp.jefe || '').toLowerCase().includes(q) ||
          (emp.departamento || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.totalForSource - a.totalForSource || a.emp.id.localeCompare(b.emp.id));
  }, [allEmployees, unifiedIndex, searchQuery, searchField, supervisorFilter, deptFilter, sourceFilter]);

  useEffect(() => {
    if (filteredEmployees.length === 0) {
      setSelectedEmpId('');
      return;
    }
    if (!filteredEmployees.some(item => item.emp.id === selectedEmpId)) {
      setSelectedEmpId(filteredEmployees[0].emp.id);
    }
  }, [filteredEmployees, selectedEmpId]);

  const selectedEmployee = useMemo(
    () => filteredEmployees.find(item => item.emp.id === selectedEmpId)?.emp || null,
    [filteredEmployees, selectedEmpId]
  );

  const selectedAuditRows = useMemo(() => {
    if (!selectedEmployee) return [];
    const rows = buildEmployeeAuditRows(selectedEmployee);
    if (complianceFilter === 'todos') return rows;
    if (complianceFilter === 'cumple') {
      return rows.filter(r => r.status === 'cumple' || r.status === 'tiempo_extra');
    }
    if (complianceFilter === 'con_incidencia') {
      return rows.filter(r => r.status === 'retardo' || r.status === 'salida_anticipada');
    }
    if (complianceFilter === 'incompleta') {
      return rows.filter(r => r.status === 'incompleta');
    }
    return rows.filter(r => r.status === 'sin_checada');
  }, [selectedEmployee, buildEmployeeAuditRows, complianceFilter]);

  const selectedStats = useMemo(() => {
    if (!selectedEmployee) {
      return { cumple: 0, retardos: 0, incompletas: 0, sinChecada: 0, zk: 0, wa: 0, manual: 0, archivo: 0 };
    }
    const allRows = buildEmployeeAuditRows(selectedEmployee);
    let cumple = 0;
    let retardos = 0;
    let incompletas = 0;
    let sinChecada = 0;
    let zk = 0;
    let wa = 0;
    let manual = 0;
    let archivo = 0;
    allRows.forEach(r => {
      if (r.status === 'cumple' || r.status === 'tiempo_extra') cumple += 1;
      if (r.status === 'retardo' || r.status === 'salida_anticipada') retardos += 1;
      if (r.status === 'incompleta') incompletas += 1;
      if (r.status === 'sin_checada') sinChecada += 1;
      r.punches.forEach(p => {
        if (p.source === 'zkteco') zk += 1;
        else if (p.source === 'whatsapp') wa += 1;
        else if (p.source === 'manual') manual += 1;
        else archivo += 1;
      });
    });
    return { cumple, retardos, incompletas, sinChecada, zk, wa, manual, archivo };
  }, [selectedEmployee, buildEmployeeAuditRows]);

  const handleQuickRange = (preset: 'semana' | '7d' | '15d' | 'mes_anterior') => {
    if (preset === 'semana') {
      setStartDate(weekStart);
      setEndDate(weekEnd);
      return;
    }
    const today = new Date();
    if (preset === 'mes_anterior') {
      const firstPrev = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const lastPrev = new Date(today.getFullYear(), today.getMonth(), 0);
      setStartDate(toIsoDate(firstPrev));
      setEndDate(toIsoDate(lastPrev));
      return;
    }
    const start = new Date(today);
    start.setDate(today.getDate() - (preset === '7d' ? 6 : 14));
    setStartDate(toIsoDate(start));
    setEndDate(toIsoDate(today));
  };

  const handleExportSelectedExcel = async () => {
    if (!selectedEmployee) return;
    const { exportSheetsToExcel } = await import('../../utils/excelReader');
    const rows = buildEmployeeAuditRows(selectedEmployee).map(r => ({
      ID_Empleado: selectedEmployee.id,
      Colaborador: selectedEmployee.nombre,
      Supervisor: selectedEmployee.jefe || '',
      Departamento: selectedEmployee.departamento || '',
      Fecha: r.isoDate,
      Dia: r.dayName,
      Horario_Programado: r.isRestDay
        ? 'DESCANSO'
        : `${r.scheduledEntry || ''} - ${r.scheduledExit || ''}`,
      Checadas_Registradas: r.punches.map(p => `${p.hora} (${p.label})`).join(' | '),
      Primera_Checada: r.firstPunch || '',
      Ultima_Checada: r.lastPunch || '',
      Validacion_vs_Horario: r.statusText,
    }));
    await exportSheetsToExcel(
      [{ name: 'Consulta_Asistencias', rows }],
      `Asistencias_${selectedEmployee.id}_${startDate}_a_${endDate}.xlsx`
    );
    onShowToast?.(`Excel descargado para #${selectedEmployee.id}.`, 'success');
  };

  const handleExportSupervisorTeamExcel = async () => {
    if (filteredEmployees.length === 0) {
      onShowToast?.('No hay colaboradores en el filtro actual para exportar.', 'info');
      return;
    }
    setIsExportingTeam(true);
    try {
      const { exportSheetsToExcel } = await import('../../utils/excelReader');
      const summaryRows: Array<Record<string, string | number>> = [];
      const detailRows: Array<Record<string, string | number>> = [];

      for (const { emp } of filteredEmployees) {
        const auditRows = buildEmployeeAuditRows(emp);
        let cumple = 0;
        let retardos = 0;
        let salidasAnt = 0;
        let incompletas = 0;
        let sinChecada = 0;
        let descansoLab = 0;
        let zkCount = 0;
        let waCount = 0;
        let fileCount = 0;

        for (const r of auditRows) {
          if (r.status === 'cumple' || r.status === 'tiempo_extra') cumple += 1;
          else if (r.status === 'retardo') retardos += 1;
          else if (r.status === 'salida_anticipada') salidasAnt += 1;
          else if (r.status === 'incompleta') incompletas += 1;
          else if (r.status === 'sin_checada') sinChecada += 1;
          else if (r.status === 'descanso_laborado') descansoLab += 1;

          for (const p of r.punches) {
            if (p.source === 'zkteco') zkCount += 1;
            else if (p.source === 'whatsapp') waCount += 1;
            else fileCount += 1;
          }

          detailRows.push({
            ID_Empleado: emp.id,
            Colaborador: emp.nombre,
            Supervisor: emp.jefe || '',
            Departamento: emp.departamento || '',
            Fecha: r.isoDate,
            Dia: r.dayName,
            Horario_Programado: r.isRestDay
              ? 'DESCANSO'
              : `${r.scheduledEntry || ''} - ${r.scheduledExit || ''}`,
            Checadas_Registradas: r.punches.map(p => `${p.hora} (${p.label})`).join(' | '),
            Primera_Checada: r.firstPunch || '',
            Ultima_Checada: r.lastPunch || '',
            Validacion_vs_Horario: r.statusText,
          });
        }

        summaryRows.push({
          ID_Empleado: emp.id,
          Colaborador: emp.nombre,
          Supervisor: emp.jefe || '',
          Departamento: emp.departamento || '',
          Dias_Cumple: cumple,
          Retardos: retardos,
          Salidas_Anticipadas: salidasAnt,
          Checadas_Incompletas: incompletas,
          Sin_Checada: sinChecada,
          Descanso_Laborado: descansoLab,
          Checadas_ZKTeco: zkCount,
          Checadas_WhatsApp: waCount,
          Checadas_Archivo: fileCount,
        });
      }

      const safeTag = (supervisorFilter || deptFilter || 'Equipo')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 32);
      await exportSheetsToExcel(
        [
          { name: 'Resumen_Equipo', rows: summaryRows },
          { name: 'Detalle_Diario', rows: detailRows },
        ],
        `Kardex_${safeTag}_${startDate}_a_${endDate}.xlsx`
      );
      onShowToast?.(
        `Kárdex exportado: ${filteredEmployees.length} colaborador(es) (${detailRows.length} días).`,
        'success'
      );
    } finally {
      setIsExportingTeam(false);
    }
  };

  const renderStatusBadge = (row: DayAuditRow) => {
    const styles: Record<ComplianceStatus, string> = {
      cumple: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
      tiempo_extra: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
      retardo: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
      salida_anticipada: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
      incompleta: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
      sin_checada: 'bg-rose-500/10 text-rose-300/90 border-rose-500/25',
      descanso: 'bg-slate-700/40 text-slate-400 border-slate-600/40',
      descanso_laborado: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
    };
    return (
      <span
        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${styles[row.status]}`}
      >
        {row.status === 'cumple' && <CheckCircle2 className="w-3 h-3" />}
        {(row.status === 'retardo' || row.status === 'incompleta' || row.status === 'sin_checada') && (
          <AlertTriangle className="w-3 h-3" />
        )}
        {(row.status === 'tiempo_extra' || row.status === 'descanso_laborado') && (
          <Zap className="w-3 h-3" />
        )}
        {row.statusText}
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* Cabecera compacta de módulo */}
      <div className="rounded-xl p-5 bg-[#21222D] border border-white/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Clock className="w-4 h-4 text-[#A9DFD8] shrink-0" />
            <h1 className="text-xl font-bold text-white tracking-tight">
              Consulta de Asistencias
            </h1>
            <span className="px-2 py-0.5 rounded-full bg-[#171821] border border-white/[0.08] text-[11px] font-mono text-[#87888C]">
              ZKTeco · WhatsApp · Nómina
            </span>
          </div>
          <p className="text-xs text-[#87888C]">
            Audita checadas por empleado, carga históricos de meses anteriores y exporta el Kárdex individual o por supervisor.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onUploadHistoricalEvents && (
            <>
              <input
                ref={historicalFileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv,.txt,.dat"
                className="hidden"
                onChange={async e => {
                  const file = e.target.files?.[0];
                  if (file) {
                    await onUploadHistoricalEvents(file);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={isUploadingEvents}
                onClick={() => historicalFileInputRef.current?.click()}
                className="px-3.5 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="Subir archivo Excel/CSV/TXT de meses anteriores (se fusiona al histórico sin dispersar nómina)"
              >
                <Upload className="w-3.5 h-3.5 text-[#A9DFD8]" />
                {isUploadingEvents ? 'Cargando...' : 'Subir Histórico'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              fetchBiometricPunches();
              onRefreshFieldCheckins?.();
              onShowToast?.('Checadas actualizadas.', 'info');
            }}
            className="px-3 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-slate-300 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingBio ? 'animate-spin' : ''}`} />
            Refrescar
          </button>
          {filteredEmployees.length > 0 && (
            <button
              type="button"
              disabled={isExportingTeam}
              onClick={handleExportSupervisorTeamExcel}
              className="px-3.5 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              title="Exporta un Excel con Resumen + Detalle Diario de todos los colaboradores del supervisor/filtro activo"
            >
              <Users className="w-3.5 h-3.5 text-[#A9DFD8]" />
              {isExportingTeam
                ? 'Generando...'
                : supervisorFilter
                ? `Kárdex Supervisor (${filteredEmployees.length})`
                : `Kárdex Lista (${filteredEmployees.length})`}
            </button>
          )}
          {selectedEmployee && (
            <button
              type="button"
              onClick={handleExportSelectedExcel}
              className="btn-lift px-4 py-2 rounded-lg bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Kárdex Individual
            </button>
          )}
        </div>
      </div>

      {/* Barra de Filtros */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-extrabold text-white">
            <Filter className="w-4 h-4 text-[#A9DFD8]" />
            Filtros de Consulta
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleQuickRange('mes_anterior')}
              className="px-2.5 py-1 rounded-lg bg-[#171821] hover:bg-white/10 border border-amber-400/30 text-[11px] font-bold text-amber-200 cursor-pointer"
            >
              Mes anterior
            </button>
            <button
              type="button"
              onClick={() => handleQuickRange('semana')}
              className="px-2.5 py-1 rounded-lg bg-[#171821] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-[#A9DFD8] cursor-pointer"
            >
              Semana {currentWeekNumber}
            </button>
            <button
              type="button"
              onClick={() => handleQuickRange('7d')}
              className="px-2.5 py-1 rounded-lg bg-[#171821] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-slate-300 cursor-pointer"
            >
              Últimos 7 días
            </button>
            <button
              type="button"
              onClick={() => handleQuickRange('15d')}
              className="px-2.5 py-1 rounded-lg bg-[#171821] hover:bg-white/10 border border-white/10 text-[11px] font-bold text-slate-300 cursor-pointer"
            >
              Últimos 15 días
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <form
            onSubmit={e => {
              e.preventDefault();
              setSearchQuery(searchDraft.trim());
            }}
            className="lg:col-span-2 flex items-center gap-1.5"
          >
            <select
              value={searchField}
              onChange={e =>
                setSearchField(
                  e.target.value as 'todos' | 'id' | 'nombre' | 'jefe' | 'departamento'
                )
              }
              aria-label="Campo de búsqueda"
              className="px-2 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-slate-200 focus:outline-none focus:border-[#A9DFD8] shrink-0"
            >
              <option value="todos">Todos</option>
              <option value="id">ID</option>
              <option value="nombre">Colaborador</option>
              <option value="jefe">Lista / Sup.</option>
              <option value="departamento">Depto</option>
            </select>
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#87888C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchDraft}
                onChange={e => {
                  const val = e.target.value;
                  setSearchDraft(val);
                  if (!val.trim() && searchQuery) setSearchQuery('');
                }}
                placeholder={
                  searchField === 'id'
                    ? 'ID (ej. 00615) + Enter...'
                    : searchField === 'nombre'
                      ? 'Nombre + Enter...'
                      : searchField === 'jefe'
                        ? 'Supervisor + Enter...'
                        : searchField === 'departamento'
                          ? 'Depto + Enter...'
                          : 'Buscar y presiona Enter...'
                }
                className="w-full pl-9 pr-7 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white placeholder-[#87888C] focus:outline-none focus:border-[#A9DFD8]"
              />
              {(searchDraft || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchDraft('');
                    setSearchQuery('');
                  }}
                  title="Limpiar búsqueda"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs px-1 cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
            <button
              type="submit"
              className="px-2.5 py-2 rounded-xl bg-[#A9DFD8]/15 hover:bg-[#A9DFD8]/25 border border-[#A9DFD8]/35 text-[#A9DFD8] text-xs font-bold shrink-0 cursor-pointer"
            >
              Buscar
            </button>
          </form>

          <input
            type="date"
            value={startDate}
            onChange={e => setStartDate(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white font-mono"
            title="Fecha inicial"
          />

          <input
            type="date"
            value={endDate}
            onChange={e => setEndDate(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white font-mono"
            title="Fecha final"
          />

          <select
            value={sourceFilter}
            onChange={e => setSourceFilter(e.target.value as 'todas' | PunchSource)}
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
          >
            <option value="todas">Todas las Fuentes</option>
            <option value="whatsapp">Solo Bot WhatsApp</option>
            <option value="zkteco">Solo Relojes ZKTeco</option>
            <option value="manual">Solo Checadas Manuales</option>
            <option value="archivo">Solo Archivo / Nómina</option>
          </select>

          <select
            value={complianceFilter}
            onChange={e => setComplianceFilter(e.target.value as any)}
            className="px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
          >
            <option value="todos">Todos los Estatus</option>
            <option value="cumple">Cumple Horario</option>
            <option value="con_incidencia">Retardo / Salida Ant.</option>
            <option value="incompleta">Checada Incompleta</option>
            <option value="sin_checada">Sin Checadas</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <select
            value={supervisorFilter}
            onChange={e => setSupervisorFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-[#171821] border border-white/10 text-xs text-slate-200"
          >
            <option value="">Todos los Supervisores / Listas ({allSupervisors.length})</option>
            {allSupervisors.map(s => (
              <option key={s} value={s}>
                Lista: {s}
              </option>
            ))}
          </select>
          <select
            value={deptFilter}
            onChange={e => setDeptFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-[#171821] border border-white/10 text-xs text-slate-200"
          >
            <option value="">Todos los Departamentos ({allDepartments.length})</option>
            {allDepartments.map(d => (
              <option key={d} value={d}>
                Depto: {d}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Layout Principal: Lista de Empleados (izq) + Kárdex Día por Día (der) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Lista de Colaboradores */}
        <div className="lg:col-span-4 bg-[#21222D] border border-white/[0.08] rounded-2xl p-4 flex flex-col max-h-[680px]">
          <div className="flex items-center justify-between pb-3 border-b border-white/[0.07]">
            <h2 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Colaboradores ({filteredEmployees.length})
            </h2>
            <span className="text-[11px] text-[#87888C]">Ordenados por actividad</span>
          </div>

          <div className="overflow-y-auto divide-y divide-white/[0.05] mt-2 space-y-1 flex-1 pr-1">
            {filteredEmployees.length === 0 ? (
              <p className="text-xs text-[#87888C] py-8 text-center">
                No se encontraron colaboradores con estos filtros.
              </p>
            ) : (
              filteredEmployees.slice(0, 120).map(({ emp, zkCount, waCount, fileCount }) => {
                const isSelected = emp.id === selectedEmpId;
                return (
                  <button
                    key={emp.id}
                    type="button"
                    onClick={() => setSelectedEmpId(emp.id)}
                    className={`w-full text-left p-3 rounded-xl transition-all cursor-pointer border ${
                      isSelected
                        ? 'bg-[#A9DFD8]/12 border-[#A9DFD8]/45'
                        : 'bg-transparent border-transparent hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-extrabold text-xs text-[#A9DFD8]">
                        #{emp.id}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {asignaciones[emp.id] || emp.horario || 'ADMO'}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-white truncate mt-0.5">
                      {emp.nombre}
                    </div>
                    <div className="text-[10px] text-[#87888C] truncate">
                      {emp.jefe}
                      {emp.departamento ? ` · ${emp.departamento}` : ''}
                    </div>
                    {(zkCount > 0 || waCount > 0 || fileCount > 0) && (
                      <div className="flex flex-wrap items-center gap-1 mt-1.5">
                        {waCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                            WA: {waCount}
                          </span>
                        )}
                        {zkCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-bold">
                            ZK: {zkCount}
                          </span>
                        )}
                        {fileCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-700/60 text-slate-300 text-[10px] font-bold">
                            Nóm: {fileCount}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Detalle Día por Día del Colaborador Seleccionado */}
        <div className="lg:col-span-8 bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-4">
          {!selectedEmployee ? (
            <div className="py-16 text-center space-y-2">
              <UserCheck className="w-10 h-10 text-slate-500 mx-auto" />
              <p className="text-sm font-bold text-slate-300">
                Selecciona un colaborador de la lista para consultar sus checadas
              </p>
            </div>
          ) : (
            <>
              {/* Cabecera del Colaborador */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-white/[0.08]">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2.5 py-0.5 rounded-lg bg-[#A9DFD8]/15 border border-[#A9DFD8]/30 font-mono font-extrabold text-xs text-[#A9DFD8]">
                      #{selectedEmployee.id}
                    </span>
                    <h2 className="text-lg font-extrabold text-white">
                      {selectedEmployee.nombre}
                    </h2>
                  </div>
                  <div className="text-xs text-[#87888C] mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    <span>
                      Supervisor: <strong className="text-slate-200">{selectedEmployee.jefe}</strong>
                    </span>
                    {selectedEmployee.departamento && (
                      <span>
                        Depto:{' '}
                        <strong className="text-sky-300">{selectedEmployee.departamento}</strong>
                      </span>
                    )}
                    <span>
                      Horario:{' '}
                      <strong className="text-amber-300 font-mono">
                        {asignaciones[selectedEmployee.id] || selectedEmployee.horario || 'ADMO'}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Mini resumen de fuentes + botón Agregar Checada Manual */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold flex items-center gap-1">
                    <MessageCircle className="w-3.5 h-3.5" />
                    WhatsApp: {selectedStats.wa}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-bold flex items-center gap-1">
                    <Cpu className="w-3.5 h-3.5" />
                    ZKTeco: {selectedStats.zk}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-300 font-bold flex items-center gap-1">
                    <PenLine className="w-3.5 h-3.5" />
                    Manual: {selectedStats.manual}
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-slate-700/50 border border-white/10 text-slate-300 font-bold flex items-center gap-1">
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Archivo: {selectedStats.archivo}
                  </span>
                  {canAddManualPunch && (
                    <button
                      type="button"
                      onClick={() => openManualModal()}
                      className="px-3 py-1 rounded-lg bg-[#A9DFD8] hover:bg-[#95d2ca] text-[#171821] font-extrabold flex items-center gap-1 cursor-pointer transition-colors shadow-sm"
                      title="Agregar una checada manual que se reflejará automáticamente en nómina"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Checada Manual</span>
                    </button>
                  )}
                </div>
              </div>

              {/* KPIs de cumplimiento del colaborador */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-[#171821] border border-white/[0.06] rounded-xl p-3">
                  <span className="block text-[10px] font-bold uppercase text-[#87888C]">
                    Cumple Horario
                  </span>
                  <span className="text-xl font-extrabold text-emerald-400 tabular-nums">
                    {selectedStats.cumple}
                  </span>
                </div>
                <div className="bg-[#171821] border border-white/[0.06] rounded-xl p-3">
                  <span className="block text-[10px] font-bold uppercase text-[#87888C]">
                    Retardo / Desfase
                  </span>
                  <span className="text-xl font-extrabold text-amber-400 tabular-nums">
                    {selectedStats.retardos}
                  </span>
                </div>
                <div className="bg-[#171821] border border-white/[0.06] rounded-xl p-3">
                  <span className="block text-[10px] font-bold uppercase text-[#87888C]">
                    Incompletas
                  </span>
                  <span className="text-xl font-extrabold text-rose-400 tabular-nums">
                    {selectedStats.incompletas}
                  </span>
                </div>
                <div className="bg-[#171821] border border-white/[0.06] rounded-xl p-3">
                  <span className="block text-[10px] font-bold uppercase text-[#87888C]">
                    Sin Checada
                  </span>
                  <span className="text-xl font-extrabold text-slate-300 tabular-nums">
                    {selectedStats.sinChecada}
                  </span>
                </div>
              </div>

              {/* Tabla Día por Día */}
              <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#171821] border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-[#87888C]">
                      <th className="py-3 px-3 font-bold">Día / Fecha</th>
                      <th className="py-3 px-3 font-bold">Horario Programado</th>
                      <th className="py-3 px-3 font-bold">Checadas Registradas (y Origen)</th>
                      <th className="py-3 px-3 font-bold">Validación vs Horario</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {selectedAuditRows.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-[#87888C]">
                          No hay días que coincidan con el filtro seleccionado.
                        </td>
                      </tr>
                    ) : (
                      selectedAuditRows.map(row => (
                        <tr key={row.isoDate} className="hover:bg-white/[0.02] transition-colors">
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="font-bold text-white flex items-center gap-1.5">
                              <Calendar className="w-3.5 h-3.5 text-[#A9DFD8]" />
                              {row.dayName}
                            </div>
                            <div className="text-[11px] font-mono text-[#87888C] mt-0.5">
                              {row.isoDate}
                            </div>
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            {row.isRestDay ? (
                              <span className="px-2 py-0.5 rounded bg-slate-700/40 text-slate-400 text-[11px] font-semibold">
                                Descanso
                              </span>
                            ) : (
                              <span className="font-mono font-bold text-slate-200 tabular-nums">
                                {row.scheduledEntry} – {row.scheduledExit}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {row.punches.length === 0 ? (
                                <span className="text-slate-500 italic">Sin registros</span>
                              ) : (
                                row.punches.map(p => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => {
                                      if (p.source === 'whatsapp' && (p.photoBase64 || p.coords)) {
                                        setPreviewWhatsappPunch(p);
                                      }
                                    }}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono font-bold transition-colors ${
                                      p.source === 'whatsapp'
                                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/25 cursor-pointer'
                                        : p.source === 'zkteco'
                                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                                          : p.source === 'manual'
                                            ? 'bg-amber-500/15 border-amber-500/45 text-amber-200'
                                            : 'bg-slate-700/40 border-white/10 text-slate-200'
                                    }`}
                                    title={p.label}
                                  >
                                    {p.source === 'whatsapp' && (
                                      <MessageCircle className="w-3 h-3 text-emerald-400" />
                                    )}
                                    {p.source === 'zkteco' && (
                                      <Cpu className="w-3 h-3 text-sky-400" />
                                    )}
                                    {p.source === 'manual' && (
                                      <PenLine className="w-3 h-3 text-amber-400" />
                                    )}
                                    <span>{p.hora}</span>
                                    <span className="text-[10px] font-sans font-semibold opacity-85">
                                      {p.source === 'whatsapp'
                                        ? 'WA'
                                        : p.source === 'zkteco'
                                          ? 'ZK'
                                          : p.source === 'manual'
                                            ? 'Manual'
                                            : 'Nóm'}
                                    </span>
                                    {p.photoBase64 && <Camera className="w-3 h-3 text-emerald-300" />}
                                    {p.coords && <MapPin className="w-3 h-3 text-sky-300" />}
                                  </button>
                                ))
                              )}
                              {canAddManualPunch && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const suggestedTipo: 'entrada' | 'salida' =
                                      row.punches.length === 0 ? 'entrada' : 'salida';
                                    const suggestedTime =
                                      suggestedTipo === 'entrada'
                                        ? row.scheduledEntry || '08:00'
                                        : row.scheduledExit || '17:00';
                                    openManualModal(row.isoDate, suggestedTipo, suggestedTime);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-dashed border-amber-500/40 text-amber-300 hover:bg-amber-500/15 text-[10px] font-bold cursor-pointer transition-colors"
                                  title={`Agregar checada manual el ${row.isoDate}`}
                                >
                                  <Plus className="w-3 h-3" />
                                  <span>Manual</span>
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3">{renderStatusBadge(row)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modal para Agregar Checada Manual */}
      {manualModalOpen && selectedEmployee && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !isSavingManual && setManualModalOpen(false)}
        >
          <form
            onSubmit={handleSaveManualPunch}
            className="w-full max-w-md rounded-3xl bg-[#21222D] border border-white/15 p-5 shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                  <PenLine className="w-4 h-4 text-amber-400" />
                  Agregar Checada Manual
                </h3>
                <p className="text-xs text-[#87888C] mt-0.5">
                  #{selectedEmployee.id} · {selectedEmployee.nombre}
                </p>
              </div>
              <button
                type="button"
                disabled={isSavingManual}
                onClick={() => setManualModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Fecha</label>
                <input
                  type="date"
                  required
                  value={manualDate}
                  onChange={e => setManualDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/15 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Hora (24h)</label>
                <input
                  type="time"
                  required
                  value={manualTime}
                  onChange={e => setManualTime(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/15 text-xs text-white font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">Tipo de Registro</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setManualTipo('entrada')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    manualTipo === 'entrada'
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                      : 'bg-[#171821] border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  Entrada
                </button>
                <button
                  type="button"
                  onClick={() => setManualTipo('salida')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    manualTipo === 'salida'
                      ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                      : 'bg-[#171821] border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  Salida
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">
                Motivo / Observación (opcional)
              </label>
              <input
                type="text"
                maxLength={240}
                value={manualMotivo}
                onChange={e => setManualMotivo(e.target.value)}
                placeholder="Ej. Olvidó gafete, falla en reloj de planta..."
                className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/15 text-xs text-white placeholder-slate-500"
              />
            </div>

            <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2">
              Se guardará en MySQL identificada como <strong>Manual</strong> y se reflejará automáticamente en el cálculo de nómina.
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isSavingManual}
                onClick={() => setManualModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSavingManual}
                className="px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d2ca] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {isSavingManual ? 'Guardando...' : 'Guardar Checada Manual'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Evidencia WhatsApp (Selfie + GPS) */}
      {previewWhatsappPunch && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewWhatsappPunch(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-[#21222D] border border-white/15 p-5 shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-white">
                  Evidencia de Checada · WhatsApp ({previewWhatsappPunch.hora})
                </h3>
                <p className="text-xs text-emerald-300">{previewWhatsappPunch.label}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewWhatsappPunch(null)}
                className="p-1.5 text-[#87888C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {previewWhatsappPunch.photoBase64 && (
              <img
                src={previewWhatsappPunch.photoBase64}
                alt="Selfie de checada"
                className="w-full max-h-80 object-cover rounded-2xl border border-white/10"
              />
            )}

            {previewWhatsappPunch.coords && (
              <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[#171821] border border-white/10 text-xs">
                <div className="font-mono text-slate-300">
                  GPS: {previewWhatsappPunch.coords.lat.toFixed(5)},{' '}
                  {previewWhatsappPunch.coords.lng.toFixed(5)}
                </div>
                <a
                  href={`https://maps.google.com/?q=${previewWhatsappPunch.coords.lat},${previewWhatsappPunch.coords.lng}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 hover:underline font-bold flex items-center gap-1"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Ver Mapa
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
