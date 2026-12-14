/**
 * Módulo visual de Migración Selectiva JSON -> MySQL (exclusivo Administrador General).
 * Permite previsualizar qué registros existen en los archivos JSON del servidor (o subidos desde PC)
 * comparados contra las tablas MySQL actuales, aplicar un "Corte Limpio" o migración total,
 * y verificar el resultado fila por fila sin tocar consola.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileJson,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';

interface MigrationCollectionInfo {
  key: string;
  label: string;
  description: string;
  category: 'catalogo' | 'historico';
  recommendedForCleanCut: boolean;
  jsonCount: number;
  mysqlCount: number;
}

interface PreviewResponse {
  ok: boolean;
  dbEngine: string;
  sourceFiles: {
    portalDb: boolean;
    biometricHub: boolean;
    whatsappConfig: boolean;
    auditLog: boolean;
  };
  collections: MigrationCollectionInfo[];
  error?: string;
}

interface RunResultRow {
  key: string;
  label: string;
  migratedFromJson: number;
  mysqlCountAfter: number;
}

interface MysqlMigrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onMigrationComplete?: () => void;
}

const CLEAN_CUT_GROUPS = [
  'users',
  'employees',
  'departments',
  'schedules',
  'config',
  'biometric_devices',
  'whatsapp_config',
];

export const MysqlMigrationModal: React.FC<MysqlMigrationModalProps> = ({
  isOpen,
  onClose,
  onMigrationComplete,
}) => {
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [sourceMode, setSourceMode] = useState<'server' | 'upload'>('server');
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set(CLEAN_CUT_GROUPS));
  const [runResults, setRunResults] = useState<RunResultRow[] | null>(null);
  const [confirmReady, setConfirmReady] = useState(false);

  // Archivos JSON cargados desde la PC del administrador (opcional)
  const [uploadedPortalDb, setUploadedPortalDb] = useState<Record<string, any> | null>(null);
  const [uploadedBioHub, setUploadedBioHub] = useState<Record<string, any> | null>(null);
  const [uploadedWaCfg, setUploadedWaCfg] = useState<Record<string, any> | null>(null);
  const [uploadedAuditLines, setUploadedAuditLines] = useState<string[] | null>(null);
  const [uploadedFileNames, setUploadedFileNames] = useState<string[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchPreview = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/mysql-migration/preview', { credentials: 'include' });
      const data = (await res.json()) as PreviewResponse;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo obtener la vista previa de migración.');
      }
      setPreview(data);
    } catch (err: any) {
      setError(err?.message || 'Error consultando el estado de MySQL.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setRunResults(null);
      setConfirmReady(false);
      void fetchPreview();
    }
  }, [isOpen]);

  const handleUploadJsonFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setError(null);
    const names: string[] = [...uploadedFileNames];

    for (const file of files) {
      try {
        const text = await file.text();
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.jsonl') || lower.includes('audit')) {
          const lines = text.split(/\r?\n/).filter((l) => l.trim());
          setUploadedAuditLines(lines);
          if (!names.includes(file.name)) names.push(file.name);
          continue;
        }
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object') continue;
        // Detectar automáticamente qué archivo JSON es según su estructura o nombre
        if (lower.includes('biometric') || (Array.isArray(parsed.devices) && Array.isArray(parsed.punches))) {
          setUploadedBioHub(parsed);
        } else if (lower.includes('whatsapp') || ('phoneNumberId' in parsed && 'phoneBindings' in parsed)) {
          setUploadedWaCfg(parsed);
        } else {
          setUploadedPortalDb(parsed);
        }
        if (!names.includes(file.name)) names.push(file.name);
      } catch {
        setError(`El archivo "${file.name}" no tiene un formato JSON válido.`);
      }
    }
    setUploadedFileNames(names);
    e.target.value = '';
  };

  const displayCollections = useMemo<MigrationCollectionInfo[]>(() => {
    if (!preview) return [];
    if (sourceMode === 'server') return preview.collections;

    const getUploadCount = (key: string): number => {
      switch (key) {
        case 'users':
          return Array.isArray(uploadedPortalDb?.users) ? uploadedPortalDb.users.length : 0;
        case 'employees':
          return uploadedPortalDb?.empleadosDB && typeof uploadedPortalDb.empleadosDB === 'object'
            ? Object.keys(uploadedPortalDb.empleadosDB).length
            : 0;
        case 'departments':
          return Array.isArray(uploadedPortalDb?.departmentsCatalog) ? uploadedPortalDb.departmentsCatalog.length : 0;
        case 'schedules':
          return uploadedPortalDb?.horarios && typeof uploadedPortalDb.horarios === 'object'
            ? Object.keys(uploadedPortalDb.horarios).length
            : 0;
        case 'config':
          return uploadedPortalDb?.config || uploadedPortalDb?.emailConfig ? 1 : 0;
        case 'incidents':
          return Array.isArray(uploadedPortalDb?.incidents) ? uploadedPortalDb.incidents.length : 0;
        case 'dispersals':
          return Array.isArray(uploadedPortalDb?.dispersals) ? uploadedPortalDb.dispersals.length : 0;
        case 'releases':
          return uploadedPortalDb?.releases && typeof uploadedPortalDb.releases === 'object'
            ? Object.keys(uploadedPortalDb.releases).length
            : 0;
        case 'evaluations':
          return (
            (Array.isArray(uploadedPortalDb?.evaluationCampaigns) ? uploadedPortalDb.evaluationCampaigns.length : 0) +
            (Array.isArray(uploadedPortalDb?.evaluationRecords) ? uploadedPortalDb.evaluationRecords.length : 0)
          );
        case 'field_checkins':
          return Array.isArray(uploadedPortalDb?.fieldCheckins) ? uploadedPortalDb.fieldCheckins.length : 0;
        case 'biometric_devices':
          return Array.isArray(uploadedBioHub?.devices) ? uploadedBioHub.devices.length : 0;
        case 'punches':
          return Array.isArray(uploadedBioHub?.punches) ? uploadedBioHub.punches.length : 0;
        case 'whatsapp_config':
          return uploadedWaCfg ? 1 : 0;
        case 'audit_logs':
          return Array.isArray(uploadedAuditLines) ? uploadedAuditLines.length : 0;
        default:
          return 0;
      }
    };

    return preview.collections.map((c) => ({
      ...c,
      jsonCount: getUploadCount(c.key),
    }));
  }, [preview, sourceMode, uploadedPortalDb, uploadedBioHub, uploadedWaCfg, uploadedAuditLines]);

  const toggleGroup = (key: string) => {
    setConfirmReady(false);
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applyPresetCleanCut = () => {
    setConfirmReady(false);
    setSelectedGroups(new Set(CLEAN_CUT_GROUPS));
  };

  const applyPresetAll = () => {
    setConfirmReady(false);
    setSelectedGroups(new Set(displayCollections.map((c) => c.key)));
  };

  const applyPresetNone = () => {
    setConfirmReady(false);
    setSelectedGroups(new Set());
  };

  const selectedTotalRecords = useMemo(() => {
    return displayCollections
      .filter((c) => selectedGroups.has(c.key))
      .reduce((acc, c) => acc + c.jsonCount, 0);
  }, [displayCollections, selectedGroups]);

  const handleRunMigration = async () => {
    if (selectedGroups.size === 0) return;
    if (!confirmReady) {
      setConfirmReady(true);
      return;
    }

    setRunning(true);
    setError(null);
    setRunResults(null);
    try {
      const payload: Record<string, any> = {
        groups: Array.from(selectedGroups),
        source: sourceMode,
      };
      if (sourceMode === 'upload') {
        payload.uploaded = {
          ...(uploadedPortalDb ? { portalDb: uploadedPortalDb } : {}),
          ...(uploadedBioHub ? { biometricHub: uploadedBioHub } : {}),
          ...(uploadedWaCfg ? { whatsappConfig: uploadedWaCfg } : {}),
          ...(uploadedAuditLines ? { auditLines: uploadedAuditLines } : {}),
        };
      }

      const res = await fetch('/api/admin/mysql-migration/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo completar la migración a MySQL.');
      }

      setRunResults(Array.isArray(data.results) ? data.results : []);
      setConfirmReady(false);
      await fetchPreview();
      onMigrationComplete?.();
    } catch (err: any) {
      setError(err?.message || 'Error ejecutando la migración.');
    } finally {
      setRunning(false);
    }
  };

  if (!isOpen) return null;

  const isMysql = preview?.dbEngine === 'mysql';

  return createPortal(
    <div className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl bg-[#21222D] border border-white/[0.08] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4 bg-[#171821]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-500/15 border border-teal-500/30 flex items-center justify-center shrink-0">
              <Database className="w-5 h-5 text-teal-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-white truncate">
                  Migrador Visual JSON → MySQL
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                    isMysql
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {isMysql ? 'MySQL Conectado' : `Motor: ${preview?.dbEngine || '...'}`}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Elige exactamente qué colecciones mover a MySQL para hacer tu corte limpio o migración completa.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchPreview()}
              disabled={loading || running}
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-40"
              title="Actualizar conteos"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={running}
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              title="Cerrar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Origen de los JSON */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => {
                setSourceMode('server');
                setConfirmReady(false);
              }}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
                sourceMode === 'server'
                  ? 'bg-teal-500/10 border-teal-500/40 text-white'
                  : 'bg-[#171821] border-white/[0.08] text-slate-300 hover:border-white/20'
              }`}
            >
              <HardDrive className={`w-4 h-4 mt-0.5 shrink-0 ${sourceMode === 'server' ? 'text-teal-400' : 'text-slate-400'}`} />
              <div className="min-w-0">
                <div className="text-xs font-bold">Archivos JSON del servidor</div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Lee automáticamente de <code className="font-mono">data/</code> o el espejo <code className="font-mono">~/.cemenqtime_data/</code>.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setSourceMode('upload');
                setConfirmReady(false);
              }}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
                sourceMode === 'upload'
                  ? 'bg-teal-500/10 border-teal-500/40 text-white'
                  : 'bg-[#171821] border-white/[0.08] text-slate-300 hover:border-white/20'
              }`}
            >
              <Upload className={`w-4 h-4 mt-0.5 shrink-0 ${sourceMode === 'upload' ? 'text-teal-400' : 'text-slate-400'}`} />
              <div className="min-w-0">
                <div className="text-xs font-bold">Subir archivos .json desde mi PC</div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Ideal si descargaste tu respaldo <code className="font-mono">.tar.gz</code> y extrajiste <code className="font-mono">portal_db.json</code>.
                </p>
              </div>
            </button>
          </div>

          {sourceMode === 'upload' && (
            <div className="p-4 rounded-xl bg-[#171821] border border-dashed border-teal-500/35 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <FileJson className="w-5 h-5 text-teal-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    {uploadedFileNames.length > 0
                      ? `Archivos cargados: ${uploadedFileNames.join(', ')}`
                      : 'Selecciona uno o varios archivos (.json / .jsonl)'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Soporta portal_db.json, biometric_hub.json, whatsapp_bot_config.json y audit_log.jsonl
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-300 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Elegir archivos</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.jsonl"
                multiple
                onChange={handleUploadJsonFiles}
                className="hidden"
              />
            </div>
          )}

          {/* Presets rápidos */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={applyPresetCleanCut}
                className="px-3 py-1.5 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/30 text-teal-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Corte Limpio (Recomendado)</span>
              </button>
              <button
                type="button"
                onClick={applyPresetAll}
                className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-slate-300 text-xs font-medium cursor-pointer"
              >
                Seleccionar todo
              </button>
              <button
                type="button"
                onClick={applyPresetNone}
                className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.08] text-slate-400 text-xs font-medium cursor-pointer"
              >
                Limpiar selección
              </button>
            </div>
            <div className="text-xs text-slate-400 font-mono">
              {selectedGroups.size} colecciones · {selectedTotalRecords.toLocaleString('es-MX')} registros a mover
            </div>
          </div>

          {/* Tabla visual de colecciones */}
          <div className="rounded-xl border border-white/[0.08] overflow-hidden bg-[#171821]">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[10px] uppercase tracking-wider text-slate-400 bg-white/[0.02]">
                    <th className="py-2.5 px-3.5 w-10">Mover</th>
                    <th className="py-2.5 px-3">Colección</th>
                    <th className="py-2.5 px-3">Tipo</th>
                    <th className="py-2.5 px-3 text-right">En JSON</th>
                    <th className="py-2.5 px-3 text-right">En MySQL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-xs">
                  {loading && !preview ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        <Loader2 className="w-5 h-5 animate-spin inline-block mr-2" />
                        Analizando archivos JSON y tablas MySQL...
                      </td>
                    </tr>
                  ) : (
                    displayCollections.map((col) => {
                      const checked = selectedGroups.has(col.key);
                      return (
                        <tr
                          key={col.key}
                          onClick={() => toggleGroup(col.key)}
                          className={`cursor-pointer transition-colors ${
                            checked ? 'bg-teal-500/[0.07]' : 'hover:bg-white/[0.03]'
                          }`}
                        >
                          <td className="py-2.5 px-3.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="w-4 h-4 rounded accent-teal-500 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-white flex items-center gap-2">
                              <span>{col.label}</span>
                              {col.recommendedForCleanCut && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-teal-500/15 text-teal-300 border border-teal-500/25">
                                  Corte limpio
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400">{col.description}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                col.category === 'catalogo'
                                  ? 'bg-sky-500/10 text-sky-300 border-sky-500/25'
                                  : 'bg-slate-500/15 text-slate-300 border-slate-500/25'
                              }`}
                            >
                              {col.category === 'catalogo' ? 'Catálogo' : 'Histórico'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-200">
                            {col.jsonCount.toLocaleString('es-MX')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-300">
                            {col.mysqlCount.toLocaleString('es-MX')}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Resultado tras ejecutar */}
          {runResults && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
              <div className="flex items-center gap-2 text-emerald-300 text-xs font-bold">
                <CheckCircle2 className="w-4 h-4" />
                <span>Migración completada en MySQL y estado recargado en vivo</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                {runResults.map((r) => (
                  <div
                    key={r.key}
                    className="px-2.5 py-1.5 rounded-lg bg-black/20 border border-emerald-500/20 text-[11px] flex items-center justify-between gap-2"
                  >
                    <span className="text-slate-200 truncate">{r.label}</span>
                    <span className="font-mono font-bold text-emerald-300 shrink-0">
                      {r.mysqlCountAfter.toLocaleString('es-MX')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] bg-[#171821] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
            <span>
              Operación idempotente (UPSERT): solo escribe las tablas que marcaste arriba; el resto queda intacto.
            </span>
          </div>
          <div className="flex items-center gap-2 justify-end shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={running}
              className="px-4 py-2 rounded-lg bg-[#21222D] hover:bg-[#2B2B36] border border-white/[0.08] text-slate-300 text-xs font-semibold cursor-pointer"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={() => void handleRunMigration()}
              disabled={running || loading || !isMysql || selectedGroups.size === 0}
              className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
                confirmReady
                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                  : 'bg-teal-500 hover:bg-teal-400 text-slate-950'
              }`}
            >
              {running ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Migrando a MySQL...</span>
                </>
              ) : confirmReady ? (
                <span>Confirmar migración ({selectedGroups.size} colecciones)</span>
              ) : (
                <span>Migrar seleccionadas a MySQL</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
