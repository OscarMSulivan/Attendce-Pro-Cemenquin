import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  DollarSign,
  Download,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Unlock,
  Users,
} from 'lucide-react';
import {
  DEFAULT_CALIBRATION_CONFIG,
  SALARY_PERIODICITY_LABELS,
  type CalibrationConfig,
  type EmployeeEvaluationRecord,
  type EvaluationCampaign,
  type SalaryPeriodicity,
} from '../../../types/evaluations';
import {
  buildDepartmentGerenciaMap,
  getUserAllowedGerencias,
  type DepartmentRecord,
  type PortalUser,
} from '../../../types/portal';
import {
  calculateAdjustedIncrement,
  calculateSuggestedIncrement,
  computeGerenciaBudgetSummary,
  exportCalibrationExcel,
  normalizeGerenciaKey,
} from '../../../services/evaluationService';

interface CalibrationPanelProps {
  campaign: EvaluationCampaign;
  records: EmployeeEvaluationRecord[];
  currentUser: PortalUser;
  canAdmin: boolean;
  departmentsCatalog?: DepartmentRecord[];
  portalUsers?: PortalUser[];
  onUpdateCampaign: (updated: EvaluationCampaign) => void | Promise<void>;
  onUpdateRecords: (updatedRecords: EmployeeEvaluationRecord[]) => void | Promise<void>;
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface DraftEdit {
  porcentajeAjustado?: number | null; // null significa restablecer al sugerido
  notaCalibracion?: string;
}

function formatMXN(value: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export const CalibrationPanel: React.FC<CalibrationPanelProps> = ({
  campaign,
  records,
  currentUser,
  canAdmin,
  departmentsCatalog = [],
  portalUsers = [],
  onUpdateCampaign,
  onUpdateRecords,
  onShowToast,
}) => {
  const calConfig: CalibrationConfig = useMemo(
    () => ({
      ...DEFAULT_CALIBRATION_CONFIG,
      ...(campaign.calibrationConfig || {}),
      departamentoGerenciaMap: {
        ...(campaign.calibrationConfig?.departamentoGerenciaMap || {}),
      },
      gerenciasConfirmadas: {
        ...(campaign.calibrationConfig?.gerenciasConfirmadas || {}),
      },
    }),
    [campaign.calibrationConfig],
  );

  // Mapa efectivo: Catálogo global de Departamentos -> Gerente + overrides específicos de la campaña
  const effectiveDeptMap = useMemo(() => {
    const globalMap = buildDepartmentGerenciaMap(departmentsCatalog, portalUsers);
    return {
      ...globalMap,
      ...(calConfig.departamentoGerenciaMap || {}),
    };
  }, [departmentsCatalog, portalUsers, calConfig.departamentoGerenciaMap]);

  // Estado local de configuración RH (para evitar guardar en cada tecla)
  const [topeInput, setTopeInput] = useState<string>(String(calConfig.topePorcentaje));
  const [periodicity, setPeriodicity] = useState<SalaryPeriodicity>(calConfig.periodicidadSueldo);
  const [showDeptMapper, setShowDeptMapper] = useState<boolean>(false);
  const [deptMapDraft, setDeptMapDraft] = useState<Record<string, string>>(effectiveDeptMap);

  // Borrador local de ajustes por registro (permite jugar con % en tiempo real sin saturar API)
  const [drafts, setDrafts] = useState<Record<string, DraftEdit>>({});
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedGerenciaKey, setSelectedGerenciaKey] = useState<string>('');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  useEffect(() => {
    setTopeInput(String(calConfig.topePorcentaje));
    setPeriodicity(calConfig.periodicidadSueldo);
    setDeptMapDraft(effectiveDeptMap);
  }, [campaign.id, calConfig.topePorcentaje, calConfig.periodicidadSueldo, effectiveDeptMap]);

  // Limpiar borradores al cambiar de campaña
  useEffect(() => {
    setDrafts({});
  }, [campaign.id]);

  // Aplicar borradores locales sobre los registros para cálculo en tiempo real
  const effectiveRecords = useMemo(() => {
    if (Object.keys(drafts).length === 0) return records;
    return records.map(rec => {
      const edit = drafts[rec.id];
      if (!edit) return rec;
      return {
        ...rec,
        porcentajeAjustado:
          edit.porcentajeAjustado === null
            ? undefined
            : edit.porcentajeAjustado !== undefined
              ? edit.porcentajeAjustado
              : rec.porcentajeAjustado,
        notaCalibracion:
          edit.notaCalibracion !== undefined ? edit.notaCalibracion : rec.notaCalibracion,
      };
    });
  }, [records, drafts]);

  const effectiveTope = useMemo(() => {
    const parsed = Number(topeInput);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : calConfig.topePorcentaje;
  }, [topeInput, calConfig.topePorcentaje]);

  const allSummaries = useMemo(
    () =>
      computeGerenciaBudgetSummary(
        effectiveRecords,
        effectiveTope,
        effectiveDeptMap,
      ),
    [effectiveRecords, effectiveTope, effectiveDeptMap],
  );

  // Filtrar gerencias permitidas si el usuario no es RH/Admin
  const allowedGerencias = useMemo(
    () => getUserAllowedGerencias(currentUser, departmentsCatalog),
    [currentUser, departmentsCatalog],
  );

  const visibleSummaries = useMemo(() => {
    if (canAdmin || allowedGerencias === null) return allSummaries;
    const allowedKeys = new Set(allowedGerencias.map(normalizeGerenciaKey).filter(Boolean));
    return allSummaries.filter(s => allowedKeys.has(s.gerenciaKey));
  }, [allSummaries, canAdmin, allowedGerencias]);

  useEffect(() => {
    if (visibleSummaries.length === 0) {
      setSelectedGerenciaKey('');
      return;
    }
    if (!visibleSummaries.some(s => s.gerenciaKey === selectedGerenciaKey)) {
      setSelectedGerenciaKey(visibleSummaries[0].gerenciaKey);
    }
  }, [visibleSummaries, selectedGerenciaKey]);

  const activeSummary = useMemo(
    () => visibleSummaries.find(s => s.gerenciaKey === selectedGerenciaKey) || null,
    [visibleSummaries, selectedGerenciaKey],
  );

  // Departamentos únicos detectados en los registros para el editor Depto -> Gerencia
  const detectedDepartments = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => {
      const d = (r.departamento || r.area || '').trim();
      if (d) set.add(d);
    });
    Object.keys(deptMapDraft).forEach(d => {
      if (d.trim()) set.add(d.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [records, deptMapDraft]);

  const isConfirmed = activeSummary
    ? Boolean(calConfig.gerenciasConfirmadas?.[activeSummary.gerenciaKey])
    : false;
  const confirmationInfo = activeSummary
    ? calConfig.gerenciasConfirmadas?.[activeSummary.gerenciaKey]
    : undefined;

  const isReadOnlyForUser =
    !canAdmin && (!calConfig.abiertaParaGerentes || isConfirmed);

  const hasUnsavedChanges = Object.keys(drafts).length > 0;

  const filteredActiveRecords = useMemo(() => {
    if (!activeSummary) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return activeSummary.records;
    return activeSummary.records.filter(
      r =>
        r.nombre.toLowerCase().includes(q) ||
        (r.empleadoId || '').toLowerCase().includes(q) ||
        (r.puesto || '').toLowerCase().includes(q) ||
        (r.departamento || '').toLowerCase().includes(q) ||
        (r.supervisor || '').toLowerCase().includes(q),
    );
  }, [activeSummary, searchTerm]);

  const handleSaveRhConfig = async (overrides?: Partial<CalibrationConfig>) => {
    const parsedTope = Number(topeInput);
    const cleanTope = Number.isFinite(parsedTope) && parsedTope >= 0 ? parsedTope : calConfig.topePorcentaje;
    const nextConfig: CalibrationConfig = {
      ...calConfig,
      topePorcentaje: cleanTope,
      periodicidadSueldo: periodicity,
      departamentoGerenciaMap: deptMapDraft,
      ...(overrides || {}),
    };
    await onUpdateCampaign({
      ...campaign,
      calibrationConfig: nextConfig,
      actualizadaEn: new Date().toISOString(),
    });
    onShowToast?.('Configuración de calibración actualizada.', 'success');
  };

  const handleToggleOpenForManagers = async () => {
    const nextOpen = !calConfig.abiertaParaGerentes;
    await handleSaveRhConfig({ abiertaParaGerentes: nextOpen });
  };

  const handleUpdatePctDraft = (recId: string, newPct: number) => {
    const clamped = Math.max(0, Math.round(newPct * 100) / 100);
    setDrafts(prev => ({
      ...prev,
      [recId]: {
        ...(prev[recId] || {}),
        porcentajeAjustado: clamped,
      },
    }));
  };

  const handleResetOneToSuggested = (recId: string) => {
    setDrafts(prev => ({
      ...prev,
      [recId]: {
        ...(prev[recId] || {}),
        porcentajeAjustado: null,
      },
    }));
  };

  const handleUpdateNotaDraft = (recId: string, nota: string) => {
    setDrafts(prev => ({
      ...prev,
      [recId]: {
        ...(prev[recId] || {}),
        notaCalibracion: nota,
      },
    }));
  };

  const handleResetGerenciaToSuggested = () => {
    if (!activeSummary) return;
    const nextDrafts: Record<string, DraftEdit> = { ...drafts };
    activeSummary.records.forEach(rec => {
      nextDrafts[rec.id] = {
        ...(nextDrafts[rec.id] || {}),
        porcentajeAjustado: null,
      };
    });
    setDrafts(nextDrafts);
    onShowToast?.('Porcentajes restablecidos al sugerido (recuerda guardar los cambios).', 'info');
  };

  const commitDraftsToRecords = async (): Promise<EmployeeEvaluationRecord[]> => {
    if (Object.keys(drafts).length === 0) return records;
    const nowIso = new Date().toISOString();
    const updatedList = records.map(rec => {
      const edit = drafts[rec.id];
      if (!edit) return rec;
      const nextPct =
        edit.porcentajeAjustado === null
          ? undefined
          : edit.porcentajeAjustado !== undefined
            ? edit.porcentajeAjustado
            : rec.porcentajeAjustado;
      return {
        ...rec,
        porcentajeAjustado: nextPct,
        notaCalibracion:
          edit.notaCalibracion !== undefined ? edit.notaCalibracion : rec.notaCalibracion,
        calibradoPor: currentUser.name,
        calibradoEn: nowIso,
        actualizadaEn: nowIso,
      };
    });
    setIsSaving(true);
    try {
      await onUpdateRecords(updatedList);
      setDrafts({});
      return updatedList;
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveChanges = async () => {
    if (activeSummary?.excedido) {
      onShowToast?.(
        `No puedes guardar mientras la gerencia ${activeSummary.gerenciaLabel} exceda su bolsa autorizada.`,
        'error',
      );
      return;
    }
    await commitDraftsToRecords();
    onShowToast?.('Cambios de calibración guardados.', 'success');
  };

  const handleConfirmGerencia = async () => {
    if (!activeSummary) return;
    if (activeSummary.excedido) {
      onShowToast?.(
        'La bolsa de la gerencia está excedida. Reduce algún porcentaje antes de confirmar.',
        'error',
      );
      return;
    }
    if (activeSummary.conSueldo === 0) {
      onShowToast?.(
        'No hay colaboradores con sueldo cargado en esta gerencia para confirmar.',
        'error',
      );
      return;
    }

    await commitDraftsToRecords();

    const nextConfirmations = {
      ...(calConfig.gerenciasConfirmadas || {}),
      [activeSummary.gerenciaKey]: {
        confirmadoPor: currentUser.name,
        confirmadoPorId: currentUser.id,
        confirmadoEn: new Date().toISOString(),
        bolsaAutorizadaPesos: activeSummary.bolsaAutorizadaPesos,
        totalAsignadoPesos: activeSummary.totalAsignadoPesos,
      },
    };

    await onUpdateCampaign({
      ...campaign,
      calibrationConfig: {
        ...calConfig,
        gerenciasConfirmadas: nextConfirmations,
      },
      actualizadaEn: new Date().toISOString(),
    });
    onShowToast?.(
      `Calibración de ${activeSummary.gerenciaLabel} confirmada y enviada a RH.`,
      'success',
    );
  };

  const handleReopenGerencia = async () => {
    if (!activeSummary || !canAdmin) return;
    const nextConfirmations = { ...(calConfig.gerenciasConfirmadas || {}) };
    delete nextConfirmations[activeSummary.gerenciaKey];
    await onUpdateCampaign({
      ...campaign,
      calibrationConfig: {
        ...calConfig,
        gerenciasConfirmadas: nextConfirmations,
      },
      actualizadaEn: new Date().toISOString(),
    });
    onShowToast?.(`Calibración de ${activeSummary.gerenciaLabel} reabierta para edición.`, 'info');
  };

  const handleExport = async (gerenciaFilter?: string) => {
    setIsExporting(true);
    try {
      await exportCalibrationExcel(campaign, effectiveRecords, gerenciaFilter);
      onShowToast?.('Excel de calibración salarial descargado.', 'success');
    } catch (err) {
      onShowToast?.(
        `Error al exportar Excel: ${err instanceof Error ? err.message : 'desconocido'}`,
        'error',
      );
    } finally {
      setIsExporting(false);
    }
  };

  const periodicityLabel = SALARY_PERIODICITY_LABELS[calConfig.periodicidadSueldo] || 'Mensual';

  // Si es Gerente y RH aún no abre la calibración
  if (!canAdmin && !calConfig.abiertaParaGerentes) {
    return (
      <div className="bg-slate-900/60 border border-slate-700/80 rounded-2xl p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6 text-amber-400" />
        </div>
        <h3 className="text-lg font-bold text-slate-100">
          Calibración Salarial aún no habilitada por RH
        </h3>
        <p className="text-sm text-slate-400 max-w-md mx-auto">
          Recursos Humanos todavía no abre la etapa de calibración para la campaña{' '}
          <span className="font-semibold text-slate-200">{campaign.nombre}</span>. Cuando se
          habilite, podrás distribuir la bolsa salarial de tus gerencias asignadas aquí.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Panel de Configuración exclusivo para RH / Admin */}
      {canAdmin && (
        <div className="bg-slate-900/60 border border-slate-700/80 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30">
                <Settings2 className="w-4 h-4 text-indigo-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-100">
                  Parámetros de Calibración Salarial (RH)
                </h3>
                <p className="text-xs text-slate-400">
                  Define el tope % para calificación 100, la periodicidad del sueldo y la apertura para Gerentes.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowDeptMapper(prev => !prev)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors"
              >
                <Building2 className="w-3.5 h-3.5 text-sky-400" />
                {showDeptMapper ? 'Ocultar' : 'Mapear'} Deptos → Gerencias
              </button>
              <button
                type="button"
                onClick={() => handleExport()}
                disabled={isExporting || allSummaries.length === 0}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar Todas las Gerencias
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                Tope % (Calificación 100)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  value={topeInput}
                  onChange={e => setTopeInput(e.target.value)}
                  className="w-24 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-sm font-semibold text-slate-100 focus:outline-none focus:border-indigo-500"
                />
                <span className="text-xs text-slate-400">% máx. sugerido</span>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                Periodicidad del Sueldo (Excel)
              </label>
              <select
                value={periodicity}
                onChange={e => setPeriodicity(e.target.value as SalaryPeriodicity)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                {(Object.keys(SALARY_PERIODICITY_LABELS) as SalaryPeriodicity[]).map(key => (
                  <option key={key} value={key}>
                    {SALARY_PERIODICITY_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={() => handleSaveRhConfig()}
                className="w-full px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                Guardar Parámetros
              </button>
            </div>

            <div className="flex items-end">
              <button
                type="button"
                onClick={handleToggleOpenForManagers}
                className={`w-full px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors ${
                  calConfig.abiertaParaGerentes
                    ? 'bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border-emerald-500/40'
                    : 'bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border-amber-500/40'
                }`}
              >
                {calConfig.abiertaParaGerentes ? (
                  <>
                    <Unlock className="w-3.5 h-3.5" />
                    Abierta para Gerentes
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    Cerrada para Gerentes
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Catálogo Departamento -> Gerencia */}
          {showDeptMapper && (
            <div className="pt-3 border-t border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                    Catálogo Departamento → Gerencia
                  </h4>
                  <p className="text-xs text-slate-400">
                    Asigna qué Gerencia calibra cada departamento. Si un empleado ya trae Gerencia en el Excel, esa tiene prioridad.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleSaveRhConfig({ departamentoGerenciaMap: deptMapDraft })}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white flex items-center gap-1.5 transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  Guardar Mapeo
                </button>
              </div>

              {detectedDepartments.length === 0 ? (
                <p className="text-xs text-slate-400 italic">
                  Aún no hay departamentos detectados en los registros de esta campaña. Carga el Excel con la columna Departamento o asígnalos en el Directorio de Empleados.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                  {detectedDepartments.map(dept => (
                    <div
                      key={dept}
                      className="flex items-center gap-2 bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5"
                    >
                      <span
                        className="text-xs font-medium text-slate-300 truncate flex-1"
                        title={dept}
                      >
                        {dept}
                      </span>
                      <span className="text-slate-500 text-xs">→</span>
                      <input
                        type="text"
                        placeholder="Nombre Gerencia"
                        value={deptMapDraft[dept] || ''}
                        onChange={e =>
                          setDeptMapDraft(prev => ({ ...prev, [dept]: e.target.value }))
                        }
                        className="w-40 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-sky-500"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Selector de Gerencias */}
      {visibleSummaries.length === 0 ? (
        <div className="bg-slate-900/60 border border-slate-700/80 rounded-2xl p-8 text-center space-y-2">
          <Users className="w-8 h-8 text-slate-500 mx-auto" />
          <h3 className="text-base font-bold text-slate-200">
            No hay gerencias disponibles para calibrar
          </h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {canAdmin
              ? 'Sincroniza el padrón o importa el Excel con las columnas Sueldo, Departamento y Gerencia.'
              : 'Tu usuario no tiene gerencias asignadas que coincidan con los registros de esta campaña. Solicita a RH que verifique tus gerencias asignadas.'}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {visibleSummaries.map(summary => {
              const isSelected = summary.gerenciaKey === selectedGerenciaKey;
              const gerConfirmed = Boolean(calConfig.gerenciasConfirmadas?.[summary.gerenciaKey]);
              return (
                <button
                  key={summary.gerenciaKey}
                  type="button"
                  onClick={() => setSelectedGerenciaKey(summary.gerenciaKey)}
                  className={`text-left p-3.5 rounded-xl border transition-all ${
                    isSelected
                      ? 'bg-indigo-500/15 border-indigo-500/60 ring-1 ring-indigo-500/40'
                      : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <span className="text-sm font-bold text-slate-100 truncate">
                      {summary.gerenciaLabel}
                    </span>
                    {summary.excedido ? (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                        Excedida
                      </span>
                    ) : gerConfirmed ? (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                        Confirmada
                      </span>
                    ) : (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                        En calibración
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="block text-[10px] text-slate-400">Bolsa autorizada</span>
                      <span className="font-semibold text-slate-200 tabular-nums">
                        {formatMXN(summary.bolsaAutorizadaPesos)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-slate-400">Saldo disponible</span>
                      <span
                        className={`font-semibold tabular-nums ${
                          summary.excedido ? 'text-rose-400' : 'text-emerald-400'
                        }`}
                      >
                        {formatMXN(summary.saldoDisponiblePesos)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      {summary.conSueldo}/{summary.totalColaboradores} con sueldo
                    </span>
                    <span>
                      Prom: {summary.porcentajePromedioAsignado.toFixed(2)}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Panel de Bolsa y Tabla de la Gerencia seleccionada */}
          {activeSummary && (
            <div className="space-y-4">
              {/* Barra Sticky de Bolsa Salarial */}
              <div className="sticky top-2 z-20 bg-slate-900/95 backdrop-blur-md border border-slate-700/80 rounded-2xl p-4 shadow-xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-emerald-400" />
                      <h3 className="text-base font-bold text-slate-100">
                        Gerencia: {activeSummary.gerenciaLabel}
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-300 border border-slate-700">
                        Sueldos: {periodicityLabel} · Tope base {effectiveTope}%
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Puedes subir o bajar el % individual libremente (sin tope por empleado), siempre que el Total Asignado no supere la Bolsa Autorizada en pesos.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isReadOnlyForUser && (
                      <button
                        type="button"
                        onClick={handleResetGerenciaToSuggested}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restablecer al sugerido
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleExport(activeSummary.gerenciaLabel)}
                      disabled={isExporting}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      Exportar Excel
                    </button>

                    {hasUnsavedChanges && !isReadOnlyForUser && (
                      <button
                        type="button"
                        onClick={handleSaveChanges}
                        disabled={isSaving || activeSummary.excedido}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {isSaving ? 'Guardando...' : 'Guardar Cambios'}
                      </button>
                    )}

                    {isConfirmed ? (
                      canAdmin ? (
                        <button
                          type="button"
                          onClick={handleReopenGerencia}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/40 flex items-center gap-1.5 transition-colors"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          Reabrir Calibración
                        </button>
                      ) : (
                        <span className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Confirmada
                        </span>
                      )
                    ) : (
                      !isReadOnlyForUser && (
                        <button
                          type="button"
                          onClick={handleConfirmGerencia}
                          disabled={
                            isSaving || activeSummary.excedido || activeSummary.conSueldo === 0
                          }
                          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Confirmar Calibración
                        </button>
                      )
                    )}
                  </div>
                </div>

                {/* KPIs de Bolsa */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                    <span className="block text-[11px] font-medium text-slate-400">
                      Nómina Base ({periodicityLabel})
                    </span>
                    <span className="text-lg font-bold text-slate-100 tabular-nums">
                      {formatMXN(activeSummary.nominaActualPesos)}
                    </span>
                  </div>
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                    <span className="block text-[11px] font-medium text-slate-400">
                      Bolsa Autorizada ($)
                    </span>
                    <span className="text-lg font-bold text-sky-400 tabular-nums">
                      {formatMXN(activeSummary.bolsaAutorizadaPesos)}
                    </span>
                  </div>
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                    <span className="block text-[11px] font-medium text-slate-400">
                      Total Asignado ($)
                    </span>
                    <span
                      className={`text-lg font-bold tabular-nums ${
                        activeSummary.excedido ? 'text-rose-400' : 'text-indigo-400'
                      }`}
                    >
                      {formatMXN(activeSummary.totalAsignadoPesos)}
                    </span>
                  </div>
                  <div
                    className={`rounded-xl p-3 border ${
                      activeSummary.excedido
                        ? 'bg-rose-500/15 border-rose-500/40'
                        : 'bg-emerald-500/10 border-emerald-500/30'
                    }`}
                  >
                    <span className="block text-[11px] font-medium text-slate-300">
                      {activeSummary.excedido ? 'Excedente sobre Bolsa' : 'Saldo Disponible'}
                    </span>
                    <span
                      className={`text-lg font-bold tabular-nums ${
                        activeSummary.excedido ? 'text-rose-300' : 'text-emerald-300'
                      }`}
                    >
                      {formatMXN(activeSummary.saldoDisponiblePesos)}
                    </span>
                  </div>
                </div>

                {/* Barra de progreso de consumo de bolsa */}
                {activeSummary.bolsaAutorizadaPesos > 0 && (
                  <div className="space-y-1">
                    <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-200 ${
                          activeSummary.excedido
                            ? 'bg-rose-500'
                            : activeSummary.totalAsignadoPesos / activeSummary.bolsaAutorizadaPesos >= 0.95
                              ? 'bg-emerald-500'
                              : 'bg-sky-500'
                        }`}
                        style={{
                          width: `${Math.min(
                            100,
                            (activeSummary.totalAsignadoPesos / activeSummary.bolsaAutorizadaPesos) *
                              100,
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        Uso de bolsa:{' '}
                        <strong className="text-slate-200 tabular-nums">
                          {(
                            (activeSummary.totalAsignadoPesos /
                              activeSummary.bolsaAutorizadaPesos) *
                            100
                          ).toFixed(1)}
                          %
                        </strong>
                      </span>
                      <span>
                        % Promedio sugerido:{' '}
                        <strong className="text-slate-300">
                          {activeSummary.porcentajePromedioSugerido.toFixed(2)}%
                        </strong>{' '}
                        → Calibrado:{' '}
                        <strong className="text-indigo-300">
                          {activeSummary.porcentajePromedioAsignado.toFixed(2)}%
                        </strong>
                      </span>
                    </div>
                  </div>
                )}

                {activeSummary.excedido && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>
                      El total asignado supera la bolsa autorizada por{' '}
                      <strong>{formatMXN(Math.abs(activeSummary.saldoDisponiblePesos))}</strong>.
                      Reduce algún porcentaje para poder guardar o confirmar.
                    </span>
                  </div>
                )}

                {confirmationInfo && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>
                      Confirmada por <strong>{confirmationInfo.confirmadoPor}</strong> el{' '}
                      {new Date(confirmationInfo.confirmadoEn).toLocaleString('es-MX')}.
                    </span>
                  </div>
                )}
              </div>

              {/* Aviso si faltan sueldos */}
              {activeSummary.sinSueldo > 0 && (
                <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    <strong>{activeSummary.sinSueldo}</strong> colaborador(es) en esta gerencia no
                    tienen sueldo capturado aún y no suman a la bolsa. Sube el Excel con la columna{' '}
                    <strong>Sueldo</strong> desde la pestaña de Evaluaciones.
                  </span>
                </div>
              )}

              {/* Buscador */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="Buscar colaborador, ID, puesto o supervisor..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900/70 border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <span className="text-xs text-slate-400">
                  Mostrando {filteredActiveRecords.length} de {activeSummary.totalColaboradores}{' '}
                  colaboradores
                </span>
              </div>

              {/* Tabla de Calibración */}
              <div className="bg-slate-900/60 border border-slate-700/80 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] uppercase tracking-wider text-slate-400">
                        <th className="py-3 px-3 font-semibold">Colaborador</th>
                        <th className="py-3 px-2 font-semibold text-center">Calif.</th>
                        <th className="py-3 px-2 font-semibold text-right">
                          Sueldo ({periodicityLabel})
                        </th>
                        <th className="py-3 px-2 font-semibold text-right">Sugerido</th>
                        <th className="py-3 px-3 font-semibold text-center">% Calibrado</th>
                        <th className="py-3 px-2 font-semibold text-right">Incremento ($)</th>
                        <th className="py-3 px-2 font-semibold text-right">Nuevo Sueldo</th>
                        <th className="py-3 px-3 font-semibold">Nota Gerencia</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 text-xs">
                      {filteredActiveRecords.map(rec => {
                        const salary =
                          typeof rec.sueldoActual === 'number' && rec.sueldoActual > 0
                            ? rec.sueldoActual
                            : 0;
                        const sug = calculateSuggestedIncrement(
                          rec.calificacionFinal,
                          salary,
                          effectiveTope,
                        );
                        const isModified =
                          rec.porcentajeAjustado !== undefined &&
                          rec.porcentajeAjustado !== null &&
                          Math.abs(rec.porcentajeAjustado - sug.porcentajeSugerido) > 0.005;
                        const pctActual =
                          rec.porcentajeAjustado !== undefined && rec.porcentajeAjustado !== null
                            ? rec.porcentajeAjustado
                            : sug.porcentajeSugerido;
                        const adj = calculateAdjustedIncrement(salary, pctActual);
                        const deltaPesos = adj.incrementoAjustadoPesos - sug.incrementoSugeridoPesos;

                        return (
                          <tr
                            key={rec.id}
                            className={`transition-colors hover:bg-slate-800/40 ${
                              isModified ? 'bg-indigo-500/5' : ''
                            }`}
                          >
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-100">{rec.nombre}</div>
                              <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-2">
                                {rec.empleadoId && <span>#{rec.empleadoId}</span>}
                                {rec.puesto && <span>{rec.puesto}</span>}
                                {(rec.departamento || rec.area) && (
                                  <span className="text-sky-400/90">
                                    {rec.departamento || rec.area}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-2.5 px-2 text-center">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full font-bold tabular-nums ${
                                  rec.calificacionFinal >= 90
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : rec.calificacionFinal >= 75
                                      ? 'bg-sky-500/15 text-sky-300'
                                      : 'bg-amber-500/15 text-amber-300'
                                }`}
                              >
                                {rec.calificacionFinal.toFixed(1)}
                              </span>
                              {rec.status !== 'completada' && (
                                <div className="text-[10px] text-amber-400 mt-0.5">
                                  Eval. pendiente
                                </div>
                              )}
                            </td>

                            <td className="py-2.5 px-2 text-right font-medium text-slate-200 tabular-nums">
                              {salary > 0 ? (
                                formatMXN(salary)
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px]">
                                  Sin sueldo
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-2 text-right tabular-nums">
                              {salary > 0 ? (
                                <>
                                  <div className="font-semibold text-slate-300">
                                    {sug.porcentajeSugerido.toFixed(2)}%
                                  </div>
                                  <div className="text-[11px] text-slate-400">
                                    {formatMXN(sug.incrementoSugeridoPesos)}
                                  </div>
                                </>
                              ) : (
                                <span className="text-slate-500">—</span>
                              )}
                            </td>

                            <td className="py-2.5 px-3">
                              {salary > 0 ? (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isReadOnlyForUser}
                                    onClick={() =>
                                      handleUpdatePctDraft(rec.id, Math.max(0, pctActual - 0.5))
                                    }
                                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40"
                                    title="-0.5%"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="number"
                                    step="0.1"
                                    min="0"
                                    disabled={isReadOnlyForUser}
                                    value={pctActual}
                                    onChange={e => {
                                      const val = Number(e.target.value);
                                      if (Number.isFinite(val) && val >= 0) {
                                        handleUpdatePctDraft(rec.id, val);
                                      }
                                    }}
                                    className={`w-16 px-1.5 py-1 rounded text-center font-bold tabular-nums bg-slate-950 border focus:outline-none focus:border-indigo-500 disabled:opacity-60 ${
                                      isModified
                                        ? 'border-indigo-500/70 text-indigo-300'
                                        : 'border-slate-700 text-slate-100'
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    disabled={isReadOnlyForUser}
                                    onClick={() => handleUpdatePctDraft(rec.id, pctActual + 0.5)}
                                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40"
                                    title="+0.5%"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                  {isModified && !isReadOnlyForUser && (
                                    <button
                                      type="button"
                                      onClick={() => handleResetOneToSuggested(rec.id)}
                                      className="p-1 rounded text-slate-400 hover:text-amber-300"
                                      title="Volver al % sugerido"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <div className="text-center text-slate-500">—</div>
                              )}
                            </td>

                            <td className="py-2.5 px-2 text-right tabular-nums">
                              {salary > 0 ? (
                                <>
                                  <div className="font-bold text-emerald-300">
                                    {formatMXN(adj.incrementoAjustadoPesos)}
                                  </div>
                                  {Math.abs(deltaPesos) >= 0.01 && (
                                    <div
                                      className={`text-[10px] font-semibold ${
                                        deltaPesos > 0 ? 'text-indigo-300' : 'text-amber-300'
                                      }`}
                                    >
                                      {deltaPesos > 0 ? '+' : ''}
                                      {formatMXN(deltaPesos)}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-500">—</span>
                              )}
                            </td>

                            <td className="py-2.5 px-2 text-right font-semibold text-slate-100 tabular-nums">
                              {salary > 0 ? formatMXN(adj.nuevoSueldo) : '—'}
                            </td>

                            <td className="py-2.5 px-3 min-w-[160px]">
                              <input
                                type="text"
                                disabled={isReadOnlyForUser || salary <= 0}
                                value={rec.notaCalibracion || ''}
                                onChange={e => handleUpdateNotaDraft(rec.id, e.target.value)}
                                placeholder="Justificación..."
                                className="w-full px-2 py-1 rounded bg-slate-950/70 border border-slate-800 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
