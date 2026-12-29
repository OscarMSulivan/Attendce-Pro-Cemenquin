/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Moon,
  RefreshCw,
  Send,
  ShieldCheck,
  Store,
  Sun,
  X,
} from 'lucide-react';
import type { FieldCheckinRecord, FieldCheckinSession } from '../../../types/fieldCheckin';
import { calculateDistanceMeters } from '../../../utils/geofence';

interface MobileFieldCheckinPageProps {
  token: string;
}

const MAX_CLIENT_GPS_ACCURACY_M = 3000;
const MOBILE_THEME_KEY = 'cemenqtime_mobile_checkin_theme_v1';

export const MobileFieldCheckinPage: React.FC<MobileFieldCheckinPageProps> = ({ token }) => {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(MOBILE_THEME_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {
      // ignore
    }
    return 'light';
  });
  const isDark = theme === 'dark';

  const toggleTheme = () => {
    const next = isDark ? 'light' : 'dark';
    setTheme(next);
    try {
      localStorage.setItem(MOBILE_THEME_KEY, next);
    } catch {
      // ignore
    }
  };

  const [session, setSession] = useState<FieldCheckinSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [nowClock, setNowClock] = useState(() => new Date());
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const gpsWatchRef = useRef<number | null>(null);
  const gpsTimerRef = useRef<number | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackFileRef = useRef<HTMLInputElement | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [photoBase64, setPhotoBase64] = useState<string | null>(null);

  const [puntoVenta, setPuntoVenta] = useState('');
  const [notas, setNotas] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<FieldCheckinRecord | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [downloadingReceipt, setDownloadingReceipt] = useState(false);
  const [closedByUser, setClosedByUser] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNowClock(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const stopGpsWatch = () => {
    if (gpsWatchRef.current !== null && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(gpsWatchRef.current);
      } catch {
        // ignore
      }
      gpsWatchRef.current = null;
    }
    if (gpsTimerRef.current !== null) {
      window.clearTimeout(gpsTimerRef.current);
      gpsTimerRef.current = null;
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/field-checkin/token/${encodeURIComponent(token)}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data.ok) {
          setLoadError(data.error || 'Enlace inválido o expirado.');
        } else if (data.session?.used) {
          setLoadError('Este enlace de checada ya fue utilizado. Solicita uno nuevo en WhatsApp.');
        } else {
          setSession(data.session);
          if (data.session?.geofence?.name) {
            setPuntoVenta(data.session.geofence.name);
          }
          requestGps();
        }
      } catch {
        if (!cancelled) setLoadError('No se pudo conectar con el servidor de CemenQtime.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      stopGpsWatch();
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Refina la ubicación con watchPosition hasta 8s para mejorar precisión en tiendas/interiores
  const requestGps = () => {
    stopGpsWatch();
    if (!navigator.geolocation) {
      setGpsStatus('error');
      setGpsError('Tu dispositivo no soporta geolocalización GPS.');
      return;
    }
    setGpsStatus('loading');
    setGpsError(null);
    setSubmitError(null);

    let bestFix: { lat: number; lng: number; accuracy: number } | null = null;

    const finishWatch = () => {
      stopGpsWatch();
      if (bestFix) {
        setCoords(bestFix);
        setGpsStatus('ok');
      } else {
        setGpsStatus('error');
        setGpsError(
          'No se pudo obtener tu ubicación. Activa el GPS ("Ubicación precisa") en tu celular y toca Actualizar.'
        );
      }
    };

    try {
      const watchId = navigator.geolocation.watchPosition(
        pos => {
          const next = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.round(pos.coords.accuracy || 0),
          };
          if (!bestFix || (next.accuracy > 0 && next.accuracy < bestFix.accuracy)) {
            bestFix = next;
            setCoords(next);
            setGpsStatus('ok');
          }
          // Si ya obtuvimos precisión buena (<= 100 m), detener watcher inmediatamente
          if (next.accuracy > 0 && next.accuracy <= 100) {
            stopGpsWatch();
          }
        },
        err => {
          if (bestFix) {
            stopGpsWatch();
            setGpsStatus('ok');
            return;
          }
          stopGpsWatch();
          setGpsStatus('error');
          setGpsError(
            err.code === 1
              ? 'Permiso de ubicación denegado. En tu navegador habilita el permiso de Ubicación y toca Actualizar.'
              : err.code === 2
              ? 'Tu GPS está desactivado o sin señal. Enciende la ubicación del celular y toca Actualizar.'
              : 'Se agotó el tiempo buscando señal GPS. Acércate a una puerta o ventana y toca Actualizar.'
          );
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
      );
      gpsWatchRef.current = watchId;
      gpsTimerRef.current = window.setTimeout(finishWatch, 8000);
    } catch {
      finishWatch();
    }
  };

  const startCamera = async () => {
    setCameraError(null);
    setPhotoBase64(null);
    setSubmitError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      fallbackFileRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 60);
    } catch {
      setCameraError('No se pudo abrir la cámara en vivo. Se abrirá la cámara directa del teléfono.');
      fallbackFileRef.current?.click();
    }
  };

  const captureFromVideo = () => {
    const video = videoRef.current;
    if (!video) return;
    const maxW = 640;
    const ratio = video.videoWidth > 0 ? Math.min(1, maxW / video.videoWidth) : 1;
    const w = Math.max(320, Math.round((video.videoWidth || 640) * ratio));
    const h = Math.max(240, Math.round((video.videoHeight || 480) * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      setPhotoBase64(dataUrl);
    }
    stopCamera();
  };

  const handleFallbackPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 640;
        const ratio = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * ratio);
        canvas.height = Math.round(img.height * ratio);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          setPhotoBase64(canvas.toDataURL('image/jpeg', 0.72));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const mustHaveLocation = Boolean(session?.requireLocation || session?.geofence);
  const mustHavePhoto = Boolean(session?.requirePhoto);
  const lowGpsAccuracy = Boolean(
    mustHaveLocation && coords && (coords.accuracy <= 0 || coords.accuracy > MAX_CLIENT_GPS_ACCURACY_M)
  );
  const geofenceDistance =
    session?.geofence && coords
      ? Math.round(
          calculateDistanceMeters(
            coords.lat,
            coords.lng,
            session.geofence.latitude,
            session.geofence.longitude
          )
        )
      : null;
  const outsideGeofence =
    geofenceDistance !== null && session?.geofence
      ? geofenceDistance > session.geofence.radiusMeters
      : false;

  // Diagnóstico claro en vivo de qué falta o qué impide checar
  const pendingReasons: string[] = [];
  if (mustHaveLocation && !coords) {
    pendingReasons.push('Falta tu ubicación GPS (activa el GPS y toca Actualizar).');
  } else if (lowGpsAccuracy && coords) {
    pendingReasons.push(
      `La señal GPS tiene muy baja precisión (±${coords.accuracy} m; máx. ${MAX_CLIENT_GPS_ACCURACY_M} m). Activa "Ubicación precisa" o acércate a una puerta/ventana y toca Actualizar.`
    );
  }
  if (outsideGeofence && session?.geofence) {
    pendingReasons.push(
      `Estás fuera de la geocerca "${session.geofence.name}" (distancia ${geofenceDistance} m · radio permitido ${session.geofence.radiusMeters} m).`
    );
  }
  if (mustHavePhoto && !photoBase64) {
    pendingReasons.push('Falta tomar tu fotografía (selfie) de evidencia.');
  }
  if (!puntoVenta.trim()) {
    pendingReasons.push('Falta escribir el Punto de venta / Obra / Cliente.');
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    if (pendingReasons.length > 0) {
      setSubmitError(pendingReasons[0]);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    stopGpsWatch();

    const localNow = new Date();
    const isoDate = `${localNow.getFullYear()}-${String(localNow.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(localNow.getDate()).padStart(2, '0')}`;
    const hora = `${String(localNow.getHours()).padStart(2, '0')}:${String(
      localNow.getMinutes()
    ).padStart(2, '0')}`;

    try {
      const res = await fetch('/api/field-checkin/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: session.token,
          source: 'whatsapp_mobile',
          isoDate,
          hora,
          latitude: coords?.lat ?? null,
          longitude: coords?.lng ?? null,
          accuracyMeters: coords?.accuracy ?? null,
          puntoVenta: puntoVenta.trim(),
          notas: notas.trim() || undefined,
          photoBase64: photoBase64 || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate([60, 40, 60]);
          } catch {
            // ignore
          }
        }
        setSubmitError(data.error || 'No se pudo registrar la checada. Verifica tus datos e intenta de nuevo.');
      } else {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate([35, 45, 70]);
          } catch {
            // ignore
          }
        }
        stopCamera();
        setSubmittedRecord(data.record);
      }
    } catch {
      setSubmitError('Error de red al enviar tu checada. Verifica tu conexión a internet e intenta nuevamente.');
    } finally {
      setSubmitting(false);
    }
  };

  // Genera una tarjeta oficial descargable (PNG) como acuse formal de asistencia
  const handleDownloadReceiptPng = async () => {
    if (!submittedRecord) return;
    setDownloadingReceipt(true);
    try {
      const width = 800;
      const hasPhoto = Boolean(submittedRecord.photoBase64);
      const height = hasPhoto ? 1140 : 860;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Fondo blanco limpio
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      // Banda superior corporativa
      const grad = ctx.createLinearGradient(0, 0, width, 0);
      grad.addColorStop(0, '#0D9488');
      grad.addColorStop(0.55, '#0284C7');
      grad.addColorStop(1, '#4F46E5');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, 16);

      // Encabezado
      ctx.fillStyle = '#0F172A';
      ctx.font = '800 32px system-ui, -apple-system, sans-serif';
      ctx.fillText('ACUSE OFICIAL DE ASISTENCIA', 48, 80);

      ctx.fillStyle = '#475569';
      ctx.font = '600 18px system-ui, -apple-system, sans-serif';
      ctx.fillText('CemenQtime · Control de Asistencia en Campo (WhatsApp)', 48, 112);

      // Sello verde VALIDADO
      const isEntrada = submittedRecord.tipo === 'entrada';
      ctx.fillStyle = isEntrada ? '#ECFDF5' : '#EFF6FF';
      ctx.strokeStyle = isEntrada ? '#10B981' : '#3B82F6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(48, 140, width - 96, 118, 18);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isEntrada ? '#047857' : '#1D4ED8';
      ctx.font = '900 30px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        isEntrada ? '✓  ENTRADA REGISTRADA' : '✓  SALIDA REGISTRADA',
        76,
        192
      );

      ctx.fillStyle = '#334155';
      ctx.font = '700 20px monospace';
      ctx.fillText(
        `Fecha: ${submittedRecord.isoDate}   ·   Hora: ${submittedRecord.hora} hrs`,
        76,
        232
      );

      // Folio
      const folio = submittedRecord.id.toUpperCase();
      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(48, 280, width - 96, 68, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = '700 14px system-ui, sans-serif';
      ctx.fillText('FOLIO VERIFICABLE', 72, 306);
      ctx.fillStyle = '#0F172A';
      ctx.font = '800 22px monospace';
      ctx.fillText(folio, 72, 334);

      // Tabla de detalles
      const rows: Array<[string, string]> = [
        ['Colaborador', `${submittedRecord.employeeName} (#${submittedRecord.employeeId})`],
        ['Supervisor', submittedRecord.supervisor || 'N/A'],
        ['Punto de venta / Obra', submittedRecord.puntoVenta || 'Campo'],
        [
          'Ubicación GPS',
          submittedRecord.latitude !== null && submittedRecord.longitude !== null
            ? `${submittedRecord.latitude}, ${submittedRecord.longitude}${
                submittedRecord.accuracyMeters ? ` (±${submittedRecord.accuracyMeters} m)` : ''
              }`
            : 'No requerida',
        ],
      ];
      if (submittedRecord.geofenceName) {
        rows.push([
          'Geocerca',
          `${submittedRecord.geofenceName}${
            submittedRecord.geofenceDistanceMeters != null
              ? ` (${submittedRecord.geofenceDistanceMeters} m)`
              : ''
          }`,
        ]);
      }
      if (submittedRecord.notas) {
        rows.push(['Notas', submittedRecord.notas.slice(0, 60)]);
      }

      let y = 392;
      rows.forEach(([label, val]) => {
        ctx.fillStyle = '#64748B';
        ctx.font = '700 15px system-ui, sans-serif';
        ctx.fillText(label.toUpperCase(), 52, y);
        ctx.fillStyle = '#0F172A';
        ctx.font = '700 21px system-ui, sans-serif';
        ctx.fillText(val, 52, y + 28);
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(48, y + 44);
        ctx.lineTo(width - 48, y + 44);
        ctx.stroke();
        y += 66;
      });

      // Miniatura de foto si existe
      if (hasPhoto && submittedRecord.photoBase64) {
        await new Promise<void>(resolve => {
          const img = new Image();
          img.onload = () => {
            const boxW = 280;
            const boxH = 220;
            const x = (width - boxW) / 2;
            const imgY = y + 12;
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(x, imgY, boxW, boxH, 16);
            ctx.clip();
            ctx.drawImage(img, x, imgY, boxW, boxH);
            ctx.restore();
            ctx.strokeStyle = '#10B981';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.roundRect(x, imgY, boxW, boxH, 16);
            ctx.stroke();
            resolve();
          };
          img.onerror = () => resolve();
          img.src = submittedRecord.photoBase64!;
        });
      }

      // Pie de validez
      ctx.fillStyle = '#64748B';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillText(
        `Sincronizado en CemenQtime · ${new Date(submittedRecord.timestamp).toLocaleString('es-MX')}`,
        48,
        height - 32
      );

      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `Acuse_${submittedRecord.tipo}_${submittedRecord.employeeId}_${submittedRecord.isoDate}.png`;
      a.click();
    } finally {
      setDownloadingReceipt(false);
    }
  };

  const handleCopyReceiptText = async () => {
    if (!submittedRecord) return;
    const lines = [
      `✅ ACUSE DE ASISTENCIA CEMENQTIME`,
      `Folio: ${submittedRecord.id.toUpperCase()}`,
      `Tipo: ${submittedRecord.tipo === 'entrada' ? 'ENTRADA' : 'SALIDA'}`,
      `Colaborador: ${submittedRecord.employeeName} (#${submittedRecord.employeeId})`,
      `Fecha y Hora: ${submittedRecord.isoDate} · ${submittedRecord.hora} hrs`,
      `Punto de venta: ${submittedRecord.puntoVenta}`,
      submittedRecord.latitude !== null
        ? `GPS: ${submittedRecord.latitude}, ${submittedRecord.longitude}`
        : 'GPS: No requerido',
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedReceipt(true);
      window.setTimeout(() => setCopiedReceipt(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleCloseCheckin = () => {
    stopCamera();
    stopGpsWatch();
    try {
      window.close();
    } catch {
      // ignore
    }
    try {
      if (window.history.length > 1) {
        window.history.back();
      }
    } catch {
      // ignore
    }
    setClosedByUser(true);
  };

  const formattedTime = nowClock.toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  // Paleta completamente autocontenida (protegida con `ground-inverse` contra overrides globales de body.light-mode)
  const ui = isDark
    ? {
        page: 'bg-[#0b1020] text-[#f1f5f9]',
        shell: 'bg-[#13192b] border-[#29354f]',
        header: 'bg-[#192138] border-[#29354f]',
        card: 'bg-[#1a2238] border-[#2c3856]',
        title: 'text-[#ffffff]',
        subtitle: 'text-[#cbd5e1]',
        muted: 'text-[#94a3b8]',
        accent: 'text-[#5eead4]',
        input: 'bg-[#0f1526] border-[#334155] text-[#ffffff] placeholder:text-[#64748b] focus:border-[#2dd4bf]',
        toggleBtn: 'bg-[#25304d] border-[#3b4b70] text-[#f8fafc] hover:bg-[#314066]',
        dashed: 'border-[#3b4b70] hover:border-[#2dd4bf] bg-[#141b2e] text-[#f1f5f9]',
        receiptBox: 'bg-[#101627] border-[#2c3856]',
      }
    : {
        page: 'bg-[#eef2f6] text-[#0f172a]',
        shell: 'bg-[#ffffff] border-[#cbd5e1]',
        header: 'bg-[#f8fafc] border-[#e2e8f0]',
        card: 'bg-[#f8fafc] border-[#cbd5e1]',
        title: 'text-[#0f172a]',
        subtitle: 'text-[#334155]',
        muted: 'text-[#475569]',
        accent: 'text-[#0f766e]',
        input: 'bg-[#ffffff] border-[#94a3b8] text-[#0f172a] placeholder:text-[#64748b] focus:border-[#0d9488]',
        toggleBtn: 'bg-[#e2e8f0] border-[#cbd5e1] text-[#0f172a] hover:bg-[#cbd5e1]',
        dashed: 'border-[#94a3b8] hover:border-[#0d9488] bg-[#ffffff] text-[#0f172a]',
        receiptBox: 'bg-[#f8fafc] border-[#cbd5e1]',
      };

  return (
    <div className={`ground-inverse min-h-screen ${ui.page} flex items-center justify-center p-3 sm:p-4 transition-colors`}>
      <div className={`w-full max-w-md rounded-3xl border shadow-2xl overflow-hidden ${ui.shell}`}>
        <div
          className="h-1.5 w-full"
          style={{ background: 'linear-gradient(90deg, #14b8a6 0%, #0ea5e9 55%, #6366f1 100%)' }}
        />

        {/* Brand header con selector de tema Claro / Oscuro */}
        <div className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${ui.header}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/assets/aistudio/623410255_1517285780403715_965041871524205859_n_cf013194.jpg"
              alt="Cemenquin"
              className="w-9 h-9 rounded-xl object-cover border border-slate-400/30 shrink-0"
            />
            <div className="min-w-0">
              <h1 className={`text-sm font-extrabold leading-tight truncate ${ui.title}`}>
                CemenQtime · Campo
              </h1>
              <p className={`text-[11px] font-bold flex items-center gap-1 ${ui.accent}`}>
                <ShieldCheck className="w-3 h-3 shrink-0" />
                Check-in GPS + Cámara
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right font-mono">
              <div className={`text-xs font-extrabold flex items-center gap-1 justify-end ${ui.title}`}>
                <Clock className={`w-3.5 h-3.5 ${ui.accent}`} />
                {formattedTime}
              </div>
              <div className={`text-[10px] font-semibold ${ui.muted}`}>
                {nowClock.toLocaleDateString('es-MX')}
              </div>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              aria-label={isDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              className={`p-2 rounded-xl border transition-colors cursor-pointer ${ui.toggleBtn}`}
            >
              {isDark ? <Sun className="w-4 h-4 text-amber-300" /> : <Moon className="w-4 h-4 text-slate-700" />}
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          {loading && (
            <div className="py-12 text-center space-y-3">
              <Loader2 className={`w-8 h-8 animate-spin mx-auto ${ui.accent}`} />
              <p className={`text-xs font-bold ${ui.subtitle}`}>
                Validando enlace seguro de WhatsApp...
              </p>
            </div>
          )}

          {!loading && loadError && (
            <div className="py-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/40 text-rose-500 flex items-center justify-center mx-auto">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h2 className={`text-base font-extrabold ${ui.title}`}>Enlace no disponible</h2>
              <p className={`text-xs leading-relaxed font-medium ${ui.muted}`}>{loadError}</p>
            </div>
          )}

          {/* ACUSE DIGITAL OFICIAL DE ASISTENCIA */}
          {!loading && submittedRecord && closedByUser && (
            <div className="py-10 text-center space-y-3">
              <div className="w-14 h-14 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto shadow-lg">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h2 className={`text-base font-black ${ui.title}`}>Checador cerrado</h2>
              <p className={`text-xs leading-relaxed ${ui.muted}`}>
                Tu {submittedRecord.tipo === 'entrada' ? 'entrada' : 'salida'} (Folio{' '}
                <strong className="font-mono">{submittedRecord.id.toUpperCase()}</strong>) ya quedó guardada.
                Ya puedes volver a WhatsApp o cerrar esta pestaña.
              </p>
              <button
                type="button"
                onClick={() => setClosedByUser(false)}
                className={`mt-2 px-4 py-2 rounded-xl border text-xs font-bold cursor-pointer ${ui.toggleBtn}`}
              >
                Ver mi acuse nuevamente
              </button>
            </div>
          )}

          {!loading && submittedRecord && !closedByUser && (
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 24 }}
              className="space-y-4"
            >
              {/* Encabezado de validez */}
              <div className="text-center space-y-2.5 pt-1">
                <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
                  <span className="absolute inset-0 rounded-full bg-emerald-500/20 animate-ping" />
                  <div className="relative w-14 h-14 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-lg">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                </div>
                <div>
                  <span
                    className={`inline-block px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider mb-1.5 ${
                      submittedRecord.tipo === 'entrada'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-sky-600 text-white'
                    }`}
                  >
                    Acuse Oficial · {submittedRecord.tipo === 'entrada' ? 'Entrada' : 'Salida'} Validada
                  </span>
                  <h2 className={`text-lg font-black ${ui.title}`}>
                    ¡{submittedRecord.tipo === 'entrada' ? 'Entrada' : 'Salida'} Registrada!
                  </h2>
                  <p className={`text-xs font-semibold mt-0.5 ${ui.subtitle}`}>
                    {submittedRecord.employeeName} (#{submittedRecord.employeeId})
                  </p>
                </div>
              </div>

              {/* Tarjeta de Acuse */}
              <div className={`rounded-2xl border p-4 space-y-3 ${ui.receiptBox}`}>
                <div className="flex items-center justify-between border-b border-dashed border-slate-400/40 pb-2.5">
                  <div>
                    <span className={`block text-[10px] font-bold uppercase tracking-wider ${ui.muted}`}>
                      Folio verificable
                    </span>
                    <span className={`font-mono text-xs font-black ${ui.title}`}>
                      {submittedRecord.id.toUpperCase()}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className={`block text-[10px] font-bold uppercase tracking-wider ${ui.muted}`}>
                      Fecha y Hora
                    </span>
                    <span className={`font-mono text-xs font-black ${ui.accent}`}>
                      {submittedRecord.isoDate} · {submittedRecord.hora}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className={ui.muted}>Supervisor:</span>
                    <strong className={`text-right ${ui.title}`}>{submittedRecord.supervisor}</strong>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className={ui.muted}>Punto de venta:</span>
                    <strong className={`text-right ${ui.title}`}>{submittedRecord.puntoVenta}</strong>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className={ui.muted}>Ubicación GPS:</span>
                    <strong className={`font-mono text-right ${ui.accent}`}>
                      {submittedRecord.latitude !== null
                        ? `${submittedRecord.latitude}, ${submittedRecord.longitude}`
                        : 'Sin GPS'}
                    </strong>
                  </div>
                  {submittedRecord.geofenceName && (
                    <div className="flex justify-between gap-2">
                      <span className={ui.muted}>Geocerca:</span>
                      <strong className="text-emerald-600 dark:text-emerald-400 text-right">
                        {submittedRecord.geofenceName}
                        {submittedRecord.geofenceDistanceMeters != null
                          ? ` (${submittedRecord.geofenceDistanceMeters} m)`
                          : ''}
                      </strong>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className={ui.muted}>Evidencia foto:</span>
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {submittedRecord.photoBase64 ? 'Adjunta ✓' : 'Omitida'}
                    </strong>
                  </div>
                </div>

                {submittedRecord.photoBase64 && (
                  <div className="pt-1">
                    <img
                      src={submittedRecord.photoBase64}
                      alt="Evidencia registrada"
                      className="w-full h-36 object-cover rounded-xl border-2 border-emerald-500/50"
                    />
                  </div>
                )}
              </div>

              {/* Botones de Descarga, Copiado y Cierre del Checador */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleDownloadReceiptPng}
                  disabled={downloadingReceipt}
                  className="py-2.5 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 shadow cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-4 h-4" />
                  {downloadingReceipt ? 'Generando...' : 'Descargar Acuse (PNG)'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyReceiptText}
                  className={`py-2.5 px-3 rounded-xl border font-extrabold text-xs flex items-center justify-center gap-1.5 cursor-pointer ${ui.toggleBtn}`}
                >
                  {copiedReceipt ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                  {copiedReceipt ? '¡Comprobante copiado!' : 'Copiar Comprobante'}
                </button>
              </div>

              <button
                type="button"
                onClick={handleCloseCheckin}
                className="w-full py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 shadow cursor-pointer"
              >
                <X className="w-4 h-4" />
                Cerrar checador
              </button>

              <p className={`text-[11px] text-center leading-relaxed ${ui.muted}`}>
                Tu asistencia ya quedó registrada y sincronizada en CemenQtime. Guarda tu acuse o vuelve a WhatsApp.
              </p>
            </motion.div>
          )}

          {!loading && session && !submittedRecord && (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Promoter banner */}
              <div className={`p-3.5 rounded-2xl border flex items-center justify-between gap-2 ${ui.card}`}>
                <div className="min-w-0">
                  <p className={`text-xs font-extrabold truncate ${ui.title}`}>
                    {session.employeeName}
                  </p>
                  <p className={`text-[11px] font-medium truncate ${ui.muted}`}>
                    #{session.employeeId} · Sup: {session.supervisor}
                  </p>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider shrink-0 ${
                    session.tipo === 'entrada'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-amber-500 text-slate-950'
                  }`}
                >
                  {session.tipo === 'entrada' ? 'Entrada' : 'Salida'}
                </span>
              </div>

              {/* Step 1: GPS con refinamiento automático */}
              <div className={`p-3.5 rounded-2xl border space-y-2.5 ${ui.card}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-extrabold flex items-center gap-2 flex-wrap ${ui.title}`}>
                    <span className="relative flex h-3 w-3 shrink-0">
                      <span
                        className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                          outsideGeofence || lowGpsAccuracy
                            ? 'bg-rose-500'
                            : gpsStatus === 'ok'
                            ? 'bg-emerald-500'
                            : gpsStatus === 'loading'
                            ? 'bg-sky-500'
                            : 'bg-amber-500'
                        }`}
                      />
                      <span
                        className={`relative inline-flex rounded-full h-3 w-3 ${
                          outsideGeofence || lowGpsAccuracy
                            ? 'bg-rose-500'
                            : gpsStatus === 'ok'
                            ? 'bg-emerald-500'
                            : gpsStatus === 'loading'
                            ? 'bg-sky-500'
                            : 'bg-amber-500'
                        }`}
                      />
                    </span>
                    1. Ubicación GPS
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                        mustHaveLocation
                          ? 'bg-rose-600 text-white'
                          : isDark
                          ? 'bg-slate-700 text-slate-200'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {mustHaveLocation ? 'Obligatoria' : 'Opcional'}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={requestGps}
                    className={`text-[11px] font-extrabold hover:underline flex items-center gap-1 shrink-0 cursor-pointer ${ui.accent}`}
                  >
                    <RefreshCw className={`w-3 h-3 ${gpsStatus === 'loading' ? 'animate-spin' : ''}`} />
                    Actualizar
                  </button>
                </div>

                {gpsStatus === 'loading' && (
                  <p className={`text-[11px] font-semibold flex items-center gap-1.5 ${ui.accent}`}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Buscando señal GPS precisa...
                  </p>
                )}

                {gpsStatus === 'ok' && coords && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span
                      className={`font-mono font-bold ${
                        lowGpsAccuracy
                          ? 'text-rose-500'
                          : isDark
                          ? 'text-emerald-300'
                          : 'text-emerald-700'
                      }`}
                    >
                      {coords.lat}, {coords.lng} (±{coords.accuracy}m)
                    </span>
                    <a
                      href={`https://www.google.com/maps?q=${coords.lat},${coords.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`font-extrabold inline-flex items-center gap-1 hover:underline shrink-0 ${ui.accent}`}
                    >
                      Mapa <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}

                {lowGpsAccuracy && coords && (
                  <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs font-semibold text-amber-700 dark:text-amber-200">
                    <span className={isDark ? 'text-amber-200' : 'text-amber-900'}>
                      ⚠ Precisión actual ±{coords.accuracy} m (máximo {MAX_CLIENT_GPS_ACCURACY_M} m). Activa <strong>Ubicación precisa</strong> en tu celular o acércate a una ventana/entrada y toca <strong>Actualizar</strong>.
                    </span>
                  </div>
                )}

                {session.geofence && (
                  <div
                    className={`p-2.5 rounded-xl border text-[11px] font-semibold space-y-1.5 ${
                      geofenceDistance === null
                        ? isDark
                          ? 'bg-slate-800/70 border-slate-700 text-slate-200'
                          : 'bg-slate-100 border-slate-300 text-slate-700'
                        : outsideGeofence
                        ? 'bg-rose-600/15 border-rose-500/45 text-rose-600'
                        : 'bg-emerald-600/15 border-emerald-500/45 text-emerald-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={outsideGeofence ? (isDark ? 'text-rose-200' : 'text-rose-800') : (isDark ? 'text-emerald-200' : 'text-emerald-900')}>
                        Geocerca: <strong>{session.geofence.name}</strong>
                      </span>
                      <span className="font-mono text-[10px] opacity-90">
                        Radio {session.geofence.radiusMeters} m
                      </span>
                    </div>
                    {geofenceDistance !== null && (
                      <>
                        <div className="h-1.5 rounded-full bg-slate-400/30 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              outsideGeofence ? 'bg-rose-500' : 'bg-emerald-500'
                            }`}
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(8, Math.round((geofenceDistance / Math.max(1, session.geofence.radiusMeters)) * 100))
                              )}%`,
                            }}
                          />
                        </div>
                        <span className={`block font-mono ${outsideGeofence ? (isDark ? 'text-rose-200' : 'text-rose-800') : (isDark ? 'text-emerald-200' : 'text-emerald-900')}`}>
                          {outsideGeofence
                            ? `⛔ Fuera de rango: estás a ${geofenceDistance} m`
                            : `✓ Dentro de geocerca (${geofenceDistance} m del centro)`}
                        </span>
                      </>
                    )}
                  </div>
                )}

                {gpsStatus === 'error' && (
                  <div className="p-2.5 rounded-xl bg-rose-600/15 border border-rose-500/40 text-[11px] font-bold">
                    <span className={isDark ? 'text-rose-200' : 'text-rose-800'}>{gpsError}</span>
                  </div>
                )}
              </div>

              {/* Step 2: Live Camera */}
              <div className={`p-3.5 rounded-2xl border space-y-2.5 ${ui.card}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-extrabold flex items-center gap-1.5 flex-wrap ${ui.title}`}>
                    <Camera className="w-4 h-4 text-sky-500 shrink-0" />
                    2. Selfie / Evidencia
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                        mustHavePhoto
                          ? 'bg-rose-600 text-white'
                          : isDark
                          ? 'bg-slate-700 text-slate-200'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {mustHavePhoto ? 'Obligatoria' : 'Opcional'}
                    </span>
                  </span>
                  {photoBase64 && (
                    <button
                      type="button"
                      onClick={startCamera}
                      className={`text-[11px] font-extrabold hover:underline shrink-0 cursor-pointer ${ui.accent}`}
                    >
                      Tomar otra
                    </button>
                  )}
                </div>

                <input
                  ref={fallbackFileRef}
                  type="file"
                  accept="image/*"
                  capture="user"
                  onChange={handleFallbackPhoto}
                  className="hidden"
                />

                {cameraActive && (
                  <div className="space-y-2">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      className="w-full h-56 object-cover rounded-xl bg-black border border-teal-500/50"
                    />
                    <button
                      type="button"
                      onClick={captureFromVideo}
                      className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      Capturar foto ahora
                    </button>
                  </div>
                )}

                {!cameraActive && photoBase64 && (
                  <img
                    src={photoBase64}
                    alt="Evidencia capturada"
                    className="w-full h-52 object-cover rounded-xl border-2 border-emerald-500/60"
                  />
                )}

                {!cameraActive && !photoBase64 && (
                  <button
                    type="button"
                    onClick={startCamera}
                    className={`w-full py-6 rounded-xl border-2 border-dashed text-xs font-extrabold flex flex-col items-center gap-2 transition-colors cursor-pointer ${ui.dashed}`}
                  >
                    <Camera className={`w-6 h-6 ${ui.accent}`} />
                    <span>Tocar para abrir cámara en vivo</span>
                  </button>
                )}

                {cameraError && (
                  <p className={`text-[11px] font-semibold ${isDark ? 'text-amber-300' : 'text-amber-800'}`}>
                    {cameraError}
                  </p>
                )}
              </div>

              {/* Step 3: Store / Client */}
              <div className="space-y-2">
                <label className={`text-xs font-extrabold flex items-center gap-1.5 ${ui.title}`}>
                  <Store className="w-4 h-4 text-violet-500 shrink-0" />
                  3. Punto de venta / Obra / Cliente *
                </label>
                <input
                  type="text"
                  required
                  value={puntoVenta}
                  onChange={e => {
                    setPuntoVenta(e.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  placeholder="Ej. Home Depot Mexicali / Ferretería Central"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-xs font-semibold outline-none ${ui.input}`}
                />
                <input
                  type="text"
                  value={notas}
                  onChange={e => setNotas(e.target.value)}
                  placeholder="Notas opcionales (ej. Inicio de ruta zona sur)"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-xs outline-none ${ui.input}`}
                />
              </div>

              {/* Error explícito al usuario con guía clara */}
              {submitError && (
                <div
                  className={`p-3 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                    isDark
                      ? 'bg-rose-950/70 border-rose-500/60 text-rose-200'
                      : 'bg-rose-50 border-rose-400 text-rose-800'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
                  <span>{submitError}</span>
                </div>
              )}

              {/* Checklist rápido de requisitos antes de confirmar */}
              <div className="grid grid-cols-3 gap-1.5 text-[11px] font-extrabold">
                <div
                  className={`px-2 py-1.5 rounded-xl border text-center ${
                    outsideGeofence || lowGpsAccuracy
                      ? 'bg-rose-600 text-white border-rose-600'
                      : coords
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : mustHaveLocation
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : isDark
                      ? 'bg-slate-800 border-slate-700 text-slate-300'
                      : 'bg-slate-200 border-slate-300 text-slate-700'
                  }`}
                >
                  {outsideGeofence
                    ? 'Geocerca ✕'
                    : lowGpsAccuracy
                    ? 'GPS bajo ✕'
                    : coords
                    ? 'GPS ✓'
                    : mustHaveLocation
                    ? 'Falta GPS'
                    : 'GPS opc.'}
                </div>
                <div
                  className={`px-2 py-1.5 rounded-xl border text-center ${
                    photoBase64
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : mustHavePhoto
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : isDark
                      ? 'bg-slate-800 border-slate-700 text-slate-300'
                      : 'bg-slate-200 border-slate-300 text-slate-700'
                  }`}
                >
                  {photoBase64 ? 'Foto ✓' : mustHavePhoto ? 'Falta foto' : 'Foto opc.'}
                </div>
                <div
                  className={`px-2 py-1.5 rounded-xl border text-center ${
                    puntoVenta.trim()
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-amber-500 text-slate-950 border-amber-500'
                  }`}
                >
                  {puntoVenta.trim() ? 'Punto ✓' : 'Falta punto'}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || outsideGeofence}
                className="btn-lift w-full py-3.5 rounded-2xl text-sm font-black text-white shadow-lg flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                style={{
                  background: outsideGeofence
                    ? 'linear-gradient(135deg, #be123c 0%, #9f1239 100%)'
                    : 'linear-gradient(135deg, #0d9488 0%, #0284c7 100%)',
                }}
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Registrando checada...
                  </>
                ) : outsideGeofence ? (
                  <>
                    <AlertTriangle className="w-4 h-4" />
                    Fuera de Geocerca Autorizada
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    Confirmar {session.tipo === 'entrada' ? 'Entrada' : 'Salida'}
                  </>
                )}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
