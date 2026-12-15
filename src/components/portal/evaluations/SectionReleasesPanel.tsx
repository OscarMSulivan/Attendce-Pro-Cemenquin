/**
 * Panel de Liberación Paulatina por Secciones (Listas de Supervisor, Departamentos o Gerencias)
 * Permite a RH/Admin habilitar cada sección de forma independiente con su propio rango de fechas.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  Lock,
  Unlock,
  Users,
} from 'lucide-react';
import {
  getRecordSectionKey,
  type EmployeeEvaluationRecord,
  type EvaluationCampaign,
  type EvaluationSectionRelease,
  type SectionReleaseMode,
} from '../../../types/evaluations';

interface SectionReleasesPanelProps {
  campaign: EvaluationCampaign;
  records: EmployeeEvaluationRecord[];
  currentUserName: string;
  onSaveSectionConfig: (next: {
    sectionReleaseEnabled: boolean;
    sectionReleaseMode: SectionReleaseMode;
    sectionReleases: Record<string, EvaluationSectionRelease>;
  }) => void;
}

const MODE_OPTIONS: { id: SectionReleaseMode; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'departamento', label: 'Por Departamentos', icon: Building2 },
  { id: 'supervisor', label: 'Por Listas de Supervisor', icon: Users },
  { id: 'gerencia', label: 'Por Gerencias', icon: Layers },
];

export const SectionReleasesPanel: React.FC<SectionReleasesPanelProps> = ({
  campaign,
  records,
  currentUserName,
  onSaveSectionConfig,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [enabled, setEnabled] = useState<boolean>(Boolean(campaign.sectionReleaseEnabled));
  const [mode, setMode] = useState<SectionReleaseMode>(campaign.sectionReleaseMode || 'departamento');
  const [releases, setReleases] = useState<Record<string, EvaluationSectionRelease>>(
    campaign.sectionReleases || {}
  );
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setEnabled(Boolean(campaign.sectionReleaseEnabled));
    setMode(campaign.sectionReleaseMode || 'departamento');
    setReleases(campaign.sectionReleases || {});
    setDirty(false);
  }, [campaign.id, campaign.sectionReleaseEnabled, campaign.sectionReleaseMode, campaign.sectionReleases]);

  const todayISO = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const sections = useMemo(() => {
    const tempCamp: EvaluationCampaign = { ...campaign, sectionReleaseMode: mode };
    const map = new Map<string, { key: string; total: number; completed: number }>();
    for (const r of records) {
      const k = getRecordSectionKey(tempCamp, r);
      const cur = map.get(k) || { key: k, total: 0, completed: 0 };
      cur.total++;
      if (r.status === 'completada') cur.completed++;
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key, 'es'));
  }, [campaign, mode, records]);

  const openNowCount = useMemo(() => {
    if (!enabled) return sections.length;
    return sections.filter(s => {
      const rel = releases[s.key];
      if (!rel?.habilitada) return false;
      if (rel.fechaInicio && todayISO < rel.fechaInicio) return false;
      if (rel.fechaFin && todayISO > rel.fechaFin) return false;
      return true;
    }).length;
  }, [enabled, releases, sections, todayISO]);

  const updateSection = (key: string, patch: Partial<EvaluationSectionRelease>) => {
    setReleases(prev => {
      const current = prev[key] || { habilitada: false };
      return {
        ...prev,
        [key]: {
          ...current,
          ...patch,
          ...(patch.habilitada
            ? { liberadaEn: new Date().toISOString(), liberadaPor: currentUserName }
            : {}),
        },
      };
    });
    setDirty(true);
  };

  const handleBulkToggle = (habilitada: boolean) => {
    const now = new Date().toISOString();
    setReleases(prev => {
      const next = { ...prev };
      for (const s of sections) {
        next[s.key] = {
          ...(next[s.key] || {}),
          habilitada,
          ...(habilitada ? { liberadaEn: now, liberadaPor: currentUserName } : {}),
        };
      }
      return next;
    });
    setDirty(true);
  };

  const handleSave = () => {
    onSaveSectionConfig({
      sectionReleaseEnabled: enabled,
      sectionReleaseMode: mode,
      sectionReleases: releases,
    });
    setDirty(false);
  };

  return (
    <div className="rounded-2xl bg-[#1C1F2B] border border-white/[0.08] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-white/[0.02] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#A9DFD8]/15 border border-[#A9DFD8]/25 flex items-center justify-center shrink-0">
            <Calendar className="w-4 h-4 text-[#A9DFD8]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-extrabold text-white">
                Liberación Paulatina por Secciones
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  enabled
                    ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] border-[#A9DFD8]/30'
                    : 'bg-white/[0.05] text-slate-400 border-white/[0.08]'
                }`}
              >
                {enabled
                  ? `Activa · ${openNowCount}/${sections.length} abiertas hoy`
                  : 'Global (todas abiertas)'}
              </span>
              {dirty && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-400/30">
                  Cambios sin guardar
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Libera evaluaciones por etapas eligiendo Listas, Departamentos o Gerencias con su propia ventana de fechas.
            </p>
          </div>
        </div>
        {expanded ? (
          <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="px-5 pb-5 pt-3 border-t border-white/[0.08] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enabled}
                onChange={e => {
                  setEnabled(e.target.checked);
                  setDirty(true);
                }}
                className="w-4 h-4 accent-[#A9DFD8] rounded cursor-pointer"
              />
              <span className="text-xs font-bold text-slate-200">
                Controlar apertura por secciones y fechas independientes
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              {MODE_OPTIONS.map(opt => {
                const Icon = opt.icon;
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setMode(opt.id);
                      setDirty(true);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                      active
                        ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] border-[#A9DFD8]/40'
                        : 'bg-white/[0.03] text-slate-300 border-white/[0.08] hover:border-white/20'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {enabled && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-400">
                  {sections.length} sección(es) detectada(s) en la campaña. Solo las habilitadas dentro de su rango estarán abiertas para supervisores.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleBulkToggle(true)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-bold cursor-pointer"
                  >
                    Habilitar todas
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkToggle(false)}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 border border-white/[0.1] font-bold cursor-pointer"
                  >
                    Pausar todas
                  </button>
                </div>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-xl border border-white/[0.08] divide-y divide-white/[0.06]">
                {sections.map(sec => {
                  const rel = releases[sec.key] || { habilitada: false };
                  const isOpen =
                    rel.habilitada &&
                    (!rel.fechaInicio || todayISO >= rel.fechaInicio) &&
                    (!rel.fechaFin || todayISO <= rel.fechaFin);
                  const isScheduled = rel.habilitada && Boolean(rel.fechaInicio && todayISO < rel.fechaInicio);
                  const isExpired = rel.habilitada && Boolean(rel.fechaFin && todayISO > rel.fechaFin);

                  return (
                    <div
                      key={sec.key}
                      className="px-3.5 py-2.5 bg-[#171821]/60 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-[180px] flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-extrabold text-white">{sec.key}</span>
                          <span className="text-[10px] text-slate-400">
                            {sec.completed}/{sec.total} evaluados
                          </span>
                          {isOpen && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-bold">
                              Abierta hoy
                            </span>
                          )}
                          {isScheduled && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-bold">
                              Programada
                            </span>
                          )}
                          {isExpired && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-bold">
                              Cerrada por fecha
                            </span>
                          )}
                          {!rel.habilitada && (
                            <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-400 text-[10px] font-bold">
                              Sin liberar
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1 text-[10px] text-slate-400">
                          Del
                          <input
                            type="date"
                            value={rel.fechaInicio || ''}
                            onChange={e => updateSection(sec.key, { fechaInicio: e.target.value || undefined })}
                            className="px-2 py-1 rounded-lg bg-[#1C1F2B] border border-white/[0.1] text-slate-200 text-[11px]"
                          />
                        </label>
                        <label className="flex items-center gap-1 text-[10px] text-slate-400">
                          Al
                          <input
                            type="date"
                            value={rel.fechaFin || ''}
                            onChange={e => updateSection(sec.key, { fechaFin: e.target.value || undefined })}
                            className="px-2 py-1 rounded-lg bg-[#1C1F2B] border border-white/[0.1] text-slate-200 text-[11px]"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => updateSection(sec.key, { habilitada: !rel.habilitada })}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                            rel.habilitada
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/30'
                              : 'bg-white/[0.05] text-slate-300 border-white/[0.1] hover:bg-white/[0.1]'
                          }`}
                        >
                          {rel.habilitada ? (
                            <>
                              <Unlock className="w-3 h-3" /> Liberada
                            </>
                          ) : (
                            <>
                              <Lock className="w-3 h-3" /> Liberar
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d6ce] text-[#171821] text-xs font-extrabold cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Guardar liberación por secciones
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
