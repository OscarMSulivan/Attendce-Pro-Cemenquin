import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  COMPANY_FORMAT_CATALOG,
  type CompanyFormatKey,
  type CompanyFormatTemplateMeta,
} from '../../types/portal';
import { CompanyFormatsService } from '../../services/companyFormatsService';

interface CompanyFormatsPanelProps {
  canManage: boolean;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileIcon(fileName: string) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    return <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />;
  }
  if (/\.(png|jpg|jpeg|webp)$/.test(lower)) {
    return <ImageIcon className="w-4 h-4 text-sky-400 shrink-0" />;
  }
  return <FileText className="w-4 h-4 text-[#A9DFD8] shrink-0" />;
}

export const CompanyFormatsPanel: React.FC<CompanyFormatsPanelProps> = ({ canManage }) => {
  const [formats, setFormats] = useState<Record<string, CompanyFormatTemplateMeta>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<CompanyFormatKey | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadFormats = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const map = await CompanyFormatsService.list(force);
      setFormats(map);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFormats(true);
  }, [loadFormats]);

  const handleUploadFile = async (key: CompanyFormatKey, file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ type: 'error', text: 'El archivo excede el límite máximo permitido de 5 MB.' });
      return;
    }
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await CompanyFormatsService.upload(key, file);
      if (res.ok && res.format) {
        setFormats((prev) => ({ ...prev, [key]: res.format! }));
        setFeedback({
          type: 'success',
          text: `Formato oficial de "${key}" guardado (${res.format.fileName}). Ya está disponible para todos los supervisores.`,
        });
      } else {
        setFeedback({ type: 'error', text: res.error || 'No se pudo subir el formato.' });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error subiendo archivo.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (key: CompanyFormatKey) => {
    if (!window.confirm(`¿Eliminar el formato personalizado de "${key}"? El sistema volverá a usar la plantilla genérica.`)) {
      return;
    }
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await CompanyFormatsService.remove(key);
      if (res.ok) {
        setFormats((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setFeedback({
          type: 'success',
          text: `Formato personalizado de "${key}" eliminado. Se usará el formato genérico del sistema.`,
        });
      } else {
        setFeedback({ type: 'error', text: res.error || 'No se pudo eliminar el formato.' });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const configuredCount = COMPANY_FORMAT_CATALOG.filter((item) => Boolean(formats[item.key])).length;

  return (
    <div className="rounded-2xl p-5 sm:p-6 bg-[#21222D] border border-white/[0.06] shadow-lg space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#A9DFD8]/15 border border-[#A9DFD8]/35 flex items-center justify-center text-[#A9DFD8] shrink-0">
            <FolderOpen className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white tracking-tight">
              Formatos Oficiales de la Empresa ({configuredCount}/{COMPANY_FORMAT_CATALOG.length})
            </h3>
            <p className="text-xs text-[#87888C] mt-0.5">
              {canManage
                ? 'Sube el formato oficial de Cemenquin (PDF, Word, Excel o imagen hasta 5 MB) para cada tipo de incidencia. Al descargarlo, los supervisores recibirán automáticamente tu formato.'
                : 'Descarga los formatos oficiales vigentes de la empresa para llenarlos, firmarlos y adjuntarlos en tus incidencias.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => loadFormats(true)}
          disabled={loading}
          className="px-3 py-2 rounded-xl bg-[#171821] hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Actualizar
        </button>
      </div>

      {feedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
              : 'bg-rose-500/15 border-rose-500/35 text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-bold opacity-75 hover:opacity-100 cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {COMPANY_FORMAT_CATALOG.map((item) => {
          const uploaded = formats[item.key];
          const isBusy = busyKey === item.key;

          return (
            <div
              key={item.key}
              className="rounded-xl p-4 bg-[#171821] border border-white/[0.06] flex flex-col justify-between gap-3 hover:border-[#A9DFD8]/35 transition-colors"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-extrabold text-white leading-snug">{item.label}</h4>
                    <p className="text-[11px] text-[#87888C] mt-0.5 leading-relaxed">{item.description}</p>
                  </div>
                  {uploaded ? (
                    <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <CheckCircle2 className="w-3 h-3" />
                      Oficial
                    </span>
                  ) : (
                    <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-700/40 text-slate-400 border border-slate-600/40">
                      Genérico
                    </span>
                  )}
                </div>

                {uploaded ? (
                  <div className="p-2.5 rounded-lg bg-[#21222D]/70 border border-white/[0.05] space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200 min-w-0">
                      {getFileIcon(uploaded.fileName)}
                      <span className="truncate" title={uploaded.fileName}>
                        {uploaded.fileName}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#87888C] flex items-center justify-between gap-2">
                      <span>{formatFileSize(uploaded.sizeBytes)}</span>
                      <span className="truncate">
                        {uploaded.uploadedAt
                          ? new Date(uploaded.uploadedAt).toLocaleDateString('es-MX', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })
                          : ''}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-[#21222D]/40 border border-dashed border-white/10 text-[10px] text-[#87888C]">
                    Sin archivo personalizado. El sistema generará la plantilla genérica imprimible.
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.05]">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {uploaded && (
                    <button
                      type="button"
                      onClick={() => CompanyFormatsService.triggerDownload(item.key, uploaded.fileName)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-[11px] font-bold text-emerald-300 border border-emerald-500/30 flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Descargar
                    </button>
                  )}

                  {canManage && (
                    <label
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer border transition-colors ${
                        uploaded
                          ? 'bg-[#21222D] hover:bg-white/10 text-sky-300 border-sky-500/30'
                          : 'bg-[#A9DFD8] hover:bg-[#95d2ca] text-[#171821] border-transparent'
                      } ${isBusy ? 'opacity-50 pointer-events-none' : ''}`}
                    >
                      {isBusy ? (
                        <RefreshCw className="w-3 h-3 animate-spin" />
                      ) : (
                        <Upload className="w-3 h-3" />
                      )}
                      <span>{isBusy ? 'Subiendo...' : uploaded ? 'Reemplazar' : 'Subir formato'}</span>
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp"
                        className="hidden"
                        disabled={isBusy}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          void handleUploadFile(item.key, f);
                        }}
                      />
                    </label>
                  )}
                </div>

                {canManage && uploaded && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleDelete(item.key)}
                    className="p-1.5 rounded-lg bg-[#21222D] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer disabled:opacity-40"
                    title="Eliminar formato personalizado y volver al genérico"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
