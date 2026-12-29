import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Cloud,
  Copy,
  Cpu,
  Download,
  Edit3,
  Globe,
  HardDrive,
  HelpCircle,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { BiometricMigrationPanel } from './BiometricMigrationPanel';
import type { EventsDB } from '../../types/attendance';
import {
  BIOMETRIC_MODEL_OPTIONS,
  BIOMETRIC_MODE_LABELS,
  BIOMETRIC_POLL_DELAY_OPTIONS,
  BIOMETRIC_TIMEZONE_OPTIONS,
  type BiometricConnectionMode,
  type BiometricDevice,
  type BiometricDeviceModel,
  type BiometricHubStatusResponse,
  type BiometricPunchRecord,
  type BiometricSyncMode,
} from '../../types/biometric';

interface BiometricDevicesViewProps {
  selectedWeek: string;
  currentWeekNumber: number;
  onImportBiometricEvents: (
    eventsDB: EventsDB,
    meta: { matchedCount: number; employeesCount: number; rangeLabel: string }
  ) => void;
  onShowToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

interface DeviceDownloadProgress {
  status: 'connecting' | 'waiting_adms' | 'done' | 'timeout' | 'error';
  percent: number;
  stageLabel: string;
  detail?: string;
  baselinePunches: number;
  baselineSyncAt?: string;
  finishedAt?: string;
  elapsedSec?: number;
  maxWaitSec?: number;
}

function isDeviceRecentlyOnline(dev: BiometricDevice): boolean {
  if (!dev.lastSeenAt) return false;
  const diffMs = Date.now() - new Date(dev.lastSeenAt).getTime();
  return Number.isFinite(diffMs) && diffMs <= 30 * 60 * 1000;
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Sin conexión aún';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMin < 1) return 'Hace unos segundos';
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Hace ${diffHr} h`;
  return d.toLocaleString('es-MX', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const BiometricDevicesView: React.FC<BiometricDevicesViewProps> = ({
  selectedWeek,
  currentWeekNumber,
  onImportBiometricEvents,
  onShowToast,
}) => {
  const [status, setStatus] = useState<BiometricHubStatusResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [downloadProgressByDevice, setDownloadProgressByDevice] = useState<
    Record<string, DeviceDownloadProgress>
  >({});
  const syncTimersRef = useRef<Map<string, number>>(new Map());
  const [isImportingWeek, setIsImportingWeek] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [guideTab, setGuideTab] = useState<'adms' | 'agent'>('adms');
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [activeSubView, setActiveSubView] = useState<'devices' | 'migration'>('devices');
  const [isUsbModalOpen, setIsUsbModalOpen] = useState(false);
  const [usbDeviceId, setUsbDeviceId] = useState('');
  const [usbFile, setUsbFile] = useState<File | null>(null);
  const [isUploadingUsb, setIsUploadingUsb] = useState(false);

  // Modal Alta / Edición de Reloj
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [model, setModel] = useState<BiometricDeviceModel>('MB360ID');
  const [connectionMode, setConnectionMode] = useState<BiometricConnectionMode>('adms');
  const [serialNumber, setSerialNumber] = useState('');
  const [ip, setIp] = useState('');
  const [port, setPort] = useState('4370');
  const [commKey, setCommKey] = useState('0');
  const [syncMode, setSyncMode] = useState<BiometricSyncMode>('manual');
  const [pollDelaySec, setPollDelaySec] = useState<number>(300);
  const [timezoneOffset, setTimezoneOffset] = useState<number>(-6);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<Set<string>>(new Set());
  const [isBulkSyncing, setIsBulkSyncing] = useState(false);

  const clearDeviceSyncTimer = useCallback((deviceId: string) => {
    const existing = syncTimersRef.current.get(deviceId);
    if (existing !== undefined) {
      window.clearInterval(existing);
      syncTimersRef.current.delete(deviceId);
    }
  }, []);

  useEffect(() => {
    return () => {
      syncTimersRef.current.forEach((timerId) => window.clearInterval(timerId));
      syncTimersRef.current.clear();
    };
  }, []);

  const fetchStatus = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const res = await fetch('/api/biometric/status');
      if (!res.ok) throw new Error('No se pudo consultar el servidor de checadores.');
      const data: BiometricHubStatusResponse = await res.json();
      if (data.ok) {
        setStatus(data);
        // Detectar automáticamente cuando un reloj ADMS en espera ya entregó checadas nuevas
        setDownloadProgressByDevice((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [devId, prog] of Object.entries(prev)) {
            if (prog.status !== 'waiting_adms') continue;
            const liveDev = data.devices.find((d) => d.id === devId);
            if (!liveDev) continue;
            const newTotal = liveDev.totalPunchesReceived || 0;
            const delta = Math.max(0, newTotal - prog.baselinePunches);
            const syncChanged = Boolean(liveDev.lastSyncAt && liveDev.lastSyncAt !== prog.baselineSyncAt);
            if (delta > 0 || syncChanged) {
              clearDeviceSyncTimer(devId);
              next[devId] = {
                ...prog,
                status: 'done',
                percent: 100,
                stageLabel: 'Descarga completada',
                detail:
                  delta > 0
                    ? `+${delta} checada(s) nueva(s) recibida(s) del reloj.`
                    : 'El reloj respondió correctamente (sin checadas nuevas pendientes).',
                finishedAt: new Date().toLocaleTimeString('es-MX', {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                }),
              };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    } catch (err) {
      if (!silent) {
        onShowToast?.(
          err instanceof Error ? err.message : 'Error cargando checadores.',
          'error'
        );
      }
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [clearDeviceSyncTimer, onShowToast]);

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStatus(true);
    }, 60000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  const devices = status?.devices || [];
  const recentPunches = status?.recentPunches || [];

  const onlineCount = useMemo(
    () => devices.filter(d => d.active && isDeviceRecentlyOnline(d)).length,
    [devices]
  );

  const [weekStart, weekEnd] = useMemo(() => {
    const parts = (selectedWeek || '').split('|');
    return [parts[0] || '', parts[1] || ''];
  }, [selectedWeek]);

  const serverHost =
    typeof window !== 'undefined' ? window.location.hostname : 'tu-dominio.com';

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedText(label);
    setTimeout(() => setCopiedText(null), 2000);
  };

  const openNewModal = () => {
    setEditingId(null);
    setName('');
    setLocation('');
    setModel('MB360ID');
    setConnectionMode('adms');
    setSyncMode('manual');
    setPollDelaySec(300);
    setTimezoneOffset(-6);
    setSerialNumber('');
    setIp('');
    setPort('4370');
    setCommKey('0');
    setIsModalOpen(true);
  };

  const openEditModal = (dev: BiometricDevice) => {
    setEditingId(dev.id);
    setName(dev.name);
    setLocation(dev.location || '');
    setModel(dev.model || 'K40');
    setConnectionMode(dev.connectionMode || 'adms');
    setSyncMode(dev.syncMode === 'realtime' ? 'realtime' : 'manual');
    setPollDelaySec(Number.isFinite(Number(dev.pollDelaySec)) ? Number(dev.pollDelaySec) : 300);
    setTimezoneOffset(Number.isFinite(Number(dev.timezoneOffset)) ? Number(dev.timezoneOffset) : -6);
    setSerialNumber(dev.serialNumber || '');
    setIp(dev.ip || '');
    setPort(String(dev.port || 4370));
    setCommKey(String(dev.commKey ?? 0));
    setIsModalOpen(true);
  };

  const handleSaveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      onShowToast?.('Ingresa un nombre para identificar el reloj.', 'error');
      return;
    }
    if ((connectionMode === 'tcp_direct' || connectionMode === 'local_agent') && !ip.trim()) {
      onShowToast?.('Ingresa la dirección IP del reloj checador.', 'error');
      return;
    }

    try {
      const res = await fetch('/api/biometric/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId || undefined,
          name: name.trim(),
          location: location.trim() || 'Planta Principal',
          model,
          connectionMode,
          syncMode,
          pollDelaySec,
          timezoneOffset,
          serialNumber: serialNumber.trim().toUpperCase() || undefined,
          ip: ip.trim() || undefined,
          port: Number(port) || 4370,
          commKey: Number(commKey) || 0,
          active: true,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'No se pudo guardar el reloj.');
      onShowToast?.(`Reloj "${name.trim()}" guardado correctamente.`, 'success');
      setIsModalOpen(false);
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Error guardando reloj.',
        'error'
      );
    }
  };

  const handleDeleteDevice = async (dev: BiometricDevice) => {
    if (!window.confirm(`¿Eliminar el checador "${dev.name}" del centro de monitoreo?`)) return;
    try {
      const res = await fetch(`/api/biometric/devices/${encodeURIComponent(dev.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Error al eliminar');
      onShowToast?.(`Reloj "${dev.name}" eliminado.`, 'info');
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Error al eliminar reloj.',
        'error'
      );
    }
  };

