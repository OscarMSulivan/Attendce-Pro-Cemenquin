/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import {
  Clock,
  Plus,
  Edit2,
  Trash2,
  Moon,
  Zap,
  Download,
  Upload,
  Copy,
  Users,
  Sparkles,
  CheckCircle2,
  CalendarClock,
  ArrowRight,
  FileSpreadsheet
} from 'lucide-react';
import { DaySchedule, ScheduleConfig } from '../types/attendance';
import { NOMBRES_DIAS_CORTO, formatScheduleHoursSummary } from '../utils/calendarUtils';
import { normalizarHorarioDia } from '../core/eventsHierarchy';
import { HeadlessModal } from './ui/HeadlessModal';

function timeToMinutes(t: string): number | null {
  if (!t || !t.includes(':')) return null;
  const [hh, mm] = t.split(':').map(Number);
  if (isNaN(hh) || isNaN(mm)) return null;
  return hh * 60 + mm;
}

interface ScheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  horarios: Record<string, ScheduleConfig>;
  onSaveHorario: (code: string, config: ScheduleConfig) => void;
  onDeleteHorario: (code: string) => void;
  assignedCountBySchedule: Record<string, number>;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onSwitchToAssign?: () => void;
}

interface QuickPreset {
  id: string;
  label: string;
  sublabel: string;
  suggestedCode: string;
  suggestedName: string;
  dias: Record<number, DaySchedule | null>;
}

const QUICK_PRESETS: QuickPreset[] = [
  {
    id: 'admo_lv',
    label: '🏢 Administrativo L-V',
    sublabel: '08:00 a 17:30 (60m comida)',
    suggestedCode: 'ADMO',
    suggestedName: 'Administrativo Lunes a Viernes',
    dias: {
      0: null,
      1: { entrada: '08:00', salida: '17:30', comida: 60, cruzaMedianoche: false },
      2: { entrada: '08:00', salida: '17:30', comida: 60, cruzaMedianoche: false },
      3: { entrada: '08:00', salida: '17:30', comida: 60, cruzaMedianoche: false },
      4: { entrada: '08:00', salida: '17:30', comida: 60, cruzaMedianoche: false },
      5: { entrada: '08:00', salida: '17:30', comida: 60, cruzaMedianoche: false },
      6: null,
    },
  },
  {
    id: 'operativo_sab',
    label: '⚙️ Operativo + Sábado',
    sublabel: 'L-V 08:00-17:00 | Sáb 08:00-13:00',
    suggestedCode: 'OPER_SAB',
    suggestedName: 'Operativo con Sábado Medio Día',
    dias: {
      0: null,
      1: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      2: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      3: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      4: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      5: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      6: { entrada: '08:00', salida: '13:00', comida: 0, cruzaMedianoche: false },
    },
  },
  {
    id: 'turno_matutino',
    label: '☀️ Turno Matutino (T1)',
    sublabel: 'L-S 06:00 a 14:00 (30m comida)',
    suggestedCode: 'MAT_T1',
    suggestedName: 'Turno 1 Matutino (06:00 - 14:00)',
    dias: {
      0: null,
      1: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
      2: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
      3: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
      4: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
      5: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
      6: { entrada: '06:00', salida: '14:00', comida: 30, cruzaMedianoche: false },
    },
  },
  {
    id: 'turno_vespertino',
    label: '🌇 Turno Vespertino (T2)',
    sublabel: 'L-S 14:00 a 22:00 (30m comida)',
    suggestedCode: 'VESP_T2',
    suggestedName: 'Turno 2 Vespertino (14:00 - 22:00)',
    dias: {
      0: null,
      1: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
      2: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
      3: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
      4: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
      5: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
      6: { entrada: '14:00', salida: '22:00', comida: 30, cruzaMedianoche: false },
    },
  },
  {
    id: 'turno_nocturno',
    label: '🌙 Turno Nocturno (T3)',
    sublabel: 'L-V 22:00 a 06:00 (Cruza medianoche)',
    suggestedCode: 'NOCT_T3',
    suggestedName: 'Turno 3 Nocturno (22:00 - 06:00)',
    dias: {
      0: null,
      1: { entrada: '22:00', salida: '06:00', comida: 30, cruzaMedianoche: true },
      2: { entrada: '22:00', salida: '06:00', comida: 30, cruzaMedianoche: true },
      3: { entrada: '22:00', salida: '06:00', comida: 30, cruzaMedianoche: true },
      4: { entrada: '22:00', salida: '06:00', comida: 30, cruzaMedianoche: true },
      5: { entrada: '22:00', salida: '06:00', comida: 30, cruzaMedianoche: true },
      6: null,
    },
  },
];

