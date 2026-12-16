/**
 * Módulo de Respaldo y Migración Biométrica entre Checadores ZKTeco (ej. MB360 -> UA860).
 * Permite:
 * 1. Descargar usuarios, tarjetas RFID, huellas digitales y rostros a la Bóveda MySQL.
 * 2. Elegir exactamente qué colaboradores y qué tipos de datos transferir (y modo Aditivo vs Reemplazar).
 * 3. Seguir el progreso en vivo confirmado por /iclock/devicecmd + exportar/importar respaldos .json.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Download,
  Fingerprint,
  HardDriveDownload,
  RefreshCw,
  ScanFace,
  Search,
  Send,
  ShieldAlert,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import type {
  BiometricCloneMode,
  BiometricDevice,
  BiometricMigrationJob,
} from '../../types/biometric';
import { modelSupportsFace } from '../../services/zkBiometricVault';

interface VaultUserSummary {
  pin: string;
  rawPin?: string;
  name: string;
  privilege: number;
  hasPassword: boolean;
  card: string;
  sourceSn: string;
  updatedAt: string;
  fingerCount: number;
  faceCount: number;
}

interface VaultResponse {
  ok: boolean;
  updatedAt: string;
  totals: { users: number; cards: number; fingers: number; faces: number };
  users: VaultUserSummary[];
  jobs: BiometricMigrationJob[];
}

interface BiometricMigrationPanelProps {
  devices: BiometricDevice[];
  onShowToast?: (msg: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const BiometricMigrationPanel: React.FC<BiometricMigrationPanelProps> = ({
  devices,
  onShowToast,
}) => {
  const admsDevices = useMemo(
    () => devices.filter(d => Boolean(d.serialNumber && d.serialNumber.trim())),
    [devices]
  );

  const [vault, setVault] = useState<VaultResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Paso 1: Origen
  const [sourceDeviceId, setSourceDeviceId] = useState<string>('');
  // Paso 2: Selección de empleados y tipos de datos
  const [searchTerm, setSearchTerm] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | 'finger' | 'card' | 'face'>('all');
  const [selectedPins, setSelectedPins] = useState<Set<string>>(new Set());
  const [includeUsers, setIncludeUsers] = useState(true);
  const [includeCards, setIncludeCards] = useState(true);
  const [includeFingers, setIncludeFingers] = useState(true);
  const [includeFaces, setIncludeFaces] = useState(false);
  const [cloneMode, setCloneMode] = useState<BiometricCloneMode>('additive');
  const [targetDeviceId, setTargetDeviceId] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!sourceDeviceId && admsDevices.length > 0) {
      setSourceDeviceId(admsDevices[0].id);
    }
    if (!targetDeviceId && admsDevices.length > 1) {
      setTargetDeviceId(admsDevices[1].id);
    } else if (!targetDeviceId && admsDevices.length === 1) {
      setTargetDeviceId(admsDevices[0].id);
    }
  }, [admsDevices, sourceDeviceId, targetDeviceId]);

  const fetchVault = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/biometric/vault', { credentials: 'include' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setVault(data);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchVault();
  }, [fetchVault]);

  // Auto-refresco cada 5s mientras haya un trabajo activo
  const hasActiveJob = useMemo(
    () => Boolean(vault?.jobs?.some(j => j.status === 'queued' || j.status === 'running')),
    [vault?.jobs]
  );

  useEffect(() => {
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => {
      void fetchVault(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [hasActiveJob, fetchVault]);

  const targetDevice = useMemo(
    () => admsDevices.find(d => d.id === targetDeviceId),
    [admsDevices, targetDeviceId]
  );
  const targetSupportsFace = modelSupportsFace(targetDevice?.model);

  useEffect(() => {
    if (!targetSupportsFace && includeFaces) {
      setIncludeFaces(false);
    }
  }, [targetSupportsFace, includeFaces]);

  const filteredUsers = useMemo(() => {
    const list = vault?.users || [];
    const q = searchTerm.trim().toLowerCase();
    return list.filter(u => {
      if (filterKind === 'finger' && u.fingerCount === 0) return false;
      if (filterKind === 'card' && !u.card) return false;
      if (filterKind === 'face' && u.faceCount === 0) return false;
      if (!q) return true;
      return (
        u.pin.toLowerCase().includes(q) ||
        (u.name || '').toLowerCase().includes(q) ||
        (u.card || '').toLowerCase().includes(q) ||
        (u.sourceSn || '').toLowerCase().includes(q)
      );
    });
  }, [vault?.users, searchTerm, filterKind]);

  const togglePin = (pin: string) => {
    setSelectedPins(prev => {
      const next = new Set(prev);
      if (next.has(pin)) next.delete(pin);
      else next.add(pin);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedPins(prev => {
      const next = new Set(prev);
      filteredUsers.forEach(u => next.add(u.pin));
      return next;
    });
  };

  const clearSelection = () => setSelectedPins(new Set());

  const handleStartBackup = async () => {
    if (!sourceDeviceId) {
      onShowToast?.('Selecciona un checador origen con Número de Serie ADMS.', 'warning');
      return;
    }
    setBusyAction('backup');
    try {
      const res = await fetch('/api/biometric/vault/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ deviceId: sourceDeviceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo iniciar el respaldo.');
      }
      onShowToast?.(data.message || 'Respaldo biométrico encolado.', 'success');
      await fetchVault(true);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Error iniciando respaldo.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartClone = async () => {
    if (!targetDeviceId) {
      onShowToast?.('Selecciona un checador destino.', 'warning');
      return;
    }
    if (selectedPins.size === 0) {
      onShowToast?.('Selecciona al menos 1 empleado de la bóveda para migrar.', 'warning');
      return;
    }
    if (!includeUsers && !includeCards && !includeFingers && !includeFaces) {
      onShowToast?.('Marca al menos un tipo de información a transferir.', 'warning');
      return;
    }
    if (
      cloneMode === 'replace' &&
      !window.confirm(
        `⚠️ Elegiste modo REEMPLAZAR en "${targetDevice?.name || targetDeviceId}". Esto limpiará el equipo destino antes de cargar los ${selectedPins.size} empleado(s) seleccionados. ¿Continuar?`
      )
    ) {
      return;
    }

    setBusyAction('clone');
    try {
      const res = await fetch('/api/biometric/vault/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          targetDeviceId,
          mode: cloneMode,
          pins: Array.from(selectedPins),
          includeUsers,
          includeCards,
          includeFingers,
          includeFaces,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo iniciar la migración.');
      }
      onShowToast?.(data.message || 'Migración encolada hacia el checador destino.', 'success');
      await fetchVault(true);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Error iniciando migración.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/biometric/vault/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        onShowToast?.('Trabajo cancelado y cola limpiada.', 'info');
        await fetchVault(true);
      }
    } catch {
      onShowToast?.('No se pudo cancelar el trabajo.', 'error');
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusyAction('import');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/biometric/vault/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(parsed),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Archivo JSON inválido.');
      }
      onShowToast?.(
        `Respaldo importado: ${data.imported.users} usuarios, ${data.imported.fingers} huellas, ${data.imported.faces} rostros.`,
        'success'
      );
      await fetchVault(true);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Error importando archivo.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const totals = vault?.totals || { users: 0, cards: 0, fingers: 0, faces: 0 };

  return (
    <div className="space-y-5">
      {/* KPIs de la Bóveda Biométrica */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-[#21222D] border border-white/[0.07]">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold">
            <Users className="w-4 h-4 text-[#A9DFD8]" /> Usuarios en Bóveda
          </div>
          <div className="text-2xl font-black text-white mt-1 tabular-nums">{totals.users}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#21222D] border border-white/[0.07]">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold">
            <CreditCard className="w-4 h-4 text-sky-400" /> Tarjetas RFID
          </div>
          <div className="text-2xl font-black text-white mt-1 tabular-nums">{totals.cards}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#21222D] border border-white/[0.07]">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold">
            <Fingerprint className="w-4 h-4 text-emerald-400" /> Huellas (VX10)
          </div>
          <div className="text-2xl font-black text-white mt-1 tabular-nums">{totals.fingers}</div>
        </div>
        <div className="p-4 rounded-2xl bg-[#21222D] border border-white/[0.07]">
          <div className="flex items-center gap-2 text-xs text-slate-400 font-semibold">
            <ScanFace className="w-4 h-4 text-amber-400" /> Plantillas Faciales
          </div>
          <div className="text-2xl font-black text-white mt-1 tabular-nums">{totals.faces}</div>
        </div>
      </div>

      {/* PASO 1: Respaldar Checador Origen */}
      <div className="rounded-2xl bg-[#21222D] border border-white/[0.08] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#A9DFD8]">
              Paso 1 · Respaldo desde checador origen
            </span>
            <h3 className="text-base font-extrabold text-white mt-0.5">
              Descargar Usuarios, Tarjetas, Huellas y Rostros a la Bóveda MySQL
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Conecta el checador origen (ej. MB360) por ADMS y descarga toda su biometría. El respaldo queda guardado permanentemente en MySQL y puedes exportarlo a archivo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchVault()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-bold text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
            <a
              href="/api/biometric/vault/export"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-bold text-slate-200"
            >
              <Download className="w-3.5 h-3.5 text-[#A9DFD8]" />
              Exportar .json
            </a>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busyAction === 'import'}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-bold text-slate-200 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-sky-400" />
              Importar .json
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportJson}
              className="hidden"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.06]">
          <select
            value={sourceDeviceId}
            onChange={e => setSourceDeviceId(e.target.value)}
            className="flex-1 min-w-[240px] px-3.5 py-2.5 rounded-xl bg-[#171821] border border-white/[0.1] text-xs font-semibold text-white outline-none focus:border-[#A9DFD8]"
          >
            {admsDevices.length === 0 && (
              <option value="">Sin checadores ADMS registrados (agrega uno con Número de Serie)</option>
            )}
            {admsDevices.map(d => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.model} (SN: {d.serialNumber})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void handleStartBackup()}
            disabled={!sourceDeviceId || busyAction === 'backup'}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#A9DFD8] hover:bg-[#95d6ce] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            <HardDriveDownload className="w-4 h-4" />
            {busyAction === 'backup' ? 'Encolando respaldo...' : 'Descargar información biométrica'}
          </button>
        </div>
      </div>

      {/* PASO 2: Selección Granular de Empleados, Datos y Destino */}
      <div className="rounded-2xl bg-[#21222D] border border-white/[0.08] p-5 space-y-4">
        <div>
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#A9DFD8]">
            Paso 2 · Elegir empleados, datos y checador destino
          </span>
          <h3 className="text-base font-extrabold text-white mt-0.5">
            Configura qué empleados y qué datos dar de alta en el nuevo checador
          </h3>
        </div>

        {/* Buscador y filtros */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Buscar por ID, nombre, tarjeta RFID o SN..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#171821] border border-white/[0.1] text-xs text-white placeholder-slate-500 outline-none focus:border-[#A9DFD8]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'finger', label: 'Con Huella' },
                { id: 'card', label: 'Con Tarjeta' },
                { id: 'face', label: 'Con Rostro' },
              ] as const
            ).map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterKind(f.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                  filterKind === f.id
                    ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] border-[#A9DFD8]/40'
                    : 'bg-[#171821] text-slate-300 border-white/[0.08]'
                }`}
              >
                {f.label}
              </button>
            ))}
            <button
              type="button"
              onClick={selectAllFiltered}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 cursor-pointer"
            >
              Marcar visibles ({filteredUsers.length})
            </button>
            {selectedPins.size > 0 && (
              <button
                type="button"
                onClick={clearSelection}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white/[0.05] text-slate-300 border border-white/[0.1] cursor-pointer"
              >
                Limpiar ({selectedPins.size})
              </button>
            )}
          </div>
        </div>

        {/* Tabla de empleados en bóveda */}
        <div className="max-h-64 overflow-y-auto rounded-xl border border-white/[0.08]">
          {filteredUsers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              {totals.users === 0
                ? 'Tu Bóveda Biométrica está vacía. Usa el Paso 1 para descargar los datos desde tu checador origen (ej. MB360).'
                : 'No hay empleados que coincidan con tu búsqueda o filtro.'}
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#171821] text-[10px] uppercase tracking-wider text-slate-400 sticky top-0">
                <tr>
                  <th className="py-2.5 px-3 w-8">Sel</th>
                  <th className="py-2.5 px-3">ID / PIN</th>
                  <th className="py-2.5 px-3">Nombre</th>
                  <th className="py-2.5 px-3">Tarjeta RFID</th>
                  <th className="py-2.5 px-3 text-center">Huellas</th>
                  <th className="py-2.5 px-3 text-center">Rostros</th>
                  <th className="py-2.5 px-3">Origen SN</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredUsers.map(u => {
                  const checked = selectedPins.has(u.pin);
                  return (
                    <tr
                      key={u.pin}
                      onClick={() => togglePin(u.pin)}
                      className={`cursor-pointer transition-colors ${
                        checked ? 'bg-[#A9DFD8]/10' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <td className="py-2 px-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          className="accent-[#A9DFD8] cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-3 font-mono font-bold text-[#A9DFD8]">{u.pin}</td>
                      <td className="py-2 px-3 font-semibold text-white">{u.name || 'Sin nombre'}</td>
                      <td className="py-2 px-3 font-mono text-sky-300">{u.card || '—'}</td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            u.fingerCount > 0
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-white/[0.05] text-slate-500'
                          }`}
                        >
                          {u.fingerCount}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            u.faceCount > 0
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-white/[0.05] text-slate-500'
                          }`}
                        >
                          {u.faceCount}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-400">{u.sourceSn || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Qué datos enviar + Modo + Destino */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-white/[0.08]">
          <div className="space-y-2.5">
            <div className="text-xs font-extrabold text-white">¿Qué información deseas transferir?</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-[#171821] border border-white/[0.08] text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeUsers}
                  onChange={e => setIncludeUsers(e.target.checked)}
                  className="accent-[#A9DFD8]"
                />
                <span>Usuarios (ID, Nombre, Clave)</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-[#171821] border border-white/[0.08] text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeCards}
                  onChange={e => setIncludeCards(e.target.checked)}
                  className="accent-[#A9DFD8]"
                />
                <span>Tarjetas RFID</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-[#171821] border border-white/[0.08] text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFingers}
                  onChange={e => setIncludeFingers(e.target.checked)}
                  className="accent-[#A9DFD8]"
                />
                <span>Huellas Digitales (VX10)</span>
              </label>
              <label
                className={`flex items-center gap-2 p-2.5 rounded-xl bg-[#171821] border border-white/[0.08] text-xs ${
                  targetSupportsFace ? 'text-slate-200 cursor-pointer' : 'text-slate-500 opacity-60 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!targetSupportsFace}
                  checked={includeFaces && targetSupportsFace}
                  onChange={e => setIncludeFaces(e.target.checked)}
                  className="accent-[#A9DFD8]"
                />
                <span>Rostros (Face ID)</span>
              </label>
            </div>
            {!targetSupportsFace && targetDevice && (
              <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-400/25 text-[11px] text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  El modelo destino <strong>{targetDevice.model}</strong> no cuenta con cámara facial. Los rostros permanecen respaldados en tu Bóveda MySQL, y hacia este equipo se transferirán únicamente usuarios, tarjetas RFID y huellas VX10.
                </span>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="text-xs font-extrabold text-white">Checador destino y modo de carga</div>
            <select
              value={targetDeviceId}
              onChange={e => setTargetDeviceId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#171821] border border-white/[0.1] text-xs font-semibold text-white outline-none focus:border-[#A9DFD8]"
            >
              {admsDevices.map(d => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.model} (SN: {d.serialNumber})
                </option>
              ))}
            </select>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCloneMode('additive')}
                className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer ${
                  cloneMode === 'additive'
                    ? 'bg-[#A9DFD8]/15 border-[#A9DFD8] text-[#A9DFD8]'
                    : 'bg-[#171821] border-white/[0.08] text-slate-300'
                }`}
              >
                <div className="font-extrabold">Modo Aditivo (seguro)</div>
                <div className="text-[10px] opacity-80 mt-0.5">
                  Agrega o actualiza los seleccionados sin borrar el destino.
                </div>
              </button>
              <button
                type="button"
                onClick={() => setCloneMode('replace')}
                className={`p-2.5 rounded-xl border text-left text-xs cursor-pointer ${
                  cloneMode === 'replace'
                    ? 'bg-rose-500/15 border-rose-400 text-rose-200'
                    : 'bg-[#171821] border-white/[0.08] text-slate-300'
                }`}
              >
                <div className="font-extrabold flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5" /> Reemplazar destino
                </div>
                <div className="text-[10px] opacity-80 mt-0.5">
                  Limpia el checador destino antes de cargar la selección.
                </div>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleStartClone()}
              disabled={!targetDeviceId || selectedPins.size === 0 || busyAction === 'clone'}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#A9DFD8] hover:bg-[#95d6ce] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              {busyAction === 'clone'
                ? 'Encolando transferencia...'
                : `Migrar ${selectedPins.size} empleado(s) hacia ${targetDevice?.name || 'destino'}`}
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* PASO 3: Progreso en Vivo de Trabajos */}
      {vault && vault.jobs.length > 0 && (
        <div className="rounded-2xl bg-[#21222D] border border-white/[0.08] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-white">
              Progreso de Respaldos y Migraciones en Vivo
            </h3>
            {hasActiveJob && (
              <span className="text-[11px] font-bold text-[#A9DFD8] animate-pulse">
                Actualizando cada 5 s...
              </span>
            )}
          </div>
          <div className="space-y-2.5">
            {vault.jobs.map(job => {
              const done = job.ackCommands + job.failedCommands;
              const pct = job.totalCommands > 0 ? Math.min(100, Math.round((done / job.totalCommands) * 100)) : 0;
              return (
                <div
                  key={job.id}
                  className="p-3.5 rounded-xl bg-[#171821] border border-white/[0.07] space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-bold text-white">
                      {job.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : job.status === 'cancelled' || job.status === 'failed' ? (
                        <XCircle className="w-4 h-4 text-rose-400" />
                      ) : (
                        <RefreshCw className="w-4 h-4 text-[#A9DFD8] animate-spin" />
                      )}
                      <span>
                        {job.type === 'backup'
                          ? `Respaldo desde ${job.targetName || job.sourceSn} (${job.sourceSn})`
                          : `Migración (${job.mode === 'replace' ? 'Reemplazar' : 'Aditivo'}) → ${job.targetName || job.targetSn} · ${job.selectedUsersCount || 0} emp.`}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono text-slate-300">
                        Enviados: {job.sentCommands}/{job.totalCommands} · Confirmados: {job.ackCommands}
                        {job.failedCommands > 0 ? ` · Errores: ${job.failedCommands}` : ''}
                      </span>
                      {(job.status === 'queued' || job.status === 'running') && (
                        <button
                          type="button"
                          onClick={() => void handleCancelJob(job.id)}
                          className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[10px] font-bold cursor-pointer"
                        >
                          Cancelar
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        job.status === 'completed'
                          ? 'bg-emerald-400'
                          : job.status === 'cancelled' || job.status === 'failed'
                          ? 'bg-rose-400'
                          : 'bg-[#A9DFD8]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  {job.lastError && (
                    <div className="text-[11px] text-rose-300">{job.lastError}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