  const handleTestTcp = async (dev: BiometricDevice) => {
    setBusyDeviceId(dev.id);
    try {
      const res = await fetch(`/api/biometric/devices/${encodeURIComponent(dev.id)}/test`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data.ok) {
        onShowToast?.(data.message || 'Conexión TCP exitosa.', 'success');
      } else {
        onShowToast?.(data.message || data.error || 'No se pudo conectar al reloj.', 'error');
      }
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Error probando conexión.',
        'error'
      );
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleCheckDeviceTime = async (dev: BiometricDevice) => {
    setBusyDeviceId(dev.id);
    try {
      const res = await fetch(`/api/biometric/devices/${encodeURIComponent(dev.id)}/time-check`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data.ok) {
        onShowToast?.(data.message || 'Consulta de hora enviada.', data.driftSec && Math.abs(data.driftSec) > 120 ? 'error' : 'info');
        if (data.queued) {
          setTimeout(() => fetchStatus(true), 8000);
        }
      } else {
        onShowToast?.(data.error || 'No se pudo consultar la hora del checador.', 'error');
      }
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Error consultando hora.', 'error');
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleSyncDeviceTime = async (dev: BiometricDevice) => {
    setBusyDeviceId(dev.id);
    try {
      const tz = Number.isFinite(Number(dev.timezoneOffset)) ? Number(dev.timezoneOffset) : -6;
      const res = await fetch(`/api/biometric/devices/${encodeURIComponent(dev.id)}/sync-time`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezoneOffset: tz }),
      });
      const data = await res.json();
      if (data.ok) {
        onShowToast?.(data.message || 'Sincronización de hora enviada.', 'success');
        if (data.queued) {
          setTimeout(() => fetchStatus(true), 10000);
        }
      } else {
        onShowToast?.(data.error || 'No se pudo sincronizar la hora.', 'error');
      }
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : 'Error sincronizando hora.', 'error');
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleSyncTcpNow = async (dev: BiometricDevice) => {
    clearDeviceSyncTimer(dev.id);
    setBusyDeviceId(dev.id);
    const baselinePunches = dev.totalPunchesReceived || 0;
    const baselineSyncAt = dev.lastSyncAt;

    setDownloadProgressByDevice((prev) => ({
      ...prev,
      [dev.id]: {
        status: 'connecting',
        percent: 18,
        stageLabel:
          dev.connectionMode === 'adms'
            ? 'Enviando orden ADMS al reloj...'
            : 'Conectando con el reloj y leyendo checadas...',
        baselinePunches,
        baselineSyncAt,
      },
    }));

    // Avance suave mientras responde el servidor
    const connectTick = window.setInterval(() => {
      setDownloadProgressByDevice((prev) => {
        const cur = prev[dev.id];
        if (!cur || cur.status !== 'connecting') return prev;
        const nextPct = Math.min(78, cur.percent + 12);
        return {
          ...prev,
          [dev.id]: {
            ...cur,
            percent: nextPct,
            stageLabel:
              nextPct >= 50
                ? 'Leyendo registros del checador...'
                : cur.stageLabel,
          },
        };
      });
    }, 550);
    syncTimersRef.current.set(dev.id, connectTick);

    try {
      const res = await fetch(`/api/biometric/devices/${encodeURIComponent(dev.id)}/sync`, {
        method: 'POST',
      });
      const data = await res.json();
      clearDeviceSyncTimer(dev.id);

      if (data.ok) {
        if (data.queued) {
          onShowToast?.(
            data.message || `${dev.name}: orden de descarga enviada. Esperando respuesta del reloj...`,
            'info'
          );
          const maxWaitSec = 60;
          setDownloadProgressByDevice((prev) => ({
            ...prev,
            [dev.id]: {
              status: 'waiting_adms',
              percent: 32,
              stageLabel: 'Esperando respuesta del checador...',
              detail: 'Orden enviada · escuchando señal del reloj en vivo.',
              baselinePunches,
              baselineSyncAt,
              elapsedSec: 0,
              maxWaitSec,
            },
          }));

          let elapsed = 0;
          const pollTimer = window.setInterval(async () => {
            elapsed += 1;
            setDownloadProgressByDevice((prev) => {
              const cur = prev[dev.id];
              if (!cur || cur.status !== 'waiting_adms') return prev;
              if (elapsed >= maxWaitSec) {
                clearDeviceSyncTimer(dev.id);
                return {
                  ...prev,
                  [dev.id]: {
                    ...cur,
                    status: 'timeout',
                    percent: 100,
                    elapsedSec: maxWaitSec,
                    maxWaitSec,
                    stageLabel: 'El checador no respondió a tiempo',
                    detail:
                      'Sin respuesta del reloj en 60s. Verifica que tenga red/internet o su Delay configurado, o intenta nuevamente.',
                    finishedAt: new Date().toLocaleTimeString('es-MX', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    }),
                  },
                };
              }
              return {
                ...prev,
                [dev.id]: {
                  ...cur,
                  elapsedSec: elapsed,
                  maxWaitSec,
                  percent: Math.min(92, 32 + Math.round((elapsed / maxWaitSec) * 60)),
                },
              };
            });
            if (elapsed % 4 === 0 && elapsed < maxWaitSec) {
              await fetchStatus(true);
            }
          }, 1000);
          syncTimersRef.current.set(dev.id, pollTimer);
        } else {
          const readCount = Number(data.readCount ?? 0);
          const addedCount = Number(data.addedCount ?? 0);
          setDownloadProgressByDevice((prev) => ({
            ...prev,
            [dev.id]: {
              status: 'done',
              percent: 100,
              stageLabel: 'Descarga completada',
              detail: `${readCount} checada(s) leída(s) · ${addedCount} nueva(s) guardada(s).`,
              baselinePunches,
              baselineSyncAt,
              finishedAt: new Date().toLocaleTimeString('es-MX', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }),
            },
          }));
          onShowToast?.(
            `${dev.name}: ${readCount} checadas leídas (${addedCount} nuevas guardadas).`,
            'success'
          );
        }
      } else {
        const errMsg = data.error || 'No se pudieron descargar las checadas.';
        setDownloadProgressByDevice((prev) => ({
          ...prev,
          [dev.id]: {
            status: 'error',
            percent: 100,
            stageLabel: 'Error al descargar',
            detail: errMsg,
            baselinePunches,
            baselineSyncAt,
          },
        }));
        onShowToast?.(errMsg, 'error');
      }
      await fetchStatus(true);
    } catch (err) {
      clearDeviceSyncTimer(dev.id);
      const errMsg = err instanceof Error ? err.message : 'Error sincronizando reloj.';
      setDownloadProgressByDevice((prev) => ({
        ...prev,
        [dev.id]: {
          status: 'error',
          percent: 100,
          stageLabel: 'Error de conexión',
          detail: errMsg,
          baselinePunches,
          baselineSyncAt,
        },
      }));
      onShowToast?.(errMsg, 'error');
    } finally {
      setBusyDeviceId(null);
    }
  };

  const handleImportToPayroll = async (fullHistory = false) => {
    setIsImportingWeek(true);
    try {
      const qs =
        !fullHistory && weekStart && weekEnd
          ? `?startDate=${encodeURIComponent(weekStart)}&endDate=${encodeURIComponent(weekEnd)}`
          : '';
      const res = await fetch(`/api/biometric/events${qs}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'No se pudieron obtener checadas.');

      if (!data.matchedCount) {
        onShowToast?.(
          fullHistory
            ? 'Aún no hay checadas descargadas en el Centro Biométrico.'
            : `No hay checadas biométricas para la Semana ${currentWeekNumber} (${weekStart} al ${weekEnd}).`,
          'info'
        );
        return;
      }

      onImportBiometricEvents(data.eventsDB, {
        matchedCount: data.matchedCount,
        employeesCount: data.employeesCount,
        rangeLabel: fullHistory
          ? 'Histórico completo'
          : `Semana ${currentWeekNumber} (${weekStart} al ${weekEnd})`,
      });
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Error importando checadas a nómina.',
        'error'
      );
    } finally {
      setIsImportingWeek(false);
    }
  };

  const nginxSnippet = `# Permitir ZKTeco ADMS por HTTP (puerto 80) sin forzar redirección HTTPS:
location /iclock/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}`;

  const renderModeBadge = (mode: BiometricConnectionMode | 'manual') => {
    if (mode === 'manual') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/15 text-purple-300 border border-purple-500/35">
          Manual
        </span>
      );
    }
    if (mode === 'adms') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          <Cloud className="w-3 h-3" />
          ADMS Nube
        </span>
      );
    }
    if (mode === 'tcp_direct') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
          <Globe className="w-3 h-3" />
          TCP IP Pública
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
        <HardDrive className="w-3 h-3" />
        Agente LAN
      </span>
    );
  };

  const handleUploadUsbAttlog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usbFile) {
      onShowToast?.('Selecciona un archivo *_attlog.dat descargado del checador.', 'error');
      return;
    }
    setIsUploadingUsb(true);
    try {
      const content = await usbFile.text();
      const res = await fetch('/api/biometric/upload-attlog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          content,
          fileName: usbFile.name,
          deviceId: usbDeviceId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo procesar el archivo _attlog.dat.');
      }
      onShowToast?.(
        `✓ USB "${data.fileName}": ${data.totalParsed} checada(s) leídas · ${data.added} nuevas guardadas en BD MySQL (${data.duplicatesSkipped} duplicadas omitidas · ${data.employeesCount} colaboradores · ${data.dateRange?.minDate} a ${data.dateRange?.maxDate}).`,
        'success'
      );
      setIsUsbModalOpen(false);
      setUsbFile(null);
      await fetchStatus(true);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Error subiendo archivo _attlog.dat.',
        'error'
      );
    } finally {
      setIsUploadingUsb(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabecera compacta de módulo */}
      <div className="rounded-xl p-5 bg-[#21222D] border border-white/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Cpu className="w-4 h-4 text-[#A9DFD8] shrink-0" />
            <h1 className="text-xl font-bold text-white tracking-tight">
              Centro de Relojes Checadores
            </h1>
            <span className="px-2 py-0.5 rounded-full bg-[#171821] border border-white/[0.08] text-[11px] font-mono text-[#87888C]">
              ZKTeco · ADMS / TCP / LAN / USB
            </span>
          </div>
          <p className="text-xs text-[#87888C]">
            Descarga checadas bajo demanda, sube respaldos USB (_attlog.dat), verifica zona horaria y envía registros directo a nómina.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleImportToPayroll(false)}
            disabled={isImportingWeek || (status?.totalPunches || 0) === 0}
            className="btn-lift px-4 py-2 rounded-lg bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Zap className="w-3.5 h-3.5" />
            {isImportingWeek
              ? 'Cargando...'
              : `Cargar a Nómina (Sem ${currentWeekNumber})`}
          </button>

          <button
            type="button"
            onClick={() => {
              setUsbFile(null);
              setIsUsbModalOpen(true);
            }}
            className="px-3.5 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-[#A9DFD8]/35 text-xs font-bold text-[#A9DFD8] flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Subir USB (_attlog.dat)
          </button>

          <button
            type="button"
            onClick={openNewModal}
            className="px-3.5 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#A9DFD8]" />
            Agregar Checador
          </button>

          <button
            type="button"
            onClick={() => setShowGuide(prev => !prev)}
            className="px-3.5 py-2 rounded-lg bg-[#171821] hover:bg-[#2B2B36] border border-white/[0.1] text-xs font-semibold text-slate-300 flex items-center gap-1.5 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5 text-[#A9DFD8]" />
            {showGuide ? 'Ocultar Guía' : 'Guía ADMS / LAN'}
          </button>
        </div>
      </div>

      {/* Selector de sub-vista: Relojes vs Respaldo y Migración Biométrica */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveSubView('devices')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
            activeSubView === 'devices'
              ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] border-[#A9DFD8]/45'
              : 'bg-[#21222D] text-slate-300 border-white/[0.08] hover:border-white/20'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" />
          Relojes Checadores ({devices.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveSubView('migration')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
            activeSubView === 'migration'
              ? 'bg-[#A9DFD8]/15 text-[#A9DFD8] border-[#A9DFD8]/45'
              : 'bg-[#21222D] text-slate-300 border-white/[0.08] hover:border-white/20'
          }`}
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          Respaldo y Migración (Clonar Checador)
        </button>
      </div>

      {activeSubView === 'migration' ? (
        <BiometricMigrationPanel
          devices={devices}
          onShowToast={(msg, type) => onShowToast?.(msg, type === 'warning' ? 'info' : type)}
        />
      ) : (
      <>
      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Relojes Registrados
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-white tabular-nums">
              {devices.length}
            </span>
            <Server className="w-5 h-5 text-sky-400" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            En Línea (30 min)
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-emerald-400 tabular-nums">
              {onlineCount}
            </span>
            <Wifi className="w-5 h-5 text-emerald-400" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Checadas Guardadas
          </span>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-2xl font-extrabold text-[#A9DFD8] tabular-nums">
              {(status?.totalPunches || 0).toLocaleString('es-MX')}
            </span>
            <Activity className="w-5 h-5 text-[#A9DFD8]" />
          </div>
        </div>
        <div className="bg-[#21222D] border border-white/[0.07] rounded-2xl p-4">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#87888C]">
            Última Checada
          </span>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-sm font-extrabold text-white font-mono truncate">
              {status?.lastPunchAt || 'Esperando...'}
            </span>
            <Clock className="w-5 h-5 text-amber-400 shrink-0" />
          </div>
        </div>
      </div>

      {/* Guía de Configuración ADMS y Agente Local */}
      {showGuide && (
        <div className="bg-[#21222D] border border-sky-500/30 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center bg-[#171821] p-1 rounded-xl border border-white/[0.08] gap-1">
              <button
                type="button"
                onClick={() => setGuideTab('adms')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  guideTab === 'adms'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'text-[#87888C] hover:text-white'
                }`}
              >
                1. Relojes con ADMS (MB360ID / UA860)
              </button>
              <button
                type="button"
                onClick={() => setGuideTab('agent')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  guideTab === 'agent'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                    : 'text-[#87888C] hover:text-white'
                }`}
              >
                2. Relojes en Red Local (K40 sin ADMS)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/biometric/agent-download?mode=once"
                download="cemenqtime-zk-agent-once.mjs"
                className="px-3.5 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-[#0B0F17] text-xs font-extrabold flex items-center gap-1.5"
                title="Corre una sola vez, sube las checadas de tus relojes LAN y se cierra automáticamente (0 tráfico en segundo plano)"
              >
                <Download className="w-3.5 h-3.5" />
                Agente Ejecución Única (.mjs)
              </a>
              <a
                href="/api/biometric/agent-download"
                download="cemenqtime-zk-agent.mjs"
                className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#171821] text-xs font-extrabold flex items-center gap-1.5"
                title="Corre en ciclo continuo cada 10 min (también acepta --once por consola)"
              >
                <Download className="w-3.5 h-3.5" />
                Agente Continuo (.mjs)
              </a>
            </div>
          </div>

          {guideTab === 'adms' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs text-slate-300">
              <div className="bg-[#171821] border border-white/[0.07] rounded-xl p-4 space-y-2.5">
                <h3 className="font-extrabold text-emerald-300">
                  En el menú del reloj ZKTeco (MB360ID / UA860):
                </h3>
                <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
                  <li>
                    Entra a <strong>Menú → Comunicación (Red) → Servidor en la Nube (ADMS)</strong>.
                  </li>
                  <li>
                    Activa <strong>Habilitar nombre de dominio</strong> (si usas dominio) o escribe la IP de tu VPS Hostinger:
                    <div className="mt-1 flex items-center gap-2">
                      <code className="px-2.5 py-1 rounded bg-[#21222D] text-[#A9DFD8] font-mono font-bold">
                        {serverHost}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopy(serverHost, 'host')}
                        className="text-[11px] text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        {copiedText === 'host' ? 'Copiado' : 'Copiar'}
                      </button>
                    </div>
                  </li>
                  <li>
                    <strong>Puerto del servidor:</strong> <code className="text-white font-mono">80</code> (y <strong>HTTPS desactivado</strong> para modelos MB360ID/UA860).
                  </li>
                  <li>
                    Guarda y espera 15 segundos: el reloj aparecerá <strong>automáticamente</strong> en tu lista de abajo con su Número de Serie.
                  </li>
                </ol>
              </div>

              <div className="bg-[#171821] border border-white/[0.07] rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-extrabold text-sky-300">
                    Regla Nginx en Hostinger (solo una vez):
                  </h3>
                  <button
                    type="button"
                    onClick={() => handleCopy(nginxSnippet, 'nginx')}
                    className="text-[11px] text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedText === 'nginx' ? 'Copiado' : 'Copiar bloque'}
                  </button>
                </div>
                <p className="text-[11px] text-[#87888C]">
                  Agrégalo dentro del bloque <code className="text-slate-200">server {'{ listen 80; ... }'}</code> de Nginx para que los relojes puedan enviar a <code className="text-emerald-300">/iclock/</code> por HTTP mientras tu portal sigue en HTTPS:
                </p>
                <pre className="p-2.5 rounded-lg bg-[#0B0F17] text-[11px] font-mono text-emerald-300 overflow-x-auto">
                  {nginxSnippet}
                </pre>
              </div>
            </div>
          ) : (
            <div className="bg-[#171821] border border-white/[0.07] rounded-xl p-4 space-y-3 text-xs text-slate-300">
              <h3 className="font-extrabold text-amber-300">
                Pasos para sincronizar los K40 de tu red local (sin abrir puertos):
              </h3>
              <ol className="list-decimal list-inside space-y-1.5">
                <li>
                  Registra abajo cada reloj K40 con modo <strong>Agente Red Local (K40 / LAN)</strong> y su IP interna (ej. <code className="text-white font-mono">192.168.1.201</code>, puerto <code className="text-white font-mono">4370</code>).
                </li>
                <li>
                  Haz clic en <strong>"Descargar Agente Preconfigurado (.mjs)"</strong> — el archivo ya incluye tu servidor, tu token seguro y la lista de tus relojes LAN.
                </li>
                <li>
                  En una PC de esa red local (con Node.js 18+ instalado), ejecuta:
                  <div className="mt-1 flex items-center gap-2">
                    <code className="px-2.5 py-1 rounded bg-[#21222D] text-amber-300 font-mono font-bold">
                      node cemenqtime-zk-agent.mjs
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopy('node cemenqtime-zk-agent.mjs', 'cmd')}
                      className="text-[11px] text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedText === 'cmd' ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                </li>
                <li>
                  El agente descargará las checadas cada 10 minutos automáticamente y las enviará cifradas por HTTPS a CemenQtime.
                </li>
              </ol>
            </div>
          )}
        </div>
      )}

      {/* Tarjetas de Relojes Checadores */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-white">
              Relojes Checadores Configurados ({devices.length})
            </h2>
            <p className="text-xs text-[#87888C]">
              Los relojes ADMS aparecen automáticamente al conectarse; los TCP (IP pública) y LAN se agregan manualmente.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(status?.totalPunches || 0) > 0 && (
              <button
                type="button"
                onClick={() => handleImportToPayroll(true)}
                disabled={isImportingWeek}
                className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-white/[0.06] border border-white/[0.08] text-xs font-bold text-slate-200 cursor-pointer"
              >
                Cargar Histórico Completo
              </button>
            )}
            <button
              type="button"
              onClick={() => fetchStatus()}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-lg bg-[#171821] hover:bg-white/[0.06] border border-white/[0.08] text-xs font-bold text-[#A9DFD8] flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
          </div>
        </div>

        {/* Barra de selección múltiple para descarga masiva de checadores */}
        {devices.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#171821] border border-white/[0.08]">
            <div className="flex items-center gap-3 flex-wrap">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={devices.length > 0 && selectedDeviceIds.size === devices.length}
                  onChange={e => {
                    if (e.target.checked) {
                      setSelectedDeviceIds(new Set(devices.map(d => d.id)));
                    } else {
                      setSelectedDeviceIds(new Set());
                    }
                  }}
                  className="w-4 h-4 rounded accent-[#A9DFD8] cursor-pointer"
                />
                <span>
                  {selectedDeviceIds.size > 0
                    ? `${selectedDeviceIds.size} de ${devices.length} checador(es) seleccionado(s)`
                    : `Seleccionar todos (${devices.length})`}
                </span>
              </label>
              {selectedDeviceIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDeviceIds(new Set())}
                  className="text-[11px] font-semibold text-[#87888C] hover:text-white cursor-pointer"
                >
                  Limpiar selección
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={selectedDeviceIds.size === 0 || isBulkSyncing}
              onClick={async () => {
                const targets = devices.filter(d => selectedDeviceIds.has(d.id));
                if (targets.length === 0) return;
                setIsBulkSyncing(true);
                onShowToast?.(
                  `Enviando comando de descarga a ${targets.length} checador(es) seleccionados...`,
                  'info'
                );
                try {
                  for (const dev of targets) {
                    await handleSyncTcpNow(dev);
                  }
                  onShowToast?.(
                    `Comando de descarga enviado a ${targets.length} checador(es). Observa el avance en cada tarjeta.`,
                    'success'
                  );
                } finally {
                  setIsBulkSyncing(false);
                }
              }}
              className="px-3.5 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
            >
              {isBulkSyncing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>
                {isBulkSyncing
                  ? 'Enviando descargas...'
                  : `Descargar checadas (${selectedDeviceIds.size})`}
              </span>
            </button>
          </div>
        )}

        {devices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 bg-[#171821]/60 p-8 text-center space-y-2">
            <Cpu className="w-8 h-8 text-slate-500 mx-auto" />
            <p className="text-sm font-bold text-slate-200">
              Aún no hay relojes checadores registrados
            </p>
            <p className="text-xs text-[#87888C] max-w-md mx-auto">
              Haz clic en <strong>"Agregar Checador"</strong> para registrar tus K40, MB360ID o UA860 (o apunta un reloj ADMS a tu servidor para detección automática).
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {devices.map(dev => {
              const online = isDeviceRecentlyOnline(dev);
              const isBusy = busyDeviceId === dev.id;
              const isSelected = selectedDeviceIds.has(dev.id);
              return (
                <div
                  key={dev.id}
                  className={`rounded-xl border bg-[#171821] p-4 flex flex-col justify-between gap-3 transition-colors ${
                    isSelected ? 'border-[#A9DFD8]/60 ring-1 ring-[#A9DFD8]/25' : 'border-white/[0.08]'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap mb-1">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={e => {
                              setSelectedDeviceIds(prev => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(dev.id);
                                else next.delete(dev.id);
                                return next;
                              });
                            }}
                            title="Seleccionar este checador para descarga masiva"
                            className="w-3.5 h-3.5 rounded accent-[#A9DFD8] cursor-pointer shrink-0"
                          />
                          {renderModeBadge(dev.connectionMode)}
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-white/[0.06] text-slate-300">
                            {dev.model}
                          </span>
                          {dev.connectionMode === 'adms' && (
                            <>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                  dev.syncMode === 'realtime'
                                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                    : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                }`}
                                title={
                                  dev.syncMode === 'realtime'
                                    ? 'Recibe checadas en vivo automáticamente'
                                    : 'Descarga manual: solo baja checadas al presionar Descargar checadas'
                                }
                              >
                                {dev.syncMode === 'realtime' ? 'En vivo' : 'Descarga Manual'}
                              </span>
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-white/[0.05] text-slate-300 border border-white/10"
                                title="Intervalo ADMS Delay entre consultas del reloj (editable en el botón lápiz)"
                              >
                                Delay {dev.pollDelaySec ?? 300}s
                              </span>
                            </>
                          )}
                        </div>
                        <h3 className="text-sm font-extrabold text-white truncate">{dev.name}</h3>
                        <p className="text-[11px] text-[#87888C] truncate">{dev.location}</p>
                      </div>

                      <span
                        className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          online
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-700/40 text-slate-400 border-slate-600/40'
                        }`}
                      >
                        {online ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                        {online ? 'En línea' : 'Sin señal'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-[#21222D]/70 rounded-lg p-2.5">
                      <div>
                        <span className="block text-[10px] text-[#87888C]">
                          {dev.connectionMode === 'adms' ? 'No. Serie (SN)' : 'IP : Puerto'}
                        </span>
                        <span className="font-mono font-bold text-slate-200 truncate block">
                          {dev.connectionMode === 'adms'
                            ? dev.serialNumber || 'Auto-detectar'
                            : `${dev.ip || '—'}:${dev.port || 4370}`}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-[#87888C]">Checadas</span>
                        <span className="font-mono font-bold text-[#A9DFD8] tabular-nums">
                          {(dev.totalPunchesReceived || 0).toLocaleString('es-MX')}
                        </span>
                      </div>
                      <div className="col-span-2 pt-1 border-t border-white/[0.05] flex items-center justify-between text-[10px] text-[#87888C]">
                        <span>Última señal:</span>
                        <span className="text-slate-300 font-semibold">
                          {formatRelativeTime(dev.lastSeenAt)}
                        </span>
                      </div>
                      <div className="col-span-2 pt-1 border-t border-white/[0.05] space-y-1">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-[#87888C] flex items-center gap-1">
                            <Clock className="w-3 h-3 text-amber-400" />
                            Zona: UTC{(dev.timezoneOffset ?? -6) >= 0 ? `+${dev.timezoneOffset ?? -6}` : dev.timezoneOffset ?? -6}
                          </span>
                          <span
                            className={`font-mono font-semibold ${
                              dev.deviceTimeDriftSec !== undefined && Math.abs(dev.deviceTimeDriftSec) > 120
                                ? 'text-amber-300'
                                : 'text-slate-300'
                            }`}
                          >
                            {dev.deviceTime || 'Hora sin consultar'}
                          </span>
                        </div>
                        {dev.deviceTimeDriftSec !== undefined && Math.abs(dev.deviceTimeDriftSec) > 120 && (
                          <div className="text-[10px] text-amber-300 font-semibold">
                            ⚠ Desfase detectado: {Math.round(dev.deviceTimeDriftSec / 60)} min respecto a UTC{dev.timezoneOffset ?? -6}
                          </div>
                        )}
                      </div>
                    </div>

                    {dev.lastError && (
                      <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="line-clamp-2">{dev.lastError}</span>
                      </div>
                    )}

                    {(() => {
                      const prog = downloadProgressByDevice[dev.id];
                      if (!prog) return null;
                      const isActive = prog.status === 'connecting' || prog.status === 'waiting_adms';
                      const isDone = prog.status === 'done';
                      const isFailed = prog.status === 'error' || prog.status === 'timeout';
                      return (
                        <div
                          className={`px-3 py-2.5 rounded-lg border text-[11px] space-y-2 transition-all ${
                            isFailed
                              ? 'bg-rose-500/10 border-rose-500/40 text-rose-200 animate-cemenq-shake'
                              : isDone
                              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                              : 'bg-sky-500/10 border-sky-500/35 text-sky-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold flex items-center gap-2 min-w-0">
                              {isActive ? (
                                <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-60" />
                                  <Wifi className="relative w-3.5 h-3.5 text-sky-300" />
                                </span>
                              ) : isDone ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              ) : prog.status === 'timeout' ? (
                                <WifiOff className="w-3.5 h-3.5 text-rose-400 animate-pulse shrink-0" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 animate-pulse shrink-0" />
                              )}
                              <span className="truncate">{prog.stageLabel}</span>
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="font-mono text-[10px] font-bold opacity-90">
                                {prog.status === 'waiting_adms' && prog.maxWaitSec
                                  ? `${prog.elapsedSec ?? 0}s / ${prog.maxWaitSec}s`
                                  : `${prog.percent}%`}
                              </span>
                              {!isActive && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDownloadProgressByDevice((prev) => {
                                      const next = { ...prev };
                                      delete next[dev.id];
                                      return next;
                                    })
                                  }
                                  className="p-0.5 rounded hover:bg-white/10 opacity-70 hover:opacity-100 cursor-pointer"
                                  title="Ocultar estado"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="relative w-full h-1.5 rounded-full bg-black/40 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${
                                isFailed
                                  ? 'bg-rose-400'
                                  : isDone
                                  ? 'bg-emerald-400'
                                  : 'bg-gradient-to-r from-sky-400 via-[#A9DFD8] to-emerald-400'
                              }`}
                              style={{ width: `${prog.percent}%` }}
                            />
                            {isActive && (
                              <div className="pointer-events-none absolute inset-y-0 left-0 w-1/3 rounded-full bg-white/45 blur-[1px] animate-cemenq-slide" />
                            )}
                          </div>

                          {(prog.detail || isFailed) && (
                            <div className="text-[10px] opacity-90 flex items-center justify-between gap-2">
                              <span className="line-clamp-2">{prog.detail}</span>
                              {isFailed ? (
                                <button
                                  type="button"
                                  onClick={() => handleSyncTcpNow(dev)}
                                  className="shrink-0 px-2 py-0.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 font-bold flex items-center gap-1 cursor-pointer"
                                >
                                  <RefreshCw className="w-2.5 h-2.5" />
                                  Reintentar
                                </button>
                              ) : (
                                prog.finishedAt && (
                                  <span className="font-mono shrink-0 opacity-75">{prog.finishedAt}</span>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleTestTcp(dev)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#21222D] hover:bg-white/10 text-[11px] font-bold text-sky-300 border border-sky-500/30 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        title="Verificar si el checador tiene conexión activa"
                      >
                        <Activity className="w-3 h-3" />
                        Probar
                      </button>
                      {(() => {
                        const prog = downloadProgressByDevice[dev.id];
                        const isSyncingThis =
                          isBusy || prog?.status === 'connecting' || prog?.status === 'waiting_adms';
                        return (
                          <button
                            type="button"
                            disabled={isSyncingThis}
                            onClick={() => handleSyncTcpNow(dev)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-[11px] font-bold text-emerald-300 border border-emerald-500/30 flex items-center gap-1 cursor-pointer disabled:opacity-60"
                            title="Descargar todas las checadas almacenadas en el reloj"
                          >
                            {isSyncingThis ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : (
                              <Download className="w-3 h-3" />
                            )}
                            {prog?.status === 'waiting_adms'
                              ? `Esperando reloj (${prog.percent}%)`
                              : isSyncingThis
                              ? `Descargando (${prog?.percent ?? 15}%)`
                              : 'Descargar checadas'}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleCheckDeviceTime(dev)}
                        className="px-2 py-1.5 rounded-lg bg-[#21222D] hover:bg-white/10 text-[11px] font-bold text-slate-200 border border-white/10 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        title="Consultar qué hora tiene actualmente el checador"
                      >
                        <Clock className="w-3 h-3 text-amber-300" />
                        Ver hora
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleSyncDeviceTime(dev)}
                        className="px-2 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-bold text-amber-200 border border-amber-500/30 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        title={`Enviar hora y zona horaria correcta (UTC${dev.timezoneOffset ?? -6}) al checador`}
                      >
                        <RefreshCw className="w-3 h-3" />
                        Sinc. hora
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(dev)}
                        className="p-1.5 rounded-lg bg-[#21222D] hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer"
                        title="Editar reloj"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDevice(dev)}
                        className="p-1.5 rounded-lg bg-[#21222D] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                        title="Eliminar reloj"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tabla de Últimas Checadas Recibidas */}
      <div className="bg-[#21222D] border border-white/[0.08] rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-extrabold text-white">
              Últimas Checadas Recibidas ({recentPunches.length})
            </h2>
            <p className="text-xs text-[#87888C]">
              Monitor en tiempo real de las checadas recibidas desde tus relojes ZKTeco.
            </p>
          </div>
          {status?.dateRange && (
            <span className="text-[11px] font-mono text-slate-300 bg-[#171821] px-2.5 py-1 rounded-lg border border-white/[0.07]">
              Rango: {status.dateRange.minDate} → {status.dateRange.maxDate}
            </span>
          )}
        </div>

        {recentPunches.length === 0 ? (
          <p className="text-xs text-[#87888C] py-6 text-center">
            Todavía no han llegado checadas. En cuanto un reloj ADMS envíe o sincronices un reloj TCP/LAN, aparecerán aquí al instante.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.07] max-h-80 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#171821] border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-[#87888C]">
                <tr>
                  <th className="py-2.5 px-3 font-bold">ID Empleado</th>
                  <th className="py-2.5 px-3 font-bold">Fecha</th>
                  <th className="py-2.5 px-3 font-bold">Hora</th>
                  <th className="py-2.5 px-3 font-bold">Tipo</th>
                  <th className="py-2.5 px-3 font-bold">Reloj</th>
                  <th className="py-2.5 px-3 font-bold">Canal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {recentPunches.map((p: BiometricPunchRecord) => (
                  <tr key={p.id} className="hover:bg-white/[0.02]">
                    <td className="py-2 px-3 font-mono font-bold text-[#A9DFD8] tabular-nums">
                      #{p.employeeId}
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-200 tabular-nums">{p.date}</td>
                    <td className="py-2 px-3 font-mono font-bold text-white tabular-nums">
                      {p.time}
                    </td>
                    <td className="py-2 px-3">
                      <span className="px-2 py-0.5 rounded bg-white/[0.06] text-[10px] font-bold text-slate-200">
                        {p.punchState === '1' || p.punchState === '5' ? 'Salida' : 'Entrada'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-300">
                      {p.deviceName || p.deviceSn || 'ZKTeco'}
                    </td>
                    <td className="py-2 px-3">{renderModeBadge(p.source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Alta / Edición de Reloj */}
      </>
      )}

      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-3xl bg-[#21222D] border border-white/15 p-6 shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-extrabold text-white">
                {editingId ? 'Editar Reloj Checador' : 'Registrar Reloj Checador ZKTeco'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 text-[#87888C] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDevice} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Nombre del Reloj *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="Ej. Caseta Norte / Planta 2"
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Ubicación / Sucursal
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={e => setLocation(e.target.value)}
                    placeholder="Ej. Planta Concretos"
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Modelo ZKTeco
                  </label>
                  <select
                    value={model}
                    onChange={e => setModel(e.target.value as BiometricDeviceModel)}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  >
                    {BIOMETRIC_MODEL_OPTIONS.map(m => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Modo de Conexión
                  </label>
                  <select
                    value={connectionMode}
                    onChange={e => setConnectionMode(e.target.value as BiometricConnectionMode)}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  >
                    {(Object.keys(BIOMETRIC_MODE_LABELS) as BiometricConnectionMode[]).map(k => (
                      <option key={k} value={k}>
                        {BIOMETRIC_MODE_LABELS[k].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <p className="text-[11px] text-slate-400 bg-[#171821] border border-white/[0.06] rounded-xl px-3 py-2">
                {BIOMETRIC_MODE_LABELS[connectionMode].description}
              </p>

              {connectionMode === 'adms' ? (
                <div>
                  <label className="text-[11px] font-bold uppercase text-emerald-300 block mb-1">
                    Número de Serie del Reloj (SN)
                  </label>
                  <input
                    type="text"
                    value={serialNumber}
                    onChange={e => setSerialNumber(e.target.value)}
                    placeholder="Ej. CN1234567890 (lo ves en Menú → Info del Sistema)"
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-emerald-500/30 text-xs font-mono text-white"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-1">
                    <label className="text-[11px] font-bold uppercase text-sky-300 block mb-1">
                      {connectionMode === 'tcp_direct' ? 'IP Pública / DDNS *' : 'IP Local LAN *'}
                    </label>
                    <input
                      type="text"
                      required
                      value={ip}
                      onChange={e => setIp(e.target.value)}
                      placeholder={
                        connectionMode === 'tcp_direct' ? '189.201.x.x' : '192.168.1.201'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-sky-500/30 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                      Puerto TCP
                    </label>
                    <input
                      type="number"
                      value={port}
                      onChange={e => setPort(e.target.value)}
                      placeholder="4370"
                      className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                      CommKey (Clave)
                    </label>
                    <input
                      type="number"
                      value={commKey}
                      onChange={e => setCommKey(e.target.value)}
                      placeholder="0"
                      className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs font-mono text-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Modo de Descarga (ADMS)
                  </label>
                  <select
                    value={syncMode}
                    onChange={e => setSyncMode(e.target.value as BiometricSyncMode)}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  >
                    <option value="manual">Manual · Bajo demanda (Recomendado)</option>
                    <option value="realtime">Tiempo Real · Automático</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Zona Horaria del Reloj
                  </label>
                  <select
                    value={timezoneOffset}
                    onChange={e => setTimezoneOffset(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  >
                    {BIOMETRIC_TIMEZONE_OPTIONS.map(opt => (
                      <option key={opt.offset} value={opt.offset}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {connectionMode === 'adms' && (
                <div>
                  <label className="text-[11px] font-bold uppercase text-[#87888C] block mb-1">
                    Intervalo de Consulta ADMS (Delay)
                  </label>
                  <select
                    value={pollDelaySec}
                    onChange={e => setPollDelaySec(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/10 text-xs text-white"
                  >
                    {BIOMETRIC_POLL_DELAY_OPTIONS.map(opt => (
                      <option key={opt.seconds} value={opt.seconds}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1">
                    A mayor Delay, menor tráfico hacia el servidor. Al guardar se envía la nueva configuración al reloj automáticamente.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-[#171821] text-xs font-bold text-[#87888C] hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold cursor-pointer"
                >
                  Guardar Checador
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Subir archivo USB (*_attlog.dat) */}
      {isUsbModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-[#21222D] border border-white/[0.1] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-[#A9DFD8]" />
                <h3 className="text-sm font-extrabold text-white">
                  Subir archivo USB (_attlog.dat)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsUsbModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUploadUsbAttlog} className="p-5 space-y-4">
              <p className="text-xs text-slate-400 leading-relaxed">
                Sube el archivo <code className="text-[#A9DFD8] font-mono">*_attlog.dat</code> descargado por USB de cualquier reloj ZKTeco. Las checadas se normalizan, deduplican y guardan directo en tu BD MySQL (listas para dispersión de nómina y consultas).
              </p>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-300">
                  Archivo de checadas (*_attlog.dat) *
                </label>
                <input
                  type="file"
                  accept=".dat,.txt,.log"
                  required
                  onChange={e => setUsbFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-slate-200 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#A9DFD8]/15 file:text-[#A9DFD8] hover:file:bg-[#A9DFD8]/25 bg-[#171821] border border-white/[0.1] rounded-xl p-2 cursor-pointer"
                />
                {usbFile && (
                  <div className="text-[11px] text-emerald-300 font-semibold">
                    Seleccionado: {usbFile.name} ({(usbFile.size / 1024).toFixed(1)} KB)
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-300">
                  Asociar a un checador (opcional)
                </label>
                <select
                  value={usbDeviceId}
                  onChange={e => setUsbDeviceId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#171821] border border-white/[0.1] text-xs text-white outline-none focus:border-[#A9DFD8]"
                >
                  <option value="">Detectar automático por # de equipo en el archivo</option>
                  {devices.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.model}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setIsUsbModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-[#171821] text-xs font-bold text-[#87888C] hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!usbFile || isUploadingUsb}
                  className="px-4 py-2 rounded-xl bg-[#A9DFD8] hover:bg-[#95d5cd] text-[#171821] text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {isUploadingUsb ? 'Importando...' : 'Importar a BD MySQL'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