function computeDayNetHours(d: DaySchedule | null): number {
  const norm = normalizarHorarioDia(d);
  if (!norm) return 0;
  const entMin = timeToMinutes(norm.entrada);
  const salMin = timeToMinutes(norm.salida);
  if (entMin === null || salMin === null) return 0;
  let diff = salMin - entMin;
  if (diff <= 0 || norm.cruzaMedianoche) {
    diff += 24 * 60;
  }
  const netMin = Math.max(0, diff - (norm.comida || 0));
  return Number((netMin / 60).toFixed(2));
}

export const ScheduleModal: React.FC<ScheduleModalProps> = ({
  isOpen,
  onClose,
  horarios,
  onSaveHorario,
  onDeleteHorario,
  assignedCountBySchedule,
  onExportBackup,
  onImportBackup,
  onSwitchToAssign,
}) => {
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [code, setCode] = useState<string>('');
  const [nombre, setNombre] = useState<string>('');
  const [plantillaEntrada, setPlantillaEntrada] = useState<string>('08:00');
  const [plantillaSalida, setPlantillaSalida] = useState<string>('17:00');
  const [plantillaComida, setPlantillaComida] = useState<number>(60);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<{ text: string; type: 'ok' | 'err' } | null>(null);

  // Estado de los 7 días (0..6)
  const [diasState, setDiasState] = useState<Record<number, DaySchedule | null>>({
    0: null,
    1: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
    2: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
    3: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
    4: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
    5: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
    6: null,
  });

  const weeklySummary = useMemo(() => {
    let activeDaysCount = 0;
    let totalWeeklyHours = 0;
    for (let i = 0; i <= 6; i++) {
      if (diasState[i]) {
        activeDaysCount++;
        totalWeeklyHours += computeDayNetHours(diasState[i]);
      }
    }
    return {
      activeDaysCount,
      totalWeeklyHours: Number(totalWeeklyHours.toFixed(2)),
    };
  }, [diasState]);

  if (!isOpen) return null;

  const handleStartEdit = (horarioCode: string) => {
    const item = horarios[horarioCode];
    if (!item) return;
    setEditingCode(horarioCode);
    setCode(horarioCode);
    setNombre(item.nombre);
    setFeedbackMsg(null);

    const initialDias: Record<number, DaySchedule | null> = {};
    let refDay: DaySchedule | null = null;
    for (let i = 0; i <= 6; i++) {
      initialDias[i] = item.dias[i] ? { ...item.dias[i]! } : null;
      if (!refDay && i >= 1 && i <= 5 && initialDias[i]) {
        refDay = initialDias[i];
      }
    }
    if (!refDay) {
      refDay = initialDias[6] || initialDias[0] || null;
    }
    if (refDay) {
      setPlantillaEntrada(refDay.entrada);
      setPlantillaSalida(refDay.salida);
      setPlantillaComida(refDay.comida ?? 60);
    }
    setDiasState(initialDias);
  };

  const handleDuplicateSchedule = (horarioCode: string) => {
    const item = horarios[horarioCode];
    if (!item) return;
    setEditingCode(null);
    setCode(`${horarioCode}_2`.slice(0, 12));
    setNombre(`${item.nombre} (Copia)`);
    const clonedDias: Record<number, DaySchedule | null> = {};
    let refDay: DaySchedule | null = null;
    for (let i = 0; i <= 6; i++) {
      clonedDias[i] = item.dias[i] ? { ...item.dias[i]! } : null;
      if (!refDay && i >= 1 && i <= 5 && clonedDias[i]) {
        refDay = clonedDias[i];
      }
    }
    if (refDay) {
      setPlantillaEntrada(refDay.entrada);
      setPlantillaSalida(refDay.salida);
      setPlantillaComida(refDay.comida ?? 60);
    }
    setDiasState(clonedDias);
    setFeedbackMsg({
      text: `Horario "${horarioCode}" clonado en el formulario. Ajusta el código y guarda.`,
      type: 'ok',
    });
  };

  const handleApplyPreset = (preset: QuickPreset) => {
    if (!editingCode) {
      if (!code.trim() || QUICK_PRESETS.some(p => p.suggestedCode === code)) {
        const nextCode = horarios[preset.suggestedCode]
          ? `${preset.suggestedCode}_N`
          : preset.suggestedCode;
        setCode(nextCode);
      }
      setNombre(preset.suggestedName);
    }
    const cloned: Record<number, DaySchedule | null> = {};
    for (let i = 0; i <= 6; i++) {
      cloned[i] = preset.dias[i] ? { ...preset.dias[i]! } : null;
    }
    setDiasState(cloned);
    const refDay = preset.dias[1];
    if (refDay) {
      setPlantillaEntrada(refDay.entrada);
      setPlantillaSalida(refDay.salida);
      setPlantillaComida(refDay.comida);
    }
    setFeedbackMsg({
      text: `Plantilla "${preset.label}" cargada. Revisa los datos y presiona Guardar Horario.`,
      type: 'ok',
    });
  };

  const handleResetForm = () => {
    setEditingCode(null);
    setCode('');
    setNombre('');
    setFeedbackMsg(null);
    setDiasState({
      0: null,
      1: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      2: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      3: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      4: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      5: { entrada: '08:00', salida: '17:00', comida: 60, cruzaMedianoche: false },
      6: null,
    });
  };

  const handleToggleDay = (dayIndex: number) => {
    setDiasState(prev => {
      const current = prev[dayIndex];
      const normTemplate = normalizarHorarioDia({
        entrada: plantillaEntrada,
        salida: plantillaSalida,
        comida: plantillaComida,
        cruzaMedianoche: false,
      });
      return {
        ...prev,
        [dayIndex]: current ? null : normTemplate,
      };
    });
  };

  const handleQuickSelectDays = (mode: 'lv' | 'ls' | 'all') => {
    const normTemplate = normalizarHorarioDia({
      entrada: plantillaEntrada,
      salida: plantillaSalida,
      comida: plantillaComida,
      cruzaMedianoche: false,
    });
    setDiasState(prev => {
      const next: Record<number, DaySchedule | null> = {};
      for (let i = 0; i <= 6; i++) {
        const shouldBeActive =
          mode === 'all' || (mode === 'lv' && i >= 1 && i <= 5) || (mode === 'ls' && i >= 1 && i <= 6);
        if (!shouldBeActive) {
          next[i] = null;
        } else {
          next[i] = prev[i] ? normalizarHorarioDia(prev[i]) : normTemplate;
        }
      }
      return next;
    });
  };

  const handleApplyTemplate = () => {
    const normTemplate = normalizarHorarioDia({
      entrada: plantillaEntrada,
      salida: plantillaSalida,
      comida: plantillaComida,
      cruzaMedianoche: false,
    });
    if (normTemplate) {
      setPlantillaEntrada(normTemplate.entrada);
      setPlantillaSalida(normTemplate.salida);
    }
    setDiasState(prev => {
      const updated = { ...prev };
      Object.keys(updated).forEach(k => {
        const idx = Number(k);
        if (updated[idx] && normTemplate) {
          updated[idx] = { ...normTemplate };
        }
      });
      return updated;
    });
    setFeedbackMsg({
      text: `Horario ${normTemplate?.entrada || plantillaEntrada} - ${normTemplate?.salida || plantillaSalida} (${plantillaComida}m comida) aplicado a todos los días activos.`,
      type: 'ok',
    });
  };

  const handleCopyDayToAllActive = (sourceIdx: number) => {
    const source = diasState[sourceIdx];
    if (!source) return;
    setDiasState(prev => {
      const updated = { ...prev };
      Object.keys(updated).forEach(k => {
        const idx = Number(k);
        if (updated[idx]) {
          updated[idx] = { ...source };
        }
      });
      return updated;
    });
    setFeedbackMsg({
      text: `Se copió el horario del ${NOMBRES_DIAS_CORTO[sourceIdx]} (${source.entrada} - ${source.salida}) al resto de los días activos.`,
      type: 'ok',
    });
  };

  const handleSave = () => {
    const cleanCode = code.trim().toUpperCase().replace(/\s+/g, '_');
    const cleanNombre = nombre.trim();
    if (!cleanCode || !cleanNombre) {
      setFeedbackMsg({
        text: '⚠️ Por favor ingresa tanto el Código corto (ej. ADMO) como el Nombre Descriptivo del horario.',
        type: 'err',
      });
      return;
    }

    const activeDays = Object.values(diasState).filter(Boolean);
    if (activeDays.length === 0) {
      setFeedbackMsg({
        text: '⚠️ Debes activar al menos un día laborable en la semana.',
        type: 'err',
      });
      return;
    }

    const normalizedDias: Record<number, DaySchedule | null> = {};
    for (let i = 0; i <= 6; i++) {
      normalizedDias[i] = diasState[i] ? normalizarHorarioDia(diasState[i]) : null;
    }

    onSaveHorario(cleanCode, {
      nombre: cleanNombre,
      dias: normalizedDias,
    });

    handleResetForm();
    setFeedbackMsg({
      text: `✓ Horario "${cleanCode} — ${cleanNombre}" guardado y normalizado correctamente.`,
      type: 'ok',
    });
  };

  // Exportar Catálogo de Horarios a Excel (.xlsx) para auditoría
  const handleExportExcel = async () => {
    const entries = Object.entries(horarios).sort(([a], [b]) => a.localeCompare(b, 'es'));
    if (entries.length === 0) {
      setFeedbackMsg({ text: '⚠️ No hay horarios configurados para exportar.', type: 'err' });
      return;
    }
    try {
      const [{ default: ExcelJS }, { default: saveAs }] = await Promise.all([
        import('exceljs'),
        import('file-saver'),
      ]);
      const wb = new ExcelJS.Workbook();
      wb.creator = 'CemenQtime';
      wb.created = new Date();

      const ws = wb.addWorksheet('Catálogo de Horarios', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      ws.columns = [
        { header: 'Código', key: 'codigo', width: 16 },
        { header: 'Nombre del Horario', key: 'nombre', width: 32 },
        { header: 'Colaboradores', key: 'asignados', width: 15 },
        { header: 'Días Activos', key: 'diasActivos', width: 13 },
        { header: 'Horas Netas/Sem', key: 'horasSem', width: 16 },
        { header: 'Lunes', key: 'd1', width: 22 },
        { header: 'Martes', key: 'd2', width: 22 },
        { header: 'Miércoles', key: 'd3', width: 22 },
        { header: 'Jueves', key: 'd4', width: 22 },
        { header: 'Viernes', key: 'd5', width: 22 },
        { header: 'Sábado', key: 'd6', width: 22 },
        { header: 'Domingo', key: 'd0', width: 22 },
        { header: 'Resumen', key: 'resumen', width: 34 },
      ];

      const headerRow = ws.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF171821' },
      };
      headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
      headerRow.height = 24;

      const formatDayCell = (d: DaySchedule | null | undefined): string => {
        if (!d) return 'Descanso';
        const comidaStr = d.comida ? ` (${d.comida}m com.)` : '';
        const noctStr = d.cruzaMedianoche ? ' [Nocturno]' : '';
        return `${d.entrada} - ${d.salida}${comidaStr}${noctStr}`;
      };

      const computeWeeklyNet = (dias: Record<number, DaySchedule | null>) => {
        let activeDays = 0;
        let totalMin = 0;
        for (let i = 0; i <= 6; i++) {
          const d = dias[i];
          if (!d) continue;
          activeDays++;
          const s = timeToMinutes(d.entrada);
          const e = timeToMinutes(d.salida);
          if (s !== null && e !== null) {
            let diff = e - s;
            if (diff <= 0 || d.cruzaMedianoche) diff += 24 * 60;
            totalMin += Math.max(0, diff - (d.comida || 0));
          }
        }
        return { activeDays, horasNetas: Math.round((totalMin / 60) * 100) / 100 };
      };

      for (const [cod, cfg] of entries) {
        const stats = computeWeeklyNet(cfg.dias || {});
        ws.addRow({
          codigo: cod,
          nombre: cfg.nombre || cod,
          asignados: assignedCountBySchedule[cod] || 0,
          diasActivos: stats.activeDays,
          horasSem: stats.horasNetas,
          d1: formatDayCell(cfg.dias?.[1]),
          d2: formatDayCell(cfg.dias?.[2]),
          d3: formatDayCell(cfg.dias?.[3]),
          d4: formatDayCell(cfg.dias?.[4]),
          d5: formatDayCell(cfg.dias?.[5]),
          d6: formatDayCell(cfg.dias?.[6]),
          d0: formatDayCell(cfg.dias?.[0]),
          resumen: formatScheduleHoursSummary(cfg),
        });
      }

      ws.autoFilter = { from: 'A1', to: 'M1' };
      const buffer = await wb.xlsx.writeBuffer();
      const fecha = new Date().toISOString().slice(0, 10);
      saveAs(
        new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        `Catalogo_Horarios_CemenQtime_${fecha}.xlsx`
      );
      setFeedbackMsg({
        text: `✓ Catálogo de ${entries.length} horario(s) exportado a Excel (.xlsx) para auditoría.`,
        type: 'ok',
      });
    } catch {
      setFeedbackMsg({
        text: '⚠️ No se pudo generar el Excel de horarios. Intenta de nuevo.',
        type: 'err',
      });
    }
  };

  return (
    <HeadlessModal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="max-w-5xl"
      title={
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 dark:bg-[#FEB95A]/15 border border-amber-500/35 dark:border-[#FEB95A]/35 flex items-center justify-center text-amber-600 dark:text-[#FEB95A]">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
              Catálogo y Creador Inteligente de Horarios
            </h3>
            <p className="text-xs text-slate-500 dark:text-[#87888C]">
              Usa plantillas de 1 clic, ajusta días individuales o clona horarios existentes
            </p>
          </div>
        </div>
      }
      subtitle={
        onSwitchToAssign ? (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onSwitchToAssign();
              }}
              className="px-3.5 py-1.5 rounded-xl bg-teal-500 dark:bg-[#A9DFD8] hover:bg-teal-600 dark:hover:bg-[#95d2ca] text-white dark:text-[#171821] text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" />
              <span>Asignar a Empleados</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <div className="overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* COLUMNA IZQUIERDA (5 cols): Catálogo de Horarios Registrados + Respaldo */}
          <div className="lg:col-span-5 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                Horarios Activos ({Object.keys(horarios).length})
              </h4>
              {editingCode && (
                <button
                  type="button"
                  onClick={handleResetForm}
                  className="text-[11px] font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  + Crear Nuevo
                </button>
              )}
            </div>

            <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {Object.keys(horarios).length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center border border-dashed border-slate-300 dark:border-slate-800 rounded-xl">
                  No hay horarios configurados. Usa una plantilla rápida a la derecha.
                </p>
              ) : (
                Object.keys(horarios).map(cod => {
                  const h = horarios[cod];
                  const asignados = assignedCountBySchedule[cod] || 0;
                  const isBeingEdited = editingCode === cod;
                  const hoursSummary = formatScheduleHoursSummary(h);
                  return (
                    <div
                      key={cod}
                      className={`p-3 rounded-xl border transition-all ${
                        isBeingEdited
                          ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-400 dark:border-amber-500 shadow-md'
                          : 'bg-slate-50 dark:bg-[#171821] border-slate-200 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] font-mono font-extrabold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30">
                              {cod}
                            </span>
                            <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                              {h.nombre}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 dark:bg-blue-500/15 text-sky-800 dark:text-blue-300 border border-sky-200 dark:border-blue-500/30 font-mono font-bold">
                              {asignados} colab.
                            </span>
                          </div>
                          <p className="text-[11px] text-amber-800 dark:text-amber-300 font-mono font-semibold mt-1">
                            {hoursSummary}
                          </p>
                          <div className="flex items-center gap-1 mt-1.5 font-mono text-[10px]">
                            {NOMBRES_DIAS_CORTO.map((name, idx) => (
                              <span
                                key={name}
                                className={`px-1.5 py-0.5 rounded ${
                                  h.dias[idx]
                                    ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 font-bold'
                                    : 'text-slate-400 dark:text-slate-500 line-through opacity-75'
                                }`}
                              >
                                {name}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEdit(cod)}
                            className="p-1.5 rounded-lg bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-transparent cursor-pointer shadow-xs"
                            title="Editar este horario"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicateSchedule(cod)}
                            className="p-1.5 rounded-lg bg-white hover:bg-sky-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-sky-700 dark:text-blue-300 border border-slate-200 dark:border-transparent cursor-pointer shadow-xs"
                            title="Duplicar horario como base para uno nuevo"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          {confirmDeleteCode === cod ? (
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteHorario(cod);
                                setConfirmDeleteCode(null);
                                if (editingCode === cod) handleResetForm();
                              }}
                              className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                              title="Confirmar eliminación"
                            >
                              ¿Borrar?
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteCode(cod)}
                              className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-transparent cursor-pointer"
                              title="Eliminar horario"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Exportar Auditoría Excel + Respaldo JSON */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#171821] border border-slate-200 dark:border-white/[0.08] space-y-2.5 text-xs">
              <button
                type="button"
                onClick={() => void handleExportExcel()}
                className="w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer shadow-xs transition-colors"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Exportar Horarios a Excel (.xlsx)
              </button>
              <span className="text-slate-700 dark:text-slate-300 text-[11px] font-bold block pt-1 border-t border-slate-200 dark:border-white/[0.06]">
                Respaldo de Catálogo y Asignaciones (.JSON)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onExportBackup}
                  className="flex-1 py-1.5 px-2.5 rounded-lg bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Download className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" /> Exportar
                </button>
                <label className="flex-1 py-1.5 px-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer shadow-xs">
                  <Upload className="w-3.5 h-3.5" /> Importar
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.[0]) {
                        onImportBackup(e.target.files[0]);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              </div>
            </div>
          </div>

          {/* COLUMNA DERECHA (7 cols): Editor Inteligente con Plantillas de 1 Clic */}
          <div className="lg:col-span-7 space-y-4 bg-slate-50 dark:bg-[#171821]/80 p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08]">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                {editingCode ? `Editando Horario: ${editingCode}` : 'Configurar Nuevo Horario'}
              </h4>
              <div className="flex items-center gap-2 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 font-bold">
                  {weeklySummary.activeDaysCount} días activos
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30 font-bold">
                  Total: {weeklySummary.totalWeeklyHours} hrs netas/sem
                </span>
              </div>
            </div>

            {feedbackMsg && (
              <div
                className={`p-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
                  feedbackMsg.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/40 text-emerald-800 dark:text-emerald-300'
                    : 'bg-rose-50 dark:bg-rose-500/15 border-rose-300 dark:border-rose-500/40 text-rose-800 dark:text-rose-300'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {feedbackMsg.text}
                </span>
                <button
                  type="button"
                  onClick={() => setFeedbackMsg(null)}
                  className="text-xs opacity-75 hover:opacity-100 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* 1. Plantillas Preconfiguradas de 1 Clic */}
            <div>
              <label className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1 mb-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                1. Cargar Plantilla Preconfigurada en 1 Clic (Opcional):
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5">
                {QUICK_PRESETS.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleApplyPreset(p)}
                    className="p-2.5 rounded-xl bg-white hover:bg-amber-50/60 dark:bg-[#21222D] dark:hover:bg-slate-800 border border-slate-200 dark:border-white/[0.08] hover:border-amber-400 dark:hover:border-amber-500/40 text-left transition-all cursor-pointer shadow-2xs"
                  >
                    <div className="text-[11px] font-bold text-slate-900 dark:text-slate-100">{p.label}</div>
                    <div className="text-[9px] text-slate-600 dark:text-slate-400 font-mono truncate mt-0.5">{p.sublabel}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* 2. Código y Nombre */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 block mb-1">
                  Código Corto *
                </label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  disabled={Boolean(editingCode)}
                  placeholder="Ej: ADMO, T1"
                  className="w-full text-xs rounded-lg px-3 py-2 bg-white dark:bg-[#21222D] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 outline-none focus:border-amber-500 font-mono font-bold disabled:opacity-50"
                  maxLength={12}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 block mb-1">
                  Nombre Descriptivo del Horario *
                </label>
                <input
                  type="text"
                  value={nombre}
                  onChange={(e) => setNombre(e.target.value)}
                  placeholder="Ej: Administrativo Lunes a Viernes"
                  className="w-full text-xs rounded-lg px-3 py-2 bg-white dark:bg-[#21222D] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 outline-none focus:border-amber-500 font-semibold"
                />
              </div>
            </div>

            {/* 3. Selección de días laborables + Botones rápidos */}
            <div>
              <div className="flex items-center justify-between flex-wrap gap-2 mb-1.5">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  2. Días Laborados (Clic para activar o descansar):
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleQuickSelectDays('lv')}
                    className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-[10px] font-bold cursor-pointer"
                  >
                    Lun a Vie
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickSelectDays('ls')}
                    className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-[10px] font-bold cursor-pointer"
                  >
                    Lun a Sáb
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickSelectDays('all')}
                    className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-[10px] font-bold cursor-pointer"
                  >
                    Todos
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1.5">
                {NOMBRES_DIAS_CORTO.map((name, idx) => {
                  const isActive = Boolean(diasState[idx]);
                  return (
                    <button
                      key={name}
                      type="button"
                      onClick={() => handleToggleDay(idx)}
                      className={`py-2 rounded-lg text-xs font-extrabold uppercase tracking-wider transition-all border cursor-pointer ${
                        isActive
                          ? 'bg-amber-500 text-slate-950 border-amber-500 shadow-sm'
                          : 'bg-white dark:bg-[#21222D] text-slate-600 dark:text-slate-400 border-slate-300 dark:border-white/10 hover:border-amber-400'
                      }`}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Aplicar Hora Masiva a los Días Seleccionados */}
            <div className="p-3 rounded-xl bg-white dark:bg-[#21222D] border border-slate-200 dark:border-white/[0.08] shadow-2xs">
              <div className="flex items-center gap-1.5 mb-2 text-amber-800 dark:text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                Aplicar misma Entrada / Salida a todos los días activos:
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
                <div>
                  <span className="text-[9px] text-slate-600 dark:text-slate-400 uppercase font-bold block mb-1">Entrada</span>
                  <input
                    type="time"
                    value={plantillaEntrada}
                    onChange={(e) => {
                      const nextEnt = e.target.value;
                      const prevEnt = plantillaEntrada;
                      setPlantillaEntrada(nextEnt);
                      if (nextEnt) {
                        setDiasState(prev => {
                          const updated = { ...prev };
                          Object.keys(updated).forEach(k => {
                            const idx = Number(k);
                            const d = updated[idx];
                            if (d && (d.entrada === prevEnt || (idx >= 1 && idx <= 5 && d.salida === plantillaSalida))) {
                              updated[idx] = normalizarHorarioDia({
                                ...d,
                                entrada: nextEnt,
                              });
                            }
                          });
                          return updated;
                        });
                      }
                    }}
                    className="w-full text-xs rounded-lg px-2 py-1.5 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 font-mono"
                  />
                </div>
                <div>
                  <span className="text-[9px] text-slate-600 dark:text-slate-400 uppercase font-bold block mb-1">Salida</span>
                  <input
                    type="time"
                    value={plantillaSalida}
                    onChange={(e) => {
                      const nextSal = e.target.value;
                      const prevSal = plantillaSalida;
                      setPlantillaSalida(nextSal);
                      if (nextSal) {
                        setDiasState(prev => {
                          const updated = { ...prev };
                          Object.keys(updated).forEach(k => {
                            const idx = Number(k);
                            const d = updated[idx];
                            if (d && (d.salida === prevSal || (idx >= 1 && idx <= 5 && d.entrada === plantillaEntrada))) {
                              updated[idx] = normalizarHorarioDia({
                                ...d,
                                salida: nextSal,
                              });
                            }
                          });
                          return updated;
                        });
                      }
                    }}
                    className="w-full text-xs rounded-lg px-2 py-1.5 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 font-mono"
                  />
                </div>
                <div>
                  <span className="text-[9px] text-slate-600 dark:text-slate-400 uppercase font-bold block mb-1">Comida (min)</span>
                  <input
                    type="number"
                    value={plantillaComida}
                    onChange={(e) => {
                      const nextCom = parseInt(e.target.value, 10) || 0;
                      const prevCom = plantillaComida;
                      setPlantillaComida(nextCom);
                      setDiasState(prev => {
                        const updated = { ...prev };
                        Object.keys(updated).forEach(k => {
                          const idx = Number(k);
                          const d = updated[idx];
                          if (d && d.comida === prevCom && idx >= 1 && idx <= 5) {
                            updated[idx] = { ...d, comida: nextCom };
                          }
                        });
                        return updated;
                      });
                    }}
                    min={0}
                    step={5}
                    className="w-full text-xs rounded-lg px-2 py-1.5 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 font-mono"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleApplyTemplate}
                  className="py-1.5 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition-all cursor-pointer shadow-xs"
                >
                  Aplicar a Todos
                </button>
              </div>
            </div>

            {/* 5. Detalle por Día Individual */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 block">
                3. Ajuste Fino por Día (Ej. Sábado sale más temprano):
              </label>
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {Object.keys(diasState)
                  .map(Number)
                  .filter(idx => Boolean(diasState[idx]))
                  .map(idx => {
                    const d = diasState[idx]!;
                    const netHrs = computeDayNetHours(d);
                    return (
                      <div
                        key={idx}
                        className="p-2.5 rounded-xl bg-white dark:bg-[#21222D] border border-slate-200 dark:border-white/[0.08] flex items-center gap-2 flex-wrap text-xs shadow-2xs"
                      >
                        <span className="w-11 text-center font-extrabold text-amber-800 dark:text-amber-300 uppercase text-[10px] py-1 bg-amber-100 dark:bg-amber-500/15 rounded-lg border border-amber-300 dark:border-amber-500/30">
                          {NOMBRES_DIAS_CORTO[idx]}
                        </span>
                        <input
                          type="time"
                          value={d.entrada}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDiasState(prev => {
                              const current = prev[idx]!;
                              const nextNight =
                                timeToMinutes(current.salida) !== null &&
                                timeToMinutes(val) !== null &&
                                timeToMinutes(current.salida)! <= timeToMinutes(val)! &&
                                timeToMinutes(val)! >= 12 * 60;
                              return {
                                ...prev,
                                [idx]: { ...current, entrada: val, cruzaMedianoche: nextNight },
                              };
                            });
                          }}
                          className="rounded-lg px-2 py-1 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 font-mono text-xs"
                        />
                        <span className="text-slate-500 text-[10px] font-semibold">a</span>
                        <input
                          type="time"
                          value={d.salida}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDiasState(prev => {
                              const current = prev[idx]!;
                              const nextNight =
                                timeToMinutes(val) !== null &&
                                timeToMinutes(current.entrada) !== null &&
                                timeToMinutes(val)! <= timeToMinutes(current.entrada)! &&
                                timeToMinutes(current.entrada)! >= 12 * 60;
                              return {
                                ...prev,
                                [idx]: { ...current, salida: val, cruzaMedianoche: nextNight },
                              };
                            });
                          }}
                          className="rounded-lg px-2 py-1 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 font-mono text-xs"
                        />
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            value={d.comida}
                            title="Minutos de comida"
                            onChange={(e) => {
                              const val = parseInt(e.target.value, 10) || 0;
                              setDiasState(prev => ({ ...prev, [idx]: { ...prev[idx]!, comida: val } }));
                            }}
                            className="w-14 rounded-lg px-1.5 py-1 bg-slate-50 dark:bg-[#171821] border border-slate-300 dark:border-white/10 text-slate-900 dark:text-slate-100 text-center font-mono text-xs"
                          />
                          <span className="text-[10px] text-slate-600 dark:text-slate-400 font-medium">m com.</span>
                        </div>

                        <span className="text-[10px] font-mono font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-500/25">
                          {netHrs}h netas
                        </span>

                        <label className="flex items-center gap-1 text-[10px] text-slate-700 dark:text-slate-300 hover:text-amber-700 dark:hover:text-amber-300 cursor-pointer ml-auto font-semibold">
                          <input
                            type="checkbox"
                            checked={Boolean(d.cruzaMedianoche)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setDiasState(prev => ({ ...prev, [idx]: { ...prev[idx]!, cruzaMedianoche: checked } }));
                            }}
                            className="rounded border-slate-300 dark:border-slate-700 text-amber-500"
                          />
                          <Moon className="w-3 h-3 text-amber-600 dark:text-amber-400 inline" />
                          <span>Nocturno</span>
                        </label>

                        <button
                          type="button"
                          onClick={() => handleCopyDayToAllActive(idx)}
                          className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-sky-700 dark:text-blue-300 border border-sky-200 dark:border-slate-700 cursor-pointer transition-colors"
                          title="Copiar el horario de este día al resto de los días activos"
                        >
                          Copiar a demás
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-slate-200 dark:border-white/[0.06] flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500 dark:text-[#87888C]">
            Los cambios se aplican y recalculan en automático sobre el reporte activo.
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-[#87888C] hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-5 py-2.5 rounded-xl text-xs font-extrabold uppercase tracking-wider bg-teal-600 dark:bg-[#A9DFD8] hover:bg-teal-500 dark:hover:bg-[#95d2ca] text-white dark:text-[#171821] shadow-md transition-all cursor-pointer"
            >
              {editingCode ? `Actualizar Horario (${editingCode})` : 'Guardar Nuevo Horario'}
            </button>
          </div>
        </div>
      </div>
    </HeadlessModal>
  );
};
